import { Injectable, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Observable, Subscription, forkJoin, map, take } from 'rxjs';
import { TagCategory } from '../../../core/enums/tag-category.enum';
import { Tag } from '../../../core/models/tag.model';
import { FeedPageScope } from '../../../core/repositories/interfaces/tag.repository';
import { TAG_REPOSITORY } from '../../../core/repositories/repository.tokens';
import { LoggerService } from '../../../core/services/logger.service';
import { SocialInteractionsService } from '../../../core/services/social-interactions.service';
import { SocialPlatformService } from '../../../core/services/social-platform.service';
import {
  deviceStorageKey,
  readVersionedLocalStorage,
  writeVersionedLocalStorage,
} from '../../../core/utils/local-storage.util';
import { isPostLive } from '../../../shared/utils/post-lifetime.util';
import { FeedFilter, Position, applyFeedFilter } from '../data/feed-filters';
import {
  NEWS_AUTHOR_ID,
  STORY_CATEGORIES,
  StoryCategory,
  storyCategoryOf,
} from '../data/story-categories';
import { MINUTE_MS } from '../../../core/constants/time.constants';
import { byNewest } from '../../../shared/utils/sort.util';

export type StoryArea = Pick<FeedPageScope, 'state' | 'country'>;

export interface StoryGroup {
  readonly category: StoryCategory;
  /** Unseen first, newest first within each half. */
  readonly posts: readonly Tag[];
  readonly unseen: number;
}

const MAX_PER_CATEGORY = 30;
const LOCAL_LIMIT = 100;
const WIDE_LIMIT = 50;
const HOT_NOW_LIMIT = 20;
const CATEGORY_LIMIT = 60;
/** How far a quick filter looks through the newest posts of the area, and of the wider ones. */
const FILTER_LIMIT = 150;
const FILTER_WIDE_LIMIT = 60;
const TICKER_ITEMS = 12;
const FRESH_MS = 5 * MINUTE_MS;
const SEEN_KEY = deviceStorageKey('stories-seen');
const SEEN_VERSION = 1;
const MAX_SEEN = 500;

function isSample(post: Tag): boolean {
  return (post.templateData?.['ingest'] as { source?: string } | undefined)?.source === 'samples';
}

/** Published posts behind the home page's stories bar. Reads the same rows as the feed. */
@Injectable({ providedIn: 'root' })
export class StoryService {
  private readonly tagRepo = inject(TAG_REPOSITORY);
  private readonly social = inject(SocialInteractionsService);
  private readonly platform = inject(SocialPlatformService);
  private readonly logger = inject(LoggerService);

  private readonly posts = signal<readonly Tag[]>([]);
  private readonly seen = signal<ReadonlySet<string>>(
    new Set(readVersionedLocalStorage<string[]>(SEEN_KEY, SEEN_VERSION, [])),
  );
  /** Moves on with `checkExpiry`, so ended posts leave while the page stays open. */
  private readonly now = signal(Date.now());

  readonly loading = signal(false);
  /** The news could not be read: the feed shows it instead, so it is never lost. */
  readonly failed = signal(false);

  private areaKey = '';
  private loadedAt = 0;
  private request?: Subscription;

  /** Current stories, newest first. */
  readonly current = computed<readonly Tag[]>(() => {
    const now = this.now();
    return this.posts().filter(
      (post) =>
        isPostLive(post, now) &&
        !this.social.isHidden(post) &&
        !this.platform.isBlocked(post.userId),
    );
  });

  /** For the moving line above the feed. Marked samples are not news, so they never appear there. */
  readonly latest = computed<readonly Tag[]>(() =>
    this.current()
      .filter((post) => !isSample(post))
      .slice(0, TICKER_ITEMS),
  );

  readonly groups = computed<readonly StoryGroup[]>(() => {
    const seen = this.seen();
    const current = this.current();
    return STORY_CATEGORIES.map((category) => {
      const all = current.filter((post) => storyCategoryOf(post) === category);
      const unseen = all.filter((post) => !seen.has(this.social.postKey(post)));
      const read = all.filter((post) => seen.has(this.social.postKey(post)));
      return {
        category,
        posts: [...unseen, ...read].slice(0, MAX_PER_CATEGORY),
        unseen: Math.min(unseen.length, MAX_PER_CATEGORY),
      };
    }).filter((group) => group.posts.length > 0);
  });

  constructor() {
    this.social.postDeleted$.pipe(takeUntilDestroyed()).subscribe((key) => {
      this.posts.update((posts) => posts.filter((post) => this.social.postKey(post) !== key));
    });
  }

  /** Loads an area's stories. Recent ones are reused unless `force` is set. */
  load(area: StoryArea, force = false): void {
    const key = `${area.state ?? ''}|${area.country ?? ''}`;
    const sameArea = key === this.areaKey;
    if (!force && sameArea && Date.now() - this.loadedAt < FRESH_MS) return;

    this.areaKey = key;
    this.loadedAt = Date.now();
    if (!sameArea) this.posts.set([]);
    this.loading.set(!this.posts().length);

    const page = (limit: number, scope: FeedPageScope) =>
      this.tagRepo.getPaginated(limit, 0, undefined, { ...area, ...scope }).pipe(take(1));

    this.request?.unsubscribe();
    this.request = forkJoin([
      page(LOCAL_LIMIT, { userId: NEWS_AUTHOR_ID, wide: false }),
      page(WIDE_LIMIT, { userId: NEWS_AUTHOR_ID, wide: true }),
      page(HOT_NOW_LIMIT, { tag: TagCategory.HotNow }),
    ]).subscribe({
      next: (pages) => {
        this.posts.set(this.merge(pages));
        this.now.set(Date.now());
        this.failed.set(false);
        this.loading.set(false);
      },
      error: (err) => {
        this.logger.error('Failed to load stories', err);
        this.loadedAt = 0;
        this.failed.set(!this.posts().length);
        this.loading.set(false);
      },
    });
  }

  /** Every author's posts in one category, for browsing it as a feed. */
  categoryPosts(category: StoryCategory, area: StoryArea): Observable<Tag[]> {
    return forkJoin(
      category.tags.map((tag) =>
        this.tagRepo
          .getPaginated(CATEGORY_LIMIT, 0, undefined, { ...area, tag, topic: category.topic })
          .pipe(take(1)),
      ),
    ).pipe(map((pages) => this.merge(pages).filter((post) => storyCategoryOf(post) === category)));
  }

  /** Every author's posts that answer one quick filter, out of the newest in the area and beyond it. */
  filteredPosts(filter: FeedFilter, area: StoryArea, here: Position | null): Observable<Tag[]> {
    const page = (limit: number, wide: boolean) =>
      this.tagRepo.getPaginated(limit, 0, undefined, { ...area, wide }).pipe(take(1));
    return forkJoin([page(FILTER_LIMIT, false), page(FILTER_WIDE_LIMIT, true)]).pipe(
      map((pages) =>
        applyFeedFilter(
          this.merge(pages).filter((post) => isPostLive(post)),
          filter.id,
          Date.now(),
          here,
        ),
      ),
    );
  }

  markSeen(post: Tag): void {
    const key = this.social.postKey(post);
    if (this.seen().has(key)) return;
    const seen = [...this.seen(), key].slice(-MAX_SEEN);
    this.seen.set(new Set(seen));
    writeVersionedLocalStorage(SEEN_KEY, SEEN_VERSION, seen);
  }

  checkExpiry(): void {
    this.now.set(Date.now());
  }

  private merge(pages: readonly (readonly Tag[])[]): Tag[] {
    const byKey = new Map(pages.flat().map((post) => [this.social.postKey(post), post]));
    return [...byKey.values()].sort(byNewest);
  }
}

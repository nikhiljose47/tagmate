import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  OnInit,
  AfterViewInit,
  computed,
  inject,
  signal,
  ViewChild,
  ElementRef,
  HostListener,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Store } from '@ngrx/store';
import { Tag } from '../../../../core/models/tag.model';
import { AppRoute } from '../../../../core/enums/route.enum';
import { TAG_REPOSITORY } from '../../../../core/repositories/repository.tokens';
import { BoundingBox } from '../../../../core/repositories/interfaces/tag.repository';
import { LoggerService } from '../../../../core/services/logger.service';
import { SharedStateService } from '../../../../core/services/shared-state.service';
import { SocialInteractionsService } from '../../../../core/services/social-interactions.service';
import { ToastService } from '../../../../core/services/toast.service';
import { AvatarComponent } from '../../../../shared/components/avatar/avatar.component';
import { EmptyStateComponent } from '../../../../shared/components/empty-state/empty-state.component';
import { TagEmojiPipe } from '../../../../shared/pipes/tag-emoji.pipe';
import { TagGradientPipe } from '../../../../shared/pipes/tag-gradient.pipe';
import { TimeAgoPipe } from '../../../../shared/pipes/time-ago.pipe';
import { LifespanBadgeComponent } from '../../../../shared/components/lifespan-badge/lifespan-badge.component';
import { selectHood } from '../../../../store/user-preferences/user-preference.selectors';
import { PostMenuComponent } from '../../../../shared/components/post-menu/post-menu.component';
import { Subject, takeUntil } from 'rxjs';
import { WorkspaceStateService } from '../../../../layout/workspace/workspace-state.service';
import { SocialPlatformService } from '../../../../core/services/social-platform.service';
import { isPostLive } from '../../../../shared/utils/post-lifetime.util';

/** Consecutive pages of only expired posts to read past before stopping. */
const MAX_EXPIRED_PAGES = 6;

type FeedMode = 'latest' | 'nearby' | 'following';

/** Radius (km) used to build the bounding box for "Nearby" mode's server-side geo query. */
const NEARBY_RADIUS_KM = 25;

@Component({
  selector: 'app-feed',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CommonModule,
    FormsModule,
    RouterLink,
    AvatarComponent,
    EmptyStateComponent,
    TagEmojiPipe,
    TagGradientPipe,
    TimeAgoPipe,
    LifespanBadgeComponent,
    PostMenuComponent,
  ],
  templateUrl: './feed.html',
  styleUrl: './feed.scss',
})
export class FeedPage implements OnInit, OnDestroy, AfterViewInit {
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly tagRepo = inject(TAG_REPOSITORY);
  private readonly shared = inject(SharedStateService);
  private readonly toast = inject(ToastService);
  private readonly logger = inject(LoggerService);
  private readonly store = inject(Store);
  protected readonly social = inject(SocialInteractionsService);
  protected readonly workspace = inject(WorkspaceStateService);
  protected readonly platform = inject(SocialPlatformService);

  protected readonly posts = signal<Tag[]>([]);
  protected readonly isLoading = signal(true);
  protected readonly isLoadingMore = signal(false);
  protected readonly loadError = signal(false);
  protected readonly hasMore = signal(true);
  protected readonly showScrollTop = signal(false);
  private offset = 0;
  private expiredPages = 0;
  private readonly PAGE_SIZE = 25;
  private searchTimeout?: ReturnType<typeof setTimeout>;

  @ViewChild('scrollSentinel') sentinel?: ElementRef<HTMLElement>;
  private observer?: IntersectionObserver;

  protected readonly mode = signal<FeedMode>('latest');
  protected readonly proximityCoords = signal<readonly [lat: number, lng: number] | null>(null);
  protected readonly selectedCategory = signal('all');
  protected readonly searchText = signal('');
  protected readonly hood = this.store.selectSignal(selectHood);
  private readonly destroy$ = new Subject<void>();
  protected readonly categories = computed(() => [
    'all',
    ...Array.from(
      new Set(
        this.posts()
          .map((post) => post.tag)
          .filter((t) => t && t !== 'bulletin'),
      ),
    ).sort(),
  ]);

  protected readonly visiblePosts = computed(() => {
    const category = this.selectedCategory();

    return [...this.posts()]
      .filter((post) => {
        if (post.tag === 'bulletin') return false;
        if (this.social.isHidden(post)) return false;
        if (this.platform.isBlocked(post.userId)) return false;
        if (category !== 'all' && post.tag !== category) return false;
        if (!isPostLive(post)) return false;
        return true;
      })
      .sort((a, b) => {
        if (this.mode() === 'nearby') {
          return this.distanceFromProximityOrigin(a) - this.distanceFromProximityOrigin(b);
        }

        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      });
  });

  protected readonly selectedPostForPanel = computed(() => {
    const posts = this.visiblePosts();
    const selected = this.workspace.selectedPost();
    if (!posts.length) return null;
    if (!selected) return posts[0];
    return posts.find((post) => this.postKey(post) === this.postKey(selected)) ?? posts[0];
  });
  ngOnInit(): void {
    this.social.activateRealtime();
    const topic = this.route.snapshot.queryParamMap.get('topic');
    if (topic) this.selectedCategory.set(topic.toLowerCase());
    this.loadPosts();
    this.tagRepo
      .liveTags()
      .pipe(takeUntil(this.destroy$))
      .subscribe((post) => {
        // Step 5.A: RLS already blocks other users' drafts/scheduled posts —
        // this covers the author's own tab, where their own insert is still visible to them.
        if (post.publishStatus && post.publishStatus !== 'published') return;
        this.posts.update((posts) => [
          post,
          ...posts.filter((item) => this.postKey(item) !== this.postKey(post)),
        ]);
      });
    this.tagRepo
      .liveTagUpdates()
      .pipe(takeUntil(this.destroy$))
      .subscribe((post) => {
        if (post.publishStatus && post.publishStatus !== 'published') {
          this.posts.update((posts) =>
            posts.filter((item) => this.postKey(item) !== this.postKey(post)),
          );
          return;
        }
        this.posts.update((posts) =>
          posts.map((item) => (this.postKey(item) === this.postKey(post) ? post : item)),
        );
      });

    // Drop a post immediately if it was deleted here or on any other page.
    this.social.postDeleted$.pipe(takeUntil(this.destroy$)).subscribe((deletedKey) => {
      this.posts.update((posts) => posts.filter((p) => this.postKey(p) !== deletedKey));
    });
  }

  ngAfterViewInit(): void {
    if (typeof IntersectionObserver !== 'undefined' && this.sentinel) {
      this.observer = new IntersectionObserver(
        (entries) => {
          if (
            entries[0]?.isIntersecting &&
            this.hasMore() &&
            !this.isLoadingMore() &&
            !this.isLoading()
          ) {
            this.loadMore();
          }
        },
        { rootMargin: '200px' },
      );
      this.observer.observe(this.sentinel.nativeElement);
    }
  }

  ngOnDestroy(): void {
    this.observer?.disconnect();
    this.destroy$.next();
    this.destroy$.complete();
  }

  protected loadPosts(reset = false): void {
    if (reset) {
      this.isLoading.set(true);
      this.posts.set([]);
    } else {
      this.isLoadingMore.set(true);
    }
    this.loadError.set(false);

    if (this.mode() === 'following') {
      void this.platform
        .followingFeed(this.PAGE_SIZE, this.offset, this.searchText().trim())
        .then((posts) => this.handleLoadedPosts(posts, reset))
        .catch((err) => this.handleLoadError(err));
      return;
    }

    if (this.mode() === 'nearby') {
      // Server-side bounding-box query (same RPC hood.ts uses), not a client-side distance sort.
      const fallbackLat = this.hood()?.coords?.lat ?? 0;
      const fallbackLng = this.hood()?.coords?.lng ?? 0;
      const [lat, lng] = this.proximityCoords() ?? [fallbackLat, fallbackLng];
      this.tagRepo.getInBounds(this.boundingBoxAround(lat, lng, NEARBY_RADIUS_KM)).subscribe({
        next: (posts) => {
          this.handleLoadedPosts(posts, true);
          this.hasMore.set(false); // bounding-box fetch already returns everything in range
        },
        error: (err) => this.handleLoadError(err),
      });
      return;
    }

    const category = this.selectedCategory();
    const scope = category !== 'all' ? { tag: category } : undefined;

    this.tagRepo
      .getPaginated(this.PAGE_SIZE, this.offset, this.searchText().trim(), scope)
      .subscribe({
        next: (newPosts) => this.handleLoadedPosts(newPosts, reset),
        error: (err) => this.handleLoadError(err),
      });
  }

  protected loadMore(): void {
    this.offset += this.PAGE_SIZE;
    this.loadPosts();
  }

  protected retryFeed(): void {
    this.offset = 0;
    this.hasMore.set(true);
    this.loadPosts(true);
  }

  protected onSearchChange(text: string): void {
    this.searchText.set(text);
    clearTimeout(this.searchTimeout);
    this.searchTimeout = setTimeout(() => {
      this.offset = 0;
      this.hasMore.set(true);
      this.loadPosts(true);
    }, 400);
  }

  @HostListener('window:scroll', [])
  onWindowScroll() {
    if (typeof window !== 'undefined') {
      const scrollPos =
        window.pageYOffset || document.documentElement.scrollTop || document.body.scrollTop || 0;
      this.showScrollTop.set(scrollPos > 400);
    }
  }

  protected scrollToTop(): void {
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  protected async setMode(mode: FeedMode): Promise<void> {
    this.mode.set(mode);
    this.offset = 0;
    this.hasMore.set(true);
    if (mode !== 'nearby') {
      this.loadPosts(true);
      return;
    }

    const coords = await this.shared.getDeviceCoordinates();
    const fallbackLat = this.hood()?.coords?.lat ?? 0;
    const fallbackLng = this.hood()?.coords?.lng ?? 0;
    this.proximityCoords.set(coords ?? [fallbackLat, fallbackLng]);
    if (!coords) {
      this.toast.show(
        'Sorting nearby from your current hood because location permission was unavailable.',
        'info',
      );
    }
    this.loadPosts(true);
  }

  protected createPost(): void {
    void this.router.navigate([AppRoute.Post]);
  }

  protected setCategory(category: string): void {
    if (this.selectedCategory() === category) return;
    this.selectedCategory.set(category);
    // Re-fetch scoped to this tag server-side instead of filtering the loaded page.
    this.offset = 0;
    this.hasMore.set(true);
    this.loadPosts(true);
  }

  protected async toggleTopicFollow(): Promise<void> {
    const tag = this.selectedCategory();
    if (tag === 'all') return;
    const wasFollowing = this.platform.isFollowingTopic(tag);
    const enabled = await this.platform.toggleFollowTopic(tag);
    if (enabled === wasFollowing) return;
    this.toast.show(enabled ? `Following #${tag}.` : `Unfollowed #${tag}.`, 'success');
  }

  protected selectPost(post: Tag): void {
    this.workspace.selectPost(post);
  }

  protected isSelected(post: Tag): boolean {
    const selected = this.selectedPostForPanel();
    return !!selected && this.postKey(selected) === this.postKey(post);
  }

  protected postKey(post: Tag): string {
    return this.social.postKey(post);
  }

  protected neighborhoodSlug(post: Tag): string {
    return this.slugFor(post.hoodId || 'nearby');
  }

  protected toggleLike(post: Tag): void {
    this.social.toggleLike(post);
  }

  protected toggleSave(post: Tag): void {
    const wasSaved = this.social.isSaved(post);
    const saved = this.social.toggleSave(post);
    // Unchanged for guests and offline; the service has already said why.
    if (saved === wasSaved) return;
    this.toast.show(saved ? 'Post saved.' : 'Post removed from saved.', 'success');
  }

  protected openMap(post: Tag): void {
    if (post.lat === null || post.lng === null) return;
    this.shared.updateCoordinates(post.lat, post.lng);
    this.shared.updateText(post.highlight || post.hoodId || 'Selected post');
    void this.router.navigate([AppRoute.Hood]);
  }

  protected async sharePost(post: Tag): Promise<void> {
    const text = post.highlight || 'Check out this Todbook post.';
    const url =
      typeof window !== 'undefined'
        ? `${window.location.origin}/posts/${encodeURIComponent(this.postKey(post))}`
        : '';

    try {
      if (navigator.share) {
        await navigator.share({ title: 'Todbook post', text, url });
        return;
      }

      await navigator.clipboard?.writeText(`${text} ${url}`.trim());
      this.toast.show('Share link copied.', 'success');
    } catch {
      this.toast.show('Share was cancelled.', 'info');
    }
  }

  protected reportPost(post: Tag): void {
    this.social.reportPost(post);
    this.toast.show('Post hidden and flagged for review.', 'warning');
  }

  protected async deletePost(post: Tag): Promise<void> {
    const deleted = await this.social.confirmAndDeletePost(post);
    if (deleted) {
      this.posts.update((posts) => posts.filter((p) => this.postKey(p) !== this.postKey(post)));
    }
  }

  // --- Polls ---

  votePoll(post: Tag, optionIndex: number): void {
    const key = this.postKey(post);
    this.social.votePoll(key, optionIndex);
    this.toast.show('Vote recorded!', 'success');
  }

  hasVotedPoll(post: Tag, optionIndex: number): boolean {
    return this.social.hasVotedPoll(this.postKey(post), optionIndex);
  }

  getPollPercentage(post: Tag, optionIndex: number): number {
    const total = this.social.totalPollVotes(this.postKey(post));
    if (total === 0) return 0;
    const votes = this.social.getPollVotes(this.postKey(post));
    const optKey = optionIndex.toString();
    const count = votes[optKey] ? votes[optKey].length : 0;
    return Math.round((count / total) * 100);
  }

  private slugFor(value: string): string {
    return (
      value
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'nearby'
    );
  }

  /** Not expired and not manually ended by its owner — same rule as feed-beta. */
  private distanceFromProximityOrigin(post: Tag): number {
    const fallbackLat = this.hood()?.coords?.lat ?? 0;
    const fallbackLng = this.hood()?.coords?.lng ?? 0;
    const [lat, lng] = this.proximityCoords() ?? [fallbackLat, fallbackLng];
    // Unlocated posts (state/national/online) sort after every located post.
    if (post.lat === null || post.lng === null) return Number.POSITIVE_INFINITY;
    return Math.pow(post.lat - lat, 2) + Math.pow(post.lng - lng, 2);
  }

  /** A rough (square, not circular) bounding box of `radiusKm` around a point — ~111km/degree latitude. */
  private boundingBoxAround(lat: number, lng: number, radiusKm: number): BoundingBox {
    const latDelta = radiusKm / 111;
    const lngDelta = radiusKm / (111 * Math.max(Math.cos((lat * Math.PI) / 180), 0.01));
    return {
      minLat: lat - latDelta,
      maxLat: lat + latDelta,
      minLng: lng - lngDelta,
      maxLng: lng + lngDelta,
    };
  }

  private handleLoadedPosts(newPosts: Tag[], reset: boolean): void {
    const live = newPosts.filter((post) => isPostLive(post));
    if (reset) this.posts.set(newPosts);
    else {
      this.posts.update((current) => {
        const existingKeys = new Set(current.map((item) => this.postKey(item)));
        return [...current, ...newPosts.filter((item) => !existingKeys.has(this.postKey(item)))];
      });
    }
    if (!this.workspace.selectedPost() && live[0]) this.workspace.selectPost(live[0]);
    this.hasMore.set(newPosts.length === this.PAGE_SIZE);
    // A page of only expired posts adds nothing to scroll to, so continue past it (bounded).
    this.expiredPages = live.length ? 0 : this.expiredPages + 1;
    if (this.mode() !== 'nearby' && this.hasMore() && this.expiredPages && this.expiredPages <= MAX_EXPIRED_PAGES) {
      this.offset += this.PAGE_SIZE;
      this.loadPosts();
      return;
    }
    this.isLoading.set(false);
    this.isLoadingMore.set(false);
  }

  private handleLoadError(err: unknown): void {
    this.logger.error('Failed to load feed', err);
    this.loadError.set(true);
    this.toast.show('Could not load the feed.', 'danger');
    this.isLoading.set(false);
    this.isLoadingMore.set(false);
  }
}

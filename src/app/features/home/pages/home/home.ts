import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  HostListener,
  Injector,
  NgZone,
  OnDestroy,
  OnInit,
  ViewChild,
  afterNextRender,
  afterRenderEffect,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
  viewChildren,
} from '@angular/core';
import { Location } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import type { Map as MapLibreMap, Marker as MapLibreMarker } from 'maplibre-gl';
import { Subject, Subscription, forkJoin, from, interval, switchMap, take, takeUntil } from 'rxjs';
import { Tag, isWideScope, wideScopeLabel } from '../../../../core/models/tag.model';
import { FeedPageScope } from '../../../../core/repositories/interfaces/tag.repository';
import { TAG_REPOSITORY } from '../../../../core/repositories/repository.tokens';
import { LoggerService } from '../../../../core/services/logger.service';
import { SocialInteractionsService } from '../../../../core/services/social-interactions.service';
import { SocialPlatformService } from '../../../../core/services/social-platform.service';
import { UserSessionService } from '../../../../core/services/user-session.service';
import { ToastService } from '../../../../core/services/toast.service';
import { AvatarComponent } from '../../../../shared/components/avatar/avatar.component';
import { EmptyStateComponent } from '../../../../shared/components/empty-state/empty-state.component';
import { TagGradientPipe } from '../../../../shared/pipes/tag-gradient.pipe';
import { ContrastTextPipe } from '../../../../shared/pipes/contrast-text.pipe';
import { HomeFeedCacheService } from '../../services/home-feed-cache.service';
import { FEED_FILTERS, FeedFilter } from '../../data/feed-filters';
import { LiveTickerComponent } from '../../components/live-ticker/live-ticker.component';
import { SharedStateService } from '../../../../core/services/shared-state.service';
import { StoryArea, StoryService } from '../../services/story.service';
import { DiscoveryCarouselComponent } from '../../components/discovery-carousel/discovery-carousel.component';
import { StoryViewerComponent } from '../../components/story-viewer/story-viewer.component';
import {
  STORY_CATEGORIES,
  StoryCategory,
  StoryCategoryId,
  isStoryOnly,
} from '../../data/story-categories';
import { areaIdOf, stateName } from '../../../../core/data/state-codes';
import { isPostLive } from '../../../../shared/utils/post-lifetime.util';
import { BusinessPostContentComponent } from '../../../post/components/business-post-content/business-post-content.component';
import { PosterBodyComponent } from '../../../../shared/poster/poster-body.component';
import { POSTER_ENGINE_ENABLED } from '../../../../shared/poster/poster-presentation';
import {
  FEED_MAIN_CATEGORIES,
  FeedArea,
  FeedScope,
  WorkspaceStateService,
} from '../../../../layout/workspace/workspace-state.service';
import { resolveFeedScope } from '../../../../layout/workspace/feed-scope.util';
import { postTopic } from '../../../../shared/utils/post-source.util';
import { MAP_PERF_OPTIONS } from '../../../../core/map/map-defaults';
import { MapStyleService } from '../../../../core/map/map-style.service';
import { MapInstancePoolService } from '../../../../core/map/map-instance-pool.service';
import {
  isAvailablePost,
  matchesAvailableCategory,
} from '../../../../shared/constants/available-post-categories';
import { byNewest } from '../../../../shared/utils/sort.util';
import { MINUTE_MS } from '../../../../core/constants/time.constants';
import { ShareService } from '../../../../shared/services/share.service';
import { TimeAgoPipe } from '../../../../shared/pipes/time-ago.pipe';

/**
 * Flattened, render-ready shape for one slide.
 *
 * Everything the template needs is precomputed here (labels, image lists) so the
 * markup binds plain properties instead of calling methods on every change
 * detection pass.
 */
interface FeedSlide {
  readonly key: string;
  readonly post: Tag;
  readonly username: string;
  readonly location: string;
  /** Compact one-word/short-phrase area name for the author line, e.g. "Sampangirama Nagar". */
  readonly shortLocation: string;
  /** "Technology · Space"; shown instead of the place, which says little for world news. */
  readonly topic: string;
  readonly imageUrls: readonly string[];
  readonly isMine: boolean;
}

/**
 * Opening slides whose imagery is always rendered, regardless of what the
 * visibility observer has reported. Guarantees something on the very first
 * paint, and keeps the feed usable if IntersectionObserver never reports.
 */
const EAGER_SLIDES = 3;
/** When a page holds only expired posts, look this many pages further before giving up. */
const MAX_EXPIRED_PAGES = 6;
const EXPIRY_CHECK_MS = MINUTE_MS;
const EXPIRED_SKIP_PAGE_SIZE = 40;
/** Most posts a refresh re-reads from the top; anything older that is already loaded is kept. */
const MAX_REFRESH_SIZE = 40;
/** A pull this soon after a finished refresh only confirms it, without asking the server again. */
const REFRESH_GAP_MS = 3_000;
/** How long the outcome of a pull stays on screen. */
const PULL_RESULT_MS = 900;
/** A refresh with no answer by now is reported as failed, so the spinner never hangs. */
const PULL_TIMEOUT_MS = 15_000;
/** Coming back to the app after this long picks up new posts. */
const AWAY_REFRESH_MS = 5 * MINUTE_MS;

/** Number of posts a guest can view before the login gate appears. */
const GUEST_GATE_THRESHOLD = 5;

@Component({
  selector: 'app-home',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    TimeAgoPipe,
    RouterLink,
    AvatarComponent,
    EmptyStateComponent,
    TagGradientPipe,
    ContrastTextPipe,
    BusinessPostContentComponent,
    PosterBodyComponent,
    DiscoveryCarouselComponent,
    LiveTickerComponent,
    StoryViewerComponent,
  ],
  templateUrl: './home.html',
  styleUrl: './home.scss',
})
export class HomePage implements OnInit, OnDestroy {
  /** Graphic-poster body for text-only posts; false restores the legacy gradient card. */
  protected readonly posterEnabled = POSTER_ENGINE_ENABLED;
  private static readonly mapLibrePromise = import('maplibre-gl');
  /** Pool key this drawer's map is stored/restored under (see MapInstancePoolService). */
  private static readonly MAP_POOL_KEY = 'feed-drawer';
  /** Zoom level the inline post map opens at. */
  /** Furthest the user can zoom in, so the post map never shows street-level detail. */
  private static readonly POST_MAP_MAX_ZOOM = 15;
  /** Opening zoom: this many steps out from the max zoom. */
  private static readonly POST_MAP_ZOOM = HomePage.POST_MAP_MAX_ZOOM - 2;
  /** Furthest the user can zoom out. */
  private static readonly POST_MAP_MIN_ZOOM = 3;
  /** How long a slow network gets before the map shows the retry message. */
  private static readonly POST_MAP_TIMEOUT_MS = 15_000;

  private readonly feedCache = inject(HomeFeedCacheService);
  private readonly tagRepo = inject(TAG_REPOSITORY);
  private readonly logger = inject(LoggerService);
  private readonly ngZone = inject(NgZone);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly mapStyle = inject(MapStyleService);
  private readonly mapPool = inject(MapInstancePoolService);
  protected readonly social = inject(SocialInteractionsService);
  private readonly platform = inject(SocialPlatformService);
  private readonly toast = inject(ToastService);
  private readonly share = inject(ShareService);
  protected readonly workspace = inject(WorkspaceStateService);
  private readonly sessionService = inject(UserSessionService);
  protected readonly stories = inject(StoryService);
  private readonly shared = inject(SharedStateService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly location = inject(Location);
  private readonly injector = inject(Injector);

  // ── Stories ──────────────────────────────────────────────────────────────
  // Both live in the address, so the phone's back button closes them and links to them work.
  private readonly query = toSignal(this.route.queryParamMap, { requireSync: true });
  /** Category whose stories are open on top of the feed. */
  protected readonly openStory = computed(() =>
    this.stories.groups().length ? this.query().get('story') : null,
  );
  /** The quick filters, with the Technology category among them. */
  protected readonly chips: readonly { readonly id: string; readonly label: string }[] = [
    ...FEED_FILTERS.slice(0, 3),
    STORY_CATEGORIES.find(({ id }) => id === 'technology')!,
    ...FEED_FILTERS.slice(3),
  ];
  /** Quick filter in use; it is browsed the same way as a category. */
  protected readonly filter = computed<FeedFilter | null>(
    () => FEED_FILTERS.find(({ id }) => id === this.query().get('category')) ?? null,
  );
  /** Category browsed as a feed instead of the regular one, which waits unchanged behind it. */
  protected readonly category = computed(
    () =>
      this.filter() ??
      STORY_CATEGORIES.find(({ id }) => id === this.query().get('category')) ??
      null,
  );
  /** "Nearby" was asked for, but the device did not say where it is. */
  protected readonly positionMissing = signal(false);
  private readonly categoryPosts = signal<Tag[] | null>(null);
  private readonly categoryFailed = signal(false);
  private readonly categoryReload = signal(0);
  /** Post being read when a category was opened, to come back to. */
  private returnKey: string | null = null;
  private storyOpenedHere = false;

  protected readonly activeCategory = computed(
    () =>
      this.category()?.id ??
      (this.workspace.feedScope()?.category === 'hot-now' ? 'hot-now' : null),
  );
  protected readonly viewLoading = computed(() => {
    if (!this.workspace.feedScope()) return true;
    if (!this.category()) return this.isLoading();
    return !this.categoryPosts() && !this.categoryFailed();
  });
  protected readonly viewFailed = computed(() =>
    this.category() ? this.categoryFailed() : this.loadError(),
  );

  private readonly loadCategory = effect((onCleanup) => {
    const category = this.category();
    const scope = this.workspace.feedScope();
    this.categoryReload();
    untracked(() => {
      // A pull keeps the posts on screen until the new ones arrive.
      const pulled = this.categoryPulled;
      this.categoryPulled = false;
      if (!pulled) {
        this.endPull(true);
        this.categoryPosts.set(null);
      }
      this.categoryFailed.set(false);
      if (!category || !scope) return;
      const filter = this.filter();
      const area = this.storyArea(scope);
      this.positionMissing.set(false);
      const posts = !filter
        ? this.stories.categoryPosts(category as StoryCategory, area)
        : from(filter.id === 'nearby' ? this.shared.getDeviceCoordinates() : [null]).pipe(
            switchMap((here) => {
              this.positionMissing.set(filter.id === 'nearby' && !here);
              return this.stories.filteredPosts(filter, area, here);
            }),
          );
      const request = posts.subscribe({
        next: (posts) => {
          this.categoryPosts.set(posts);
          this.endPull(true);
        },
        error: (err) => {
          this.logger.error('Failed to load category', err);
          this.categoryFailed.set(!this.categoryPosts());
          this.endPull(false);
        },
      });
      onCleanup(() => request.unsubscribe());
    });
  });

  /** Keeps the regular feed's place while a category is shown, and returns to it afterwards. */
  private readonly keepPlace = effect(() => {
    const browsing = !!this.category();
    untracked(() => {
      if (browsing) {
        this.returnKey ??= this.activeKey();
        this.scroller()?.nativeElement.scrollTo({ top: 0, behavior: 'auto' });
      } else if (this.returnKey !== null) {
        const key = this.returnKey;
        this.returnKey = null;
        afterNextRender(
          () => {
            this.activeKey.set(key);
            this.restoreScroll();
            this.recheckSentinel();
          },
          { injector: this.injector },
        );
      }
    });
  });

  /** Using the services switch or Hot Now is a request to see that feed, not the category. */
  private lastFilterKey = '';
  private readonly leaveCategory = effect(() => {
    const scope = this.workspace.feedScope();
    if (!scope) return;
    const key = `${scope.category === 'hot-now'}:${this.workspace.availableMode()}:${this.workspace.availableCategory()}`;
    const changed = !!this.lastFilterKey && key !== this.lastFilterKey;
    this.lastFilterKey = key;
    if (changed && untracked(this.category)) this.closeCategory();
  });

  protected readonly isLoggedIn = computed(() => {
    const u = this.sessionService.user();
    return !!u && !u.isGuest;
  });

  protected readonly showLoginGate = computed(() => {
    if (this.isLoggedIn()) return false;
    const key = this.activeKey();
    const index = this.slides().findIndex((s) => s.key === key);
    return index >= GUEST_GATE_THRESHOLD;
  });

  /** Freezes the scroller element when the login gate is active. */
  private readonly scrollLock = effect(() => {
    const el = this.scroller()?.nativeElement;
    if (!el) return;
    el.style.overflowY = this.showLoginGate() ? 'hidden' : '';
  });

  protected readonly posts = signal<Tag[]>([]);
  protected readonly isLoading = signal(true);
  protected readonly isLoadingMore = signal(false);
  protected readonly loadError = signal(false);
  protected readonly hasMore = signal(true);
  /** The bounded scan past expired posts stopped early: older current posts may still exist. */
  protected readonly scanCapped = signal(false);
  private lastFillKey = '';

  // ── Pull-to-refresh ──────────────────────────────────────────────────────
  // `.fb-scroller` suppresses scroll-chaining (`overscroll-behavior-y: contain`)
  // so the browser's native pull-to-refresh never fires here — this replaces it.
  // The indicator is moved directly in the DOM: a signal write per touchmove would
  // re-check every slide on every frame of the gesture.
  protected readonly pullState = signal<'idle' | 'loading' | 'done' | 'failed'>('idle');
  private readonly refreshing = computed(() => this.pullState() === 'loading');
  /** Also the height of `.fb-pull-indicator`. */
  private readonly PULL_THRESHOLD = 70;
  private readonly PULL_MAX = 121;
  private pullTimer?: ReturnType<typeof setTimeout>;
  private refreshedAt = 0;
  private categoryPulled = false;
  private hiddenAt = 0;
  @ViewChild('pullIndicator') private pullIndicator?: ElementRef<HTMLElement>;
  private syncPullListener?: () => void;

  /** Where the next page starts, within the kind of post being loaded (see `wide`). */
  private offset = 0;
  /** The area's own posts load first; once they run out, national and international ones follow. */
  private wide = false;
  /** How many of the area's own posts were read before moving on to the wide ones. */
  private localLoaded = 0;
  private readonly destroy$ = new Subject<void>();
  /** The page request in flight; a newer reset replaces it so stale results never land. */
  private feedRequest?: Subscription;
  /** The refresh of the top of the feed in flight; at most one runs at a time. */
  private headRequest?: Subscription;
  /** True while a reset load runs behind posts that are still on screen. */
  private replacing = false;
  /** Scope the feed is currently scrolled for — see `scrollScopeToTop`. */
  private lastScopeKey = '';

  /** Area (state+country) the currently-loaded posts are scoped to — `null` before the first load. */
  private loadedAreaId: string | null = null;

  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');
  private readonly storiesBar = viewChild('storiesBar', { read: ElementRef<HTMLElement> });
  /** The moving line of posts takes over once the category circles are scrolled away. */
  protected readonly storiesInView = signal(true);
  private readonly sentinel = viewChild<ElementRef<HTMLElement>>('scrollSentinel');
  @ViewChild('drawerMap') private drawerMapElement?: ElementRef<HTMLDivElement>;
  private observer?: IntersectionObserver;
  private drawerMap?: MapLibreMap;
  private drawerMarker?: MapLibreMarker;
  private drawerResizeObserver?: ResizeObserver;

  private readonly slideEls = viewChildren<ElementRef<HTMLElement>>('slideEl');

  /** rAF gate so the scroll handler runs at most once per frame. */
  private activeRafPending = false;

  /** Key of the slide currently centered in the scroller — drives the fixed top row. */
  protected readonly activeKey = signal<string>('');
  protected readonly activeImageIndexes = signal<Record<string, number>>({});
  protected readonly mapSlide = signal<FeedSlide | null>(null);
  /** Load state of the inline post map: drives the skeleton / retry overlay. */
  protected readonly mapState = signal<'loading' | 'ready' | 'error'>('loading');
  private mapLoadTimer?: ReturnType<typeof setTimeout>;

  /**
   * Keys of the slides close enough to the viewport to be worth loading images
   * for. Explicit windowing rather than `loading="lazy"`: the tiles are absolutely
   * positioned inside a clipped box, which the browser's own lazy heuristics
   * handle unreliably — and this also caps how much of the feed is ever in flight.
   */
  private readonly liveKeys = signal<ReadonlySet<string>>(new Set());

  /** Always-on window at the head of the feed — see EAGER_SLIDES. */
  private readonly eagerKeys = computed(
    () =>
      new Set(
        this.slides()
          .slice(0, EAGER_SLIDES)
          .map((slide) => slide.key),
      ),
  );

  /**
   * Same visibility rules as the classic feed — bulletins, self-hidden posts,
   * and posts from blocked users never reach the viewport. Expired posts are
   * dropped later (see `slides`) so the location picker keeps every known area.
   */
  private readonly feedCandidates = computed(() =>
    this.posts().filter((post) => {
      if (post.tag === 'bulletin') return false;
      return this.isAllowed(post);
    }),
  );

  private isAllowed(post: Tag): boolean {
    return !this.social.isHidden(post) && !this.platform.isBlocked(post.userId);
  }

  /**
   * Offers the loaded areas to the picker. Posts never decide which area is being browsed: a
   * page may hold only international posts, which belong to no area.
   */
  private readonly syncFeedAreas = effect(() => {
    this.workspace.feedAreas.set(this.areasFor(this.feedCandidates()));
  });

  /** Loads the feed once its area is known, and again whenever that area changes. */
  private readonly scopedReload = effect(() => {
    const scope = this.workspace.feedScope();
    if (!scope) return;

    const areaId = scope.areaId;
    if (areaId === this.loadedAreaId) return;
    this.loadedAreaId = areaId;

    untracked(() => {
      this.stories.load(this.storyArea(scope));
      this.retry();
    });
  });

  private readonly scrollScopeToTop = effect(() => {
    const scope = this.workspace.feedScope();
    const key = scope
      ? `${scope.areaId}:${scope.category}:${this.workspace.availableMode()}:${this.workspace.availableCategory() ?? ''}`
      : '';
    // The scope object is also replaced when only its label changes (e.g. "3 locations" after
    // loading more), which must not throw the reader back to the top.
    if (!key || key === this.lastScopeKey) return;
    this.lastScopeKey = key;
    if (typeof requestAnimationFrame === 'undefined') return;

    requestAnimationFrame(() => {
      this.scroller()?.nativeElement.scrollTo({ top: 0, behavior: 'auto' });
      this.activeKey.set('');
      this.queueActiveSlideUpdate();
    });
  });

  protected readonly slides = computed<FeedSlide[]>(() => {
    const myUid = this.platform.myUid();
    const scope = this.workspace.feedScope();
    const source = this.category()
      ? (this.categoryPosts() ?? []).filter((post) => this.isAllowed(post))
      : this.feedCandidates().filter((post) => this.matchesScope(post, scope));
    const live = source.filter((post) => isPostLive(post));
    // A quick filter brings its own order: nearest, soonest or newest first.
    if (!this.filter()) {
      live.sort((a, b) => Number(isWideScope(a)) - Number(isWideScope(b)) || byNewest(a, b));
    }

    return live.map((post) => ({
      key: this.social.postKey(post),
      post,
      username: post.username || 'Anonymous',
      location: this.locationLabel(post),
      shortLocation: this.shortLocationLabel(post),
      topic: postTopic(post)?.label ?? '',
      imageUrls: post.images?.filter(Boolean) ?? [],
      isMine: post.userId === myUid,
    }));
  });

  /** Full area name for sentences; the scope itself holds the state code ("KA"). */
  protected readonly areaName = computed(() => {
    const scope = this.workspace.feedScope();
    return scope ? stateName(scope.location, scope.country) : '';
  });

  /** Current posts in this area hidden by the ads/services switch, so an empty view can say so. */
  protected readonly otherModeCount = computed(() => {
    const scope = this.workspace.feedScope();
    const adsOn = this.workspace.availableMode();
    if (!scope) return 0;
    return this.feedCandidates().filter(
      (post) =>
        isPostLive(post) &&
        this.isInArea(post, scope) &&
        !this.isInStories(post) &&
        isAvailablePost(post) !== adsOn,
    ).length;
  });

  /** Switching ads/services or category filters loaded posts only; look further if that leaves nothing. */
  private readonly fillEmptyView = effect(() => {
    const scope = this.workspace.feedScope();
    const key = `${scope?.areaId}:${scope?.category}:${this.workspace.availableMode()}:${this.workspace.availableCategory()}`;
    if (!scope || key === this.lastFillKey) return;
    const first = !this.lastFillKey;
    this.lastFillKey = key;
    if (first) return;
    untracked(() => {
      const idle = !this.isLoading() && !this.isLoadingMore() && !this.replacing;
      if (idle && this.posts().length && !this.slides().length && this.hasMore())
        this.keepLooking();
    });
  });

  /**
   * Listens on the scroller for as long as that element exists. Tied to the element rather than
   * to a lifecycle hook because hot reload swaps the elements but keeps this instance: hooks do
   * not run again, which used to leave the feed without paging, tracking or pull-to-refresh.
   */
  private readonly wireScroller = afterRenderEffect((onCleanup) => {
    const scroller = this.scroller()?.nativeElement;
    const sentinel = this.sentinel()?.nativeElement;
    if (!scroller) return;
    const listeners = new AbortController();
    onCleanup(() => {
      listeners.abort();
      this.observer?.disconnect();
      this.observer = undefined;
    });

    untracked(() => {
      this.restoreScroll();
      this.watchCenteredSlide(scroller, listeners.signal);
      this.watchPullToRefresh(scroller, listeners.signal);
      if (sentinel) this.watchSentinel(scroller, sentinel);
      this.watchStoriesBar(scroller, listeners.signal);
    });
  });

  /** Re-observes the slides whenever the rendered list changes (new page, insert, deletion). */
  private readonly wireSlides = afterRenderEffect((onCleanup) => {
    const scroller = this.scroller()?.nativeElement;
    const slides = this.slideEls();
    if (!scroller) return;
    const observer = this.watchSlideVisibility(scroller, slides);
    onCleanup(() => observer?.disconnect());
    // A newly-inserted live post can push the centered slide down or become the new centered
    // slide — recompute so the top row keeps up.
    untracked(() => this.queueActiveSlideUpdate());
  });

  constructor() {
    void this.wireScroller;
    void this.wireSlides;
    void this.fillEmptyView;
    void this.syncFeedAreas;
    void this.scopedReload;
    void this.scrollScopeToTop;
    void this.scrollLock;
    void this.loadCategory;
    void this.keepPlace;
    void this.leaveCategory;
  }

  ngOnInit(): void {
    this.social.activateRealtime();
    this.restoreFeed();

    if (typeof window !== 'undefined') {
      interval(EXPIRY_CHECK_MS)
        .pipe(takeUntil(this.destroy$))
        .subscribe(() => {
          this.dropExpiredAhead();
          this.stories.checkExpiry();
          // Keeps the ticker and stories fresh; the service itself waits 5 minutes between reads.
          const scope = this.workspace.feedScope();
          if (scope && !document.hidden) this.stories.load(this.storyArea(scope));
        });
    }

    this.tagRepo
      .liveTags()
      .pipe(takeUntil(this.destroy$))
      .subscribe((post) => {
        // Step 5.A: RLS already keeps other users' drafts/scheduled posts out
        // of this stream — this guards the one case RLS can't, the author's
        // own tab, where their own draft/scheduled insert is still visible to them.
        if (!this.isPubliclyVisible(post)) return;
        this.posts.update((posts) => [
          post,
          ...posts.filter((item) => this.social.postKey(item) !== this.social.postKey(post)),
        ]);
      });

    this.tagRepo
      .liveTagUpdates()
      .pipe(takeUntil(this.destroy$))
      .subscribe((post) => {
        const key = this.social.postKey(post);
        if (!this.isPubliclyVisible(post)) {
          // Still/now unpublished (e.g. moved back to draft) — drop it if present.
          this.posts.update((posts) => posts.filter((item) => this.social.postKey(item) !== key));
          return;
        }
        this.posts.update((posts) => {
          const exists = posts.some((item) => this.social.postKey(item) === key);
          // A scheduled post that just went live via cron won't already be in
          // the list — insert it instead of silently dropping the update.
          return exists
            ? posts.map((item) => (this.social.postKey(item) === key ? post : item))
            : [post, ...posts];
        });
      });

    this.social.postDeleted$.pipe(takeUntil(this.destroy$)).subscribe((deletedKey) => {
      this.posts.update((posts) => posts.filter((p) => this.social.postKey(p) !== deletedKey));
    });
  }

  ngOnDestroy(): void {
    this.saveFeed();
    clearTimeout(this.pullTimer);
    this.feedRequest?.unsubscribe();
    this.destroy$.next();
    this.destroy$.complete();
    this.destroyDrawerMap();
    this.workspace.feedAreas.set([]);
  }

  /** True while the slide is near enough to the viewport to load its imagery. */
  protected isLive(key: string): boolean {
    return this.eagerKeys().has(key) || this.liveKeys().has(key);
  }

  // ── Business card helpers ────────────────────────────────────────────────

  private static readonly INTENT_LABELS: Record<string, string> = {
    offer: 'Offer',
    available_now: 'Available Now',
    open_slot: 'Open Slot',
    happening: 'Happening',
    looking_for: 'Looking For',
    sell_give: 'Sell / Give',
  };

  protected intentLabel(intent: string | undefined): string {
    return intent ? (HomePage.INTENT_LABELS[intent] ?? intent) : '';
  }

  // CTA label/icon/href resolution now lives in BusinessPostContentComponent
  // (Step 4.A) — shared across Home, PostDetail, and Profile instead of
  // being duplicated here.

  /** Step 5.A: public feed surfaces never show a draft/scheduled post — even
   *  the author's own, in their own tab (see the realtime handlers above). */
  private isPubliclyVisible(post: Tag): boolean {
    return !post.publishStatus || post.publishStatus === 'published';
  }

  protected imageIndex(key: string): number {
    return this.activeImageIndexes()[key] ?? 0;
  }

  protected onImageStripScroll(key: string, event: Event, total: number): void {
    const el = event.currentTarget as HTMLElement;
    if (!el.clientWidth || total < 2) return;
    const next = Math.max(0, Math.min(total - 1, Math.round(el.scrollLeft / el.clientWidth)));
    if (next === this.imageIndex(key)) return;
    this.activeImageIndexes.update((current) => ({ ...current, [key]: next }));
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

  private locationDrawerTrigger: HTMLElement | null = null;

  protected toggleLocation(slide: FeedSlide): void {
    if (this.mapSlide()?.key === slide.key) {
      this.closeLocation();
      return;
    }
    this.openLocation(slide);
  }

  protected openLocation(slide: FeedSlide): void {
    if (!this.hasCoordinates(slide.post)) return;
    // The map lives inside the post card, so a map open on another card is
    // attached to a container that is about to be removed: detach it first.
    if (this.mapSlide()) this.destroyDrawerMap();
    this.locationDrawerTrigger =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.mapSlide.set(slide);
    this.mapState.set('loading');
    this.cdr.detectChanges();
    if (typeof requestAnimationFrame !== 'undefined') {
      requestAnimationFrame(() => void this.renderDrawerMap(slide));
    }
  }

  private async waitForDrawerElement(maxAttempts = 15): Promise<HTMLDivElement | null> {
    for (let i = 0; i < maxAttempts; i++) {
      if (this.destroy$.closed || !this.mapSlide()) return null;
      if (this.drawerMapElement?.nativeElement) {
        return this.drawerMapElement.nativeElement;
      }
      this.cdr.detectChanges();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
    return this.drawerMapElement?.nativeElement ?? null;
  }

  protected hasCoordinates(post: Tag): post is Tag & { lat: number; lng: number } {
    return Number.isFinite(post.lat) && Number.isFinite(post.lng);
  }

  protected retryMap(slide: FeedSlide): void {
    // Discard the failed map rather than pooling it, so the retry starts clean.
    const failedMap = this.drawerMap;
    this.destroyDrawerMap();
    if (failedMap) {
      this.mapPool.take(HomePage.MAP_POOL_KEY);
      failedMap.remove();
    }
    this.mapState.set('loading');
    void this.renderDrawerMap(slide);
  }

  /**
   * Shows the map as soon as its first tile arrives — waiting for `idle` alone
   * needs every tile, font and icon, which slow mobile connections can't always
   * finish before the timeout. A map that loads after the timeout still recovers.
   */
  private trackMapLoad(slide: FeedSlide): void {
    const map = this.drawerMap;
    if (!map) return;
    clearTimeout(this.mapLoadTimer);
    const settle = (state: 'ready' | 'error') => {
      clearTimeout(this.mapLoadTimer);
      if (this.drawerMap !== map || this.mapSlide()?.key !== slide.key) return;
      this.ngZone.run(() => this.mapState.set(state));
    };
    this.mapLoadTimer = setTimeout(() => settle('error'), HomePage.POST_MAP_TIMEOUT_MS);
    const onReady = () => {
      map.off('sourcedata', onSourceData);
      map.off('idle', onReady);
      settle('ready');
    };
    const onSourceData = (event: { tile?: unknown }) => {
      if (event.tile) onReady();
    };
    map.on('sourcedata', onSourceData);
    map.on('idle', onReady);
  }

  /** Google Maps link — opens the Maps app on mobile and the website on desktop. */
  private mapsUrl(post: Tag & { lat: number; lng: number }): string {
    return `https://www.google.com/maps/search/?api=1&query=${post.lat},${post.lng}`;
  }

  /** Opens the Maps app on mobile (or Google Maps on desktop) at the post's location. */
  protected openInMaps(post: Tag): void {
    if (!this.hasCoordinates(post)) return;
    window.open(this.mapsUrl(post), '_blank', 'noopener');
  }

  protected closeLocation(): void {
    this.mapSlide.set(null);
    this.destroyDrawerMap();
    const target = this.locationDrawerTrigger;
    this.locationDrawerTrigger = null;
    queueMicrotask(() => target?.focus());
  }

  @HostListener('document:keydown.escape')
  protected closeLocationOnEscape(): void {
    if (this.mapSlide()) this.closeLocation();
  }

  protected sharePost(post: Tag): Promise<void> {
    const key = encodeURIComponent(this.social.postKey(post));
    return this.share.sharePost(post, `${window.location.origin}/posts/${key}`);
  }

  private async renderDrawerMap(slide: FeedSlide): Promise<void> {
    const container = await this.waitForDrawerElement();
    const { lat, lng } = slide.post;
    if (
      !container ||
      lat === null ||
      lng === null ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lng)
    )
      return;

    if (this.drawerMap) {
      this.drawerMap.easeTo({ center: [lng, lat], zoom: HomePage.POST_MAP_ZOOM, duration: 350 });
      this.drawerMarker?.setLngLat([lng, lat]);
      this.drawerMap.resize();
      this.trackMapLoad(slide);
      return;
    }

    try {
      // Only the fresh-create path actually needs the resolved style object,
      // but fetching it in parallel costs nothing extra once it's cached
      // (prewarmed at app start — see PreloadService.prewarmMaps()).
      const [module, style] = await Promise.all([
        HomePage.mapLibrePromise,
        this.mapStyle.getLibertyStyle(),
      ]);
      const mapLibre = (module.default ?? module) as typeof import('maplibre-gl');
      // `this.destroy$.closed` is true once ngOnDestroy has run — `mapSlide`
      // and `drawerMapElement` don't get cleared on component destroy, so
      // without this check a full-page navigation away while this await was
      // in flight would still attach a fresh, never-pooled map to a
      // container that's no longer in the document.
      if (
        this.destroy$.closed ||
        this.mapSlide()?.key !== slide.key ||
        !this.drawerMapElement?.nativeElement
      ) {
        return;
      }

      // Reuse a map left running from a previous drawer open — its tiles are
      // already loaded, so the drawer's map appears instantly instead of
      // rebuilding from scratch.
      const pooled = this.mapPool.take(HomePage.MAP_POOL_KEY);

      this.ngZone.runOutsideAngular(() => {
        if (pooled) {
          this.drawerMap = pooled.map;
          container.appendChild(pooled.container);
          this.drawerMap.setMinZoom(HomePage.POST_MAP_MIN_ZOOM);
          this.drawerMap.setMaxZoom(HomePage.POST_MAP_MAX_ZOOM);
          this.drawerMap.resize();
          this.drawerMap.jumpTo({ center: [lng, lat], zoom: HomePage.POST_MAP_ZOOM });
        } else {
          const hostEl = document.createElement('div');
          hostEl.className = 'tm-pooled-map';
          container.appendChild(hostEl);
          this.drawerMap = new mapLibre.Map({
            container: hostEl,
            style,
            center: [lng, lat],
            zoom: HomePage.POST_MAP_ZOOM,
            minZoom: HomePage.POST_MAP_MIN_ZOOM,
            maxZoom: HomePage.POST_MAP_MAX_ZOOM,
            attributionControl: { compact: true },
            dragRotate: false,
            pitchWithRotate: false,
            ...MAP_PERF_OPTIONS,
          });
          this.drawerMap.addControl(
            new mapLibre.NavigationControl({ showCompass: false }),
            'bottom-right',
          );
        }

        this.drawerMarker = new mapLibre.Marker({ color: '#e11d48' })
          .setLngLat([lng, lat])
          .addTo(this.drawerMap!);
        this.drawerResizeObserver = new ResizeObserver(() => this.drawerMap?.resize());
        this.drawerResizeObserver.observe(container);
        setTimeout(() => this.drawerMap?.resize(), 100);
        this.trackMapLoad(slide);
      });
    } catch (error) {
      this.logger.error('Failed to open feed location map', error);
      if (this.mapSlide()?.key === slide.key) this.mapState.set('error');
    }
  }

  /** Detaches the map for pooled reuse instead of destroying it — see
   *  MapInstancePoolService. No custom event listeners are bound directly
   *  on `drawerMap` (only the marker, which is always recreated fresh), so
   *  unlike the Hood map there's nothing else to unbind before pooling it. */
  private destroyDrawerMap(): void {
    clearTimeout(this.mapLoadTimer);
    this.drawerResizeObserver?.disconnect();
    this.drawerResizeObserver = undefined;
    this.drawerMarker?.remove();
    this.drawerMarker = undefined;

    if (!this.drawerMap) return;
    this.mapPool.put(HomePage.MAP_POOL_KEY, {
      map: this.drawerMap,
      container: this.drawerMap.getContainer() as HTMLDivElement,
    });
    this.drawerMap = undefined;
  }

  /** Loads the next page when the end of the list comes near. */
  private watchSentinel(scroller: HTMLElement, sentinel: HTMLElement): void {
    if (typeof IntersectionObserver === 'undefined') return;
    this.observer = new IntersectionObserver(
      (entries) => {
        if (
          entries.at(-1)?.isIntersecting &&
          !this.category() &&
          this.hasMore() &&
          !this.loadError() &&
          !this.isLoadingMore() &&
          !this.replacing &&
          !this.refreshing() &&
          !this.isLoading()
        ) {
          this.loadPosts();
        }
      },
      // Root is the inner scroller, not the window — that is what actually scrolls.
      { root: scroller, rootMargin: '600px' },
    );
    this.observer.observe(sentinel);
  }

  private watchStoriesBar(scroller: HTMLElement, signal: AbortSignal): void {
    const bar = this.storiesBar()?.nativeElement;
    if (!bar || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => this.storiesInView.set(entries.at(-1)!.isIntersecting),
      { root: scroller },
    );
    observer.observe(bar);
    signal.addEventListener('abort', () => observer.disconnect());
  }

  /** Keeps `liveKeys` in step with which of these slides are near the viewport. */
  private watchSlideVisibility(
    scroller: HTMLElement,
    slides: readonly ElementRef<HTMLElement>[],
  ): IntersectionObserver | undefined {
    if (typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        const live = new Set(this.liveKeys());
        for (const entry of entries) {
          const key = (entry.target as HTMLElement).dataset['key'];
          if (!key) continue;
          if (entry.isIntersecting) live.add(key);
          else live.delete(key);
        }
        // Signal write schedules change detection on its own — no NgZone needed.
        const before = this.liveKeys();
        if (live.size !== before.size || [...live].some((key) => !before.has(key))) {
          this.liveKeys.set(live);
        }
      },
      // One screen of lead-in/lead-out, so the next post is ready before it snaps in.
      { root: scroller, rootMargin: '100% 0px' },
    );
    for (const slide of slides) observer.observe(slide.nativeElement);
    return observer;
  }

  /**
   * Keeps `activeKey` in sync with whichever slide's mid-point is nearest the
   * scroller's viewport centre. A scroll listener with rAF gating is used
   * rather than IntersectionObserver: with scroll-snap the centred slide can
   * change without any element crossing a threshold (e.g. when a live post is
   * prepended and shifts the list), and reading `offsetTop`/`clientHeight`
   * directly stays correct in those cases.
   */
  private watchCenteredSlide(scroller: HTMLElement, signal: AbortSignal): void {
    const onScroll = () => {
      this.syncPullListener?.();
      this.queueActiveSlideUpdate();
    };
    scroller.addEventListener('scroll', onScroll, { passive: true, signal });
    // Seed the initial state so the top row is right on first paint.
    this.queueActiveSlideUpdate();
  }

  private queueActiveSlideUpdate(): void {
    if (this.activeRafPending) return;
    if (typeof requestAnimationFrame === 'undefined') return;
    this.activeRafPending = true;
    requestAnimationFrame(() => {
      this.activeRafPending = false;
      this.updateActiveSlide();
    });
  }

  private updateActiveSlide(): void {
    const scrollerEl = this.scroller()?.nativeElement;
    const els = this.slideEls();
    if (!scrollerEl || !els.length) return;

    const scrollerRect = scrollerEl.getBoundingClientRect();
    const centre = scrollerRect.top + scrollerRect.height / 2;
    let bestKey: string | null = null;
    let bestDist = Infinity;

    for (const el of els) {
      const node = el.nativeElement;
      const key = node.dataset['key'];
      if (!key) continue;
      const rect = node.getBoundingClientRect();
      const mid = rect.top + rect.height / 2;
      const dist = Math.abs(mid - centre);
      if (dist < bestDist) {
        bestDist = dist;
        bestKey = key;
      } else {
        // Slides are in order, so everything further down is further away.
        break;
      }
    }

    if (bestKey && bestKey !== this.activeKey()) {
      this.activeKey.set(bestKey);
    }
  }

  protected openStories(id: StoryCategoryId): void {
    this.storyOpenedHere = true;
    void this.setQuery({ story: id });
  }

  protected closeStories(): void {
    // Going back keeps the history clean; a shared link has nothing of ours to go back to.
    if (this.storyOpenedHere) this.location.back();
    else void this.setQuery({ story: null }, true);
    this.storyOpenedHere = false;
  }

  /** "All ..." in the viewer: browse the whole category in the feed. */
  protected browseCategory(id: StoryCategoryId): void {
    this.storyOpenedHere = false;
    const scope = this.workspace.feedScope();
    if (id === 'hot-now' && scope) {
      this.workspace.availableMode.set(false);
      this.workspace.availableCategory.set(null);
      this.workspace.feedScope.set({ ...scope, category: 'hot-now' });
    }
    void this.setQuery({ story: null, category: id === 'hot-now' ? null : id }, true);
  }

  protected toggleFilter(id: string): void {
    void this.setQuery({ story: null, category: this.category()?.id === id ? null : id });
  }

  protected closeCategory(): void {
    void this.setQuery({ story: null, category: null });
  }

  private setQuery(queryParams: Record<string, string | null>, replaceUrl = false) {
    return this.router.navigate([], {
      relativeTo: this.route,
      queryParams,
      queryParamsHandling: 'merge',
      replaceUrl,
    });
  }

  protected retryView(): void {
    if (this.category()) this.categoryReload.update((n) => n + 1);
    else this.retry();
  }

  protected retry(): void {
    this.headRequest?.unsubscribe();
    this.offset = 0;
    this.wide = false;
    this.localLoaded = 0;
    this.hasMore.set(true);
    this.loadPosts(true);
  }

  /** Continues the scan for current posts from where it stopped. */
  protected keepLooking(): void {
    this.isLoading.set(true);
    this.loadPosts(false, 1);
  }

  protected changeArea(): void {
    this.workspace.areaPickerRequested.set(true);
  }

  protected showAllCategories(): void {
    this.workspace.availableCategory.set(null);
  }

  /** Would this post show in the current view? */
  private isWanted(post: Tag): boolean {
    return isPostLive(post) && this.matchesScope(post, this.workspace.feedScope());
  }

  /**
   * Drops posts that ended while the feed is open, but only below the one being read: removing
   * it, or anything above it, would move the page under the reader.
   */
  private dropExpiredAhead(): void {
    const slides = this.slides();
    const current = slides.findIndex((slide) => slide.key === this.activeKey());
    const ended = new Set(
      slides
        .slice(Math.max(0, current) + 1)
        .filter((s) => !isPostLive(s.post))
        .map((s) => s.key),
    );
    if (!ended.size) return;
    this.posts.update((posts) => posts.filter((post) => !ended.has(this.social.postKey(post))));
  }

  protected clearHotNowFilter(): void {
    const current = this.workspace.feedScope();
    if (!current) return;
    const area = this.workspace.feedAreas().find((a) => a.id === current.areaId);
    const fallbackCat = area
      ? area.categoryCounts['around'] > 0
        ? 'around'
        : area.categories[0] || 'around'
      : 'around';
    this.workspace.feedScope.set({
      ...current,
      category: fallbackCat,
    });
  }

  private currentScopeFilter(wide: boolean): FeedPageScope | undefined {
    const scope = this.workspace.feedScope();
    return scope ? { ...this.storyArea(scope), wide } : undefined;
  }

  private storyArea(scope: FeedScope): StoryArea {
    // `location` falls back to the country name when a post has no `state` (see areasFor/toScope).
    const hasDistinctState =
      scope.location.trim().toLowerCase() !== scope.country.trim().toLowerCase();
    return { state: hasDistinctState ? scope.location : undefined, country: scope.country };
  }

  /** Restores the feed left behind by an earlier visit, then quietly picks up what is new. */
  private restoreFeed(): void {
    const saved = this.feedCache.take();
    if (!saved) return;
    this.posts.set(saved.posts);
    this.offset = saved.offset;
    this.wide = saved.wide;
    this.localLoaded = saved.localLoaded;
    this.hasMore.set(saved.hasMore);
    this.loadedAreaId = saved.loadedAreaId;
    this.lastScopeKey = saved.scopeKey;
    this.activeKey.set(saved.activeKey);
    this.isLoading.set(false);
    this.refreshHead(true);
  }

  private restoreScroll(): void {
    const key = this.activeKey();
    const scrollerEl = this.scroller()?.nativeElement;
    if (!key || !scrollerEl) return;
    const slide = this.slideEls().find((el) => el.nativeElement.dataset['key'] === key);
    if (slide) scrollerEl.scrollTop = slide.nativeElement.offsetTop;
  }

  private saveFeed(): void {
    if (this.isLoading() || this.replacing || this.loadError() || !this.posts().length) return;
    this.feedCache.save({
      posts: this.posts(),
      offset: this.offset,
      wide: this.wide,
      localLoaded: this.localLoaded,
      hasMore: this.hasMore(),
      loadedAreaId: this.loadedAreaId,
      activeKey: this.returnKey ?? this.activeKey(),
      scopeKey: this.lastScopeKey,
    });
  }

  /** Moves the pull indicator; `settle` animates it there instead of following the finger. */
  private setPull(distance: number, settle: boolean): void {
    const el = this.pullIndicator?.nativeElement;
    if (!el) return;
    el.classList.toggle('settling', settle);
    el.classList.toggle('ready', distance >= this.PULL_THRESHOLD);
    el.style.transform = `translateY(${distance - this.PULL_THRESHOLD}px)`;
    el.style.opacity = String(Math.min(1, distance / 44));
    // The ring winds up with the finger.
    el.style.setProperty('--pull-turn', `${Math.round(distance * 4)}deg`);
  }

  /** Wires up touch tracking on the scroller for pull-to-refresh. */
  private watchPullToRefresh(el: HTMLElement, signal: AbortSignal): void {
    if (typeof TouchEvent === 'undefined') return;

    let startX = 0;
    let startY: number | null = null;
    let distance = 0;

    const onMove = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (startY === null || !touch) return;
      if (el.scrollTop > 0) {
        startY = null;
        if (distance) this.setPull((distance = 0), true);
        return;
      }

      const dx = Math.abs(touch.clientX - startX);
      const dy = touch.clientY - startY;
      // A sideways swipe belongs to the photo strip, not to the refresh.
      if (!distance && dx > Math.abs(dy)) {
        if (dx > 6) startY = null;
        return;
      }
      if (dy <= 0) {
        // Jitter or a brief reversal: keep tracking from the same start point.
        if (distance) this.setPull((distance = 0), false);
        return;
      }
      if (!event.cancelable) return;

      event.preventDefault();
      if (!distance) {
        clearTimeout(this.pullTimer);
        this.pullState.set('idle');
      }
      // Resistance grows with distance instead of hitting a hard stop.
      distance = this.PULL_MAX * (1 - Math.exp(-dy / 130));
      this.setPull(distance, false);
    };

    const onEnd = () => {
      startY = null;
      if (!distance) return;
      const refresh = distance >= this.PULL_THRESHOLD;
      distance = 0;
      this.setPull(refresh ? this.PULL_THRESHOLD : 0, true);
      if (refresh) this.pullToRefresh();
    };

    el.addEventListener(
      'touchstart',
      (event) => {
        const touch = event.touches[0];
        const canPull = !this.refreshing() && el.scrollTop <= 0 && event.touches.length === 1;
        startY = canPull && touch ? touch.clientY : null;
        startX = touch?.clientX ?? 0;
      },
      { passive: true, signal },
    );
    el.addEventListener('touchend', onEnd, { passive: true, signal });
    el.addEventListener('touchcancel', onEnd, { passive: true, signal });

    // onMove must be able to preventDefault, which makes the browser wait for script before
    // every scroll frame. Attach it only at the very top so scrolling elsewhere stays smooth.
    let attached = false;
    this.syncPullListener = () => {
      const atTop = el.scrollTop <= 0;
      if (atTop === attached) return;
      attached = atTop;
      if (atTop) el.addEventListener('touchmove', onMove, { passive: false, signal });
      else el.removeEventListener('touchmove', onMove);
    };
    this.syncPullListener();
  }

  private pullToRefresh(): void {
    const scope = this.workspace.feedScope();
    if (this.refreshing()) return;
    if (!scope) return this.setPull(0, true);
    if (Date.now() - this.refreshedAt < REFRESH_GAP_MS) return this.showPullResult(true);

    this.pullState.set('loading');
    clearTimeout(this.pullTimer);
    this.pullTimer = setTimeout(() => this.endPull(false), PULL_TIMEOUT_MS);
    this.stories.load(this.storyArea(scope), true);

    if (this.category()) {
      this.categoryPulled = true;
      this.categoryReload.update((n) => n + 1);
    } else if (this.isLoading() || this.replacing || this.loadError() || !this.posts().length) {
      this.retry();
    } else {
      // A next page still on its way would change what is being refreshed; it loads again after.
      this.feedRequest?.unsubscribe();
      this.isLoadingMore.set(false);
      this.refreshHead(false);
    }
  }

  /** Ends the refresh started by a pull, if one is running, and says how it went. */
  private endPull(ok: boolean): void {
    if (!this.refreshing()) return;
    if (ok) this.refreshedAt = Date.now();
    else this.toast.show('Could not refresh the feed.', 'danger');
    this.showPullResult(ok);
  }

  private showPullResult(ok: boolean): void {
    this.pullState.set(ok ? 'done' : 'failed');
    clearTimeout(this.pullTimer);
    this.pullTimer = setTimeout(() => this.setPull(0, true), PULL_RESULT_MS);
  }

  /** Picks up new posts when the reader comes back after a while. */
  @HostListener('document:visibilitychange')
  protected refreshAfterAway(): void {
    if (document.hidden) {
      this.hiddenAt = Date.now();
      return;
    }
    const away = this.hiddenAt ? Date.now() - this.hiddenAt : 0;
    this.hiddenAt = 0;
    const busy = this.isLoading() || this.isLoadingMore() || this.replacing || this.refreshing();
    if (away < AWAY_REFRESH_MS || busy || this.loadError() || !this.posts().length) return;
    this.refreshHead(true);
  }

  /**
   * Re-reads the top of the feed and swaps it in place: nothing is blanked, unchanged slides
   * keep their DOM, and older pages already loaded stay. `silent` skips the failure toast.
   */
  private refreshHead(silent: boolean): void {
    const areaId = this.loadedAreaId;
    const wide = this.wide;
    const localLoaded = Math.max(wide ? this.localLoaded : this.offset, this.nextPageSize());
    const parts = [
      { wide: false, loaded: localLoaded },
      ...(wide && this.offset ? [{ wide: true, loaded: this.offset }] : []),
    ].map((part) => ({ ...part, size: Math.min(part.loaded, MAX_REFRESH_SIZE) }));

    this.headRequest?.unsubscribe();
    this.headRequest = forkJoin(
      parts.map((part) =>
        this.tagRepo
          .getPaginated(part.size, 0, undefined, this.currentScopeFilter(part.wide))
          .pipe(take(1)),
      ),
    )
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (pages) => {
          // The area changed or the feed moved on meanwhile; its own load is already under way.
          if (areaId !== this.loadedAreaId || wide !== this.wide) {
            if (!silent) this.endPull(true);
            return;
          }
          const scroller = this.scroller()?.nativeElement;
          // Someone who already scrolled on to read is left where they are.
          const atTop = !!scroller && scroller.scrollTop < 10;

          this.posts.update((current) =>
            parts.flatMap((part, i) => {
              const page = pages[i]!;
              if (page.length < part.size) return page;
              // Older posts than this page reaches are still good: keep them below it.
              const seen = new Set(page.map((post) => this.social.postKey(post)));
              return [
                ...page,
                ...current.filter(
                  (post) => isWideScope(post) === part.wide && !seen.has(this.social.postKey(post)),
                ),
              ];
            }),
          );
          const last = parts.at(-1)!;
          if (last.wide === wide) {
            const full = pages.at(-1)!.length === last.size;
            // The area's own posts running out still leaves the wide ones to load.
            if (!full) this.hasMore.set(!wide);
            else if (last.loaded === last.size) this.hasMore.set(true);
          }
          this.loadError.set(false);
          if (!silent && atTop && !this.category()) {
            // Scroll snapping would otherwise hold on to the old first post and hide new ones.
            this.cdr.detectChanges();
            scroller.scrollTo({ top: 0, behavior: 'auto' });
          }

          if (
            this.hasMore() &&
            !this.isLoadingMore() &&
            !this.posts().some((p) => this.isWanted(p))
          ) {
            // Nothing to show yet: the pull ends when this load does.
            this.loadPosts(false, 1);
          } else {
            if (!silent) this.endPull(true);
            this.recheckSentinel();
          }
        },
        error: (err) => {
          this.logger.error('Feed refresh failed', err);
          if (!silent) this.endPull(false);
          this.recheckSentinel();
        },
      });
  }

  /** 3–6 posts per page depending on connection quality / data-saver; more when skipping expired ones. */
  private nextPageSize(skippingExpired = false): number {
    if (skippingExpired) return EXPIRED_SKIP_PAGE_SIZE;
    const conn =
      typeof navigator !== 'undefined'
        ? (
            navigator as Navigator & {
              connection?: { effectiveType?: string; saveData?: boolean };
            }
          ).connection
        : undefined;
    let size = 6;
    if (conn?.saveData || conn?.effectiveType === 'slow-2g' || conn?.effectiveType === '2g') {
      size = 3;
    } else if (conn?.effectiveType === '3g') {
      size = 4;
    }
    return size;
  }

  private loadPosts(reset = false, expiredPages = 0): void {
    const size = this.nextPageSize(expiredPages > 0);
    if (expiredPages > 0) {
      // Continuing past expired posts: keep whichever loading state is already showing.
    } else if (reset) {
      // Posts already on screen stay there until the new page replaces them.
      this.replacing = this.slides().length > 0;
      this.isLoading.set(!this.replacing);
      this.isLoadingMore.set(false);
    } else {
      this.isLoadingMore.set(true);
    }
    this.loadError.set(false);

    this.feedRequest?.unsubscribe();
    this.feedRequest = this.tagRepo
      .getPaginated(size, this.offset, undefined, this.currentScopeFilter(this.wide))
      .subscribe({
        next: (newPosts) => {
          if (reset && !expiredPages) {
            this.posts.set(newPosts);
          } else {
            this.posts.update((current) => {
              const seen = new Set(current.map((item) => this.social.postKey(item)));
              return [
                ...current,
                ...newPosts.filter((item) => !seen.has(this.social.postKey(item))),
              ];
            });
          }
          this.offset += newPosts.length;
          const full = newPosts.length === size;
          const wanted = newPosts.some((p) => this.isWanted(p));
          const capped = expiredPages >= MAX_EXPIRED_PAGES;
          // Move on when the area's own posts run out, or are all expired as far as we look.
          const moveOn = !this.wide && (!full || (!wanted && capped));
          if (moveOn) {
            this.localLoaded = this.offset;
            this.wide = true;
            this.offset = 0;
          }
          this.hasMore.set(full || moveOn);
          // Nothing live on this page would leave the feed empty with no scroll to load more.
          const foundNothing = this.hasMore() && !wanted;
          this.scanCapped.set(foundNothing && !this.posts().some((p) => this.isWanted(p)));
          if (foundNothing && (moveOn || !capped)) {
            // Nothing to show yet: a skeleton, not a brief "no posts" message.
            if (reset) this.isLoading.set(true);
            this.loadPosts(reset, moveOn ? 1 : expiredPages + 1);
            return;
          }
          this.isLoading.set(false);
          this.isLoadingMore.set(false);
          this.replacing = false;
          if (!this.category()) this.endPull(true);
          if (wanted) this.recheckSentinel();
        },
        error: (err) => {
          this.logger.error('Failed to load feed', err);
          this.replacing = false;
          this.loadError.set(true);
          this.isLoading.set(false);
          this.isLoadingMore.set(false);
          if (!this.category()) this.endPull(false);
        },
      });
  }

  /** Observing again re-reports a sentinel still in view, so a short feed keeps filling. */
  private recheckSentinel(): void {
    const sentinel = this.sentinel()?.nativeElement;
    if (!sentinel || !this.hasMore()) return;
    this.observer?.unobserve(sentinel);
    this.observer?.observe(sentinel);
  }

  /** Best available place/address text for the fixed top row. */
  private locationLabel(post: Tag): string {
    const wide = wideScopeLabel(post);
    if (wide) return wide;
    if (post.geoScope === 'state' && post.state) {
      return `All of ${stateName(post.state, post.country)}`;
    }
    if (post.hoodId?.trim()) return post.hoodId.trim();
    if (post.state?.trim() && post.country?.trim()) {
      return `${post.state.trim()}, ${post.country.trim()}`;
    }
    if (post.state?.trim()) return post.state.trim();
    if (post.country?.trim()) return post.country.trim();
    if (Number.isFinite(post.lat) && Number.isFinite(post.lng)) return 'Pinned location';
    return 'Location unavailable';
  }

  /**
   * Compact neighbourhood-level text for the author line, e.g. turns
   * "Kasturba Road, Sampangirama Nagar, Bengaluru, Karnataka" into
   * "Sampangirama Nagar" — `hoodId` is sometimes a full comma-joined address
   * (map-pick flow) and sometimes already a clean area name (current-location
   * flow), so this normalizes both to a single short phrase.
   */
  private shortLocationLabel(post: Tag): string {
    const raw = this.locationLabel(post);
    const parts = raw
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    if (parts.length <= 1) return parts[0] ?? raw;
    // The first segment is usually a street/road; the second is the neighbourhood.
    return parts[1]!;
  }

  /**
   * National posts show in every area of their country, international ones everywhere. A
   * country-wide area holds every post of that country.
   */
  private isInArea(post: Tag, scope: FeedScope): boolean {
    if (post.geoScope === 'international') return true;
    const country = areaIdOf('', scope.country);
    if (post.geoScope === 'national' || scope.areaId === country) {
      return areaIdOf('', this.countryFor(post)) === country;
    }
    return this.areaIdFor(post) === scope.areaId;
  }

  /** News read in the stories bar is not repeated here, unless the bar could not load it. */
  private isInStories(post: Tag): boolean {
    return isStoryOnly(post) && !this.stories.failed();
  }

  private matchesScope(post: Tag, scope: FeedScope | null): boolean {
    if (!scope) return false;
    if (!this.isInArea(post, scope)) return false;
    if (scope.category === 'hot-now') return this.mainCategoryFor(post) === 'hot-now';
    if (this.isInStories(post)) return false;

    const available = isAvailablePost(post);
    if (!this.workspace.availableMode()) return !available;
    return available && matchesAvailableCategory(post, this.workspace.availableCategory());
  }

  private areasFor(posts: readonly Tag[]): readonly FeedArea[] {
    const grouped = new Map<
      string,
      {
        state: string;
        country: string;
        hoods: Set<string>;
        categories: Set<string>;
        categoryCounts: Record<(typeof FEED_MAIN_CATEGORIES)[number], number>;
        postCount: number;
      }
    >();

    // Wide posts are in every area, so they only make one (the country) when nothing else is loaded.
    const local = posts.filter((post) => !isWideScope(post));
    for (const post of local.length ? local : posts) {
      const country = this.countryFor(post);
      if (!country) continue;
      const category = this.mainCategoryFor(post);
      if (!category) continue;

      const id = this.areaIdFor(post);
      const state = this.stateFor(post);
      const hood = post.hoodId?.trim() || this.locationLabel(post);
      const existing =
        grouped.get(id) ??
        ({
          state,
          country,
          hoods: new Set<string>(),
          categories: new Set<string>(),
          categoryCounts: this.emptyMainCategoryCounts(),
          postCount: 0,
        } satisfies {
          state: string;
          country: string;
          hoods: Set<string>;
          categories: Set<string>;
          categoryCounts: Record<(typeof FEED_MAIN_CATEGORIES)[number], number>;
          postCount: number;
        });

      if (hood) existing.hoods.add(hood);
      existing.categories.add(category);
      existing.categoryCounts[category] += 1;
      existing.postCount += 1;
      grouped.set(id, existing);
    }

    return [...grouped.entries()]
      .map(([id, area]) => ({
        id,
        // Prefer state name (Kerala) as the primary label; fall back to country
        // for legacy posts written before the state column was populated.
        label: area.state || area.country,
        country: area.country,
        hood: `${area.hoods.size || 1} location${area.hoods.size === 1 ? '' : 's'}`,
        categories: FEED_MAIN_CATEGORIES.filter((category) => area.categories.has(category)),
        categoryCounts: area.categoryCounts,
        postCount: area.postCount,
      }))
      .filter((area) => area.categories.length > 0)
      .sort((a, b) => b.postCount - a.postCount || a.label.localeCompare(b.label));
  }

  private areaIdFor(post: Tag | undefined): string {
    return areaIdOf(this.stateFor(post), this.countryFor(post));
  }

  private emptyMainCategoryCounts(): Record<(typeof FEED_MAIN_CATEGORIES)[number], number> {
    return {
      'hot-now': 0,
      dating: 0,
      game: 0,
      job: 0,
      around: 0,
    };
  }

  /** Admin-1 region persisted on the tag row at post time. No inference here. */
  private stateFor(post: Tag | undefined): string {
    return post?.state?.trim() ?? '';
  }

  private countryFor(post: Tag | undefined): string {
    const explicit = post?.country?.trim();
    if (explicit && explicit.toLowerCase() !== 'world') return explicit;
    // Fallback for legacy posts written before the country column was populated.
    // Four numeric comparisons per post — negligible; runs inside the existing
    // slides() computed, no new reactive graph work.
    if (
      !post ||
      post.lat === null ||
      post.lng === null ||
      !Number.isFinite(post.lat) ||
      !Number.isFinite(post.lng)
    )
      return '';
    if (post.lat >= 6 && post.lat <= 38 && post.lng >= 68 && post.lng <= 98) return 'India';
    if (post.lat >= 24 && post.lat <= 50 && post.lng >= -125 && post.lng <= -66) {
      return 'United States';
    }
    return '';
  }

  /** Step 4.B: centralized in feed-scope.util.ts — considers postSubtype too
   *  (e.g. a business "We're Hiring" post surfaces in the Job scope) without
   *  changing the stored parent tag. */
  private mainCategoryFor(post: Tag): (typeof FEED_MAIN_CATEGORIES)[number] | null {
    return resolveFeedScope(post);
  }
}

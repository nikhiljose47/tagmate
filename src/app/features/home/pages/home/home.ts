import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  HostListener,
  NgZone,
  OnDestroy,
  OnInit,
  QueryList,
  ViewChild,
  ViewChildren,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { Store } from '@ngrx/store';
import type { Map as MapLibreMap, Marker as MapLibreMarker } from 'maplibre-gl';
import { Subject, Subscription, interval, takeUntil } from 'rxjs';
import { selectHood } from '../../../../store/user-preferences/user-preference.selectors';
import { Tag, isWideScope, wideScopeLabel } from '../../../../core/models/tag.model';
import { TAG_REPOSITORY } from '../../../../core/repositories/repository.tokens';
import { LoggerService } from '../../../../core/services/logger.service';
import { SocialInteractionsService } from '../../../../core/services/social-interactions.service';
import { SocialPlatformService } from '../../../../core/services/social-platform.service';
import { UserSessionService } from '../../../../core/services/user-session.service';
import { ToastService } from '../../../../core/services/toast.service';
import { AvatarComponent } from '../../../../shared/components/avatar/avatar.component';
import { EmptyStateComponent } from '../../../../shared/components/empty-state/empty-state.component';
import { TagEmojiPipe } from '../../../../shared/pipes/tag-emoji.pipe';
import { TagGradientPipe } from '../../../../shared/pipes/tag-gradient.pipe';
import { ContrastTextPipe } from '../../../../shared/pipes/contrast-text.pipe';
import { HomeFeedCacheService } from '../../services/home-feed-cache.service';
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
import { MAP_PERF_OPTIONS } from '../../../../core/map/map-defaults';
import { MapStyleService } from '../../../../core/map/map-style.service';
import { MapInstancePoolService } from '../../../../core/map/map-instance-pool.service';
import {
  isAvailablePost,
  matchesAvailableCategory,
} from '../../../../shared/constants/available-post-categories';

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
const EXPIRY_CHECK_MS = 60_000;
const EXPIRED_SKIP_PAGE_SIZE = 40;
/** Most posts a refresh re-reads from the top; anything older that is already loaded is kept. */
const MAX_REFRESH_SIZE = 40;

/** Number of posts a guest can view before the login gate appears. */
const GUEST_GATE_THRESHOLD = 5;

@Component({
  selector: 'app-home',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    AvatarComponent,
    EmptyStateComponent,
    TagEmojiPipe,
    TagGradientPipe,
    ContrastTextPipe,
    BusinessPostContentComponent,
    PosterBodyComponent,
  ],
  templateUrl: './home.html',
  styleUrl: './home.scss',
})
export class HomePage implements OnInit, AfterViewInit, OnDestroy {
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
  protected readonly workspace = inject(WorkspaceStateService);
  private readonly store = inject(Store);
  private readonly hood = this.store.selectSignal(selectHood);
  private readonly sessionService = inject(UserSessionService);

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
    const el = this.scroller?.nativeElement;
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
  protected readonly refreshing = signal(false);
  private readonly PULL_THRESHOLD = 64;
  private readonly PULL_MAX = 110;
  @ViewChild('pullIndicator') private pullIndicator?: ElementRef<HTMLElement>;
  private readonly pullListeners = new AbortController();
  private syncPullListener?: () => void;

  private offset = 0;
  /** Size of the last page requested — offsets advance by this, since size varies with bandwidth. */
  private lastPageSize = 6;
  private readonly destroy$ = new Subject<void>();
  /** The page request in flight; a newer reset replaces it so stale results never land. */
  private feedRequest?: Subscription;
  /** True while a reset load runs behind posts that are still on screen. */
  private replacing = false;
  /** Scope the feed is currently scrolled for — see `scrollScopeToTop`. */
  private lastScopeKey = '';

  /** Area (state+country) the currently-loaded page of posts is scoped to — `null` before the very first, unscoped discovery load. */
  private loadedAreaId: string | null = null;

  @ViewChild('scroller') private scroller?: ElementRef<HTMLElement>;
  @ViewChild('scrollSentinel') private sentinel?: ElementRef<HTMLElement>;
  @ViewChild('drawerMap') private drawerMapElement?: ElementRef<HTMLDivElement>;
  private observer?: IntersectionObserver;
  private drawerMap?: MapLibreMap;
  private drawerMarker?: MapLibreMarker;
  private drawerResizeObserver?: ResizeObserver;

  @ViewChildren('slideEl') private slideEls?: QueryList<ElementRef<HTMLElement>>;
  private slideObserver?: IntersectionObserver;

  /** rAF gate so the scroll handler runs at most once per frame. */
  private activeRafPending = false;
  private scrollListener?: () => void;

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
      if (this.social.isHidden(post)) return false;
      if (this.platform.isBlocked(post.userId)) return false;
      return true;
    }),
  );

  private readonly syncFeedScope = effect(() => {
    const candidates = this.feedCandidates();
    const areas = this.areasFor(candidates);
    this.workspace.feedAreas.set(areas);

    // Never overwrite a user-picked freeform location (may have 0 posts).
    if (this.workspace.feedScope()?.freeform) return;

    if (!areas.length) {
      if (this.workspace.feedScope()) this.workspace.feedScope.set(null);
      return;
    }

    const current = this.workspace.feedScope();
    if (current) {
      const currentArea = areas.find((area) => area.id === current.areaId);
      if (currentArea) {
        // Keep the user's chosen tag even if it has zero posts right now —
        // the feed's own "No posts in this scope" empty state handles that,
        // rather than silently reassigning them to a different tag.
        const next = this.toScope(currentArea, current.category);
        if (
          next.category !== current.category ||
          next.location !== current.location ||
          next.country !== current.country ||
          next.hood !== current.hood
        ) {
          this.workspace.feedScope.set(next);
        }
        return;
      }
      // A page of only national news says nothing about the chosen state: stay there.
      const countryArea = areaIdOf('', current.country);
      if (
        current.areaId !== countryArea &&
        candidates.some((post) => isWideScope(post) && this.isInArea(post, current))
      ) {
        return;
      }
    }

    // Default to the user's own home hood, not whichever state happens to have
    // the most posts — a Karnataka user shouldn't land on a Delhi feed.
    const home = this.hood();
    const homeState = home?.state?.trim();
    if (homeState) {
      const country = home?.country?.trim() || homeState;
      const areaId = areaIdOf(homeState, country);
      const homeArea = areas.find((area) => area.id === areaId);
      if (homeArea) {
        this.workspace.feedScope.set(this.toScope(homeArea, this.topCategoryFor(homeArea)));
        return;
      }

      // None of the newest posts are from the user's state: scope there anyway
      // (freeform). scopedReload then asks for that state's own posts, and only if
      // there are none does the empty state offer to write the first one.
      this.workspace.feedScope.set({
        areaId,
        location: homeState,
        country,
        hood: home?.place?.trim() || home?.district?.trim() || homeState,
        category: 'around',
        freeform: true,
      });
      return;
    }

    // No home hood on file (e.g. guest session) — fall back to the busiest
    // area, sorted deterministically by post count (see areasFor).
    const topArea = areas[0];
    if (!topArea) return;
    this.workspace.feedScope.set(this.toScope(topArea, this.topCategoryFor(topArea)));
  });

  /** Refetches scoped to state+country once an area is settled on, instead of paging the global feed. */
  private readonly scopedReload = effect(() => {
    const scope = this.workspace.feedScope();
    // Ignore null rather than clearing loadedAreaId on it: an empty result briefly nulls
    // the scope too, and treating that as "no area" would refetch forever.
    if (!scope) return;

    const areaId = scope.areaId;
    if (areaId === this.loadedAreaId) return;
    this.loadedAreaId = areaId;

    untracked(() => {
      this.offset = 0;
      this.hasMore.set(true);
      this.loadPosts(true);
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
      this.scroller?.nativeElement.scrollTo({ top: 0, behavior: 'auto' });
      this.activeKey.set('');
      this.queueActiveSlideUpdate();
    });
  });

  protected readonly slides = computed<FeedSlide[]>(() => {
    const myUid = this.platform.myUid();
    const scope = this.workspace.feedScope();

    return this.feedCandidates()
      .filter((post) => isPostLive(post) && this.matchesScope(post, scope))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .map((post) => ({
        key: this.social.postKey(post),
        post,
        username: post.username || 'Anonymous',
        location: this.locationLabel(post),
        shortLocation: this.shortLocationLabel(post),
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
      (post) => isPostLive(post) && this.isInArea(post, scope) && isAvailablePost(post) !== adsOn,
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

  constructor() {
    void this.fillEmptyView;
    void this.syncFeedScope;
    void this.scopedReload;
    void this.scrollScopeToTop;
    void this.scrollLock;
  }

  ngOnInit(): void {
    this.social.activateRealtime();
    if (!this.restoreFeed()) this.loadPosts(true);

    if (typeof window !== 'undefined') {
      interval(EXPIRY_CHECK_MS)
        .pipe(takeUntil(this.destroy$))
        .subscribe(() => this.dropExpiredAhead());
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

  ngAfterViewInit(): void {
    this.restoreScroll();
    this.watchCenteredSlide();
    this.watchPullToRefresh();

    if (typeof IntersectionObserver === 'undefined') return;

    this.watchSlideVisibility();

    if (!this.sentinel) return;

    this.observer = new IntersectionObserver(
      (entries) => {
        if (
          entries[0]?.isIntersecting &&
          this.hasMore() &&
          !this.isLoadingMore() &&
          !this.replacing &&
          !this.isLoading()
        ) {
          this.offset += this.lastPageSize;
          this.loadPosts();
        }
      },
      // Root is the inner scroller, not the window — that is what actually scrolls.
      { root: this.scroller?.nativeElement ?? null, rootMargin: '600px' },
    );

    this.observer.observe(this.sentinel.nativeElement);
  }

  ngOnDestroy(): void {
    this.saveFeed();
    this.feedRequest?.unsubscribe();
    this.pullListeners.abort();
    this.observer?.disconnect();
    this.slideObserver?.disconnect();
    if (this.scrollListener && this.scroller) {
      this.scroller.nativeElement.removeEventListener('scroll', this.scrollListener);
    }
    if (this.scroller) {
      this.scroller.nativeElement.style.overflowY = '';
    }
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

  /** "just now" / "4 minutes ago" / "4 hours ago" / "2 days ago" */
  protected postedAgoLabel(createdAt: string | null | undefined): string {
    if (!createdAt) return '';
    const mins = Math.floor((Date.now() - new Date(createdAt).getTime()) / 60_000);
    if (Number.isNaN(mins) || mins < 1) return 'just now';
    const unit = (n: number, u: string) => `${n} ${u}${n === 1 ? '' : 's'} ago`;
    if (mins < 60) return unit(mins, 'minute');
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return unit(hrs, 'hour');
    return unit(Math.floor(hrs / 24), 'day');
  }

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

  protected async sharePost(post: Tag): Promise<void> {
    const text = post.highlight || 'Check out this Todbook post.';
    const url =
      typeof window !== 'undefined'
        ? `${window.location.origin}/posts/${encodeURIComponent(this.social.postKey(post))}`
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

  /**
   * Observes every rendered slide and keeps `liveKeys` in sync, re-attaching
   * whenever the rendered list changes (new page, realtime insert, deletion).
   */
  private watchSlideVisibility(): void {
    const live = new Set<string>();

    this.slideObserver = new IntersectionObserver(
      (entries) => {
        let changed = false;

        for (const entry of entries) {
          const key = (entry.target as HTMLElement).dataset['key'];
          if (!key) continue;

          if (entry.isIntersecting) {
            if (!live.has(key)) {
              live.add(key);
              changed = true;
            }
          } else if (live.delete(key)) {
            changed = true;
          }
        }

        // Signal write schedules change detection on its own — no NgZone needed.
        if (changed) this.liveKeys.set(new Set(live));
      },
      // One screen of lead-in/lead-out, so the next post is ready before it snaps in.
      { root: this.scroller?.nativeElement ?? null, rootMargin: '100% 0px' },
    );

    const reobserve = () => {
      this.slideObserver?.disconnect();
      for (const el of this.slideEls ?? []) {
        this.slideObserver?.observe(el.nativeElement);
      }
    };

    reobserve();
    this.slideEls?.changes.pipe(takeUntil(this.destroy$)).subscribe(() => {
      reobserve();
      // A newly-inserted live post can push the centered slide down or
      // become the new centered slide — recompute so the top row keeps up.
      this.queueActiveSlideUpdate();
    });
  }

  /**
   * Keeps `activeKey` in sync with whichever slide's mid-point is nearest the
   * scroller's viewport centre. A scroll listener with rAF gating is used
   * rather than IntersectionObserver: with scroll-snap the centred slide can
   * change without any element crossing a threshold (e.g. when a live post is
   * prepended and shifts the list), and reading `offsetTop`/`clientHeight`
   * directly stays correct in those cases.
   */
  private watchCenteredSlide(): void {
    const scrollerEl = this.scroller?.nativeElement;
    if (!scrollerEl) return;

    this.scrollListener = () => {
      this.syncPullListener?.();
      this.queueActiveSlideUpdate();
    };

    scrollerEl.addEventListener('scroll', this.scrollListener, { passive: true });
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
    const scrollerEl = this.scroller?.nativeElement;
    const els = this.slideEls;
    if (!scrollerEl || !els || !els.length) return;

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

  protected retry(): void {
    this.offset = 0;
    this.hasMore.set(true);
    this.loadPosts(true);
  }

  /** Continues the scan for current posts from where it stopped. */
  protected keepLooking(): void {
    this.isLoading.set(true);
    this.offset += this.lastPageSize;
    this.loadPosts(false, 1);
  }

  protected changeArea(): void {
    this.workspace.areaPickerRequested.set(true);
  }

  protected showAllCategories(): void {
    this.workspace.availableCategory.set(null);
  }

  /** Would this post show in the current view? Before an area is settled, any current post counts. */
  private isWanted(post: Tag): boolean {
    const scope = this.workspace.feedScope();
    return isPostLive(post) && (!scope || !!scope.freeform || this.matchesScope(post, scope));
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

  private currentScopeFilter(): { state?: string; country: string } | undefined {
    const scope = this.workspace.feedScope();
    if (!scope) return undefined;
    // `location` falls back to the country name when a post has no `state` (see areasFor/toScope).
    const hasDistinctState =
      scope.location.trim().toLowerCase() !== scope.country.trim().toLowerCase();
    return { state: hasDistinctState ? scope.location : undefined, country: scope.country };
  }

  /** Restores the feed left behind by an earlier visit, then quietly picks up what is new. */
  private restoreFeed(): boolean {
    const saved = this.feedCache.take();
    if (!saved) return false;
    this.posts.set(saved.posts);
    this.offset = saved.offset;
    this.lastPageSize = saved.lastPageSize;
    this.hasMore.set(saved.hasMore);
    this.loadedAreaId = saved.loadedAreaId;
    this.lastScopeKey = saved.scopeKey;
    this.activeKey.set(saved.activeKey);
    this.isLoading.set(false);
    this.refreshHead(true);
    return true;
  }

  private restoreScroll(): void {
    const key = this.activeKey();
    const scrollerEl = this.scroller?.nativeElement;
    if (!key || !scrollerEl) return;
    const slide = this.slideEls?.find((el) => el.nativeElement.dataset['key'] === key);
    if (slide) scrollerEl.scrollTop = slide.nativeElement.offsetTop;
  }

  private saveFeed(): void {
    if (this.isLoading() || this.replacing || this.loadError() || !this.posts().length) return;
    this.feedCache.save({
      posts: this.posts(),
      // A page still loading is dropped with the component, so ask for it again next time.
      offset: this.isLoadingMore() ? this.offset - this.lastPageSize : this.offset,
      lastPageSize: this.lastPageSize,
      hasMore: this.hasMore(),
      loadedAreaId: this.loadedAreaId,
      activeKey: this.activeKey(),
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
    el.style.opacity = String(Math.min(1, distance / 40));
  }

  /** Wires up touch tracking on the scroller for pull-to-refresh. */
  private watchPullToRefresh(): void {
    const el = this.scroller?.nativeElement;
    if (!el || typeof TouchEvent === 'undefined') return;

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

    const { signal } = this.pullListeners;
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
    if (this.refreshing()) return;
    this.refreshing.set(true);
    this.refreshHead(false);
  }

  /**
   * Re-reads the top of the feed and swaps it in place: nothing is blanked, unchanged slides
   * keep their DOM, and older pages already loaded stay. `silent` skips the failure toast.
   */
  private refreshHead(silent: boolean): void {
    const areaId = this.loadedAreaId;
    const loaded = this.offset + this.lastPageSize;
    const size = Math.min(loaded, MAX_REFRESH_SIZE);
    const finish = () => {
      if (silent) return;
      this.refreshing.set(false);
      this.setPull(0, true);
    };

    this.tagRepo
      .getPaginated(size, 0, undefined, this.currentScopeFilter())
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (newPosts) => {
          finish();
          // The area changed meanwhile; its own load is already under way.
          if (areaId !== this.loadedAreaId) return;

          const full = newPosts.length === size;
          const seen = new Set(newPosts.map((post) => this.social.postKey(post)));
          this.posts.update((current) =>
            full && loaded > size
              ? [...newPosts, ...current.filter((post) => !seen.has(this.social.postKey(post)))]
              : newPosts,
          );
          if (!full || loaded === size) this.hasMore.set(full);
          this.loadError.set(false);
          if (!silent) {
            // Scroll snapping would otherwise hold on to the old first post and hide new ones.
            this.cdr.detectChanges();
            this.scroller?.nativeElement.scrollTo({ top: 0, behavior: 'auto' });
          }

          if (this.hasMore() && !this.isLoadingMore() && !this.posts().some((p) => isPostLive(p))) {
            this.offset += this.lastPageSize;
            this.loadPosts(false, 1);
          }
        },
        error: (err) => {
          this.logger.error('Feed refresh failed', err);
          if (!silent) this.toast.show('Could not refresh the feed.', 'danger');
          finish();
        },
      });
  }

  /** 3–6 posts per page depending on connection quality / data-saver; records it for offset math. */
  private nextPageSize(skippingExpired = false): number {
    if (skippingExpired) return (this.lastPageSize = EXPIRED_SKIP_PAGE_SIZE);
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
    this.lastPageSize = size;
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
      .getPaginated(size, this.offset, undefined, this.currentScopeFilter())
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
          this.hasMore.set(newPosts.length === size);
          // Nothing live on this page would leave the feed empty with no scroll to load more.
          const foundNothing = this.hasMore() && !newPosts.some((p) => this.isWanted(p));
          this.scanCapped.set(foundNothing && !this.posts().some((p) => this.isWanted(p)));
          if (foundNothing && expiredPages < MAX_EXPIRED_PAGES) {
            // Nothing to show yet: a skeleton, not a brief "no posts" message.
            if (reset) this.isLoading.set(true);
            this.offset += this.lastPageSize;
            this.loadPosts(reset, expiredPages + 1);
            return;
          }
          this.isLoading.set(false);
          this.isLoadingMore.set(false);
          if (this.replacing) {
            this.replacing = false;
            // Observing again re-reports a sentinel that came into view during the swap.
            if (this.sentinel) {
              this.observer?.unobserve(this.sentinel.nativeElement);
              this.observer?.observe(this.sentinel.nativeElement);
            }
          }
        },
        error: (err) => {
          this.logger.error('Failed to load feed', err);
          this.replacing = false;
          this.loadError.set(true);
          this.isLoading.set(false);
          this.isLoadingMore.set(false);
        },
      });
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

  /** Category with the most posts in this area (not just the first present). */
  private topCategoryFor(area: FeedArea): string {
    let best = 'around';
    let bestCount = -1;
    for (const category of area.categories) {
      const count = area.categoryCounts[category as keyof typeof area.categoryCounts] ?? 0;
      if (count > bestCount) {
        bestCount = count;
        best = category;
      }
    }
    return best;
  }

  /** National posts show in every area of their country, international ones everywhere. */
  private isInArea(post: Tag, scope: FeedScope): boolean {
    if (post.geoScope === 'international') return true;
    if (post.geoScope === 'national') {
      return areaIdOf('', this.countryFor(post)) === areaIdOf('', scope.country);
    }
    return this.areaIdFor(post) === scope.areaId;
  }

  private matchesScope(post: Tag, scope: FeedScope | null): boolean {
    if (!scope) return false;
    if (!this.isInArea(post, scope)) return false;
    if (scope.category === 'hot-now') return this.mainCategoryFor(post) === 'hot-now';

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

  private toScope(area: FeedArea, category: string): FeedScope {
    return {
      areaId: area.id,
      location: area.label,
      country: area.country,
      hood: area.hood,
      category,
    };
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

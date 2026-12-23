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
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { Store } from '@ngrx/store';
import type { Map as MapLibreMap, Marker as MapLibreMarker } from 'maplibre-gl';
import { Subject, takeUntil } from 'rxjs';
import { selectHood } from '../../../../store/user-preferences/user-preference.selectors';
import { Tag } from '../../../../core/models/tag.model';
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
import { isPostLive } from '../../../../shared/utils/post-lifetime.util';
import { BusinessPostContentComponent } from '../../../post/components/business-post-content/business-post-content.component';
import { environment } from '../../../../environments/environment';
import { PosterBodyComponent } from '../../../../shared/poster/poster-body.component';
import { POSTER_ENGINE_ENABLED } from '../../../../shared/poster/poster-presentation';
import {
  FEED_BETA_MAIN_CATEGORIES,
  FeedBetaArea,
  FeedBetaScope,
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

/** One raster tile of the mini map, pre-offset so the post lands at box centre. */
interface MapTile {
  readonly url: string;
  /** CSS `left` / `top`, expressed relative to the box centre. */
  readonly left: string;
  readonly top: string;
}

/**
 * Flattened, render-ready shape for one slide.
 *
 * Everything the template needs is precomputed here (map tiles, labels) so the
 * markup binds plain properties instead of calling methods on every change
 * detection pass.
 */
interface BetaSlide {
  readonly key: string;
  readonly post: Tag;
  readonly username: string;
  readonly location: string;
  /** Compact one-word/short-phrase area name for the author line, e.g. "Sampangirama Nagar". */
  readonly shortLocation: string;
  readonly imageUrls: readonly string[];
  readonly mapTiles: readonly MapTile[];
  readonly isMine: boolean;
}

/** Minimal MapTiler raster style — fewest labels/features of the available set. */
const MAP_STYLE = 'basic-v2';
const MAP_ZOOM = 13;
const TILE_PX = 256;

/**
 * Opening slides whose imagery is always rendered, regardless of what the
 * visibility observer has reported. Guarantees something on the very first
 * paint, and keeps the feed usable if IntersectionObserver never reports.
 */
const EAGER_SLIDES = 3;
/** When a page holds only expired posts, look this many pages further before giving up. */
const MAX_EXPIRED_PAGES = 6;
const EXPIRED_SKIP_PAGE_SIZE = 40;

/** Number of posts a guest can view before the login gate appears. */
const GUEST_GATE_THRESHOLD = 5;

@Component({
  selector: 'app-feed-beta',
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
  templateUrl: './feed-beta.html',
  styleUrl: './feed-beta.scss',
})
export class FeedBetaPage implements OnInit, AfterViewInit, OnDestroy {
  /** Graphic-poster body for text-only posts; false restores the legacy gradient card. */
  protected readonly posterEnabled = POSTER_ENGINE_ENABLED;
  private static readonly mapLibrePromise = import('maplibre-gl');
  /** Pool key this drawer's map is stored/restored under (see MapInstancePoolService). */
  private static readonly MAP_POOL_KEY = 'feed-drawer';
  /** Zoom level the inline post map opens at. */
  /** Furthest the user can zoom in, so the post map never shows street-level detail. */
  private static readonly POST_MAP_MAX_ZOOM = 15;
  /** Opening zoom: this many steps out from the max zoom. */
  private static readonly POST_MAP_ZOOM = FeedBetaPage.POST_MAP_MAX_ZOOM - 2;
  /** Furthest the user can zoom out. */
  private static readonly POST_MAP_MIN_ZOOM = 3;
  /** How long a slow network gets before the map shows the retry message. */
  private static readonly POST_MAP_TIMEOUT_MS = 15_000;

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

  // ── Pull-to-refresh ──────────────────────────────────────────────────────
  // `.fb-scroller` suppresses scroll-chaining (`overscroll-behavior-y: contain`)
  // so the browser's native pull-to-refresh never fires here — this replaces it.
  protected readonly pullDistance = signal(0);
  protected readonly isPullSettling = signal(false);
  protected readonly refreshing = signal(false);
  protected readonly PULL_THRESHOLD = 64;
  private readonly PULL_MAX = 100;
  private pullStartY: number | null = null;
  private touchMoveListener?: (event: TouchEvent) => void;
  private touchEndListener?: (event: TouchEvent) => void;

  private offset = 0;
  /** Size of the last page requested — offsets advance by this, since size varies with bandwidth. */
  private lastPageSize = 6;
  private readonly destroy$ = new Subject<void>();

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
  private activeSlideObserver?: IntersectionObserver;

  /** rAF gate so the scroll handler runs at most once per frame. */
  private activeRafPending = false;
  private scrollListener?: () => void;

  /** Key of the slide currently centered in the scroller — drives the fixed top row. */
  protected readonly activeKey = signal<string>('');
  protected readonly activeImageIndexes = signal<Record<string, number>>({});
  protected readonly mapSlide = signal<BetaSlide | null>(null);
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
    const categories = this.categoriesFor(candidates);
    this.workspace.feedBetaAreas.set(areas);
    this.workspace.feedBetaCategories.set(categories);

    // Never overwrite a user-picked freeform location (may have 0 posts).
    if (this.workspace.feedBetaScope()?.freeform) return;

    if (!areas.length) {
      if (this.workspace.feedBetaScope()) this.workspace.feedBetaScope.set(null);
      return;
    }

    const current = this.workspace.feedBetaScope();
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
          this.workspace.feedBetaScope.set(next);
        }
        return;
      }
    }

    // Default to the user's own home hood, not whichever state happens to have
    // the most posts — a Karnataka user shouldn't land on a Delhi feed.
    const home = this.hood();
    const homeState = home?.state?.trim();
    if (homeState) {
      const norm = (s: string) => s.trim().toLowerCase();
      const homeArea = areas.find((area) => norm(area.label) === norm(homeState));
      if (homeArea) {
        this.workspace.feedBetaScope.set(this.toScope(homeArea, this.topCategoryFor(homeArea)));
        return;
      }

      // No posts yet in the user's home hood — scope there anyway (freeform)
      // so the empty state offers to be the first post in *their* hood,
      // instead of silently falling back to someone else's state.
      this.workspace.feedBetaScope.set({
        areaId: this.scopeKey(homeState),
        location: homeState,
        country: home?.country?.trim() || homeState,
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
    this.workspace.feedBetaScope.set(this.toScope(topArea, this.topCategoryFor(topArea)));
  });

  /** Refetches scoped to state+country once an area is settled on, instead of paging the global feed. */
  private readonly scopedReload = effect(() => {
    const scope = this.workspace.feedBetaScope();
    // Ignore null/freeform rather than clearing loadedAreaId on them — loadPosts(true) transiently
    // empties posts(), which briefly nulls the scope too; treating that as "no area" would refetch forever.
    if (!scope || scope.freeform) return;

    const areaId = scope.areaId;
    if (areaId === this.loadedAreaId) return;
    this.loadedAreaId = areaId;

    this.offset = 0;
    this.hasMore.set(true);
    this.loadPosts(true);
  });

  private readonly scrollScopeToTop = effect(() => {
    const scope = this.workspace.feedBetaScope();
    const key = scope
      ? `${scope.areaId}:${scope.category}:${this.workspace.availableMode()}:${this.workspace.availableCategory() ?? ''}`
      : '';
    if (!key || typeof requestAnimationFrame === 'undefined') return;

    requestAnimationFrame(() => {
      this.scroller?.nativeElement.scrollTo({ top: 0, behavior: 'auto' });
      this.activeKey.set('');
      this.queueActiveSlideUpdate();
    });
  });

  protected readonly slides = computed<BetaSlide[]>(() => {
    const myUid = this.platform.myUid();
    const scope = this.workspace.feedBetaScope();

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
        mapTiles: this.mapTilesFor(post),
        isMine: post.userId === myUid,
      }));
  });

  constructor() {
    void this.syncFeedScope;
    void this.scopedReload;
    void this.scrollScopeToTop;
    void this.scrollLock;
  }

  ngOnInit(): void {
    this.social.activateRealtime();
    this.loadPosts(true);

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
    this.watchCenteredSlide();
    this.watchPullToRefresh();

    if (typeof IntersectionObserver === 'undefined') return;

    this.watchSlideVisibility();
    this.watchActiveSlideVisibility();

    if (!this.sentinel) return;

    this.observer = new IntersectionObserver(
      (entries) => {
        if (
          entries[0]?.isIntersecting &&
          this.hasMore() &&
          !this.isLoadingMore() &&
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
    this.observer?.disconnect();
    this.slideObserver?.disconnect();
    this.activeSlideObserver?.disconnect();
    if (this.scrollListener && this.scroller) {
      this.scroller.nativeElement.removeEventListener('scroll', this.scrollListener);
    }
    if (this.scroller) {
      const el = this.scroller.nativeElement;
      el.style.overflowY = '';
      if (this.touchMoveListener) el.removeEventListener('touchmove', this.touchMoveListener);
      if (this.touchEndListener) {
        el.removeEventListener('touchend', this.touchEndListener);
        el.removeEventListener('touchcancel', this.touchEndListener);
      }
    }
    this.destroy$.next();
    this.destroy$.complete();
    this.destroyDrawerMap();
    this.workspace.feedBetaAreas.set([]);
    this.workspace.feedBetaCategories.set([]);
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
    return intent ? (FeedBetaPage.INTENT_LABELS[intent] ?? intent) : '';
  }

  // CTA label/icon/href resolution now lives in BusinessPostContentComponent
  // (Step 4.A) — shared across FeedBeta, PostDetail, and Profile instead of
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

  /** "3h left" / "42m left" / "Expired" — the post's own time limit, as a label. */
  protected timeRemainingLabel(post: Tag): string {
    // Step 5.A: expiry is anchored on publication time, not draft/creation time.
    const anchorMs = new Date(post.publishedAt ?? post.createdAt).getTime();
    const remainingMs = anchorMs + post.expiresIn * 60_000 - Date.now();
    if (Number.isNaN(anchorMs) || remainingMs <= 0) return 'Expired';
    const hours = Math.floor(remainingMs / 3_600_000);
    if (hours >= 1) return `${hours}h left`;
    return `${Math.max(1, Math.floor(remainingMs / 60_000))}m left`;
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

  protected toggleLocation(slide: BetaSlide): void {
    if (this.mapSlide()?.key === slide.key) {
      this.closeLocation();
      return;
    }
    this.openLocation(slide);
  }

  protected openLocation(slide: BetaSlide): void {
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

  protected coordinatesLabel(post: Tag): string {
    return this.hasCoordinates(post)
      ? `${post.lat.toFixed(5)}, ${post.lng.toFixed(5)}`
      : 'Location coordinates unavailable';
  }

  protected retryMap(slide: BetaSlide): void {
    this.destroyDrawerMap();
    this.mapState.set('loading');
    void this.renderDrawerMap(slide);
  }

  /** Shows the map once its first view is fully drawn; gives up after a timeout. */
  private trackMapLoad(slide: BetaSlide): void {
    const map = this.drawerMap;
    if (!map) return;
    clearTimeout(this.mapLoadTimer);
    const settle = (state: 'ready' | 'error') => {
      clearTimeout(this.mapLoadTimer);
      if (this.drawerMap !== map || this.mapSlide()?.key !== slide.key) return;
      this.ngZone.run(() => this.mapState.set(state));
    };
    this.mapLoadTimer = setTimeout(() => settle('error'), FeedBetaPage.POST_MAP_TIMEOUT_MS);
    map.once('idle', () => settle('ready'));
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

  private async renderDrawerMap(slide: BetaSlide): Promise<void> {
    const container = await this.waitForDrawerElement();
    const { lat, lng } = slide.post;
    if (!container || lat === null || lng === null || !Number.isFinite(lat) || !Number.isFinite(lng)) return;

    if (this.drawerMap) {
      this.drawerMap.easeTo({ center: [lng, lat], zoom: FeedBetaPage.POST_MAP_ZOOM, duration: 350 });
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
        FeedBetaPage.mapLibrePromise,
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
      const pooled = this.mapPool.take(FeedBetaPage.MAP_POOL_KEY);

      this.ngZone.runOutsideAngular(() => {
        if (pooled) {
          this.drawerMap = pooled.map;
          container.appendChild(pooled.container);
          this.drawerMap.setMinZoom(FeedBetaPage.POST_MAP_MIN_ZOOM);
          this.drawerMap.setMaxZoom(FeedBetaPage.POST_MAP_MAX_ZOOM);
          this.drawerMap.resize();
          this.drawerMap.jumpTo({ center: [lng, lat], zoom: FeedBetaPage.POST_MAP_ZOOM });
        } else {
          const hostEl = document.createElement('div');
          hostEl.className = 'tm-pooled-map';
          container.appendChild(hostEl);
          this.drawerMap = new mapLibre.Map({
            container: hostEl,
            style,
            center: [lng, lat],
            zoom: FeedBetaPage.POST_MAP_ZOOM,
            minZoom: FeedBetaPage.POST_MAP_MIN_ZOOM,
            maxZoom: FeedBetaPage.POST_MAP_MAX_ZOOM,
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
      this.logger.error('Failed to open beta feed location map', error);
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
    this.mapPool.put(FeedBetaPage.MAP_POOL_KEY, {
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

  private watchActiveSlideVisibility(): void {
    const scrollerEl = this.scroller?.nativeElement;
    if (!scrollerEl) return;

    this.activeSlideObserver = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        const key = (visible[0]?.target as HTMLElement | undefined)?.dataset['key'];
        if (key && key !== this.activeKey()) this.activeKey.set(key);
      },
      {
        root: scrollerEl,
        threshold: [0.45, 0.55, 0.65, 0.75],
      },
    );

    const reobserve = () => {
      this.activeSlideObserver?.disconnect();
      for (const el of this.slideEls ?? []) {
        this.activeSlideObserver?.observe(el.nativeElement);
      }
      this.queueActiveSlideUpdate();
    };

    reobserve();
    this.slideEls?.changes.pipe(takeUntil(this.destroy$)).subscribe(() => reobserve());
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

  protected clearHotNowFilter(): void {
    const current = this.workspace.feedBetaScope();
    if (!current) return;
    const area = this.workspace.feedBetaAreas().find((a) => a.id === current.areaId);
    const fallbackCat = area
      ? area.categoryCounts['around'] > 0
        ? 'around'
        : area.categories[0] || 'around'
      : 'around';
    this.workspace.feedBetaScope.set({
      ...current,
      category: fallbackCat,
    });
  }

  private currentScopeFilter(): { state?: string; country: string } | undefined {
    const scope = this.workspace.feedBetaScope();
    if (!scope || scope.freeform) return undefined;
    // `location` falls back to the country name when a post has no `state` (see areasFor/toScope).
    const hasDistinctState =
      scope.location.trim().toLowerCase() !== scope.country.trim().toLowerCase();
    return { state: hasDistinctState ? scope.location : undefined, country: scope.country };
  }

  /** Wires up touch tracking on the scroller for pull-to-refresh (see `pullDistance` above). */
  private watchPullToRefresh(): void {
    const el = this.scroller?.nativeElement;
    if (!el || typeof TouchEvent === 'undefined') return;

    el.addEventListener(
      'touchstart',
      (event: TouchEvent) => {
        if (this.refreshing() || el.scrollTop > 0) {
          this.pullStartY = null;
          return;
        }
        this.pullStartY = event.touches[0]?.clientY ?? null;
      },
      { passive: true },
    );

    // Needs to be non-passive to preventDefault the native scroll/bounce while pulling.
    this.touchMoveListener = (event: TouchEvent) => {
      if (this.pullStartY === null) return;
      const currentY = event.touches[0]?.clientY;
      if (currentY === undefined) return;

      if (el.scrollTop > 0) {
        this.pullStartY = null;
        this.pullDistance.set(0);
        return;
      }

      const delta = currentY - this.pullStartY;
      if (delta <= 0) {
        // Sensor jitter, or the finger briefly reversed — keep tracking from
        // the same start point instead of abandoning the gesture, otherwise
        // the browser never sees preventDefault() and runs its own refresh.
        this.pullDistance.set(0);
        return;
      }

      event.preventDefault();
      this.isPullSettling.set(false);
      this.pullDistance.set(Math.min(delta * 0.5, this.PULL_MAX));
    };
    el.addEventListener('touchmove', this.touchMoveListener, { passive: false });

    this.touchEndListener = () => {
      this.pullStartY = null;
      this.isPullSettling.set(true);
      if (this.pullDistance() >= this.PULL_THRESHOLD) {
        this.pullDistance.set(this.PULL_THRESHOLD);
        this.pullToRefresh();
      } else {
        this.pullDistance.set(0);
      }
    };
    el.addEventListener('touchend', this.touchEndListener);
    el.addEventListener('touchcancel', this.touchEndListener);
  }

  /** Refetches the top of the current scope without blanking the feed first (unlike `retry()`/reset loads). */
  private pullToRefresh(): void {
    if (this.refreshing()) return;
    this.refreshing.set(true);
    this.offset = 0;
    const size = this.nextPageSize();

    this.tagRepo.getPaginated(size, 0, undefined, this.currentScopeFilter()).subscribe({
      next: (newPosts) => {
        this.posts.set(newPosts);
        this.hasMore.set(newPosts.length === size);
        this.refreshing.set(false);
        this.isPullSettling.set(true);
        this.pullDistance.set(0);
        if (this.hasMore() && !newPosts.some((p) => isPostLive(p))) {
          this.offset += this.lastPageSize;
          this.loadPosts(false, 1);
        }
      },
      error: (err) => {
        this.logger.error('Pull-to-refresh failed', err);
        this.toast.show('Could not refresh the feed.', 'danger');
        this.refreshing.set(false);
        this.isPullSettling.set(true);
        this.pullDistance.set(0);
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
      this.isLoading.set(true);
      this.posts.set([]);
    } else {
      this.isLoadingMore.set(true);
    }
    this.loadError.set(false);

    this.tagRepo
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
          if (this.hasMore() && expiredPages < MAX_EXPIRED_PAGES && !newPosts.some((p) => isPostLive(p))) {
            this.offset += this.lastPageSize;
            this.loadPosts(reset, expiredPages + 1);
            return;
          }
          this.isLoading.set(false);
          this.isLoadingMore.set(false);
        },
        error: (err) => {
          this.logger.error('Failed to load beta feed', err);
          this.loadError.set(true);
          this.isLoading.set(false);
          this.isLoadingMore.set(false);
        },
      });
  }

  /** Best available place/address text for the fixed top row. */
  private locationLabel(post: Tag): string {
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
  private topCategoryFor(area: FeedBetaArea): string {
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

  private matchesScope(post: Tag, scope: FeedBetaScope | null): boolean {
    if (!scope) return false;
    if (this.areaIdFor(post) !== scope.areaId) return false;
    if (scope.category === 'hot-now') return this.mainCategoryFor(post) === 'hot-now';

    const available = isAvailablePost(post);
    if (!this.workspace.availableMode()) return !available;
    return available && matchesAvailableCategory(post, this.workspace.availableCategory());
  }

  private areasFor(posts: readonly Tag[]): readonly FeedBetaArea[] {
    const grouped = new Map<
      string,
      {
        state: string;
        country: string;
        hoods: Set<string>;
        categories: Set<string>;
        categoryCounts: Record<(typeof FEED_BETA_MAIN_CATEGORIES)[number], number>;
        postCount: number;
      }
    >();

    for (const post of posts) {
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
          categoryCounts: Record<(typeof FEED_BETA_MAIN_CATEGORIES)[number], number>;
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
        categories: FEED_BETA_MAIN_CATEGORIES.filter((category) => area.categories.has(category)),
        categoryCounts: area.categoryCounts,
        postCount: area.postCount,
      }))
      .filter((area) => area.categories.length > 0)
      .sort((a, b) => b.postCount - a.postCount || a.label.localeCompare(b.label));
  }

  private categoriesFor(posts: readonly Tag[]): readonly string[] {
    const available = new Set(
      posts
        .filter((post) => this.countryFor(post))
        .map((post) => this.mainCategoryFor(post))
        .filter((category): category is (typeof FEED_BETA_MAIN_CATEGORIES)[number] => !!category),
    );
    return FEED_BETA_MAIN_CATEGORIES.filter((category) => available.has(category));
  }

  private toScope(area: FeedBetaArea, category: string): FeedBetaScope {
    return {
      areaId: area.id,
      location: area.label,
      country: area.country,
      hood: area.hood,
      category,
    };
  }

  private areaIdFor(post: Tag | undefined): string {
    const state = this.stateFor(post);
    const country = this.countryFor(post);
    // ID is state+country so "Kerala, India" and (hypothetically) "Kerala, X"
    // don't collide. Fall back to country-only when state is missing.
    if (state && country) return this.scopeKey(`${state}::${country}`);
    if (country) return this.scopeKey(country);
    return '';
  }

  private emptyMainCategoryCounts(): Record<(typeof FEED_BETA_MAIN_CATEGORIES)[number], number> {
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
    if (!post || post.lat === null || post.lng === null || !Number.isFinite(post.lat) || !Number.isFinite(post.lng)) return '';
    if (post.lat >= 6 && post.lat <= 38 && post.lng >= 68 && post.lng <= 98) return 'India';
    if (post.lat >= 24 && post.lat <= 50 && post.lng >= -125 && post.lng <= -66) {
      return 'United States';
    }
    return '';
  }

  /** Step 4.B: centralized in feed-scope.util.ts — considers postSubtype too
   *  (e.g. a business "We're Hiring" post surfaces in the Job scope) without
   *  changing the stored parent tag. */
  private mainCategoryFor(post: Tag): (typeof FEED_BETA_MAIN_CATEGORIES)[number] | null {
    return resolveFeedScope(post);
  }

  private scopeKey(value: string): string {
    return (
      value
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'nearby'
    );
  }

  /**
   * Builds the mini map from plain raster tiles instead of a live GL map: no
   * WebGL context per slide, free lazy-loading, and nothing to pan or zoom.
   * (MapTiler's static-image endpoint is a paid add-on and 403s on our key.)
   *
   * A 2x2 block is used rather than a single tile because the post can sit
   * anywhere inside its tile — the block is chosen so the post is always at
   * least half a tile from every edge, which leaves no gaps once the mosaic is
   * shifted to put the post at the centre of the box.
   */
  private mapTilesFor(post: Tag): readonly MapTile[] {
    const { lat, lng } = post;
    if (lat === null || lng === null || !Number.isFinite(lat) || !Number.isFinite(lng)) return [];
    if (lat <= -85 || lat >= 85) return [];

    const scale = 2 ** MAP_ZOOM;

    // Web-Mercator tile coordinates (fractional).
    const fx = ((lng + 180) / 360) * scale;
    const latRad = (lat * Math.PI) / 180;
    const fy = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * scale;

    // The post's position in whole-world pixels at this zoom.
    const pointX = fx * TILE_PX;
    const pointY = fy * TILE_PX;

    const originX = Math.round(fx) - 1;
    const originY = Math.round(fy) - 1;
    const maxIndex = scale - 1;

    const tiles: MapTile[] = [];
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        const tileX = originX + dx;
        const tileY = originY + dy;
        if (tileY < 0 || tileY > maxIndex) continue; // no wrap at the poles
        const wrappedX = ((tileX % scale) + scale) % scale; // wrap across the antimeridian

        tiles.push({
          url:
            `https://api.maptiler.com/maps/${MAP_STYLE}/${TILE_PX}/` +
            `${MAP_ZOOM}/${wrappedX}/${tileY}.png?key=${environment.mapTilerApiKey}`,
          left: `calc(50% + ${Math.round(tileX * TILE_PX - pointX)}px)`,
          top: `calc(50% + ${Math.round(tileY * TILE_PX - pointY)}px)`,
        });
      }
    }

    return tiles;
  }
}

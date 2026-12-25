import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  NgZone,
  OnDestroy,
  ViewChild,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { Router, ActivatedRoute, RouterLink } from '@angular/router';
import { Store } from '@ngrx/store';
import {
  interval,
  catchError,
  debounceTime,
  distinctUntilChanged,
  map,
  of,
  Subject,
  switchMap,
  take,
  takeUntil,
} from 'rxjs';
import { isPostLive } from '../../../../shared/utils/post-lifetime.util';
import type { Feature, FeatureCollection, MultiPolygon, Point, Polygon } from 'geojson';
import type {
  GeoJSONSource,
  LngLatBoundsLike,
  Map as MapLibreMap,
  MapLayerMouseEvent,
  MapMouseEvent,
  Marker,
  Popup,
  StyleSpecification,
} from 'maplibre-gl';

import { environment } from '../../../../environments/environment';
import { Hood } from '../../../../core/models/hood.model';
import { Tag } from '../../../../core/models/tag.model';
import { SharedStateService } from '../../../../core/services/shared-state.service';
import { ToastService } from '../../../../core/services/toast.service';
import { PlaceBoundary, Utils } from '../../../../core/services/utils.service';
import { setUserPreference } from '../../../../store/user-preferences/user-preference.actions';
import { selectHood } from '../../../../store/user-preferences/user-preference.selectors';
import { PreloadService } from '../../../../core/services/preload.service';
import { TAG_REPOSITORY } from '../../../../core/repositories/repository.tokens';
import { TagCategory } from '../../../../core/enums/tag-category.enum';
import { SocialInteractionsService } from '../../../../core/services/social-interactions.service';
import {
  deviceStorageKey,
  migrateLocalStorageKey,
  readLocalStorage,
  writeLocalStorage,
} from '../../../../core/utils/local-storage.util';
import { WorkspaceStateService } from '../../../../layout/workspace/workspace-state.service';
import { SocialPlatformService } from '../../../../core/services/social-platform.service';
import { TelemetryService } from '../../../../core/services/telemetry.service';
import { LoggerService } from '../../../../core/services/logger.service';
import { MAP_PERF_OPTIONS } from '../../../../core/map/map-defaults';
import { MapStyleService } from '../../../../core/map/map-style.service';
import { MapInstancePoolService } from '../../../../core/map/map-instance-pool.service';
import { MINUTE_MS } from '../../../../core/constants/time.constants';
import { APP_CONSTANTS } from '../../../../core/constants/app.constants';
import { AREA_COLOR, areaBounds, areaFeature, postArea } from '../../../../shared/utils/area.util';
import { byNewest } from '../../../../shared/utils/sort.util';

interface CountryBounds {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

const COUNTRY_BOUNDS: Record<string, CountryBounds> = {
  india: {
    minLat: 6.5,
    maxLat: 37.1,
    minLng: 68.1,
    maxLng: 97.4,
  },
};

// MapLibre source/layer IDs kept as module-level constants for clarity.
const POSTS_SOURCE = 'posts-source';
const EXPIRY_CHECK_MS = MINUTE_MS;
const CLUSTERS_LAYER = 'post-clusters';
const CLUSTER_COUNT_LAYER = 'post-cluster-count';
const INDIVIDUAL_POSTS_LAYER = 'individual-posts';
const HOOD_SOURCE = 'hood-source';
const HOOD_FILL_LAYER = 'hood-fill';
const HOOD_LINE_LAYER = 'hood-line';
const POST_AREA_SOURCE = 'post-area-source';
const DEFAULT_ZOOM = 15;
const ZOOM_LEVELS = [7, 10, 12, 15] as const;

type MapStyleKey = 'streets' | 'satellite' | 'hybrid' | 'outdoor';
const MAP_STYLE_KEYS: readonly MapStyleKey[] = ['streets', 'satellite', 'hybrid', 'outdoor'];

/** Display preferences persisted across reloads — same pattern as ThemeService. */
const HOOD_SETTINGS_KEY = deviceStorageKey('hood-settings');
const HOOD_SELECTION_KEY = deviceStorageKey('hood');

interface StoredHoodSettings {
  countryMode: boolean;
  postsVisible: boolean;
  boundaryVisible: boolean;
  heatmapMode: boolean;
  inspectorEnabled: boolean;
  mapStyle: MapStyleKey;
  categoryFilters: string[];
}

const DEFAULT_HOOD_SETTINGS: StoredHoodSettings = {
  countryMode: false,
  postsVisible: true,
  boundaryVisible: true,
  heatmapMode: false,
  inspectorEnabled: true,
  mapStyle: 'streets',
  categoryFilters: [],
};

function readStoredHoodSettings(): StoredHoodSettings {
  migrateLocalStorageKey('tagmate_hood_settings', HOOD_SETTINGS_KEY);
  const stored = readLocalStorage<Partial<StoredHoodSettings>>(HOOD_SETTINGS_KEY, {});
  return {
    countryMode: stored.countryMode ?? DEFAULT_HOOD_SETTINGS.countryMode,
    postsVisible: stored.postsVisible ?? DEFAULT_HOOD_SETTINGS.postsVisible,
    boundaryVisible: stored.boundaryVisible ?? DEFAULT_HOOD_SETTINGS.boundaryVisible,
    heatmapMode: stored.heatmapMode ?? DEFAULT_HOOD_SETTINGS.heatmapMode,
    inspectorEnabled: stored.inspectorEnabled ?? DEFAULT_HOOD_SETTINGS.inspectorEnabled,
    mapStyle: MAP_STYLE_KEYS.includes(stored.mapStyle as MapStyleKey)
      ? (stored.mapStyle as MapStyleKey)
      : DEFAULT_HOOD_SETTINGS.mapStyle,
    categoryFilters: Array.isArray(stored.categoryFilters)
      ? stored.categoryFilters
      : DEFAULT_HOOD_SETTINGS.categoryFilters,
  };
}

function hasStoredHoodSelection(): boolean {
  const stored = readLocalStorage<Partial<Hood> | null>(HOOD_SELECTION_KEY, null);
  return !!stored?.name && !!stored.coords;
}

interface MapPost extends Tag {
  title?: string;
  type?: string;
  imageUrl?: string;
}

interface MapPostProperties {
  id: string;
  title: string;
  type: string;
  imageUrl: string;
  hoodId: string;
  username: string;
}

interface MapViewportQuery {
  west: number;
  south: number;
  east: number;
  north: number;
  zoom: number;
  hoodId: string;
}

interface NominatimSearchResult {
  lat: string;
  lon: string;
  display_name?: string;
  geojson?: { type: string; coordinates: unknown };
  boundingbox?: [string, string, string, string];
  address?: Record<string, string>;
}

interface ClusterFeatureProperties {
  cluster_id?: number;
}

type HoodBoundaryGeometry = Polygon | MultiPolygon;

@Component({
  selector: 'app-hood',
  templateUrl: './hood.html',
  styleUrls: ['./hood.scss'],
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HoodPage implements AfterViewInit, OnDestroy {
  @ViewChild('mapContainer', { static: true })
  private readonly mapContainer?: ElementRef<HTMLDivElement>;

  private readonly http = inject(HttpClient);
  private readonly ngZone = inject(NgZone);
  readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly state = inject(SharedStateService);
  private readonly store = inject(Store);
  private readonly toast = inject(ToastService);
  private readonly preload = inject(PreloadService);
  private readonly tagRepo = inject(TAG_REPOSITORY);
  protected readonly social = inject(SocialInteractionsService);
  protected readonly workspace = inject(WorkspaceStateService);
  protected readonly platform = inject(SocialPlatformService);
  private readonly telemetry = inject(TelemetryService);
  private readonly logger = inject(LoggerService);
  private readonly mapStyle = inject(MapStyleService);
  private readonly mapPool = inject(MapInstancePoolService);

  private readonly destroy$ = new Subject<void>();
  private readonly viewportChange$ = new Subject<MapViewportQuery>();
  private readonly placeQuery$ = new Subject<string>();
  private readonly boundaryCache = new globalThis.Map<string, PlaceBoundary>();

  // Preload MapLibre as soon as the router loads this chunk (before ngAfterViewInit).
  private static readonly _maplibrePromise = import('maplibre-gl');
  private static readonly POSTS_CACHE_TTL = MINUTE_MS;

  private maplibre?: typeof import('maplibre-gl');
  private map?: MapLibreMap;
  private temporaryMarker?: Marker;
  private markerPopup?: Popup;
  private resizeObserver?: ResizeObserver;
  private locationSelectionEnabled = false;
  private mapErrorShown = false;
  private mapInitialized = false;
  /** Set in ngOnDestroy — initializeMap() awaits the style before constructing
   *  a fresh map, so it must check this before proceeding in case the user
   *  navigated away during that await (otherwise a map ends up attached to
   *  an already-detached container: a silent, un-pooled WebGL leak). */
  private destroyed = false;

  /** Pool key this page's map is stored/restored under (see MapInstancePoolService). */
  private static readonly POOL_KEY = 'hood';

  // Stored as instance fields (not inline in registerMapEvents()) so cleanupMap()
  // can `.off()` the exact same function reference when pooling the map instead
  // of destroying it — otherwise a reused map would keep calling back into a
  // dead component instance from its previous life.
  private readonly onStyleLoad = (): void => {
    const firstLoad = !this.mapInitialized;
    if (firstLoad) {
      this.mapInitialized = true;
      this.registerMapEvents();
      this.syncSelectedZoom();
      this.map?.resize();
    }

    // Re-add sources/layers on every style load (initial + after setStyle).
    this.addBoundarySourceAndLayers();
    this.addPostAreaSourceAndLayers();
    this.addPostSourceAndLayers();
    void this.setBoundary(this.hood().name, false);
    this.loadVisiblePosts();

    // Instantly paint pre-fetched markers on first load.
    if (firstLoad) {
      const preloaded = this.preload.getHoodPosts();
      if (preloaded?.length) {
        this.updatePostSource(preloaded as MapPost[]);
        const b = this.map!.getBounds();
        const key = `${b.getWest().toFixed(2)},${b.getSouth().toFixed(2)},${b.getEast().toFixed(2)},${b.getNorth().toFixed(2)}`;
        this.setInCache(this.postsCache, key, { posts: preloaded as MapPost[], ts: Date.now() });
      }
    }

    // Enable pick mode cursor + click handling as soon as style is ready.
    if (this.pickMode() && !this.locationSelectionEnabled) {
      this.enableLocationSelection();
    }
  };

  private readonly onMapError = (): void => {
    // MapLibre also fires 'error' for recoverable issues (missing glyph ranges,
    // missing sprite icons) that it falls back from on its own — those aren't
    // style-load failures, so only alarm the user if the style never loaded at all.
    if (!this.mapInitialized && !this.mapErrorShown) {
      this.mapErrorShown = true;
      this.showUserError('The map style could not be loaded. Please check the MapTiler API key.');
    }
  };

  private readonly onMoveEnd = (): void => this.loadVisiblePosts();
  private readonly onZoomEnd = (): void => this.ngZone.run(() => this.syncSelectedZoom());
  private readonly onMapClick = (event: MapMouseEvent): void => this.handleMapClick(event);
  private readonly onClusterClick = (event: MapLayerMouseEvent): void =>
    void this.handleClusterClick(event);
  private readonly onMarkerClick = (event: MapLayerMouseEvent): void =>
    this.handleMarkerClick(event);
  private readonly onClusterMouseEnter = (): void => this.setCursor('pointer');
  private readonly onClusterMouseLeave = (): void => this.setCursorForMode();
  private readonly onPostMouseEnter = (): void => this.setCursor('pointer');
  private readonly onPostMouseLeave = (): void => this.setCursorForMode();

  private readonly postsCache = new globalThis.Map<string, { posts: MapPost[]; ts: number }>();
  private readonly reverseCache = new globalThis.Map<string, string>();
  private readonly geocodeCache = new globalThis.Map<string, NominatimSearchResult[]>();
  private currentPosts: MapPost[] = [];
  /** The one post whose area is drawn, so the map never fills up with circles. */
  private areaPost: Tag | null = null;

  private setInCache<K, V>(cache: globalThis.Map<K, V>, key: K, value: V, maxSize = 50): void {
    if (cache.size >= maxSize && !cache.has(key)) {
      const firstKey = cache.keys().next().value;
      if (firstKey !== undefined) {
        cache.delete(firstKey);
      }
    }
    cache.set(key, value);
  }

  private readonly GEOCODE_CACHE_KEY = deviceStorageKey('map-geocode-cache');
  private readonly BOUNDARY_CACHE_KEY = deviceStorageKey('map-boundary-cache');
  private readonly REVERSE_CACHE_KEY = deviceStorageKey('map-reverse-geocode-cache');

  // Restored once at construction time — same "remember what I picked last
  // time" behaviour as the theme setting, scoped to this map's display prefs.
  private readonly storedSettings = readStoredHoodSettings();

  isSearching = signal(false);
  countryMode = signal(this.storedSettings.countryMode);
  showToolFab = signal(false);
  showSearch = signal(false);
  showMapFilters = signal(false);
  showLayerMenu = signal(false);
  showStylePanel = signal(false);
  readonly showFirstRunHoodPrompt = signal(!hasStoredHoodSelection());
  heatmapMode = signal(this.storedSettings.heatmapMode);
  postsVisible = signal(this.storedSettings.postsVisible);
  boundaryVisible = signal(this.storedSettings.boundaryVisible);
  /** Post Inspector panel — toggleable in the Layers settings panel. Always
   *  off while in any pick-location mode for a post, regardless of this setting. */
  inspectorEnabled = signal(this.storedSettings.inspectorEnabled);
  selectedMapCategories = signal<string[]>(this.storedSettings.categoryFilters);
  /** True when opened from the Post page via ?pick=1 */
  pickMode = signal(false);
  /** True when picking an area via "Search a place" (?pick=1&search=1) */
  placePickMode = signal(false);
  /** True once the user has tapped the map or confirmed a place in pick mode */
  locationPicked = signal(false);
  /** Live "search a place" suggestions (with address details, since names like
   *  "Kochi" exist in more than one state/country). */
  placeSuggestions = signal<NominatimSearchResult[]>([]);
  currentStyle = signal<MapStyleKey>(this.storedSettings.mapStyle);
  protected readonly visibleMapPosts = signal<MapPost[]>([]);
  protected readonly recentMapPosts = computed(() =>
    [...this.visibleMapPosts()].sort(byNewest).slice(0, 8),
  );
  readonly MAP_STYLES: { key: MapStyleKey; label: string }[] = [
    { key: 'streets', label: 'Streets' },
    { key: 'satellite', label: 'Satellite' },
    { key: 'hybrid', label: 'Hybrid' },
    { key: 'outdoor', label: 'Outdoor' },
  ];
  readonly CATEGORY_FILTERS = [
    TagCategory.Alert,
    TagCategory.Event,
    TagCategory.Shop,
    TagCategory.Food,
    TagCategory.Poll,
    TagCategory.Notice,
    TagCategory.Around,
  ].filter(Boolean);
  selected = signal(DEFAULT_ZOOM);
  hood = this.store.selectSignal(selectHood);

  constructor() {
    migrateLocalStorageKey('tagmate_geocode_cache', this.GEOCODE_CACHE_KEY);
    migrateLocalStorageKey('tagmate_boundary_cache', this.BOUNDARY_CACHE_KEY);
    migrateLocalStorageKey('tagmate_reverse_cache', this.REVERSE_CACHE_KEY);

    // Load persisted caches from localStorage
    const savedGeocode = readLocalStorage<[string, NominatimSearchResult[]][]>(
      this.GEOCODE_CACHE_KEY,
      [],
    );
    savedGeocode.forEach(([k, v]) => this.geocodeCache.set(k, v));

    const savedBoundary = readLocalStorage<[string, PlaceBoundary][]>(this.BOUNDARY_CACHE_KEY, []);
    savedBoundary.forEach(([k, v]) => this.setInCache(this.boundaryCache, k, v));

    const savedReverse = readLocalStorage<[string, string][]>(this.REVERSE_CACHE_KEY, []);
    savedReverse.forEach(([k, v]) => this.reverseCache.set(k, v));

    // One effect tracks every persisted signal and rewrites the settings
    // blob whenever any of them changes — mirrors ThemeService's pattern.
    effect(() => {
      writeLocalStorage(HOOD_SETTINGS_KEY, {
        countryMode: this.countryMode(),
        postsVisible: this.postsVisible(),
        boundaryVisible: this.boundaryVisible(),
        heatmapMode: this.heatmapMode(),
        inspectorEnabled: this.inspectorEnabled(),
        mapStyle: this.currentStyle(),
        categoryFilters: this.selectedMapCategories(),
      } satisfies StoredHoodSettings);
    });

    effect(() => this.showPostArea(this.workspace.selectedPost()));

    // Drop a post's marker immediately if it was deleted on this or any other page.
    this.social.postDeleted$.pipe(takeUntil(this.destroy$)).subscribe((deletedKey) => {
      this.postsCache.clear();
      if (this.areaPost && this.social.postKey(this.areaPost) === deletedKey) {
        this.showPostArea(null);
      }
      this.updatePostSource(this.currentPosts.filter((p) => this.social.postKey(p) !== deletedKey));
    });
  }

  async ngAfterViewInit(): Promise<void> {
    this.social.activateRealtime();
    if (typeof window === 'undefined') return;
    if (!this.supportsWebGl()) {
      this.showUserError('This browser cannot start the map because WebGL is unavailable.');
      return;
    }

    const isPick =
      this.route.snapshot.queryParamMap.get('pick') === '1' ||
      new URLSearchParams(window.location.search).get('pick') === '1' ||
      this.state.pickModeActive();
    if (isPick) {
      this.pickMode.set(true);
      this.state.pickModeActive.set(false);
    }

    const isSearch =
      this.route.snapshot.queryParamMap.get('search') === '1' ||
      new URLSearchParams(window.location.search).get('search') === '1';
    if (isSearch) {
      this.showSearch.set(true);
      if (isPick) this.placePickMode.set(true);
    }

    this.registerViewportRequests();
    this.registerLivePosts();
    this.watchExpiry();
    this.registerPlaceSuggestions();
    const maplibreModule = await HoodPage._maplibrePromise;
    this.maplibre = (maplibreModule.default ?? maplibreModule) as typeof import('maplibre-gl');

    this.ngZone.runOutsideAngular(() => this.initializeMap());
  }

  onCountryModeChange(): void {
    this.loadVisiblePosts();
  }

  recenter(): void {
    const coords = this.hood()?.coords;
    if (coords && coords.lat !== undefined && coords.lng !== undefined) {
      this.map?.flyTo({ center: [coords.lng, coords.lat], zoom: this.selected(), essential: true });
      this.toast.show('Map recentered to your current hood.', 'success');
    } else {
      this.toast.show('Could not find active coordinates for your current hood.', 'warning');
    }
  }

  refreshMap(): void {
    this.loadVisiblePosts();
    const hoodName = this.hood()?.name;
    if (hoodName) {
      void this.setBoundary(hoodName, false);
    }
    this.toast.show('Map refreshed.', 'success');
  }

  toggleToolFab(): void {
    const next = !this.showToolFab();
    this.showToolFab.set(next);
    if (!next) {
      this.showMapFilters.set(false);
      this.showLayerMenu.set(false);
      this.showStylePanel.set(false);
    }
  }

  openSearch(): void {
    this.showSearch.set(true);
  }
  closeSearch(): void {
    this.showSearch.set(false);
  }

  searchFromCard(value: string): void {
    const q = value?.trim();
    if (!q) return;
    this.search(q);
    const check = setInterval(() => {
      if (!this.isSearching()) {
        clearInterval(check);
        this.showSearch.set(false);
      }
    }, 150);
    setTimeout(() => {
      clearInterval(check);
      this.showSearch.set(false);
    }, 9000);
  }

  toggleMapFilters(): void {
    this.showMapFilters.update((v) => !v);
    this.showLayerMenu.set(false);
    this.showStylePanel.set(false);
  }

  toggleLayerMenu(): void {
    this.showLayerMenu.update((v) => !v);
    this.showMapFilters.set(false);
    this.showStylePanel.set(false);
  }

  toggleStylePanel(): void {
    this.showStylePanel.update((v) => !v);
    this.showLayerMenu.set(false);
    this.showMapFilters.set(false);
  }

  setMapStyle(styleKey: MapStyleKey): void {
    this.showStylePanel.set(false);
    if (this.currentStyle() === styleKey || !this.map) return;
    this.currentStyle.set(styleKey);
    // The 'style.load' handler in initializeMap() re-adds all sources/layers automatically.
    this.ngZone.runOutsideAngular(async () => {
      const style = await this.resolveStyle(styleKey);
      this.map?.setStyle(style);
    });
  }

  togglePostsLayer(): void {
    this.postsVisible.update((v) => !v);
    this.setLayerVisibility(
      [CLUSTERS_LAYER, CLUSTER_COUNT_LAYER, INDIVIDUAL_POSTS_LAYER, INDIVIDUAL_POSTS_LAYER + '-bg'],
      this.postsVisible() && !this.heatmapMode(),
    );
  }

  toggleHeatmapMode(): void {
    this.heatmapMode.update((v) => !v);
    this.setLayerVisibility(['posts-heatmap-layer'], this.heatmapMode());
    this.setLayerVisibility(
      [CLUSTERS_LAYER, CLUSTER_COUNT_LAYER, INDIVIDUAL_POSTS_LAYER, INDIVIDUAL_POSTS_LAYER + '-bg'],
      this.postsVisible() && !this.heatmapMode(),
    );
  }

  toggleBoundaryLayer(): void {
    this.boundaryVisible.update((v) => !v);
    this.setLayerVisibility([HOOD_FILL_LAYER, HOOD_LINE_LAYER], this.boundaryVisible());
  }

  toggleInspectorPanel(): void {
    this.inspectorEnabled.update((v) => !v);
  }

  toggleMapCategory(category: string): void {
    this.selectedMapCategories.update((current) =>
      current.includes(category)
        ? current.filter((item) => item !== category)
        : [...current, category],
    );
    this.loadVisiblePosts();
  }

  clearMapCategories(): void {
    this.selectedMapCategories.set([]);
    this.loadVisiblePosts();
  }

  categoryLabel(category: string): string {
    return category.replace(/-/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
  }

  locateMe(): void {
    if (!navigator.geolocation) {
      this.showUserError('Geolocation is not supported by your browser.');
      return;
    }

    this.isSearching.set(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        this.isSearching.set(false);
        const { latitude: lat, longitude: lng } = position.coords;
        if (!this.isValidCoordinate(lat, lng)) {
          this.showUserError('Invalid coordinates retrieved.');
          return;
        }
        this.map?.flyTo({ center: [lng, lat], zoom: 14, essential: true });
        this.enableLocationSelection();
        this.setTemporaryMarker(lng, lat);
        this.state.updateCoordinates(lat, lng);
        this.getAddressFromCoords(lat, lng);
        this.loadVisiblePosts();
      },
      () => {
        this.isSearching.set(false);
        this.showUserError(
          'Unable to retrieve your location. Please check your browser permissions.',
        );
      },
      { timeout: 10000, maximumAge: 60000, enableHighAccuracy: true },
    );
  }

  search(value: string): void {
    const q = value?.trim();
    if (!q) return;

    const cachedGeo = this.geocodeCache.get(q.toLowerCase());
    if (cachedGeo?.length) {
      this.applyGeocodingResult(cachedGeo, q);
      return;
    }

    this.isSearching.set(true);

    this.http
      .get<NominatimSearchResult[]>(`/api/nominatim/boundary?q=${encodeURIComponent(q)}`)
      .pipe(
        takeUntil(this.destroy$),
        catchError((err: unknown) => {
          this.logger.error('Geocoding failed', err);
          this.isSearching.set(false);
          this.showUserError('Geocoding failed. Please try another location.');
          return of([]);
        }),
      )
      .subscribe((res) => {
        this.isSearching.set(false);
        if (res.length) {
          this.setInCache(this.geocodeCache, q.toLowerCase(), res);
          writeLocalStorage(this.GEOCODE_CACHE_KEY, Array.from(this.geocodeCache.entries()));
        }
        this.applyGeocodingResult(res, q);
      });
  }

  getAddressFromCoords(lat: number, lon: number): void {
    const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
    const cached = this.reverseCache.get(key);
    if (cached) {
      this.state.updateText(cached);
      return;
    }

    // Use take(1) so the HTTP request completes even if the user navigates
    // away (clicking Done) before the reverse-geocoding response arrives.
    this.http
      .get<{ display_name?: string; address?: Record<string, string> }>(
        `/api/nominatim/reverse?lat=${lat}&lon=${lon}`,
      )
      .pipe(
        take(1),
        catchError(() => of({ display_name: undefined, address: undefined })),
      )
      .subscribe((res) => {
        const name = res.display_name ?? 'Unknown location';
        this.setInCache(this.reverseCache, key, name);
        writeLocalStorage(this.REVERSE_CACHE_KEY, Array.from(this.reverseCache.entries()));
        this.state.updateText(name);
        // Same response gives us admin-1 + country; persist so onSubmit can
        // write them to the tag without a second geocoding call.
        this.state.updateRegion(res.address?.['state'] ?? '', res.address?.['country'] ?? '');
      });
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.destroy$.next();
    this.destroy$.complete();
    this.cleanupMap();
  }

  // ---------- private ----------

  /** "Open on map" from a post sets SharedState coordinates before navigating here. */
  private focusSharedCoordinates(): void {
    const c = this.state.coordinates();
    if (!c || this.pickMode()) return;
    const [lat, lng] = c;
    if (!this.isValidCoordinate(lat, lng)) return;
    this.map?.jumpTo({ center: [lng, lat], zoom: 15 });
    this.setTemporaryMarker(lng, lat);
    // Opened from a post with an area: show the whole circle.
    const post = this.workspace.selectedPost();
    if (post?.lat === lat && post.lng === lng) this.fitPostArea(post, 0);
  }

  private async initializeMap(): Promise<void> {
    if (!this.maplibre || !this.mapContainer?.nativeElement) return;

    // Reuse a map left running from a previous visit to this page — its
    // tiles, sources and layers are already loaded, so it reappears instantly
    // instead of being rebuilt from scratch.
    const pooled = this.mapPool.take(HoodPage.POOL_KEY);
    if (pooled) {
      this.map = pooled.map;
      this.mapContainer.nativeElement.appendChild(pooled.container);
      // `mapInitialized` is a per-component-instance field, not per-map — a
      // fresh HoodPage instance always starts with it false even though the
      // reused map itself has already loaded. Set it before calling
      // onStyleLoad() below so its firstLoad branch (re-registering events,
      // repainting stale preloaded posts) correctly skips, and don't call
      // registerMapEvents() twice — onStyleLoad() would otherwise do it again.
      this.mapInitialized = true;
      this.map.on('style.load', this.onStyleLoad);
      this.map.on('error', this.onMapError);
      this.registerMapEvents();
      this.map.resize();
      // 'style.load' won't refire on its own for an already-loaded map, so
      // run its "refresh everything" body directly to re-sync sources/
      // boundary/posts for this instance.
      this.onStyleLoad();

      this.resizeObserver = new ResizeObserver(() => this.map?.resize());
      this.resizeObserver.observe(this.mapContainer.nativeElement);
      this.focusSharedCoordinates();
      return;
    }

    const coords = this.hood().coords;
    if (!environment.mapTilerApiKey) {
      this.showUserError('MapTiler API key is missing. Add it to the Angular environment.');
    }

    const style = await this.resolveStyle(this.currentStyle());
    // The user may have navigated away while the style above was resolving —
    // bail out instead of attaching a fresh, never-pooled map to a container
    // that's no longer in the document.
    if (this.destroyed || !this.mapContainer?.nativeElement) return;

    const hostEl = document.createElement('div');
    hostEl.className = 'tm-pooled-map';
    this.mapContainer.nativeElement.appendChild(hostEl);

    this.map = new this.maplibre.Map({
      container: hostEl,
      // Boot with whatever style the user last picked (persisted in localStorage).
      style,
      center: [coords.lng, coords.lat],
      zoom: DEFAULT_ZOOM,
      minZoom: 4,
      maxZoom: APP_CONSTANTS.MAP_MAX_ZOOM,
      fadeDuration: APP_CONSTANTS.MAP_FADE_DURATION,
      renderWorldCopies: false,
      dragRotate: false,
      pitchWithRotate: false,
      attributionControl: { compact: true },
      ...MAP_PERF_OPTIONS,
    });

    this.map.addControl(
      new this.maplibre.NavigationControl({ showCompass: false }),
      'bottom-right',
    );

    // 'style.load' fires as soon as the style JSON + sprites are ready —
    // no tile rendering required. This means it fires even in headless/offscreen
    // environments. It also re-fires after setStyle() calls, letting us
    // rebuild sources/layers automatically on map style switches.
    this.map.on('style.load', this.onStyleLoad);
    this.map.on('error', this.onMapError);

    this.resizeObserver = new ResizeObserver(() => this.map?.resize());
    this.resizeObserver.observe(this.mapContainer.nativeElement);
    this.focusSharedCoordinates();
  }

  /** The Streets option uses the shared, pre-fetched, clutter-trimmed Liberty
   *  style object (see MapStyleService) instead of a bare URL, so switching to
   *  it — or booting with it — never re-fetches the style JSON/TileJSON. */
  private async resolveStyle(style: MapStyleKey): Promise<string | StyleSpecification> {
    if (style === 'streets') return this.mapStyle.getLibertyStyle();
    return this.getStyleUrl(style);
  }

  private addPostSourceAndLayers(): void {
    if (!this.map) return;

    if (!this.map.getSource(POSTS_SOURCE)) {
      this.map.addSource(POSTS_SOURCE, {
        type: 'geojson',
        data: this.emptyPointCollection(),
        cluster: true,
        clusterMaxZoom: APP_CONSTANTS.CLUSTER_MAX_ZOOM,
        clusterRadius: APP_CONSTANTS.CLUSTER_RADIUS,
      });
    }

    if (!this.map.getSource('posts-heatmap-source')) {
      this.map.addSource('posts-heatmap-source', {
        type: 'geojson',
        data: this.emptyPointCollection(),
      });
    }

    if (!this.map.getLayer('posts-heatmap-layer')) {
      this.map.addLayer(
        {
          id: 'posts-heatmap-layer',
          type: 'heatmap',
          source: 'posts-heatmap-source',
          layout: {
            visibility: 'none',
          },
          paint: {
            'heatmap-weight': 1,
            'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 0, 1, 15, 3],
            'heatmap-color': [
              'interpolate',
              ['linear'],
              ['heatmap-density'],
              0,
              'rgba(33,102,172,0)',
              0.2,
              'rgb(103,169,207)',
              0.4,
              'rgb(209,229,240)',
              0.6,
              'rgb(253,219,199)',
              0.8,
              'rgb(239,138,98)',
              1,
              'rgb(178,24,43)',
            ],
            'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 0, 2, 15, 20],
            'heatmap-opacity': 0.8,
          },
        },
        CLUSTERS_LAYER,
      ); // insert below clusters layer if possible, else it just appends
    }

    if (!this.map.getLayer(CLUSTERS_LAYER)) {
      this.map.addLayer({
        id: CLUSTERS_LAYER,
        type: 'circle',
        source: POSTS_SOURCE,
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': [
            'step',
            ['get', 'point_count'],
            '#2b7de9',
            25,
            '#f5a623',
            100,
            '#e14b3b',
          ],
          'circle-radius': ['step', ['get', 'point_count'], 16, 25, 22, 100, 30],
          'circle-opacity': 0.88,
          'circle-stroke-width': 2,
          'circle-stroke-color': '#ffffff',
        },
      });
    }

    if (!this.map.getLayer(CLUSTER_COUNT_LAYER)) {
      this.map.addLayer({
        id: CLUSTER_COUNT_LAYER,
        type: 'symbol',
        source: POSTS_SOURCE,
        filter: ['has', 'point_count'],
        layout: {
          'text-field': ['get', 'point_count_abbreviated'],
          'text-font': ['Noto Sans Regular'],
          'text-size': 14,
        },
        paint: { 'text-color': '#ffffff' },
      });
    }

    if (!this.map.getLayer(INDIVIDUAL_POSTS_LAYER + '-bg')) {
      this.map.addLayer({
        id: INDIVIDUAL_POSTS_LAYER + '-bg',
        type: 'circle',
        source: POSTS_SOURCE,
        filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-color': '#ffffff',
          'circle-radius': 14,
          'circle-opacity': 1,
          'circle-stroke-width': 2,
          'circle-stroke-color': [
            'match',
            ['get', 'type'],
            'alert',
            '#ef4444',
            'event',
            '#8b5cf6',
            'shop',
            '#f43f5e',
            '#ff5a3d',
          ],
        },
      });
    }

    if (!this.map.getLayer(INDIVIDUAL_POSTS_LAYER)) {
      this.map.addLayer({
        id: INDIVIDUAL_POSTS_LAYER,
        type: 'symbol',
        source: POSTS_SOURCE,
        filter: ['!', ['has', 'point_count']],
        layout: {
          'text-field': [
            'match',
            ['get', 'type'],
            'alert',
            '🚨',
            'event',
            '🎉',
            'shop',
            '🛍️',
            'food',
            '🍔',
            'poll',
            '❓',
            '📍',
          ],
          'text-font': ['Noto Sans Regular'],
          'text-size': 14,
          'text-allow-overlap': true,
        },
      });
    }
  }

  private addPostAreaSourceAndLayers(): void {
    if (!this.map) return;
    if (!this.map.getSource(POST_AREA_SOURCE)) {
      this.map.addSource(POST_AREA_SOURCE, {
        type: 'geojson',
        data: this.emptyBoundaryCollection(),
      });
      this.map.addLayer({
        id: `${POST_AREA_SOURCE}-fill`,
        type: 'fill',
        source: POST_AREA_SOURCE,
        paint: { 'fill-color': AREA_COLOR, 'fill-opacity': 0.18 },
      });
      this.map.addLayer({
        id: `${POST_AREA_SOURCE}-line`,
        type: 'line',
        source: POST_AREA_SOURCE,
        paint: { 'line-color': AREA_COLOR, 'line-width': 2.5 },
      });
    }
    this.showPostArea(this.areaPost);
  }

  /** Draws the post's circle, or clears it for a pin or no post. */
  private showPostArea(post: Tag | null): void {
    this.areaPost = post;
    const area = this.pickMode() ? null : postArea(post);
    const source = this.map?.getSource(POST_AREA_SOURCE) as GeoJSONSource | undefined;
    source?.setData(area ? areaFeature(area) : this.emptyBoundaryCollection());
  }

  private fitPostArea(post: Tag, duration = 500): void {
    const area = postArea(post);
    if (area) this.map?.fitBounds(areaBounds(area), { padding: 50, maxZoom: 17, duration });
  }

  private addBoundarySourceAndLayers(): void {
    if (!this.map) return;

    if (!this.map.getSource(HOOD_SOURCE)) {
      this.map.addSource(HOOD_SOURCE, { type: 'geojson', data: this.emptyBoundaryCollection() });
    }

    if (!this.map.getLayer(HOOD_FILL_LAYER)) {
      this.map.addLayer({
        id: HOOD_FILL_LAYER,
        type: 'fill',
        source: HOOD_SOURCE,
        paint: { 'fill-color': '#007bff', 'fill-opacity': 0.1 },
      });
    }

    if (!this.map.getLayer(HOOD_LINE_LAYER)) {
      this.map.addLayer({
        id: HOOD_LINE_LAYER,
        type: 'line',
        source: HOOD_SOURCE,
        paint: { 'line-color': '#007bff', 'line-width': 2 },
      });
    }
  }

  private registerMapEvents(): void {
    if (!this.map) return;

    this.map.on('moveend', this.onMoveEnd);
    this.map.on('zoomend', this.onZoomEnd);
    this.map.on('click', this.onMapClick);
    this.map.on('click', CLUSTERS_LAYER, this.onClusterClick);
    this.map.on('click', INDIVIDUAL_POSTS_LAYER, this.onMarkerClick);
    this.map.on('mouseenter', CLUSTERS_LAYER, this.onClusterMouseEnter);
    this.map.on('mouseleave', CLUSTERS_LAYER, this.onClusterMouseLeave);
    this.map.on('mouseenter', INDIVIDUAL_POSTS_LAYER, this.onPostMouseEnter);
    this.map.on('mouseleave', INDIVIDUAL_POSTS_LAYER, this.onPostMouseLeave);
  }

  private registerViewportRequests(): void {
    this.viewportChange$
      .pipe(
        debounceTime(300),
        switchMap((query) =>
          this.fetchPostsForViewport(query).pipe(
            catchError((err: unknown) => {
              this.logger.error('Failed to load posts for viewport', err);
              this.showUserError('Could not load posts for this map area.');
              return of([]);
            }),
          ),
        ),
        takeUntil(this.destroy$),
      )
      .subscribe((posts) => this.updatePostSource(posts));
  }

  /** Live suggestions for the "search a place" pick-mode search bar. */
  private registerPlaceSuggestions(): void {
    this.placeQuery$
      .pipe(
        map((q) => q.trim()),
        distinctUntilChanged(),
        debounceTime(300),
        switchMap((q) => {
          if (q.length < 3) return of<NominatimSearchResult[]>([]);
          return this.http
            .get<
              NominatimSearchResult[]
            >(`/api/nominatim/boundary?limit=10&q=${encodeURIComponent(q)}`)
            .pipe(catchError(() => of<NominatimSearchResult[]>([])));
        }),
        map((results) => this.dedupePlaceResults(results)),
        takeUntil(this.destroy$),
      )
      .subscribe((results) => this.placeSuggestions.set(results.slice(0, 8)));
  }

  /** Nominatim sometimes returns the same place twice (e.g. a node and the
   *  way/relation for the same spot) with an identical full address — collapse
   *  those so the list doesn't show "4 similar" entries the user can't tell apart. */
  private dedupePlaceResults(results: NominatimSearchResult[]): NominatimSearchResult[] {
    const seen = new globalThis.Set<string>();
    return results.filter((r) => {
      const key = `${this.placeSuggestionName(r)}|${this.placeSuggestionDetail(r)}`.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  /** Bound to the centered place-search input's `(input)` event. */
  onPlaceQueryInput(value: string): void {
    this.placeQuery$.next(value);
  }

  /** Full address (district, state, country) so identically-named places —
   *  e.g. more than one "Kochi" — are told apart. */
  placeSuggestionDetail(result: NominatimSearchResult): string {
    const a = result.address;
    if (!a) return '';
    const district =
      a['state_district'] || a['county'] || a['city_district'] || a['city'] || a['town'] || '';
    return [district, a['state'], a['country']].filter(Boolean).join(', ');
  }

  placeSuggestionName(result: NominatimSearchResult): string {
    return result.display_name?.split(',')[0]?.trim() || 'Unknown place';
  }

  selectPlaceSuggestion(result: NominatimSearchResult): void {
    this.applyPlaceSelection(result);
  }

  private registerLivePosts(): void {
    this.tagRepo
      .liveTags()
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (post) => {
          if (
            !this.map ||
            !this.postIsInsideViewport(post) ||
            !this.isCurrent(post) ||
            !this.matchesActiveFilters(post as MapPost)
          )
            return;
          this.postsCache.clear();
          this.updatePostSource([post as MapPost, ...this.currentPosts]);
          this.toast.show('New nearby tag just landed.', 'success');
        },
      });
    this.tagRepo
      .liveTagUpdates()
      .pipe(takeUntil(this.destroy$))
      .subscribe((post) => {
        if (!this.map) return;
        const key = this.social.postKey(post);
        const others = this.currentPosts.filter((item) => this.social.postKey(item) !== key);
        const inView = this.postIsInsideViewport(post);
        if (!inView && others.length === this.currentPosts.length) return;
        this.postsCache.clear();
        // An update can also end, unpublish or move a post, so its old marker always goes first.
        this.updatePostSource(inView ? [post as MapPost, ...others] : others);
      });
  }

  private fetchPostsForViewport(query: MapViewportQuery) {
    const key = `${query.west.toFixed(2)},${query.south.toFixed(2)},${query.east.toFixed(2)},${query.north.toFixed(2)}`;
    const cached = this.postsCache.get(key);
    if (cached && Date.now() - cached.ts < HoodPage.POSTS_CACHE_TTL) {
      return of(cached.posts.filter((p) => this.matchesCountryMode(p)));
    }
    return this.tagRepo
      .getInBounds({
        minLng: query.west,
        minLat: query.south,
        maxLng: query.east,
        maxLat: query.north,
      })
      .pipe(
        map((tags) => {
          const posts = tags as MapPost[];
          this.setInCache(this.postsCache, key, { posts, ts: Date.now() });
          return posts.filter((p) => this.matchesActiveFilters(p));
        }),
      );
  }

  private loadVisiblePosts(): void {
    if (!this.map) return;
    const b = this.map.getBounds();
    this.viewportChange$.next({
      west: b.getWest(),
      south: b.getSouth(),
      east: b.getEast(),
      north: b.getNorth(),
      zoom: this.map.getZoom(),
      hoodId: this.hood().id,
    });
  }

  private updatePostSource(posts: MapPost[]): void {
    const source = this.map?.getSource(POSTS_SOURCE) as GeoJSONSource | undefined;
    const heatmapSource = this.map?.getSource('posts-heatmap-source') as GeoJSONSource | undefined;
    // Single gate for markers, clusters, heatmap and counts, whatever the source (server, cache,
    // preload or realtime), using the same lifetime rule as the feed.
    this.currentPosts = posts.filter(
      (post) => this.isCurrent(post) && this.matchesActiveFilters(post),
    );
    this.visibleMapPosts.set(this.currentPosts);
    const geoJson = this.convertPostsToGeoJson(this.currentPosts);
    source?.setData(geoJson);
    heatmapSource?.setData(geoJson);
  }

  private convertPostsToGeoJson(posts: MapPost[]): FeatureCollection<Point, MapPostProperties> {
    return {
      type: 'FeatureCollection',
      features: posts
        .filter((p): p is typeof p & { lat: number; lng: number } =>
          this.isValidCoordinate(p.lat, p.lng),
        )
        .map((p, i) => ({
          type: 'Feature',
          properties: {
            id: p.id ?? `${p.userId}-${p.createdAt}-${i}`,
            title: p.title ?? p.highlight ?? '',
            type: p.type ?? p.tag ?? '',
            imageUrl: p.imageUrl ?? p.images?.[0] ?? '',
            hoodId: p.hoodId ?? '',
            username: p.username ?? '',
          },
          geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
        })),
    };
  }

  private async setBoundary(name: string, fitToBoundary: boolean): Promise<void> {
    if (!this.map) return;
    try {
      const boundary = await this.getPlaceBoundary(name);
      if (!boundary) return;
      this.updateBoundarySource(boundary.geometry, name);
      if (fitToBoundary) this.fitBoundary(boundary.bounds);
    } catch {
      this.showUserError('Could not load the neighbourhood boundary.');
    }
  }

  private async getPlaceBoundary(name: string): Promise<PlaceBoundary | null> {
    const key = name.trim().toLowerCase();
    const cached = this.boundaryCache.get(key);
    if (cached) return cached;
    const boundary = await Utils.getPlaceBoundary(name);
    if (boundary) {
      this.setInCache(this.boundaryCache, key, boundary);
      writeLocalStorage(this.BOUNDARY_CACHE_KEY, Array.from(this.boundaryCache.entries()));
    }
    return boundary;
  }

  private updateBoundarySource(geometry: HoodBoundaryGeometry, name: string): void {
    const source = this.map?.getSource(HOOD_SOURCE) as GeoJSONSource | undefined;
    source?.setData({
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: { name }, geometry }],
    } satisfies FeatureCollection<HoodBoundaryGeometry>);
  }

  private fitBoundary(bounds: LngLatBoundsLike): void {
    this.map?.fitBounds(bounds, { padding: 32, duration: 450, maxZoom: 14 });
  }

  private applyGeocodingResult(res: NominatimSearchResult[], q: string): void {
    this.isSearching.set(false);
    if (!res.length) {
      this.showUserError('Location not found.');
      return;
    }

    const first = res[0];
    if (!first) return;
    const lat = Number.parseFloat(first.lat);
    const lng = Number.parseFloat(first.lon);
    if (!this.isValidCoordinate(lat, lng)) {
      this.showUserError('The selected location has invalid coordinates.');
      return;
    }

    if (this.placePickMode()) {
      this.applyPlaceSelection(first);
      return;
    }

    const hood = new Hood({ name: q, coords: { lat, lng } });
    this.store.dispatch(setUserPreference({ pref: { hood, mapZoom: 13 } }));
    this.showFirstRunHoodPrompt.set(false);
    this.telemetry.track('activation.hood-selected', { hoodId: hood.name });
    this.map?.flyTo({ center: [lng, lat], zoom: 13, essential: true });
    this.enableLocationSelection();
    this.setTemporaryMarker(lng, lat);
    this.state.updateCoordinates(lat, lng);
    this.state.updateText(first.display_name ?? q);
    this.loadVisiblePosts();

    // Extract boundary from the same search result — no extra API call needed.
    this.setBoundaryFromResult(first, q);
  }

  /** Applies one chosen search result in "search a place" pick mode — used
   *  both for the top hit on Enter and for a tapped suggestion. Shows the
   *  result's full address (not just the raw query) so the confirm banner
   *  makes clear which same-named place was picked. */
  private applyPlaceSelection(result: NominatimSearchResult): void {
    const lat = Number.parseFloat(result.lat);
    const lng = Number.parseFloat(result.lon);
    if (!this.isValidCoordinate(lat, lng)) {
      this.showUserError('The selected location has invalid coordinates.');
      return;
    }

    const label = result.display_name || 'Selected place';
    this.map?.flyTo({ center: [lng, lat], zoom: 13, essential: true });
    this.state.updateCoordinates(lat, lng);
    this.state.updateText(label);
    if (result.address) {
      this.state.updateRegion(result.address['state'] ?? '', result.address['country'] ?? '');
    }
    this.locationPicked.set(true);
    this.placeSuggestions.set([]);
    this.loadVisiblePosts();
    this.setBoundaryFromResult(result, label);
  }

  private setBoundaryFromResult(place: NominatimSearchResult, name: string): void {
    const bounds = Utils.getBoundsFromBoundingBox(place.boundingbox);
    if (!bounds) return;

    let geometry: HoodBoundaryGeometry;
    if (
      place.geojson &&
      (place.geojson.type === 'Polygon' || place.geojson.type === 'MultiPolygon')
    ) {
      geometry = Utils.simplifyBoundary(place.geojson as HoodBoundaryGeometry);
    } else {
      geometry = Utils.createRectangleGeometry(place.boundingbox);
    }

    this.updateBoundarySource(geometry, name);
    this.fitBoundary(bounds);

    // Also store in the dedicated boundary cache so style.load / refresh can reuse it.
    const key = name.trim().toLowerCase();
    this.setInCache(this.boundaryCache, key, { geometry, bounds });
    writeLocalStorage(this.BOUNDARY_CACHE_KEY, Array.from(this.boundaryCache.entries()));
  }

  private syncSelectedZoom(): void {
    const zoom = this.map?.getZoom();
    if (zoom === undefined) return;
    this.selected.set(
      ZOOM_LEVELS.reduce((n, v) => (Math.abs(v - zoom) < Math.abs(n - zoom) ? v : n)),
    );
  }

  private matchesCountryMode(post: MapPost): boolean {
    if (!this.countryMode()) return true;
    const selected = this.hood().country || 'India';
    if (post.country) return post.country.toLowerCase() === selected.toLowerCase();
    // No position and no stated country: cannot be placed in a country, keep it visible in lists.
    if (post.lat === null || post.lng === null) return true;
    return this.isInCountryBounds(post.lat, post.lng, selected);
  }

  private matchesActiveFilters(post: MapPost): boolean {
    if (post.tag === 'bulletin') return false;
    if (this.platform.isBlocked(post.userId)) return false;
    if (!this.matchesCountryMode(post)) return false;
    const categories = this.selectedMapCategories();
    return categories.length === 0 || categories.includes(post.tag || '');
  }

  private isCurrent(post: Tag): boolean {
    return (!post.publishStatus || post.publishStatus === 'published') && isPostLive(post);
  }

  /** Takes a post off the map when it ends while the map is open. */
  private watchExpiry(): void {
    if (typeof window === 'undefined') return;
    interval(EXPIRY_CHECK_MS)
      .pipe(takeUntil(this.destroy$))
      .subscribe(() => {
        if (this.currentPosts.some((post) => !this.isCurrent(post)))
          this.updatePostSource(this.currentPosts);
      });
  }

  private postIsInsideViewport(post: Tag): boolean {
    const b = this.map?.getBounds();
    if (!b || post.lat === null || post.lng === null) return false;
    return (
      post.lng >= b.getWest() &&
      post.lng <= b.getEast() &&
      post.lat >= b.getSouth() &&
      post.lat <= b.getNorth()
    );
  }

  private isInCountryBounds(lat: number, lng: number, country: string): boolean {
    const key = country.trim().toLowerCase();
    const bounds = COUNTRY_BOUNDS[key];
    if (!bounds) return true;
    return (
      lat >= bounds.minLat && lat <= bounds.maxLat && lng >= bounds.minLng && lng <= bounds.maxLng
    );
  }

  private enableLocationSelection(): void {
    this.locationSelectionEnabled = true;
    this.setCursorForMode();
  }
  private disableLocationSelection(): void {
    this.locationSelectionEnabled = false;
    this.setCursorForMode();
  }

  private handleMapClick(event: MapMouseEvent): void {
    // A click on a marker also lands here first, and then draws its own circle.
    this.showPostArea(null);
    if (!this.locationSelectionEnabled) return;
    const { lng, lat } = event.lngLat;
    if (!this.isValidCoordinate(lat, lng)) return;
    this.ngZone.run(() => {
      this.setTemporaryMarker(lng, lat);
      this.state.updateCoordinates(lat, lng);
      this.getAddressFromCoords(lat, lng);
      if (this.pickMode()) this.locationPicked.set(true);
    });
  }

  donePickingLocation(): void {
    if (this.locationPicked()) {
      this.state.locationType.set(this.placePickMode() ? 'place' : 'pinpoint');
    }
    void this.router.navigate(['/post']);
  }

  private async handleClusterClick(event: MapLayerMouseEvent): Promise<void> {
    if (!this.map) return;
    const feature = event.features?.[0] as Feature<Point, ClusterFeatureProperties> | undefined;
    if (!feature) return;
    const clusterId = feature.properties?.cluster_id;
    const [lng, lat] = feature.geometry.coordinates;
    if (clusterId === undefined || lng === undefined || lat === undefined) return;
    const source = this.map.getSource(POSTS_SOURCE) as GeoJSONSource | undefined;
    if (!source) return;
    const zoom = await source.getClusterExpansionZoom(clusterId);
    this.map.easeTo({ center: [lng, lat], zoom, duration: 600 });
  }

  private handleMarkerClick(event: MapLayerMouseEvent): void {
    if (!this.map || !this.maplibre) return;
    const feature = event.features?.[0] as Feature<Point, MapPostProperties> | undefined;
    if (!feature) return;
    this.ngZone.run(() => {
      const id = feature.properties.id;
      if (id) {
        const post = this.currentPosts.find((p) => (p.id ?? `${p.userId}-${p.createdAt}`) === id);
        if (post) {
          this.workspace.selectPost(post);
          this.showPostArea(post);
          this.fitPostArea(post);
        }
      }

      const [lng, lat] = feature.geometry.coordinates;
      if (lng === undefined || lat === undefined) return;
      const title = feature.properties.title || 'Tag post';
      const username = feature.properties.username ? ` by ${feature.properties.username}` : '';
      const container = document.createElement('div');
      const strongEl = document.createElement('strong');
      strongEl.textContent = title;
      const brEl = document.createElement('br');
      const spanEl = document.createElement('span');
      spanEl.textContent = `${feature.properties.type}${username}`;
      container.appendChild(strongEl);
      container.appendChild(brEl);
      container.appendChild(spanEl);

      this.markerPopup?.remove();
      this.markerPopup = new this.maplibre!.Popup({ closeButton: true, offset: 12 })
        .setLngLat([lng, lat])
        .setDOMContent(container)
        .addTo(this.map!);
    });
  }

  private setTemporaryMarker(lng: number, lat: number): void {
    if (!this.map || !this.maplibre) return;
    if (!this.temporaryMarker) {
      // setLngLat MUST be called before addTo — MapLibre projects the marker
      // position inside addTo() and throws if no lngLat has been set yet.
      this.temporaryMarker = new this.maplibre.Marker({
        draggable: true,
        element: this.createTemporaryMarkerElement(),
      })
        .setLngLat([lng, lat])
        .addTo(this.map);

      this.temporaryMarker.on('dragend', () => {
        const lngLat = this.temporaryMarker?.getLngLat();
        if (!lngLat || !this.isValidCoordinate(lngLat.lat, lngLat.lng)) return;
        this.ngZone.run(() => {
          this.state.updateCoordinates(lngLat.lat, lngLat.lng);
          this.getAddressFromCoords(lngLat.lat, lngLat.lng);
        });
      });
    }
    this.temporaryMarker.setLngLat([lng, lat]);
  }

  private createTemporaryMarkerElement(): HTMLElement {
    const el = document.createElement('img');
    el.src = 'assets/icons/loc-pin.svg';
    el.alt = 'Selected location';
    el.className = 'selected-location-marker';
    return el;
  }

  private setCursor(cursor: string): void {
    const canvas = this.map?.getCanvas();
    if (canvas) canvas.style.cursor = cursor;
  }

  private setCursorForMode(): void {
    this.setCursor(this.locationSelectionEnabled ? 'crosshair' : '');
  }

  private setLayerVisibility(layerIds: string[], visible: boolean): void {
    if (!this.map) return;
    for (const id of layerIds) {
      if (this.map.getLayer(id)) {
        this.map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
      }
    }
  }

  private isValidCoordinate(lat: number | null, lng: number | null): boolean {
    if (lat === null || lng === null) return false;
    return (
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      lat >= -90 &&
      lat <= 90 &&
      lng >= -180 &&
      lng <= 180
    );
  }

  private emptyPointCollection(): FeatureCollection<Point, MapPostProperties> {
    return { type: 'FeatureCollection', features: [] };
  }

  private emptyBoundaryCollection(): FeatureCollection<HoodBoundaryGeometry> {
    return { type: 'FeatureCollection', features: [] };
  }

  private showUserError(message: string): void {
    this.ngZone.run(() => this.toast.show(message, 'danger'));
  }

  private supportsWebGl(): boolean {
    try {
      const canvas = document.createElement('canvas');
      return !!(canvas.getContext('webgl2') || canvas.getContext('webgl'));
    } catch {
      return false;
    }
  }

  private getStyleUrl(style: MapStyleKey): string {
    const key = environment.mapTilerApiKey;
    const urls: Record<MapStyleKey, string> = {
      // OpenFreeMap Liberty — a clean, Google-Maps-like OSM vector style
      // (light roads, subtle buildings, green parks, light-blue water),
      // free and keyless, so it doesn't consume the MapTiler quota.
      streets: 'https://tiles.openfreemap.org/styles/liberty',
      satellite: `https://api.maptiler.com/maps/satellite/style.json?key=${key}`,
      hybrid: `https://api.maptiler.com/maps/hybrid/style.json?key=${key}`,
      outdoor: `https://api.maptiler.com/maps/outdoor-v2/style.json?key=${key}`,
    };
    return urls[style];
  }

  /** Detaches the map for pooled reuse instead of destroying it — see
   *  MapInstancePoolService. Every listener bound in initializeMap()/
   *  registerMapEvents() must be unbound here with the exact same function
   *  reference, or the pooled map keeps calling back into this dead
   *  component instance after it's reused by a fresh one. */
  private cleanupMap(): void {
    this.disableLocationSelection();
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    this.temporaryMarker?.remove();
    this.temporaryMarker = undefined;
    this.markerPopup?.remove();
    this.markerPopup = undefined;

    if (!this.map) return;

    this.map.off('style.load', this.onStyleLoad);
    this.map.off('error', this.onMapError);
    this.map.off('moveend', this.onMoveEnd);
    this.map.off('zoomend', this.onZoomEnd);
    this.map.off('click', this.onMapClick);
    this.map.off('click', CLUSTERS_LAYER, this.onClusterClick);
    this.map.off('click', INDIVIDUAL_POSTS_LAYER, this.onMarkerClick);
    this.map.off('mouseenter', CLUSTERS_LAYER, this.onClusterMouseEnter);
    this.map.off('mouseleave', CLUSTERS_LAYER, this.onClusterMouseLeave);
    this.map.off('mouseenter', INDIVIDUAL_POSTS_LAYER, this.onPostMouseEnter);
    this.map.off('mouseleave', INDIVIDUAL_POSTS_LAYER, this.onPostMouseLeave);

    this.mapPool.put(HoodPage.POOL_KEY, {
      map: this.map,
      container: this.map.getContainer() as HTMLDivElement,
    });
    this.map = undefined;
    this.mapInitialized = false;
  }
}

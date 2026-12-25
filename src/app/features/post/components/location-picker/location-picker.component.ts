import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Input,
  NgZone,
  OnDestroy,
  PLATFORM_ID,
  ViewChild,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import type * as Maptiler from '@maptiler/sdk';
import { environment } from '../../../../environments/environment';
import { Store } from '@ngrx/store';
import { SharedStateService } from '../../../../core/services/shared-state.service';
import {
  AREA_COLOR,
  AreaCircle,
  DEFAULT_RADIUS_M,
  MAX_RADIUS_M,
  MIN_RADIUS_M,
  areaBounds,
  areaFeature,
  bearingTo,
  clampRadius,
  distanceM,
  edgePoint,
  formatDiameter,
} from '../../../../shared/utils/area.util';
import { selectHood } from '../../../../store/user-preferences/user-preference.selectors';

interface PlaceResult {
  shortName: string;
  displayName: string;
  lat: number;
  lng: number;
}

/** Initial view only (India) when there is no selected location and no hood coordinates.
 *  It is never written to SharedStateService as the user's selection. */
const INDIA_CENTER: [number, number] = [78.9629, 20.5937]; // [lng, lat]
const INDIA_ZOOM = 5;
const HOOD_ZOOM = 12;
const AREA_SOURCE = 'picker-area';
/** Below this zoom the map shows a region, so an area dropped on its centre would be a random spot. */
const MIN_AREA_START_ZOOM = 10;
/** A shorter drag is treated as a tap. */
const MIN_DRAW_PX = 8;

/** Shared across instances so the SDK chunk is fetched/evaluated once. */
let sdkPromise: Promise<typeof import('@maptiler/sdk')> | undefined;

/**
 * Inline "Uber/Rapido-style" location picker: a fixed center pin over a
 * draggable map. Whatever sits under the pin when the map stops moving is
 * written to SharedStateService. Search expands inline over the map.
 *
 * "Area" swaps the pin for a circle that can be drawn, moved and resized. It is
 * a draft until the user taps OK; only then is it written to SharedStateService.
 */
@Component({
  selector: 'app-location-picker',
  standalone: true,
  templateUrl: './location-picker.component.html',
  styleUrls: ['./location-picker.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LocationPickerComponent implements AfterViewInit, OnDestroy {
  @ViewChild('mapEl', { static: true }) mapEl!: ElementRef<HTMLDivElement>;
  @ViewChild('searchInput') searchInput?: ElementRef<HTMLInputElement>;

  readonly shared = inject(SharedStateService);
  private readonly zone = inject(NgZone);
  private readonly hood = inject(Store).selectSignal(selectHood);
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));

  readonly moving = signal(false);
  readonly resolving = signal(false);
  readonly locating = signal(false);
  readonly searchOpen = signal(false);
  readonly searchQuery = signal('');
  readonly searching = signal(false);
  readonly results = signal<PlaceResult[]>([]);

  readonly mapReady = signal(false);
  readonly drawing = signal(false);
  readonly areaHint = signal(false);
  /** The circle being edited; null when nothing is waiting for OK. */
  private readonly draft = signal<AreaCircle | null>(null);
  readonly areaEditing = computed(() => this.draft() !== null);
  /** The circle on the map: the one being edited, otherwise the saved one. */
  readonly area = computed<AreaCircle | null>(() => {
    const draft = this.draft();
    if (draft) return draft;
    const c = this.shared.coordinates();
    const radiusM = this.shared.radiusM();
    return c && radiusM ? { lat: c[0], lng: c[1], radiusM } : null;
  });
  readonly minDiameter = MIN_RADIUS_M * 2;
  readonly maxDiameter = MAX_RADIUS_M * 2;
  readonly formatDiameter = formatDiameter;

  private sdk?: typeof import('@maptiler/sdk');
  private moveHandle?: Maptiler.Marker;
  private sizeHandle?: Maptiler.Marker;
  /** Which side of the circle the size handle sits on (90 = right). */
  private handleBearing = 90;
  private drawStart: { x: number; y: number; previous: AreaCircle } | null = null;

  private map?: Maptiler.Map;
  private reverseAbort?: AbortController;
  private searchAbort?: AbortController;
  private searchDebounce?: ReturnType<typeof setTimeout>;

  /** The parent mounts this off-screen during Details so the map preloads;
   *  once it becomes visible, re-measure the container. */
  @Input() set visible(v: boolean) {
    if (v) {
      requestAnimationFrame(() => {
        this.map?.resize();
        this.fitArea(false);
      });
    } else {
      this.closeSearch();
      this.draft.set(null);
      this.drawing.set(false);
    }
  }

  constructor() {
    effect(() => {
      this.area();
      this.renderArea();
    });
  }

  async ngAfterViewInit(): Promise<void> {
    if (!this.isBrowser || !environment.mapTilerApiKey) return;
    const sdk = await (sdkPromise ??= import('@maptiler/sdk'));
    if (this.destroyed) return;
    this.sdk = sdk;
    sdk.config.apiKey = environment.mapTilerApiKey;

    // Priority: selected location → user's hood (from store, no extra request) → India.
    // No geolocation call here: device location is requested only via locateMe().
    const c = this.shared.coordinates();
    const h = this.hood()?.coords;
    const hasHood =
      !!h && Number.isFinite(h.lat) && Number.isFinite(h.lng) && (h.lat !== 0 || h.lng !== 0);
    const center: [number, number] = c ? [c[1], c[0]] : hasHood ? [h!.lng, h!.lat] : INDIA_CENTER;
    const zoom = c ? 16 : hasHood ? HOOD_ZOOM : INDIA_ZOOM;

    this.zone.runOutsideAngular(() => {
      this.map = new sdk.Map({
        container: this.mapEl.nativeElement,
        style: `https://api.maptiler.com/maps/streets-v4/style.json?key=${environment.mapTilerApiKey}`,
        center,
        zoom,
        dragRotate: false,
        pitchWithRotate: false,
        // One-finger drag pans the map; page scroll still works around it.
        cooperativeGestures: false,
        attributionControl: { compact: true },
        navigationControl: false,
        geolocateControl: false,
      });
      this.map.touchZoomRotate.disableRotation();
      this.map.on('style.load', () => {
        this.mapReady.set(true);
        this.renderArea();
        this.fitArea(false);
      });
      this.map.on('movestart', () => this.zone.run(() => this.moving.set(true)));
      this.map.on('moveend', (e: { userMove?: boolean; originalEvent?: unknown }) => {
        this.zone.run(() => this.moving.set(false));
        // Only user drags / programmatic flyTo with userMove flag update the pin.
        // A saved or edited area stays where it is while the map is panned.
        if ((e.originalEvent || e.userMove) && !this.area()) void this.commitCenter();
      });
    });
  }

  private destroyed = false;

  ngOnDestroy(): void {
    this.destroyed = true;
    clearTimeout(this.searchDebounce);
    this.reverseAbort?.abort();
    this.searchAbort?.abort();
    this.map?.remove();
  }

  // ── Current location ──────────────────────────────────────────────────────

  locateMe(): void {
    if (!navigator.geolocation) return;
    this.locating.set(true);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        this.locating.set(false);
        this.flyTo(coords.latitude, coords.longitude);
      },
      () => {
        this.locating.set(false);
        // Permission denied / unavailable: keep the fallback map; user picks manually.
      },
      { timeout: 10000, maximumAge: 60000, enableHighAccuracy: true },
    );
  }

  private flyTo(lat: number, lng: number, label?: string): void {
    if (!this.map) return;
    this.areaHint.set(false);
    const area = this.area();
    if (area) {
      const moved = { ...area, lat, lng };
      if (this.areaEditing()) this.draft.set(moved);
      else void this.commit(lat, lng, area.radiusM);
      this.fitArea();
      return;
    }
    this.map.flyTo({ center: [lng, lat], zoom: 16, duration: 700 }, { userMove: true });
    if (label) this.shared.updateText(label);
  }

  // ── Area ──────────────────────────────────────────────────────────────────

  /** Opens the area pane with the saved circle, or a new one where the pin is. */
  startArea(): void {
    if (!this.map || this.areaEditing()) return;
    this.closeSearch();
    const saved = this.area();
    if (!saved && this.map.getZoom() < MIN_AREA_START_ZOOM) {
      this.areaHint.set(true);
      return;
    }
    const { lat, lng } = this.map.getCenter();
    this.handleBearing = 90;
    this.draft.set(saved ?? { lat, lng, radiusM: DEFAULT_RADIUS_M });
    this.fitArea();
  }

  /** Back to an ordinary pin, placed at the circle's centre. */
  usePin(): void {
    const area = this.area();
    if (!area) return;
    this.closeArea();
    void this.commit(area.lat, area.lng, null);
    this.map?.easeTo({ center: [area.lng, area.lat], duration: 300 });
  }

  confirmArea(): void {
    const area = this.draft();
    if (!area) return;
    void this.commit(area.lat, area.lng, area.radiusM);
    this.closeArea();
    this.fitArea();
  }

  cancelArea(): void {
    this.closeArea();
    if (this.area()) {
      this.fitArea();
      return;
    }
    const c = this.shared.coordinates();
    if (c) this.map?.easeTo({ center: [c[1], c[0]], duration: 300 });
  }

  private closeArea(): void {
    this.draft.set(null);
    this.drawing.set(false);
    this.drawStart = null;
  }

  onDiameterInput(value: string): void {
    this.resizeArea(Number(value) / 2);
  }

  private resizeArea(radiusM: number): void {
    this.draft.update((area) => area && { ...area, radiusM: clampRadius(radiusM) });
  }

  fitArea(animate = true): void {
    const area = this.area();
    if (!area) return;
    this.map?.fitBounds(areaBounds(area), {
      // Room for the hint above and the map credit below, so neither covers the size handle.
      padding: { top: 48, bottom: 58, left: 40, right: 40 },
      maxZoom: 18,
      duration: animate ? 350 : 0,
    });
  }

  // Drawing: press where the centre should be and drag outwards; a tap only moves the circle.

  onDrawStart(e: PointerEvent): void {
    const area = this.draft();
    if (!area || !e.isPrimary) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    this.drawStart = { x: e.offsetX, y: e.offsetY, previous: area };
  }

  onDrawMove(e: PointerEvent): void {
    const start = this.drawStart;
    if (!start || !this.map || !e.isPrimary) return;
    if (Math.hypot(e.offsetX - start.x, e.offsetY - start.y) < MIN_DRAW_PX) return;
    const center = this.map.unproject([start.x, start.y]);
    const edge = this.map.unproject([e.offsetX, e.offsetY]);
    this.handleBearing = bearingTo(center.lat, center.lng, edge.lat, edge.lng);
    const radiusM = clampRadius(distanceM(center.lat, center.lng, edge.lat, edge.lng));
    this.draft.set({ lat: center.lat, lng: center.lng, radiusM });
  }

  onDrawEnd(e: PointerEvent): void {
    const start = this.drawStart;
    if (!start || !this.map || !e.isPrimary) return;
    if (this.draft() === start.previous) {
      const { lat, lng } = this.map.unproject([start.x, start.y]);
      this.draft.set({ ...start.previous, lat, lng });
    }
    this.drawStart = null;
    this.drawing.set(false);
    this.fitArea();
  }

  /** The browser took the gesture over: put the circle back. */
  onDrawCancel(): void {
    if (this.drawStart) this.draft.set(this.drawStart.previous);
    this.drawStart = null;
  }

  private renderArea(): void {
    const map = this.map;
    if (!map || !this.mapReady()) return;
    const area = this.area();
    const data = area ? areaFeature(area) : { type: 'FeatureCollection' as const, features: [] };
    const source = map.getSource(AREA_SOURCE) as Maptiler.GeoJSONSource | undefined;
    if (source) {
      source.setData(data);
    } else {
      map.addSource(AREA_SOURCE, { type: 'geojson', data });
      map.addLayer({
        id: `${AREA_SOURCE}-fill`,
        type: 'fill',
        source: AREA_SOURCE,
        paint: { 'fill-color': AREA_COLOR, 'fill-opacity': 0.18 },
      });
      map.addLayer({
        id: `${AREA_SOURCE}-line`,
        type: 'line',
        source: AREA_SOURCE,
        paint: { 'line-color': AREA_COLOR, 'line-width': 2.5 },
      });
    }
    this.renderHandles(this.areaEditing() ? area : null);
  }

  private renderHandles(area: AreaCircle | null): void {
    if (!area) {
      this.moveHandle?.remove();
      this.sizeHandle?.remove();
      this.moveHandle = this.sizeHandle = undefined;
      return;
    }
    const center: [number, number] = [area.lng, area.lat];
    const edge = edgePoint(area, this.handleBearing);
    if (this.moveHandle && this.sizeHandle) {
      this.moveHandle.setLngLat(center);
      this.sizeHandle.setLngLat(edge);
      return;
    }
    this.moveHandle = this.createHandle('bi-arrows-move', 'Drag to move the area', center);
    this.sizeHandle = this.createHandle('bi-arrows-angle-expand', 'Drag to resize the area', edge);
    this.moveHandle.on('drag', () => {
      const { lat, lng } = this.moveHandle!.getLngLat();
      this.draft.update((a) => a && { ...a, lat, lng });
    });
    this.sizeHandle.on('drag', () => {
      const a = this.draft();
      if (!a) return;
      const { lat, lng } = this.sizeHandle!.getLngLat();
      this.handleBearing = bearingTo(a.lat, a.lng, lat, lng);
      this.resizeArea(distanceM(a.lat, a.lng, lat, lng));
      // At a size limit the circle does not change, but the handle must go back to its edge.
      this.sizeHandle!.setLngLat(edgePoint(this.draft()!, this.handleBearing));
    });
    for (const handle of [this.moveHandle, this.sizeHandle]) {
      handle.on('dragend', () => this.fitArea());
    }
  }

  private createHandle(icon: string, label: string, at: [number, number]): Maptiler.Marker {
    const element = document.createElement('div');
    element.className = 'lp-handle';
    element.title = label;
    element.innerHTML = `<i class="bi ${icon}" aria-hidden="true"></i>`;
    return new this.sdk!.Marker({ element, draggable: true }).setLngLat(at).addTo(this.map!);
  }

  // ── Save the location and reverse geocode its centre ──────────────────────

  private async commitCenter(): Promise<void> {
    if (!this.map) return;
    const { lat, lng } = this.map.getCenter();
    await this.commit(lat, lng, null);
  }

  private async commit(lat: number, lng: number, radiusM: number | null): Promise<void> {
    const before = this.shared.coordinates();
    this.shared.updateCoordinates(lat, lng, radiusM);
    // Only the size changed: the place name is still right.
    if (before?.[0] === lat && before[1] === lng && this.shared.text()) return;
    this.shared.locationType.set('pinpoint');
    this.resolving.set(true);

    this.reverseAbort?.abort();
    const ctrl = new AbortController();
    this.reverseAbort = ctrl;
    try {
      const res = await fetch(`/api/nominatim/reverse?lat=${lat}&lon=${lng}`, {
        signal: ctrl.signal,
      });
      const data = res.ok
        ? ((await res.json()) as { display_name?: string; address?: Record<string, string> })
        : null;
      if (ctrl.signal.aborted) return;
      const a = data?.address ?? {};
      this.shared.updateText(
        a['neighbourhood'] ||
          a['suburb'] ||
          a['city_district'] ||
          a['city'] ||
          a['town'] ||
          a['village'] ||
          data?.display_name?.split(',')[0]?.trim() ||
          'Pinned location',
      );
      this.shared.updateRegion(a['state'] ?? '', a['country'] ?? '');
    } catch {
      if (!ctrl.signal.aborted) this.shared.updateText('Pinned location');
    } finally {
      if (!ctrl.signal.aborted) this.resolving.set(false);
    }
  }

  // ── Search overlay ────────────────────────────────────────────────────────

  openSearch(): void {
    this.searchOpen.set(true);
    setTimeout(() => this.searchInput?.nativeElement.focus());
  }

  closeSearch(): void {
    this.searchOpen.set(false);
    this.searchQuery.set('');
    this.results.set([]);
  }

  onSearchInput(value: string): void {
    this.searchQuery.set(value);
    clearTimeout(this.searchDebounce);
    const q = value.trim();
    if (q.length < 2) {
      this.results.set([]);
      this.searching.set(false);
      return;
    }
    this.searching.set(true);
    this.searchDebounce = setTimeout(() => void this.search(q), 350);
  }

  private async search(q: string): Promise<void> {
    this.searchAbort?.abort();
    const ctrl = new AbortController();
    this.searchAbort = ctrl;
    try {
      const res = await fetch(`/api/nominatim/search?q=${encodeURIComponent(q)}`, {
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error('search failed');
      const places = (await res.json()) as Array<{
        display_name: string;
        name: string;
        lat: string;
        lon: string;
      }>;
      if (q !== this.searchQuery().trim()) return;
      this.results.set(
        places.slice(0, 8).map((p) => ({
          displayName: p.display_name,
          shortName: p.name || p.display_name.split(',')[0] || p.display_name,
          lat: parseFloat(p.lat),
          lng: parseFloat(p.lon),
        })),
      );
    } catch {
      if (!ctrl.signal.aborted) this.results.set([]);
    } finally {
      if (!ctrl.signal.aborted) this.searching.set(false);
    }
  }

  /** Enter must not submit the surrounding post form — pick the top result instead. */
  onSearchEnter(e: Event): void {
    e.preventDefault();
    const first = this.results()[0];
    if (first) this.pickResult(first);
  }

  pickResult(r: PlaceResult): void {
    this.closeSearch();
    // Pin follows the map; moveend reverse-geocodes and saves the new spot.
    this.flyTo(r.lat, r.lng, r.shortName);
  }
}

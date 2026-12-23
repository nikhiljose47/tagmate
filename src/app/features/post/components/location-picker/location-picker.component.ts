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
  inject,
  signal,
} from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import type * as Maptiler from '@maptiler/sdk';
import { environment } from '../../../../environments/environment';
import { Store } from '@ngrx/store';
import { SharedStateService } from '../../../../core/services/shared-state.service';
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

/** Shared across instances so the SDK chunk is fetched/evaluated once. */
let sdkPromise: Promise<typeof import('@maptiler/sdk')> | undefined;

/**
 * Inline "Uber/Rapido-style" location picker: a fixed center pin over a
 * draggable map. Whatever sits under the pin when the map stops moving is
 * written to SharedStateService. Search expands inline over the map.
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

  private map?: Maptiler.Map;
  private reverseAbort?: AbortController;
  private searchAbort?: AbortController;
  private searchDebounce?: ReturnType<typeof setTimeout>;

  /** The parent mounts this off-screen during Details so the map preloads;
   *  once it becomes visible, re-measure the container. */
  @Input() set visible(v: boolean) {
    if (v) requestAnimationFrame(() => this.map?.resize());
    else this.closeSearch();
  }

  async ngAfterViewInit(): Promise<void> {
    if (!this.isBrowser || !environment.mapTilerApiKey) return;
    const sdk = await (sdkPromise ??= import('@maptiler/sdk'));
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
      this.map.on('movestart', () => this.zone.run(() => this.moving.set(true)));
      this.map.on('moveend', (e: { userMove?: boolean; originalEvent?: unknown }) => {
        this.zone.run(() => this.moving.set(false));
        // Only user drags / programmatic flyTo with userMove flag update the pin.
        if (e.originalEvent || e.userMove) void this.commitCenter();
      });
    });
  }

  ngOnDestroy(): void {
    clearTimeout(this.searchDebounce);
    this.reverseAbort?.abort();
    this.searchAbort?.abort();
    this.map?.remove();
  }

  // â”€â”€ Current location â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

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
    this.map.flyTo({ center: [lng, lat], zoom: 16, duration: 700 }, { userMove: true });
    if (label) this.shared.updateText(label);
  }

  // â”€â”€ Reverse geocode whatever is under the pin â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  private async commitCenter(): Promise<void> {
    if (!this.map) return;
    const { lat, lng } = this.map.getCenter();
    this.shared.updateCoordinates(lat, lng);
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

  // â”€â”€ Search overlay â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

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

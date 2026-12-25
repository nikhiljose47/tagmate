import { isPlatformBrowser } from '@angular/common';
import { Injectable, PLATFORM_ID, computed, inject, signal } from '@angular/core';
import { INDIAN_STATES, areaIdOf, stateCode } from '../../core/data/state-codes';
import { Hood } from '../../core/models/hood.model';
import { Tag } from '../../core/models/tag.model';
import {
  deviceStorageKey,
  readLocalStorage,
  readVersionedLocalStorage,
  removeLocalStorage,
  writeVersionedLocalStorage,
} from '../../core/utils/local-storage.util';
import { DAY_MS, MINUTE_MS } from '../../core/constants/time.constants';

export const FEED_MAIN_CATEGORIES = ['hot-now', 'dating', 'game', 'job', 'around'] as const;
export type FeedMainCategory = (typeof FEED_MAIN_CATEGORIES)[number];

export interface FeedArea {
  readonly id: string;
  readonly label: string;
  readonly country: string;
  readonly hood: string;
  readonly categories: readonly string[];
  readonly categoryCounts: Readonly<Record<FeedMainCategory, number>>;
  readonly postCount: number;
}

/**
 * Why the feed is on this area. `manual` is the reader's own choice and is never replaced by
 * the others; `home` is a signed-in account's home; `fallback` is a default, not a detection.
 */
export type FeedScopeSource = 'manual' | 'home' | 'ip' | 'fallback';

export interface FeedScope {
  readonly areaId: string;
  readonly location: string;
  readonly country: string;
  readonly hood: string;
  readonly category: string;
  readonly source: FeedScopeSource;
}

/** An Indian state, or a whole country (empty state) for visitors elsewhere. */
interface DetectedArea {
  readonly state: string;
  readonly country: string;
}

const MANUAL_KEY = deviceStorageKey('feed-area');
const DETECTED_KEY = deviceStorageKey('feed-area-detected');
const HOOD_KEY = deviceStorageKey('hood');
const PROMPT_KEY = deviceStorageKey('feed-area-prompt-closed');
const STORAGE_VERSION = 1;
const DETECTED_VERSION = 2;
const FALLBACK_STATE = 'KA';
/** Longest the first feed waits for detection before starting on the fallback state. */
const DETECT_WAIT_MS = 1000;
const DETECTED_TTL_MS = DAY_MS;
const UNKNOWN_TTL_MS = 15 * MINUTE_MS;
const PROMPT_CLOSED_MS = DAY_MS;
const LOCATE_TIMEOUT_MS = 10_000;

export type LocateResult = 'found' | 'denied' | 'failed';

const deviceClockIsIndian = (): boolean =>
  ['Asia/Kolkata', 'Asia/Calcutta'].includes(Intl.DateTimeFormat().resolvedOptions().timeZone);

@Injectable({ providedIn: 'root' })
export class WorkspaceStateService {
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));

  readonly selectedPost = signal<Tag | null>(null);
  readonly feedAreas = signal<readonly FeedArea[]>([]);
  /** The one area both the top bar shows and the feed loads. Null only while it is worked out. */
  readonly feedScope = signal<FeedScope | null>(null);
  /** Regular community posts by default; advertisements/services when enabled. */
  readonly availableMode = signal(false);
  readonly availableCategory = signal<string | null>(null);

  /** Set by a page to ask the top bar to open its area picker; the top bar clears it. */
  readonly areaPickerRequested = signal(false);

  private readonly statePromptClosed = signal(false);
  /** The connection exits abroad while the device is in India: only the reader knows the state. */
  readonly needsState = computed(() => {
    const scope = this.feedScope();
    return (
      scope?.source === 'ip' && scope.areaId === areaIdOf('', 'India') && !this.statePromptClosed()
    );
  });

  /** Shared by every caller, so one app instance looks the location up once. */
  private detection: Promise<DetectedArea | null> | null = null;
  /** Bumped whenever a newer decision makes a pending detection irrelevant. */
  private run = 0;

  constructor() {
    if (!this.isBrowser) return;
    this.statePromptClosed.set(readVersionedLocalStorage(PROMPT_KEY, STORAGE_VERSION, false));
    this.restoreManualArea();
  }

  selectPost(post: Tag | null): void {
    this.selectedPost.set(post);
  }

  /** The reader chose an area: it wins over everything automatic and is kept on this device. */
  pickArea(scope: Omit<FeedScope, 'source'>): void {
    this.run++;
    this.feedScope.set({ ...scope, source: 'manual' });
    this.saveManualArea(scope.location, scope.country);
  }

  /** As `pickArea`, for a state code or name (or a country's name for all of it). */
  pickState(state: string, country: string): void {
    this.run++;
    this.applyState(state, country, 'manual');
    const { location } = this.feedScope()!;
    this.saveManualArea(location, country);
  }

  closeStatePrompt(): void {
    this.statePromptClosed.set(true);
    writeVersionedLocalStorage(PROMPT_KEY, STORAGE_VERSION, true, Date.now() + PROMPT_CLOSED_MS);
  }

  /**
   * Browses the state the device itself reports. The browser asks permission, so call this only
   * when the reader asks for it. The position is rounded to about 1 km and never stored.
   */
  async locate(): Promise<LocateResult> {
    if (!this.isBrowser || !navigator.geolocation) return 'failed';
    const run = ++this.run;
    try {
      const { coords } = await new Promise<GeolocationPosition>((resolve, reject) =>
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: false,
          timeout: LOCATE_TIMEOUT_MS,
          maximumAge: 10 * MINUTE_MS,
        }),
      );
      const response = await fetch(
        `/api/nominatim/reverse?lat=${coords.latitude.toFixed(2)}&lon=${coords.longitude.toFixed(2)}`,
      );
      if (!response.ok) return 'failed';
      const { address } = (await response.json()) as { address?: Record<string, string> };
      const land = address?.['country_code']?.toUpperCase();
      if (!land) return 'failed';
      // The lookup may answer in the local language; codes and English names match the posts.
      const country = new Intl.DisplayNames(['en'], { type: 'region' }).of(land) ?? '';
      const area =
        this.toArea({ state: address?.['state'], country }) ??
        this.toArea({ state: address?.['ISO3166-2-lvl4']?.split('-')[1], country });
      if (!area) return 'failed';
      // The reader picked an area while this was running: theirs stands.
      if (run === this.run) this.pickState(area.state || area.country, area.country);
      return 'found';
    } catch (error) {
      return (error as Partial<GeolocationPositionError>)?.code === 1 ? 'denied' : 'failed';
    }
  }

  /** Browses a signed-in account's home state, unless the reader chose another area. */
  useHome(home: { state: string; country: string }): void {
    if (!home.state?.trim()) {
      void this.useAutomatic();
      return;
    }
    this.run++;
    if (this.feedScope()?.source === 'manual') return;
    this.applyState(home.state, home.country?.trim() || 'India', 'home');
  }

  /** Browses the state (or country outside India) the visitor appears to be in, else the fallback. */
  async useAutomatic(): Promise<void> {
    if (!this.isBrowser || this.feedScope()?.source === 'manual') return;
    const run = ++this.run;
    const commit = (area: DetectedArea | null) => {
      if (run !== this.run || this.feedScope()?.source === 'manual') return;
      // A VPN or mobile network can exit in another country; the state is then unknown, but the
      // clock still says India, so browse all of it.
      if (area && !area.state && deviceClockIsIndian()) this.applyState('', 'India', 'ip');
      else if (area) this.applyState(area.state, area.country, 'ip');
      else this.applyState(FALLBACK_STATE, 'India', 'fallback');
    };

    const cached = readVersionedLocalStorage<{ area?: unknown } | null>(
      DETECTED_KEY,
      DETECTED_VERSION,
      null,
    );
    if (cached) {
      commit(this.toArea(cached.area));
      return;
    }

    // Past the deadline the fallback feed starts; a later answer may still correct it once.
    const deadline = setTimeout(() => commit(null), DETECT_WAIT_MS);
    const area = await (this.detection ??= this.detectArea());
    clearTimeout(deadline);
    commit(area);
  }

  /** Forgets the chosen area and any earlier detection; the caller then decides what is next. */
  forgetArea(): void {
    this.run++;
    this.detection = null;
    removeLocalStorage(MANUAL_KEY);
    removeLocalStorage(DETECTED_KEY);
    removeLocalStorage(PROMPT_KEY);
    this.statePromptClosed.set(false);
    this.feedScope.set(null);
  }

  private applyState(state: string, country: string, source: FeedScopeSource): void {
    // A country-wide area is saved with the country as its label.
    const region = state === country ? '' : stateCode(state, country);
    const areaId = areaIdOf(region, country);
    const current = this.feedScope();
    if (current?.areaId === areaId && current.source === source) return;
    this.feedScope.set({
      areaId,
      location: region || country,
      country,
      hood: '',
      category: current?.category ?? 'around',
      source,
    });
  }

  /** Never rejects: any failure is an unknown location, remembered briefly to avoid a retry loop. */
  private async detectArea(): Promise<DetectedArea | null> {
    let area: DetectedArea | null = null;
    try {
      const response = await fetch('/api/geo/location', { cache: 'no-store' });
      if (response.ok) {
        area = this.toArea(await response.json());
      }
    } catch {
      // Offline, blocked, or no edge behind this host.
    }
    writeVersionedLocalStorage(
      DETECTED_KEY,
      DETECTED_VERSION,
      { area },
      Date.now() + (area ? DETECTED_TTL_MS : UNKNOWN_TTL_MS),
    );
    return area;
  }

  /** Null unless it names a country and, within India, one of its states. */
  private toArea(value: unknown): DetectedArea | null {
    const { state, country } = (value ?? {}) as { state?: unknown; country?: unknown };
    if (typeof country !== 'string' || !areaIdOf('', country)) return null;
    if (areaIdOf('', country) !== areaIdOf('', 'India')) return { state: '', country };
    const code = typeof state === 'string' ? stateCode(state, country) : '';
    return INDIAN_STATES.some((known) => known.code === code) ? { state: code, country } : null;
  }

  private saveManualArea(state: string, country: string): void {
    writeVersionedLocalStorage(MANUAL_KEY, STORAGE_VERSION, { state, country });
  }

  private restoreManualArea(): void {
    const saved = readVersionedLocalStorage<{ state?: unknown; country?: unknown } | null>(
      MANUAL_KEY,
      STORAGE_VERSION,
      null,
    );
    if (saved) {
      const { state, country } = saved;
      if (typeof state === 'string' && typeof country === 'string' && areaIdOf(state, country)) {
        this.applyState(state, country, 'manual');
        return;
      }
      removeLocalStorage(MANUAL_KEY);
    }

    // The old "Which state are you in?" bar saved its answer as a hood with no locality and no
    // coordinates. That was a choice, so keep it; hoods from detection had coordinates.
    const hood = readLocalStorage<Partial<Hood> | null>(HOOD_KEY, null);
    if (
      typeof hood?.state === 'string' &&
      hood.state &&
      !hood.district &&
      !hood.place &&
      hood.coords?.lat === 0 &&
      hood.coords.lng === 0
    ) {
      const country = hood.country || 'India';
      this.applyState(hood.state, country, 'manual');
      this.saveManualArea(hood.state, country);
      removeLocalStorage(HOOD_KEY);
    }
  }
}

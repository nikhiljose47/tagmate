import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  HostListener,
  OnDestroy,
  ViewChild,
  effect,
  inject,
  signal,
  computed,
  untracked,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NavigationEnd, Router, RouterLink, RouterLinkActive } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { filter, map, startWith, Subscription } from 'rxjs';
import { AppTheme, ThemeService } from '../../core/services/theme.service';
import { UserSessionService } from '../../core/services/user-session.service';
import { TAG_REPOSITORY } from '../../core/repositories/repository.tokens';
import { Tag } from '../../core/models/tag.model';
import { FeedArea, WorkspaceStateService } from '../workspace/workspace-state.service';
import { SocialInteractionsService } from '../../core/services/social-interactions.service';
import { ToastService } from '../../core/services/toast.service';
import { Store } from '@ngrx/store';
import { selectHood } from '../../store/user-preferences/user-preference.selectors';
import { ClickOutsideDirective } from '../../shared/directives/click-outside.directive';
import {
  INDIAN_STATES,
  areaIdOf,
  placeCode,
  stateCode,
  stateName,
} from '../../core/data/state-codes';
import {
  AVAILABLE_POST_CATEGORIES,
  isAvailablePost,
  matchesAvailableCategory,
} from '../../shared/constants/available-post-categories';

interface NominatimPlace {
  place_id: number;
  display_name: string;
  address: {
    state?: string;
    country?: string;
    city?: string;
    town?: string;
    village?: string;
    suburb?: string;
    neighbourhood?: string;
    county?: string;
  };
}

/** A pending (not-yet-applied) choice inside the hood picker modal. */
interface HoodModalSelection {
  kind: 'area' | 'nominatim';
  label: string;
  meta: string;
  payload: FeedArea | NominatimPlace;
}

/** One row in the Google-Maps-style "posts in this hood" search dropdown. */
interface HoodSearchResult {
  id: string;
  title: string;
  tag: string;
  location: string;
  username: string;
}

@Component({
  selector: 'app-topbar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, RouterLink, RouterLinkActive, ClickOutsideDirective],
  templateUrl: './app-topbar.html',
  styleUrl: './app-topbar.scss',
})
export class AppTopbarComponent implements OnDestroy {
  private readonly router = inject(Router);
  private readonly tagRepo = inject(TAG_REPOSITORY, { optional: true });
  protected readonly theme = inject(ThemeService);
  protected readonly session = inject(UserSessionService);
  protected readonly social = inject(SocialInteractionsService);
  private readonly toast = inject(ToastService);
  private readonly store = inject(Store);
  protected readonly workspace = inject(WorkspaceStateService);
  protected readonly hood = this.store.selectSignal(selectHood);

  private readonly currentUrl = toSignal(
    this.router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
      map((event) => event.urlAfterRedirects),
      startWith(this.router.url),
    ),
    { initialValue: this.router.url },
  );

  protected readonly isHome = computed(() => this.currentUrl().split(/[?#]/)[0] === '/');
  protected readonly isLoggedIn = computed(() => {
    const u = this.session.user();
    return !!u && !u.isGuest;
  });

  protected readonly nominatimResults = signal<NominatimPlace[]>([]);
  protected readonly isNominatimLoading = signal(false);
  private nominatimAbort?: AbortController;

  /** Nominatim suggestions that aren't already listed: searching a city may lead to its state. */
  protected readonly nominatimSuggestions = computed(() => {
    const existingIds = new Set(this.hoodModalAreaResults().map((a) => a.id));
    return this.nominatimResults().filter((place) => {
      const id = areaIdOf(place.address?.state, place.address?.country);
      return id && !existingIds.has(id);
    });
  });

  /** A signed-in user's home, or the state a guest is browsing: guests have no home on file. */
  protected readonly homeState = computed(() => {
    const h = this.isLoggedIn() ? this.hood() : null;
    if (h?.state) return { state: h.state, country: h.country || h.state };
    const scope = this.workspace.feedScope();
    return scope ? { state: scope.location, country: scope.country } : null;
  });

  /** That state among the areas the feed knows about. */
  private readonly homeArea = computed(() => {
    const home = this.homeState();
    const id = home ? areaIdOf(home.state, home.country) : '';
    return id ? this.workspace.feedAreas().find((a) => a.id === id) : undefined;
  });

  /**
   * Number of unread hot-now posts to badge the 🔥 chip with. Currently the
   * count of hot-now posts in the user's home hood; the badge disappears once
   * the user switches the feed to the hot-now filter.
   */
  protected readonly hotNowBadgeCount = computed(() => {
    const scope = this.workspace.feedScope();
    if (scope?.category === 'hot-now') return 0;

    const area = this.homeArea();
    return area?.categoryCounts['hot-now'] ?? 0;
  });

  /**
   * Whether the home hood actually has any hot-now posts, independent of the
   * unread badge (which zeroes out once the hot-now scope is active). Used to
   * decide whether clicking the chip should navigate or just explain there's
   * nothing to see.
   */
  protected readonly hasHotNowActivity = computed(() => {
    const area = this.homeArea();
    return (area?.categoryCounts['hot-now'] ?? 0) > 0;
  });

  /** Shows a brief "no hot news around" tip when the chip is clicked with nothing to show. */
  protected readonly hotNowInfoOpen = signal(false);
  private hotNowInfoTimer?: ReturnType<typeof setTimeout>;

  /** Mobile-only compact place code with a tap-to-reveal full-name tip. */
  protected readonly hoodInfoOpen = signal(false);
  private hoodInfoTimer?: ReturnType<typeof setTimeout>;

  /** The area being browsed; the feed loads this same scope. */
  protected readonly searchStateLabel = computed(
    () => this.workspace.feedScope()?.location.trim() ?? '',
  );

  protected readonly hoodIndicatorFullLabel = computed(
    () => this.searchStateLabel() || 'Finding your area…',
  );
  /** True when nothing is known about the visitor: this area is a default, not their location. */
  protected readonly isDefaultArea = computed(
    () => this.workspace.feedScope()?.source === 'fallback',
  );
  protected readonly hoodIndicatorCode = computed(() => placeCode(this.searchStateLabel()) || '…');

  protected readonly availableCategories = AVAILABLE_POST_CATEGORIES;
  protected readonly availableCategoryMenuOpen = signal(false);
  protected readonly selectedAvailableCategory = computed(() =>
    AVAILABLE_POST_CATEGORIES.find((option) => option.value === this.workspace.availableCategory()),
  );

  protected readonly searchPlaceholder = computed(() => {
    if (!this.workspace.availableMode()) return 'Search or filter posts';
    const category = this.selectedAvailableCategory();
    return category ? `Search ${category.label}` : 'Search services';
  });

  /**
   * Registered home hood, e.g. "Marathahalli, Karnataka, India" — shown as a
   * static info row in the user menu (matches the Profile settings format).
   */
  protected readonly homeHoodLabel = computed(() => {
    const h = this.hood();
    if (!this.isLoggedIn() || !h?.state) return '';
    const locality = h.place || h.district;
    return [locality, h.state, h.country].filter((part) => part?.trim()).join(', ');
  });

  /** Apple/Mac-style "change your location" modal — search, pick, Save, close. */
  protected readonly hoodModalOpen = signal(false);
  protected readonly hoodModalQuery = signal('');
  private readonly hoodModalSelection = signal<HoodModalSelection | null>(null);
  protected readonly hoodModalSelectionLabel = computed(
    () => this.hoodModalSelection()?.label ?? null,
  );
  protected readonly hoodModalSelectionMeta = computed(
    () => this.hoodModalSelection()?.meta ?? null,
  );

  /** Loaded areas plus every Indian state, so any of them can be picked without a lookup. */
  private readonly areaOptions = computed<readonly FeedArea[]>(() => {
    const areas = this.workspace.feedAreas();
    const states = INDIAN_STATES.map(
      ({ code }): FeedArea => ({
        id: areaIdOf(code, 'India'),
        label: code,
        country: 'India',
        hood: '',
        categories: [],
        categoryCounts: { 'hot-now': 0, dating: 0, game: 0, job: 0, around: 0 },
        postCount: 0,
      }),
    );
    return [...areas, ...states.filter((s) => !areas.some((area) => area.id === s.id))];
  });

  /** Feed areas matching the modal's search box; unfiltered list when it's empty. */
  protected readonly hoodModalAreaResults = computed(() => {
    const query = this.hoodModalQuery().trim().toLowerCase();
    const options = this.areaOptions();
    if (!query) return options;
    return options.filter(
      (option) =>
        option.label.toLowerCase().includes(query) ||
        this.areaDetail(option).toLowerCase().includes(query),
    );
  });

  /** Google-Maps-style "type a phrase, see matching posts/tags in this hood" search. */
  protected readonly postSearchQuery = signal('');
  protected readonly postSearchOpen = signal(false);
  protected readonly postSearchResults = signal<HoodSearchResult[]>([]);
  protected readonly isPostSearching = signal(false);
  private postSearchTimeout?: ReturnType<typeof setTimeout>;
  private postSearchRequest = 0;

  protected readonly userMenuOpen = signal(false);
  @ViewChild('userMenuTrigger') private userMenuTrigger?: ElementRef<HTMLElement>;
  private wasUserMenuOpen = false;

  /** The trigger is a single, always-the-same button, so closing just refocuses it directly. */
  private readonly openRequestedAreaPicker = effect(() => {
    if (!this.workspace.areaPickerRequested()) return;
    untracked(() => {
      this.workspace.areaPickerRequested.set(false);
      this.openHoodModal();
    });
  });

  private readonly restoreUserMenuFocus = effect(() => {
    const isOpen = this.userMenuOpen();
    const wasOpen = this.wasUserMenuOpen;
    this.wasUserMenuOpen = isOpen;
    if (isOpen || !wasOpen) return;
    const trigger = this.userMenuTrigger?.nativeElement;
    if (trigger) queueMicrotask(() => trigger.focus());
  });
  protected readonly allThemes: { key: AppTheme; label: string; icon: string }[] = [
    { key: 'light', label: 'Light', icon: 'bi-sun-fill' },
    { key: 'dark', label: 'Dark', icon: 'bi-moon-fill' },
    { key: 'midnight', label: 'Midnight', icon: 'bi-moon-stars-fill' },
    { key: 'forest', label: 'Forest', icon: 'bi-tree-fill' },
    { key: 'sepia', label: 'Sepia', icon: 'bi-cup-hot-fill' },
  ];

  protected readonly visibleThemes = computed(() => {
    const valid = this.theme.availableThemes();
    return this.allThemes.filter((t) => valid.includes(t.key));
  });

  protected get themes() {
    return this.visibleThemes();
  }

  private readonly routerEvents: Subscription;

  constructor() {
    void this.restoreUserMenuFocus;
    void this.openRequestedAreaPicker;
    this.routerEvents = this.router.events.subscribe((event) => {
      if (!(event instanceof NavigationEnd)) return;
      this.closeSearchPanels();
    });
  }

  ngOnDestroy(): void {
    if (this.hotNowInfoTimer) clearTimeout(this.hotNowInfoTimer);
    if (this.hoodInfoTimer) clearTimeout(this.hoodInfoTimer);
    if (this.postSearchTimeout) clearTimeout(this.postSearchTimeout);
    this.routerEvents.unsubscribe();
    this.nominatimAbort?.abort();
  }

  protected showHoodInfo(): void {
    clearTimeout(this.hoodInfoTimer);
    this.hoodInfoOpen.set(true);
    this.hoodInfoTimer = setTimeout(() => this.hoodInfoOpen.set(false), 2500);
  }

  // ── Hood picker modal ───────────────────────────────────────────────────

  private hoodModalTrigger: HTMLElement | null = null;

  /** Opens the modal with a blank search box and no pending pick. */
  protected openHoodModal(): void {
    this.hoodModalTrigger =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.hoodModalQuery.set('');
    this.hoodModalSelection.set(null);
    this.hoodModalOpen.set(true);
    this.closePostSearch();
  }

  /** Closes the modal and discards any pending (unsaved) selection. */
  protected closeHoodModal(): void {
    this.hoodModalOpen.set(false);
    this.hoodModalQuery.set('');
    this.hoodModalSelection.set(null);
    this.nominatimAbort?.abort();
    this.nominatimResults.set([]);
    this.isNominatimLoading.set(false);
    const target = this.hoodModalTrigger;
    this.hoodModalTrigger = null;
    queueMicrotask(() => target?.focus());
  }

  /** Typing in the modal search box — filters known areas and queries Nominatim. */
  protected onHoodModalQueryChange(value: string): void {
    this.hoodModalQuery.set(value);

    const query = value.trim();
    if (query.length < 2) {
      this.nominatimResults.set([]);
      this.isNominatimLoading.set(false);
      return;
    }
    this.isNominatimLoading.set(true);
    this.searchNominatim(query);
  }

  /** Enter key in the search box pends the top match, same as clicking it. */
  protected pickFirstHoodModalResult(): void {
    const first = this.hoodModalAreaResults()[0];
    if (first) this.pickHoodArea(first);
  }

  /** Second line of an area row: "Karnataka, India" under "KA". */
  protected areaDetail(area: { label: string; country: string }): string {
    if (area.label === area.country) return 'Country feed';
    const name = stateName(area.label, area.country);
    return name === area.label ? area.country : `${name}, ${area.country}`;
  }

  /** Marks a known feed area as the pending (not-yet-saved) pick. */
  protected pickHoodArea(area: FeedArea): void {
    this.hoodModalSelection.set({
      kind: 'area',
      label: area.label,
      meta: area.country,
      payload: area,
    });
  }

  /** Marks a Nominatim global-search result as the pending pick. */
  protected pickHoodNominatim(place: NominatimPlace): void {
    const label = place.address?.state || place.display_name.split(',')[0]?.trim() || '';
    this.hoodModalSelection.set({
      kind: 'nominatim',
      label,
      meta: place.address?.country || '',
      payload: place,
    });
  }

  protected isPendingArea(id: string): boolean {
    const sel = this.hoodModalSelection();
    return sel?.kind === 'area' && (sel.payload as FeedArea).id === id;
  }

  protected isPendingNominatim(placeId: number): boolean {
    const sel = this.hoodModalSelection();
    return sel?.kind === 'nominatim' && (sel.payload as NominatimPlace).place_id === placeId;
  }

  /** Applies the pending pick to the feed scope and closes the modal. */
  protected submitHoodModal(): void {
    const sel = this.hoodModalSelection();
    if (sel?.kind === 'area') this.applyFeedArea((sel.payload as FeedArea).id);
    else if (sel?.kind === 'nominatim') this.applyFeedFromNominatim(sel.payload as NominatimPlace);

    this.closeHoodModal();
  }

  // ── Hood-scoped post search (center bar) ────────────────────────────────

  protected onPostSearchChange(value: string): void {
    this.postSearchQuery.set(value);
    this.postSearchOpen.set(true);
    if (this.postSearchTimeout) clearTimeout(this.postSearchTimeout);

    const trimmed = value.trim();
    if (trimmed.length < 2) {
      this.postSearchResults.set([]);
      this.isPostSearching.set(false);
      return;
    }

    this.isPostSearching.set(true);
    this.postSearchTimeout = setTimeout(() => this.runHoodSearch(trimmed), 250);
  }

  protected openPostSearch(): void {
    this.availableCategoryMenuOpen.set(false);
    this.postSearchOpen.set(true);
  }

  protected closePostSearch(): void {
    this.postSearchOpen.set(false);
  }

  protected closeSearchPanels(): void {
    this.closePostSearch();
    this.availableCategoryMenuOpen.set(false);
  }

  protected toggleAvailableMode(): void {
    const next = !this.workspace.availableMode();
    if (next && this.workspace.feedScope()?.category === 'hot-now') {
      this.clearHotNowCategory();
    }
    this.workspace.availableMode.set(next);
    this.workspace.availableCategory.set(null);
    this.availableCategoryMenuOpen.set(false);
  }

  protected toggleAvailableCategoryMenu(): void {
    this.closePostSearch();
    this.availableCategoryMenuOpen.update((open) => !open);
  }

  protected selectAvailableCategory(category: string | null): void {
    this.workspace.availableCategory.set(category);
    this.availableCategoryMenuOpen.set(false);
  }

  protected async goToSearchResult(result: HoodSearchResult): Promise<void> {
    this.closePostSearch();
    this.postSearchQuery.set('');
    this.postSearchResults.set([]);
    await this.router.navigate(['/posts', result.id]);
  }

  private runHoodSearch(query: string): void {
    if (!this.tagRepo) {
      this.postSearchResults.set([]);
      this.isPostSearching.set(false);
      return;
    }

    const request = ++this.postSearchRequest;
    const scopeLabel = this.currentHoodStateLabel();
    this.tagRepo.getPaginated(40, 0, query).subscribe({
      next: (posts) => {
        if (request !== this.postSearchRequest) return;
        const modeMatches = posts.filter((post) => {
          if (this.workspace.feedScope()?.category === 'hot-now') {
            return post.tag === 'hot-now';
          }
          const available = isAvailablePost(post);
          return this.workspace.availableMode()
            ? available && matchesAvailableCategory(post, this.workspace.availableCategory())
            : !available;
        });
        const inScope = scopeLabel
          ? modeMatches.filter((post) =>
              [post.state, post.country].some((v) => v?.trim().toLowerCase() === scopeLabel),
            )
          : modeMatches;
        const list = (inScope.length ? inScope : modeMatches)
          .slice(0, 8)
          .map((post) => this.toHoodSearchResult(post));
        this.postSearchResults.set(list);
        this.isPostSearching.set(false);
      },
      error: () => {
        this.postSearchResults.set([]);
        this.isPostSearching.set(false);
      },
    });
  }

  /** State code of the area being browsed, for client-side filtering. */
  private currentHoodStateLabel(): string | null {
    return this.searchStateLabel().toLowerCase() || null;
  }

  private toHoodSearchResult(post: Tag): HoodSearchResult {
    const id = post.id ?? `${post.userId}-${post.createdAt}`;
    return {
      id,
      title: post.highlight || 'Untitled post',
      tag: post.tag || 'general',
      location: this.shortHoodLabel(post.hoodId?.trim() || post.state || 'Nearby'),
      username: post.username || 'Anonymous',
    };
  }

  /** Collapses a full comma-joined address (or clean name) to one short phrase. */
  private shortHoodLabel(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) return 'Nearby';
    const parts = trimmed
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    if (parts.length <= 1) return parts[0] ?? trimmed;
    return parts[1]!;
  }

  /** Drops the chosen area: back to the account's home, or to a fresh detection for guests. */
  protected useAutomaticArea(): void {
    this.workspace.forgetArea();
    if (this.isLoggedIn()) this.workspace.useHome(this.hood());
    else void this.workspace.useAutomatic();
    this.closeHoodModal();
  }

  protected readonly locating = signal(false);

  /** Asks the device itself; the browser requests permission. */
  protected async useExactLocation(): Promise<void> {
    if (this.locating()) return;
    this.locating.set(true);
    const result = await this.workspace.locate();
    this.locating.set(false);
    if (result === 'found') this.closeHoodModal();
    else {
      this.toast.show(
        result === 'denied'
          ? 'Location is blocked in your browser. Pick your state instead.'
          : 'Could not find your location. Pick your state instead.',
        'warning',
      );
    }
  }

  /** Commits a known feed area as the active scope. */
  private applyFeedArea(areaId: string): void {
    const area = this.areaOptions().find((option) => option.id === areaId);
    if (!area) return;
    // Hot now is the only category that narrows the feed: keep it only if there is some here.
    const current = this.workspace.feedScope()?.category ?? 'around';
    const category = current === 'hot-now' && !area.categoryCounts['hot-now'] ? 'around' : current;
    this.workspace.pickArea({
      areaId: area.id,
      location: area.label,
      country: area.country,
      hood: area.hood,
      category,
    });
  }

  /**
   * Home-hood shortcut: jump to the user's home hood on the feed, filtered to
   * `hot-now`. If already active, toggles off the hot-now filter so the user
   * can return to the regular feed.
   */
  protected onHotNowChipClick(): void {
    const scope = this.workspace.feedScope();
    const alreadyActive = scope?.category === 'hot-now';
    if (alreadyActive) {
      this.clearHotNowCategory();
      return;
    }
    if (!this.hasHotNowActivity()) {
      this.showHotNowInfo();
      return;
    }
    this.workspace.availableMode.set(false);
    this.workspace.availableCategory.set(null);
    this.availableCategoryMenuOpen.set(false);
    this.openHomeHoodFeed();
  }

  protected onHomeClick(): void {
    const scope = this.workspace.feedScope();
    if (scope?.category === 'hot-now') {
      this.clearHotNowCategory();
    }
  }

  private clearHotNowCategory(): void {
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

  private showHotNowInfo(): void {
    clearTimeout(this.hotNowInfoTimer);
    this.hotNowInfoOpen.set(true);
    this.hotNowInfoTimer = setTimeout(() => this.hotNowInfoOpen.set(false), 2500);
  }

  protected openHomeHoodFeed(): void {
    const home = this.homeState();
    if (!home) return;

    const areaId = areaIdOf(home.state, home.country);
    const current = this.workspace.feedScope();
    this.workspace.feedScope.set(
      current?.areaId === areaId
        ? { ...current, category: 'hot-now' }
        : {
            areaId,
            location: home.state,
            country: home.country,
            hood: '',
            category: 'hot-now',
            source: 'home',
          },
    );

    if (this.currentUrl().split(/[?#]/)[0] !== '/') {
      void this.router.navigateByUrl('/');
    }
  }

  /** True when the given state+country matches the signed-in user's home hood. */
  protected isUserHood(state: string | undefined, country: string | undefined): boolean {
    const h = this.hood();
    if (!this.isLoggedIn() || !h?.state || !state) return false;
    return areaIdOf(h.state, h.country) === areaIdOf(state, country || h.country);
  }

  @HostListener('document:keydown.escape')
  protected closeHomeMenusOnEscape(): void {
    this.userMenuOpen.set(false);
    this.closePostSearch();
    if (this.hoodModalOpen()) this.closeHoodModal();
  }

  protected setTheme(theme: AppTheme): void {
    this.theme.setTheme(theme);
    this.userMenuOpen.set(false);
    this.toast.show('Theme updated.', 'success');
  }

  /** Single switch in the user menu — flips between light and dark only. */
  protected toggleDarkMode(): void {
    this.theme.setTheme(this.theme.isDarkMode() ? 'light' : 'dark');
  }

  protected readonly loggingOut = signal(false);

  protected async logout(): Promise<void> {
    if (this.loggingOut()) return;
    this.loggingOut.set(true);
    try {
      await this.session.logout();
      this.userMenuOpen.set(false);
      this.toast.show('Logged out.', 'success');
      await this.router.navigate(['/login']);
    } finally {
      this.loggingOut.set(false);
    }
  }

  /** Commits a Nominatim global-search result as the active feed scope. */
  private applyFeedFromNominatim(place: NominatimPlace): void {
    const state = place.address?.state ?? '';
    const country = place.address?.country ?? '';
    const areaId = areaIdOf(state, country);
    if (!areaId) return;

    // If an existing area already covers this state+country, use it as-is.
    const existing = this.areaOptions().find((a) => a.id === areaId);
    if (existing) {
      this.applyFeedArea(existing.id);
      return;
    }

    const label = state || country;
    this.workspace.pickArea({
      areaId,
      location: label,
      country,
      hood: place.display_name.split(',')[0]?.trim() || '',
      category: 'around',
    });
  }

  private searchNominatim(query: string): void {
    this.nominatimAbort?.abort();
    this.nominatimAbort = new AbortController();
    const { signal } = this.nominatimAbort;

    const url =
      `https://nominatim.openstreetmap.org/search?` +
      `q=${encodeURIComponent(query)}&format=json&addressdetails=1&limit=6`;

    fetch(url, {
      signal,
      headers: { 'Accept-Language': 'en', 'User-Agent': 'Tagmate/1.0' },
    })
      .then(async (res) => {
        const results = ((await res.json()) as NominatimPlace[]).map((place) => ({
          ...place,
          address: place.address && {
            ...place.address,
            state: stateCode(place.address.state, place.address.country) || undefined,
          },
        }));
        if (signal.aborted) return;
        // Deduplicate by state+country so we don't show 6 rows for "Mumbai".
        const seen = new Set<string>();
        const deduped = results.filter((place) => {
          const key = `${place.address?.state ?? ''}::${place.address?.country ?? ''}`;
          if (seen.has(key) || !key.replace('::', '')) return false;
          seen.add(key);
          return true;
        });
        this.nominatimResults.set(deduped);
        this.isNominatimLoading.set(false);
      })
      .catch(() => {
        if (!signal.aborted) this.isNominatimLoading.set(false);
      });
  }
}

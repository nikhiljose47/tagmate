import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { EMPTY, Subject, of, throwError } from 'rxjs';
import { Tag } from '../../../../core/models/tag.model';
import { TAG_REPOSITORY } from '../../../../core/repositories/repository.tokens';
import { SocialInteractionsService } from '../../../../core/services/social-interactions.service';
import { SocialPlatformService } from '../../../../core/services/social-platform.service';
import { UserSessionService } from '../../../../core/services/user-session.service';
import { WorkspaceStateService } from '../../../../layout/workspace/workspace-state.service';
import { testProviders } from '../../../../test-providers';
import { Router } from '@angular/router';
import { NEWS_AUTHOR_ID } from '../../data/story-categories';
import { HomePage } from './home';

interface Request {
  limit: number;
  offset: number;
  scope?: { state?: string; country?: string; wide?: boolean; tag?: string; userId?: string };
  result: Subject<Tag[]>;
}

const post = (id: string, over: Partial<Tag> = {}) =>
  ({
    id,
    userId: 'author',
    username: 'author',
    highlight: id,
    tag: 'notice',
    state: 'KA',
    country: 'India',
    geoScope: 'place',
    postType: 'personal',
    lat: null,
    lng: null,
    createdAt: new Date().toISOString(),
    expiresIn: 1440,
    ...over,
  }) as unknown as Tag;
const worldwide = (id: string) =>
  post(id, { geoScope: 'international', state: undefined, country: undefined });

describe('HomePage feed area', () => {
  let requests: Request[];
  /** What the stories bar and category feed get back; null makes them fail. */
  let storyRows: Tag[] | null;
  let workspace: WorkspaceStateService;
  let fixture: ComponentFixture<HomePage>;

  const shown = () =>
    [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('[data-key]')].map(
      (el) => el.dataset['key'],
    );
  const text = () => (fixture.nativeElement as HTMLElement).textContent ?? '';
  const skeleton = () => fixture.nativeElement.querySelector('.fb-slide--skeleton');
  const pick = (state: string) =>
    workspace.pickArea({
      areaId: `${state.toLowerCase()}-india`,
      location: state,
      country: 'India',
      hood: '',
      category: 'around',
    });
  const fullPage = (prefix: string) =>
    Array.from({ length: requests[0]!.limit }, (_, i) => post(`${prefix}${i}`));
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 50 && !done(); i++) await new Promise((r) => setTimeout(r, 20));
  };
  const answer = async (index: number, posts: Tag[]) => {
    requests[index]!.result.next(posts);
    requests[index]!.result.complete();
    await fixture.whenStable();
  };

  beforeEach(async () => {
    localStorage.removeItem('tagmate:device:feed-area');
    localStorage.removeItem('tagmate:device:stories-seen');
    requests = [];
    storyRows = [];
    await TestBed.configureTestingModule({
      imports: [HomePage],
      providers: [
        ...testProviders,
        {
          provide: TAG_REPOSITORY,
          useValue: {
            getPaginated: (limit: number, offset: number, _q: unknown, scope: Request['scope']) => {
              if (scope?.userId || scope?.tag) {
                const rows = storyRows?.filter(
                  (p) =>
                    (!scope.userId || p.userId === scope.userId) &&
                    (!scope.tag || p.tag === scope.tag) &&
                    (scope.wide === undefined || (p.geoScope === 'international') === scope.wide),
                );
                return rows ? of(rows) : throwError(() => new Error('offline'));
              }
              const result = new Subject<Tag[]>();
              requests.push({ limit, offset, scope, result });
              return result;
            },
            liveTags: () => EMPTY,
            liveTagUpdates: () => EMPTY,
          },
        },
        {
          provide: SocialInteractionsService,
          useValue: new Proxy(
            {
              activateRealtime: () => undefined,
              postDeleted$: EMPTY,
              postKey: (p: Tag) => p.id,
            } as Record<string, unknown>,
            { get: (target, key: string) => target[key] ?? (() => false) },
          ),
        },
        {
          provide: SocialPlatformService,
          useValue: { isBlocked: () => false, myUid: () => 'guest' },
        },
        { provide: UserSessionService, useValue: { user: signal(null) } },
      ],
    }).compileComponents();
    workspace = TestBed.inject(WorkspaceStateService);
    fixture = TestBed.createComponent(HomePage);
    await fixture.whenStable();
  });
  afterEach(() => localStorage.removeItem('tagmate:device:feed-area'));

  it('waits on a skeleton until the area is known, then asks for that state once', async () => {
    expect(requests.length).toBe(0);
    expect(skeleton()).not.toBeNull();

    workspace.useHome({ state: 'KA', country: 'India' });
    await fixture.whenStable();
    expect(requests.map((r) => r.scope)).toEqual([{ state: 'KA', country: 'India', wide: false }]);

    await answer(0, fullPage('a'));
    expect(shown().length).toBe(requests[0]!.limit);
    expect(requests.filter((r) => r.offset === 0).length).toBe(1);
  });

  it("shows the area's own posts first, then newer international ones once those run out", async () => {
    workspace.useHome({ state: 'KA', country: 'India' });
    await fixture.whenStable();
    await answer(0, [post('local', { createdAt: new Date(Date.now() - 3600e3).toISOString() })]);
    await until(() => requests.length === 2);
    expect(requests[1]).toEqual(
      jasmine.objectContaining({
        offset: 0,
        scope: { state: 'KA', country: 'India', wide: true },
      }),
    );
    await answer(1, [worldwide('w')]);
    expect(shown()).toEqual(['local', 'w']);
  });

  it('keeps the area and shows international posts when it has none of its own', async () => {
    workspace.useHome({ state: 'KA', country: 'India' });
    await fixture.whenStable();
    await answer(0, []);
    expect(skeleton()).not.toBeNull();
    await answer(1, ['1', '2', '3'].map(worldwide));
    expect(workspace.feedScope()?.location).toBe('KA');
    expect(shown().length).toBe(3);
    expect(requests.length).toBe(2);
  });

  it('keeps the area on a truly empty result and says so', async () => {
    workspace.useHome({ state: 'KA', country: 'India' });
    await fixture.whenStable();
    await answer(0, []);
    await answer(1, []);
    expect(workspace.feedScope()?.location).toBe('KA');
    expect(text()).toContain('in Karnataka');
    expect(requests.length).toBe(2);
  });

  it('shows posts from every region of a country-wide area, and no other country', async () => {
    workspace.useHome({ state: 'Portugal', country: 'Portugal' });
    await fixture.whenStable();
    expect(requests[0]!.scope).toEqual({ state: undefined, country: 'Portugal', wide: false });
    await answer(0, [
      post('lisbon', { state: 'Lisbon', country: 'Portugal' }),
      post('no-region', { state: undefined, country: 'Portugal' }),
      post('bengaluru'),
    ]);
    expect(shown().sort()).toEqual(['lisbon', 'no-region']);
  });

  it('shows an error, not an empty feed, when the request fails', async () => {
    workspace.useHome({ state: 'KA', country: 'India' });
    await fixture.whenStable();
    requests[0]!.result.error(new Error('offline'));
    await fixture.whenStable();
    expect(text()).toContain('Could not load the feed');
    expect(text()).not.toContain('No current posts');
  });

  it('ignores the slow answer for an area the reader has left', async () => {
    workspace.useHome({ state: 'KA', country: 'India' });
    await fixture.whenStable();
    pick('KL');
    await fixture.whenStable();
    expect(requests[1]!.scope?.state).toBe('KL');
    await answer(1, [post('kerala', { state: 'KL' })]);
    await answer(0, [post('karnataka')]);
    expect(shown()).toEqual(['kerala']);
  });

  it('does not load again when the same area is picked', async () => {
    workspace.useHome({ state: 'KA', country: 'India' });
    await fixture.whenStable();
    await answer(0, fullPage('a'));
    pick('KA');
    await fixture.whenStable();
    expect(requests.filter((r) => r.offset === 0).length).toBe(1);
  });

  it('looks past a page of ads hidden by the current switch', async () => {
    pick('KA');
    await fixture.whenStable();
    const size = requests[0]!.limit;
    await answer(
      0,
      Array.from({ length: size }, (_, i) => post(`ad${i}`, { postType: 'business' })),
    );
    expect(requests.length).toBe(2);
    expect(requests[1]!.offset).toBe(size);
    expect(skeleton()).not.toBeNull();
    await answer(1, [post('visible')]);
    expect(shown()).toEqual(['visible']);
  });

  describe('pull to refresh', () => {
    const pull = async () => {
      const target = (fixture.nativeElement as HTMLElement).querySelector('.fb-scroller')!;
      const fire = (type: string, y: number) => {
        const touch = new Touch({ identifier: 1, target, clientX: 50, clientY: y });
        const touches = type === 'touchend' ? [] : [touch];
        target.dispatchEvent(new TouchEvent(type, { touches, cancelable: true, bubbles: true }));
      };
      fire('touchstart', 100);
      fire('touchmove', 400);
      fire('touchend', 400);
      fixture.detectChanges();
    };
    const label = () =>
      fixture.nativeElement.querySelector('.fb-pull-pill [role=status]').textContent.trim();
    const open = async (posts: () => Tag[]) => {
      workspace.useHome({ state: 'KA', country: 'India' });
      await fixture.whenStable();
      await answer(0, posts());
    };

    it('loads new posts once, however often it is pulled, and says so', async () => {
      await open(() => fullPage('a'));
      const before = requests.length;
      await pull();
      await pull();
      expect(requests.length).toBe(before + 1);
      expect(label()).toBe('Refreshing…');

      requests[before]!.result.next([post('new'), ...fullPage('a').slice(1)]);
      requests[before]!.result.complete();
      fixture.detectChanges();
      expect(shown()).toContain('new');
      expect(label()).toBe('Feed updated');

      const after = requests.length;
      await pull();
      expect(requests.length).toBe(after);
      expect(label()).toBe('Feed updated');
    });

    it('loads an empty feed again', async () => {
      await open(() => []);
      await answer(1, []);
      await pull();
      expect(requests.length).toBe(3);
      requests[2]!.result.next(fullPage('b'));
      requests[2]!.result.complete();
      fixture.detectChanges();
      expect(shown()).toContain('b0');
      expect(label()).toBe('Feed updated');
    });

    it('keeps the posts and says so when the refresh fails', async () => {
      await open(() => fullPage('a'));
      const before = requests.length;
      await pull();
      requests[before]!.result.error(new Error('offline'));
      fixture.detectChanges();
      expect(shown()).toContain('a0');
      expect(label()).toBe("Couldn't refresh");
    });
  });

  describe('stories', () => {
    const news = (id: string, over: Partial<Tag> = {}) =>
      post(id, { userId: NEWS_AUTHOR_ID, title: `Title ${id}`, ...over });
    const psc = 'https://www.keralapsc.gov.in/a.pdf';
    const el = () => fixture.nativeElement as HTMLElement;
    const circles = () =>
      [...el().querySelectorAll('.dc-label')].map((label) => label.textContent?.trim());
    const circle = (n: number) => el().querySelectorAll<HTMLButtonElement>('.dc-item')[n]!;
    const heading = () => el().querySelector('dialog h2')?.textContent?.trim();
    const click = async (selector: string) => {
      el().querySelector<HTMLElement>(selector)!.click();
      await fixture.whenStable();
    };
    const settle = async (done: () => boolean) => {
      await until(done);
      await fixture.whenStable();
    };
    const start = async (rows: Tag[] | null, feed: Tag[]) => {
      storyRows = rows;
      workspace.useHome({ state: 'KA', country: 'India' });
      await fixture.whenStable();
      await answer(0, feed);
      await until(() => requests.length === 2);
      if (requests[1]) await answer(1, []);
    };

    it("takes Todbook news out of the feed but never a resident's notice", async () => {
      const rows = [
        news('road'),
        news('exam', { tag: 'job', productLink: psc }),
        news('job', { tag: 'job' }),
        news('fire', { tag: 'hot-now' }),
      ];
      await start(rows, [...rows, post('resident')]);
      expect(circles()).toEqual(['Hot Now', 'News', 'Exams', 'Jobs']);
      expect(shown().sort()).toEqual(['fire', 'job', 'resident']);
    });

    it('leaves the news in the feed when the bar cannot load', async () => {
      await start(null, [news('road')]);
      expect(circles()).toEqual([]);
      expect(shown()).toEqual(['road']);
    });

    it('does not fill an empty feed with news', async () => {
      const rows = [
        news('world', { geoScope: 'international' }),
        news('state', { geoScope: 'state' }),
        news('district', { geoScope: 'district' }),
      ];
      await start(rows, []);
      expect(shown()).toEqual([]);
      expect(text()).toContain('No current posts in Karnataka');
    });

    it('moves real posts through the ticker, never samples', async () => {
      const sample = news('sample', { templateData: { ingest: { source: 'samples' } } });
      await start([news('road'), sample], [post('resident')]);
      const links = [...el().querySelectorAll<HTMLAnchorElement>('.lt-item')];
      expect(links.map((a) => a.getAttribute('href'))).toEqual(['/posts/road']);
    });

    it('filters the feed and comes back to it', async () => {
      await start([], [post('resident')]);
      const chip = (label: string) =>
        [...el().querySelectorAll<HTMLButtonElement>('.fb-filters button')].find(
          (b) => b.textContent?.trim() === label,
        )!;
      chip('Offers').click();
      await until(() => requests.length === 4);
      requests[3]!.result.next([]);
      requests[3]!.result.complete();
      await answer(2, [post('sale', { tag: 'shop' }), post('other')]);
      await settle(() => shown().includes('sale'));
      expect(shown()).toEqual(['sale']);
      expect(chip('Offers').getAttribute('aria-pressed')).toBe('true');
      chip('Offers').click();
      await settle(() => shown().includes('resident'));
      expect(shown()).toEqual(['resident']);
    });

    it('leaves out expired news and the empty categories that follow', async () => {
      await start([news('old', { createdAt: '2020-01-01T00:00:00Z' })], []);
      expect(circles()).toEqual([]);
    });

    it('reads through a category into the next, then marks them read', async () => {
      TestBed.inject(Router).initialNavigation(); // starts listening for "back"
      const older = { createdAt: new Date(Date.now() - 60_000).toISOString() };
      await start(
        [news('a'), news('b', older), news('exam', { tag: 'job', productLink: psc })],
        [],
      );
      circle(0).click();
      await settle(() => !!heading());
      const seen = [heading()];
      for (let i = 0; i < 2; i++) {
        await click('[aria-label="Next story"]');
        seen.push(heading());
      }
      expect(seen).toEqual(['Title a', 'Title b', 'Title exam']);
      expect(TestBed.inject(Router).url).toContain('story=local');

      await click('[aria-label="Close stories"]');
      await settle(() => !heading());
      expect(heading()).toBeUndefined();
      expect(TestBed.inject(Router).url).not.toContain('story=');
      expect(circle(0).getAttribute('aria-label')).toBe('News, all read');
    });

    it('browses a whole category, then returns to the untouched feed', async () => {
      const resident = post('resident-notice');
      await start([news('road'), resident], [post('question', { tag: 'help' })]);
      circle(0).click();
      await settle(() => !!heading());
      await click('.sv-btn:not(.sv-btn--main)');
      await settle(() => shown().includes('road'));
      expect(shown().sort()).toEqual(['resident-notice', 'road']);

      await click('.fb-category-banner button');
      await settle(() => shown().includes('question'));
      expect(shown()).toEqual(['question']);
      expect(requests.length).toBe(2);
    });
  });
});

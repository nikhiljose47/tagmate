import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { EMPTY, Subject } from 'rxjs';
import { Tag } from '../../../../core/models/tag.model';
import { TAG_REPOSITORY } from '../../../../core/repositories/repository.tokens';
import { SocialInteractionsService } from '../../../../core/services/social-interactions.service';
import { SocialPlatformService } from '../../../../core/services/social-platform.service';
import { UserSessionService } from '../../../../core/services/user-session.service';
import { WorkspaceStateService } from '../../../../layout/workspace/workspace-state.service';
import { testProviders } from '../../../../test-providers';
import { HomePage } from './home';

interface Request {
  limit: number;
  offset: number;
  scope?: { state?: string; country?: string };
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
  const answer = async (index: number, posts: Tag[]) => {
    requests[index]!.result.next(posts);
    requests[index]!.result.complete();
    await fixture.whenStable();
  };

  beforeEach(async () => {
    localStorage.removeItem('tagmate:device:feed-area');
    requests = [];
    await TestBed.configureTestingModule({
      imports: [HomePage],
      providers: [
        ...testProviders,
        {
          provide: TAG_REPOSITORY,
          useValue: {
            getPaginated: (limit: number, offset: number, _q: unknown, scope: Request['scope']) => {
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
    expect(requests.map((r) => r.scope)).toEqual([{ state: 'KA', country: 'India' }]);

    await answer(0, [post('a')]);
    expect(shown()).toEqual(['a']);
    expect(requests.length).toBe(1);
  });

  it('keeps the area and shows the posts when a page is entirely international', async () => {
    workspace.useHome({ state: 'KA', country: 'India' });
    await fixture.whenStable();
    await answer(0, ['1', '2', '3'].map(worldwide));
    expect(workspace.feedScope()?.location).toBe('KA');
    expect(shown().length).toBe(3);
    expect(requests.length).toBe(1);
  });

  it('keeps the area on a truly empty result and says so', async () => {
    workspace.useHome({ state: 'KA', country: 'India' });
    await fixture.whenStable();
    await answer(0, []);
    expect(workspace.feedScope()?.location).toBe('KA');
    expect(text()).toContain('in Karnataka');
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
    await answer(0, [post('a')]);
    pick('KA');
    await fixture.whenStable();
    expect(requests.length).toBe(1);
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
});

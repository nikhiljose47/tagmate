import { Page, Route, expect, test } from '@playwright/test';
import { environment } from '../src/app/environments/environment';
import { setupHermeticNetworkMocks } from './helpers/network-mocks';

/**
 * Stories bar, story viewer and the feed around them, against a mocked backend: nothing here
 * reads from or writes to a real database, so it needs no accounts.
 */
const NEWS_AUTHOR = '1cf0e9f7-0857-42fe-956d-4a4025a2fb0f';
const READER = '00000000-0000-4000-8000-000000000001';
const PSC = 'Kerala Public Service Commission';
const LONG = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of a long notice.`).join(
  '\n',
);

type Row = Record<string, unknown> & { id: string };
let clock = 0;
const row = (id: string, over: Record<string, unknown> = {}): Row => ({
  id,
  user_id: 'resident',
  username: 'resident',
  title: `Title ${id}`,
  highlight: `Body ${id}`,
  tag: 'help',
  state: 'KL',
  country: 'India',
  geo_scope: 'place',
  lat: null,
  lng: null,
  images: [],
  expires_in: 1440,
  publish_status: 'published',
  // Newest first, in the order written.
  created_at: new Date(Date.now() - ++clock * 60_000).toISOString(),
  ...over,
});
const news = (id: string, over: Record<string, unknown> = {}) =>
  row(id, { user_id: NEWS_AUTHOR, username: 'todbook', tag: 'notice', ...over });
const exam = (id: string) =>
  news(id, {
    tag: 'job',
    product_link: 'https://www.keralapsc.gov.in/noti.pdf',
    highlight: `Apply for ${id}. Source: ${PSC} (https://www.keralapsc.gov.in)`,
    template_data: {
      ingest: {
        source: 'manual_job',
        attribution: `Source: ${PSC} (https://www.keralapsc.gov.in)`,
        source_url: 'https://www.keralapsc.gov.in/noti.pdf',
      },
    },
  });

interface Backend {
  rows: Row[];
  /** Milliseconds every post query waits. */
  delay: number;
  failStories: boolean;
  failFeed: boolean;
  /** Method and path+query of every write. */
  writes: string[];
}

const eq = (params: URLSearchParams, key: string) => params.get(key)?.replace(/^eq\./, '');

async function answerTags(route: Route, backend: Backend) {
  const url = new URL(route.request().url());
  const q = url.searchParams;
  const isStories = q.has('user_id') || q.has('tag');
  if (backend.delay) await new Promise((r) => setTimeout(r, backend.delay));
  if (isStories ? backend.failStories : backend.failFeed) {
    return route.fulfill({ status: 500, json: { message: 'down' } });
  }
  const wide = (r: Row) => ['national', 'international'].includes(String(r['geo_scope']));
  const geo = q.get('geo_scope') ?? '';
  const state = /state\.ilike\."?([^",)]+)/.exec(q.getAll('or').join())?.[1];
  const found = backend.rows.filter(
    (r) =>
      (!q.has('id') || r.id === eq(q, 'id')) &&
      (!q.has('user_id') || r['user_id'] === eq(q, 'user_id')) &&
      (!q.has('tag') || r['tag'] === eq(q, 'tag')) &&
      (!q.has('template_data->topic->>id') ||
        (r['template_data'] as { topic?: { id: string } } | undefined)?.topic?.id ===
          eq(q, 'template_data->topic->>id')) &&
      (!geo || wide(r) === geo.startsWith('in.')) &&
      (!state || wide(r) || r['state'] === state),
  );
  const offset = Number(q.get('offset') ?? 0);
  const page = found.slice(offset, offset + Number(q.get('limit') ?? 1000));
  const single = route.request().headers()['accept']?.includes('vnd.pgrst.object');
  return route.fulfill({ json: single ? (page[0] ?? null) : page });
}

async function open(page: Page, over: Partial<Backend> = {}, path = '/', signedIn = false) {
  const backend: Backend = {
    rows: [],
    delay: 0,
    failStories: false,
    failFeed: false,
    writes: [],
    ...over,
  };
  await setupHermeticNetworkMocks(page);
  const user = {
    id: READER,
    aud: 'authenticated',
    role: 'authenticated',
    email: 'reader@example.invalid',
    is_anonymous: false,
    app_metadata: {},
    user_metadata: { name: 'Reader' },
    created_at: '2026-01-01T00:00:00Z',
  };
  await page.route(`${environment.supabaseUrl}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.startsWith('/auth/')) return route.fulfill({ json: user });
    if (!['GET', 'HEAD'].includes(request.method())) {
      backend.writes.push(`${request.method()} ${url.pathname}${url.search}`);
      return route.fulfill({ status: request.method() === 'POST' ? 201 : 200, json: [] });
    }
    if (url.pathname.endsWith('/tags')) return answerTags(route, backend);
    if (url.pathname.endsWith('/users') && signedIn) {
      const reader = {
        uid: READER,
        name: 'Reader',
        is_guest: false,
        account_type: 'personal',
        home_state: 'KL',
        home_country: 'India',
        home_district: 'Kochi',
      };
      const single = request.headers()['accept']?.includes('vnd.pgrst.object');
      return route.fulfill({ json: single ? reader : [reader] });
    }
    return route.fulfill({ json: [] });
  });

  await page.addInitScript(
    ({ ref, session }) => {
      if (!localStorage.getItem('tagmate:device:feed-area')) {
        const value = { state: 'KL', country: 'India' };
        localStorage.setItem('tagmate:device:feed-area', JSON.stringify({ version: 1, value }));
      }
      if (session) localStorage.setItem(`sb-${ref}-auth-token`, JSON.stringify(session));
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: async (data: ShareData) => {
          (window as unknown as { shared: ShareData }).shared = data;
        },
      });
    },
    {
      ref: new URL(environment.supabaseUrl).hostname.split('.')[0],
      session: signedIn ? sessionFor(user) : null,
    },
  );
  await page.goto(path);
  return backend;
}

function sessionFor(user: { id: string }) {
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = { sub: user.id, role: 'authenticated', exp: expires, is_anonymous: false };
  return {
    access_token: `${part({ alg: 'HS256', typ: 'JWT' })}.${part(claims)}.c2ln`,
    refresh_token: 'refresh',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: expires,
    user,
  };
}

const circle = (page: Page, label: string) =>
  page.getByRole('button', { name: new RegExp(`^${label}, `) });
const viewer = (page: Page) => page.getByRole('dialog', { name: 'Stories' });
const heading = (page: Page) => viewer(page).getByRole('heading');
const slides = (page: Page) => page.locator('article.fb-slide');
const scroller = (page: Page) => page.locator('.fb-scroller');
/** Repeats until it holds: the feed goes back to the top when its first load finishes. */
const scrollPastCircles = (page: Page) =>
  expect(async () => {
    await scroller(page).evaluate((el) => el.scrollTo({ top: 700 }));
    await page.waitForTimeout(300);
    await expect(page.locator('.dc-row')).not.toBeInViewport({ timeout: 500 });
  }).toPass();

test.describe('Stories on a phone', () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });

  test('keeps Todbook news in stories and residents in the feed', async ({ page }) => {
    await open(page, { rows: [news('road'), exam('clerk'), row('resident-post')] });
    await expect(circle(page, 'News')).toHaveAccessibleName('News, 1 new');
    await expect(circle(page, 'Exams')).toBeVisible();
    await expect(circle(page, 'Events')).toHaveCount(0);
    await expect(slides(page)).toHaveCount(1);
    await expect(slides(page)).toContainText('Title resident-post');
  });

  test('moves the latest posts along the top only while the circles are out of view', async ({
    page,
  }) => {
    await open(page, { rows: [news('road'), row('one'), row('two'), row('three')] });
    const ticker = page.locator('.lt');
    await expect(circle(page, 'News')).toBeVisible();
    await expect(slides(page)).toHaveCount(3);
    await expect(ticker).toBeHidden();

    await scrollPastCircles(page);
    await expect(ticker).toBeInViewport();
    // The post at rest starts below the line instead of under it.
    await page.waitForTimeout(600);
    const line = (await ticker.boundingBox())!;
    const tops = await slides(page).evaluateAll((all) =>
      all.map((el) => el.getBoundingClientRect().top),
    );
    expect(tops.some((top) => Math.abs(top - line.y - line.height) < 2)).toBe(true);
    if (process.env['SHOT']) await page.screenshot({ path: process.env['SHOT'] });

    await scroller(page).evaluate((el) => el.scrollTo({ top: 0 }));
    await expect(circle(page, 'News')).toBeInViewport();
    await expect(ticker).toBeHidden();
  });

  test('reads through categories, marks them read, and never hides them', async ({ page }) => {
    await open(page, { rows: [news('road'), news('water'), exam('clerk')] });
    await circle(page, 'News').tap();
    await expect(viewer(page).getByText('1 of 2 · New')).toBeVisible();
    await expect(heading(page)).toHaveText('Title road');
    await page.waitForTimeout(1500);
    await expect(heading(page)).toHaveText('Title road');

    await page.touchscreen.tap(330, 400);
    await expect(heading(page)).toHaveText('Title water');
    await page.touchscreen.tap(30, 400);
    await expect(heading(page)).toHaveText('Title road');
    await page.getByRole('button', { name: 'Next story' }).tap();
    await page.getByRole('button', { name: 'Next story' }).tap();
    await expect(heading(page)).toHaveText('Title clerk');
    await page.getByRole('button', { name: 'Close stories' }).tap();

    await expect(circle(page, 'News')).toHaveAccessibleName('News, all read');
    await page.reload();
    await expect(circle(page, 'News')).toHaveAccessibleName('News, all read');
    await circle(page, 'News').tap();
    await expect(heading(page)).toHaveText('Title road');
    await expect(viewer(page).getByText('1 of 2 · Read')).toBeVisible();
  });

  test('names the real publisher, in the story and in the category feed', async ({ page }) => {
    await open(page, { rows: [exam('clerk')] });
    await circle(page, 'Exams').tap();
    await expect(viewer(page).getByRole('link', { name: PSC })).toHaveAttribute(
      'href',
      'https://www.keralapsc.gov.in/noti.pdf',
    );
    await viewer(page).getByRole('button', { name: 'All Exams' }).tap();
    await expect(slides(page)).toContainText(`Source: ${PSC}`);
    await expect(page.locator('body')).not.toContainText('manual_');

    await page.goto('/posts/clerk');
    await expect(page.locator('.post-source')).toHaveText(`Source: ${PSC}`);
    await expect(page.locator('.post-body').first()).toHaveText('Apply for clerk.');
  });

  test('the back button closes the viewer and stays on the feed', async ({ page }) => {
    await open(page, { rows: [news('road')] });
    await circle(page, 'News').tap();
    await expect(viewer(page)).toBeVisible();
    await page.goBack();
    await expect(viewer(page)).toHaveCount(0);
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe('/');
  });

  test('a long story scrolls without turning the page; a swipe changes category', async ({
    page,
  }) => {
    await open(page, { rows: [news('long', { highlight: LONG }), exam('clerk')] });
    await circle(page, 'News').tap();
    await expect(heading(page)).toHaveText('Title long');
    const cdp = await page.context().newCDPSession(page);
    const drag = async (from: [number, number], to: [number, number]) => {
      const at = (n: number) => ({
        x: from[0] + ((to[0] - from[0]) * n) / 10,
        y: from[1] + ((to[1] - from[1]) * n) / 10,
      });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at(0)] });
      for (let i = 1; i <= 10; i++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [at(i)] });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };

    await drag([200, 600], [200, 250]);
    await expect
      .poll(() => page.locator('.sv-page').evaluate((e) => e.scrollTop))
      .toBeGreaterThan(100);
    await expect(heading(page)).toHaveText('Title long');

    await page.locator('.sv-page').evaluate((e) => e.scrollTo(0, e.scrollHeight));
    await expect(viewer(page).getByText('Paragraph 40')).toBeInViewport();
    await drag([330, 400], [60, 405]);
    await expect(heading(page)).toHaveText('Title clerk');
  });

  test('pages through the feed and returns to the same post from a category', async ({ page }) => {
    const residents = Array.from({ length: 20 }, (_, i) => row(`p${i}`));
    // Signed in: guests are stopped by the login gate after five posts.
    await open(page, { rows: [...residents, news('road')] }, '/', true);
    await expect(slides(page).first()).toBeVisible();
    await expect
      .poll(async () => {
        await scroller(page).evaluate((e) => e.scrollTo(0, e.scrollHeight));
        return slides(page).count();
      })
      .toBe(20);

    await page.locator('[data-key="p9"]').evaluate((e) => e.scrollIntoView());
    await expect(page.locator('[data-key="p9"]')).toBeInViewport({ ratio: 0.8 });
    await circle(page, 'News').evaluate((e: HTMLElement) => e.click());
    await viewer(page).getByRole('button', { name: 'All News' }).tap();
    await expect(slides(page)).toHaveCount(1);
    await page.getByRole('button', { name: 'Back to feed' }).tap();
    await expect(slides(page)).toHaveCount(20);
    await expect(page.locator('[data-key="p9"]')).toBeInViewport({ ratio: 0.8 });
  });

  test('changing the area changes the stories', async ({ page }) => {
    await open(page, { rows: [news('kerala'), news('karnataka', { state: 'KA' })] });
    await circle(page, 'News').tap();
    await expect(heading(page)).toHaveText('Title kerala');
    await page.getByRole('button', { name: 'Close stories' }).tap();

    await page.getByRole('button', { name: /^Location: / }).tap();
    await page
      .getByRole('textbox', { name: /Search for a hood/ })
      .or(page.getByRole('searchbox', { name: /Search for a hood/ }))
      .fill('Karnataka');
    await page.locator('.hood-modal-result', { hasText: 'Karnataka' }).first().tap();
    await page.getByRole('button', { name: 'Save', exact: true }).tap();
    await circle(page, 'News').tap();
    await expect(heading(page)).toHaveText('Title karnataka');
  });

  test('shows placeholders on a slow network, then the stories', async ({ page }) => {
    await open(page, { rows: [news('road')], delay: 1500 });
    await expect(page.locator('.dc-ring--empty').first()).toBeVisible();
    await expect(circle(page, 'News')).toBeVisible();
    await expect(page.locator('.dc-ring--empty')).toHaveCount(0);
  });

  test('news falls back to the feed when stories fail', async ({ page }) => {
    await open(page, { rows: [news('road'), row('resident-post')], failStories: true });
    await expect(slides(page)).toHaveCount(2, { timeout: 20_000 });
    await expect(page.locator('app-discovery-carousel button')).toHaveCount(0);
  });

  test('stories still work when the feed fails, and the feed can be retried', async ({ page }) => {
    const backend = await open(page, { rows: [news('road'), row('mine')], failFeed: true });
    await expect(page.getByText('Could not load the feed')).toBeVisible({ timeout: 20_000 });
    await expect(circle(page, 'News')).toBeVisible();
    backend.failFeed = false;
    await page.getByRole('button', { name: 'Retry' }).tap();
    await expect(slides(page)).toHaveCount(1);
  });

  test('old links to missing stories or empty categories do not break the page', async ({
    page,
  }) => {
    await open(page, { rows: [row('resident-post')] }, '/?story=exams');
    await expect(slides(page)).toHaveCount(1);
    await expect(viewer(page)).toHaveCount(0);
    await page.goto('/?category=food');
    await expect(page.getByText('Nothing current in Food')).toBeVisible();
    await page.getByRole('button', { name: 'Back to feed' }).tap();
    await expect(slides(page)).toHaveCount(1);
  });

  test('expired news is not shown', async ({ page }) => {
    await open(page, {
      rows: [news('old', { created_at: '2020-01-01T00:00:00Z' }), row('resident-post')],
    });
    await expect(slides(page)).toHaveCount(1);
    await expect(circle(page, 'News')).toHaveCount(0);
  });

  test('a guest is asked to log in to save, inside the viewer', async ({ page }) => {
    const backend = await open(page, { rows: [news('road')] });
    await circle(page, 'News').tap();
    await viewer(page).getByRole('button', { name: 'Save story' }).tap();
    await expect(viewer(page).getByRole('status')).toContainText('Log in to save');
    expect(backend.writes.filter((w) => w.includes('user_saved_posts'))).toEqual([]);
  });

  test('a signed-in reader saves, unsaves, shares and opens a story', async ({ page }) => {
    const backend = await open(page, { rows: [news('road')] }, '/', true);
    const saves = () => backend.writes.filter((w) => w.includes('user_saved_posts'));
    await expect(page.locator('.user-menu-trigger')).toBeVisible();
    await circle(page, 'News').tap();
    const save = viewer(page).getByRole('button', { name: 'Save story' });
    await save.tap();
    await expect(save).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(saves).toHaveLength(1);
    expect(saves()[0]).toMatch(/^POST /);
    await save.tap();
    await expect(save).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(saves).toHaveLength(2);
    expect(saves()[1]).toMatch(/^DELETE .*post_id=eq\.road/);

    await viewer(page).getByRole('button', { name: 'Share story' }).tap();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { shared?: ShareData }).shared?.url))
      .toMatch(/\/posts\/road$/);

    await viewer(page).getByRole('link', { name: 'Open details' }).tap();
    await expect(page).toHaveURL(/\/posts\/road$/);
    await expect(page.getByText('Body road').first()).toBeVisible();
  });

  test('news can still be found by search', async ({ page }) => {
    await open(page, { rows: [news('road')] });
    await page.getByRole('searchbox', { name: 'Search posts and tags in your hood' }).fill('road');
    await expect(page.locator('.hood-search-result')).toContainText('Body road');
  });
});

for (const width of [320, 360, 390, 430, 768, 1024, 1280]) {
  test(`fits a ${width}px screen and reaches every category by keyboard`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const tags = ['hot-now', 'notice', 'game', 'job', 'event', 'shop', 'food'];
    await open(page, { rows: [...tags.map((tag) => news(tag, { tag })), exam('clerk')] });
    await expect(circle(page, 'Hot Now')).toBeVisible();
    const overflow = () =>
      page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(await overflow()).toBeLessThanOrEqual(0);

    await circle(page, 'Hot Now').focus();
    for (let i = 0; i < 7; i++) await page.keyboard.press('Tab');
    await expect(circle(page, 'Food')).toBeFocused();
    await expect(circle(page, 'Food')).toBeInViewport({ ratio: 0.85 });

    await page.keyboard.press('Enter');
    await expect(heading(page)).toHaveText('Title food');
    expect(await overflow()).toBeLessThanOrEqual(0);
    await page.keyboard.press('ArrowLeft');
    await expect(heading(page)).toHaveText('Title shop');
    await page.keyboard.press('Escape');
    await expect(viewer(page)).toHaveCount(0);
    await expect(circle(page, 'Food')).toBeFocused();
  });
}

test.describe('Ticker and quick filters', () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });

  test('the line moves, stops, opens a post; a filter narrows the feed', async ({ page }) => {
    const soon = new Date(Date.now() + 3600_000).toISOString();
    await open(page, {
      rows: [
        ...Array.from({ length: 6 }, (_, i) => news(`road-${i}`, { title: `Road ${i} closed` })),
        news('orbit', { title: 'New telescope image', geo_scope: 'national', state: null }),
        row('fair', { tag: 'event', highlight: 'Book fair. Entry free', event_start: soon }),
        row('chat'),
      ],
    });
    const track = page.locator('.lt-track');
    await expect(track).toHaveClass(/moving/);
    await expect(slides(page)).toHaveCount(2);

    await scrollPastCircles(page);
    await page.getByRole('button', { name: 'Pause the latest posts' }).tap();
    await expect(track).not.toHaveClass(/moving/);
    await scroller(page).evaluate((el) => el.scrollTo({ top: 0 }));

    await page.getByRole('button', { name: 'Free', exact: true }).tap();
    await expect(slides(page)).toHaveCount(1);
    await expect(slides(page)).toContainText('Book fair');
    await page.goBack();
    await expect(slides(page)).toHaveCount(2);

    await page.locator('.lt-item').first().tap();
    await expect(page).toHaveURL(/\/posts\/road-0/);
  });

  test('Technology shows papers and space news, says what they are, and keeps out of the feed', async ({
    page,
  }) => {
    const topic = (name: string, research?: string) => ({
      geo_scope: 'international',
      state: null,
      country: null,
      template_data: { topic: { id: 'technology', name, ...(research ? { research } : {}) } },
    });
    await open(page, {
      rows: [
        news('robot', { title: 'A robot that folds paper', ...topic('Research', 'preprint') }),
        news('rocket', { title: 'New engine tested', ...topic('Space') }),
        news('road'),
        row('chat'),
      ],
    });
    await expect(slides(page)).toHaveCount(1);
    await page.getByRole('button', { name: 'Technology', exact: true }).tap();
    await expect(slides(page)).toHaveCount(2);
    await expect(slides(page).first()).toContainText('Technology · Research (preprint)');
    await expect(slides(page).last()).toContainText('Technology · Space');
    if (process.env['SHOT']) await page.screenshot({ path: process.env['SHOT'] });
    await page.getByRole('button', { name: 'Technology', exact: true }).tap();
    await expect(slides(page)).toHaveCount(1);
  });

  test('an area without posts of its own shows its news instead', async ({ page }) => {
    await open(page, {
      rows: [news('world', { geo_scope: 'international' }), news('kerala', { geo_scope: 'state' })],
    });
    await expect(page.getByText('No resident posts in Kerala yet')).toBeVisible();
    await expect(slides(page)).toHaveCount(2);
    await expect(slides(page).first()).toHaveAttribute('data-key', 'kerala');
  });
});

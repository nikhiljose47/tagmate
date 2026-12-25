import { devices, expect, Page, Route, test } from '@playwright/test';

// Marking an area on a post, on desktop and mobile. The backend is mocked: nothing real is written.
// REAL_MAP=1 loads real map tiles and saves screenshots to test-results/post-area.

const UID = '00000000-0000-4000-8000-000000000001';
const PIN_ID = '10000000-0000-4000-8000-000000000001';
const AREA_ID = '10000000-0000-4000-8000-000000000002';
const STATE_ID = '10000000-0000-4000-8000-000000000003';
const HOME = { lat: 12.952, lng: 77.7 };
const REAL_MAP = !!process.env['REAL_MAP'];

type Row = Record<string, unknown>;
const post = (id: string, highlight: string, extra: Row = {}): Row => ({
  id,
  highlight,
  username: 'Tester',
  user_id: UID,
  post_type: 'personal',
  tag: 'around',
  ...HOME,
  expires_in: 1440,
  created_at: new Date().toISOString(),
  published_at: new Date().toISOString(),
  publish_status: 'published',
  images: [],
  hood_id: 'Marathahalli',
  state: 'KA',
  country: 'India',
  location_type: 'pinpoint',
  geo_scope: 'place',
  ...extra,
});

/** Signs in with a made-up session and returns the rows the app writes to `tags`. */
async function setUp(page: Page): Promise<Row[]> {
  const rows = [
    post(PIN_ID, 'Pin post'),
    post(AREA_ID, 'Area post', { radius_m: 600 }),
    post(STATE_ID, 'State post', { lat: null, lng: null, geo_scope: 'state' }),
  ];
  const writes: Row[] = [];
  const user = { id: UID, aud: 'authenticated', role: 'authenticated', email: 't@example.com' };
  const exp = Math.floor(Date.now() / 1000) + 36_000;
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const token = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: UID, role: 'authenticated', exp })}.x`;
  const session = {
    access_token: token,
    refresh_token: 'x',
    token_type: 'bearer',
    expires_in: 36_000,
    expires_at: exp,
    user,
  };
  await page.addInitScript(
    (value) => localStorage.setItem('sb-peiriuszdvhtwewydgte-auth-token', value),
    JSON.stringify(session),
  );
  await page.routeWebSocket(/supabase\.co/, () => undefined);
  await page.route('**/*.supabase.co/**', async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const single = (request.headers()['accept'] ?? '').includes('vnd.pgrst.object');
    const json = (body: unknown) => route.fulfill({ json: body });
    if (url.pathname.startsWith('/auth/')) return json(user);
    if (url.pathname.endsWith('/my_user_profile')) {
      return json({
        uid: UID,
        name: 'Tester',
        account_type: 'personal',
        home_state: 'KA',
        home_country: 'India',
        home_place: 'Marathahalli',
        home_lat: HOME.lat,
        home_lng: HOME.lng,
      });
    }
    if (url.pathname.endsWith('/rpc/fetch_tags_in_bounds')) return json([rows[1]]);
    if (url.pathname.endsWith('/tags')) {
      const id = url.searchParams.get('id')?.replace('eq.', '');
      const found = rows.find((row) => row['id'] === id);
      if (request.method() !== 'GET') {
        const body = request.postDataJSON() as Row;
        writes.push(body);
        return json({ ...(found ?? post('10000000-0000-4000-8000-000000000009', '')), ...body });
      }
      return json(single || id ? (single ? found : [found]) : rows);
    }
    return json(single ? {} : []);
  });
  await page.route('**/api/**', (route) =>
    route.fulfill({
      json: {
        display_name: 'Marathahalli',
        address: { suburb: 'Marathahalli', state: 'Karnataka', country: 'India' },
      },
    }),
  );
  if (!REAL_MAP) {
    const style = { version: 8, sources: {}, layers: [] };
    await page.route(/maptiler\.com|openfreemap\.org/, (route) => route.fulfill({ json: style }));
  }
  return writes;
}

async function shot(page: Page, name: string): Promise<void> {
  if (!REAL_MAP) return;
  await page.waitForTimeout(2500);
  await page.screenshot({
    path: `test-results/post-area/${test.info().title.split(' ')[0]}-${name}.png`,
  });
}

/** Goes through the composer to the preview, with the map loaded. */
async function openPreview(page: Page): Promise<void> {
  await page.goto('/post');
  await page.locator('.tag-card').first().click();
  await page.locator('#post-headline').fill('Water supply is off here');
  await page.getByRole('button', { name: 'Where?' }).click();
  await expect(page.getByRole('button', { name: 'Area', exact: true })).toBeEnabled({
    timeout: 20_000,
  });
}

const size = (page: Page) => page.locator('.lp-area-size strong');

async function metres(page: Page): Promise<number> {
  const [value, unit] = ((await size(page).textContent()) ?? '').trim().split(' ');
  return Number(value) * (unit === 'km' ? 1000 : 1);
}

async function drag(page: Page, from: [number, number], to: [number, number]): Promise<void> {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 8 });
  await page.mouse.up();
}

async function centreOf(page: Page, selector: string): Promise<[number, number]> {
  const box = (await page.locator(selector).boundingBox())!;
  return [box.x + box.width / 2, box.y + box.height / 2];
}

const { defaultBrowserType: _browser, ...phone } = devices['Pixel 7'];

for (const [name, use] of [
  ['desktop', { viewport: { width: 1280, height: 800 } }],
  ['mobile', phone],
] as const) {
  test.describe(name, () => {
    test.use(use);

    test(`${name} marks, resizes and publishes an area`, async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      const writes = await setUp(page);
      await openPreview(page);
      await shot(page, '1-pin');

      await page.getByRole('button', { name: 'Area', exact: true }).click();
      await expect(size(page)).toHaveText('500 m across');
      await page.waitForTimeout(600);
      await shot(page, '2-area');

      // The edge handle resizes; the limits hold however far it is pulled.
      const slider = page.locator('.lp-area input');
      const edge = page.locator('.lp-handle').nth(1);
      const [ex, ey] = await centreOf(page, '.lp-handle >> nth=1');
      await drag(page, [ex, ey], [ex - 40, ey]);
      expect(await metres(page)).toBeLessThan(500);
      await expect(edge).toBeVisible();
      await slider.fill('5000');
      await expect(size(page)).toHaveText('5 km across');
      await slider.fill('100');
      await expect(size(page)).toHaveText('100 m across');
      await slider.fill('1200');
      await expect(size(page)).toHaveText('1.2 km across');
      await page.waitForTimeout(600);

      // The centre handle moves it without changing the size.
      const [cx, cy] = await centreOf(page, '.lp-handle >> nth=0');
      await drag(page, [cx, cy], [cx + 50, cy + 20]);
      await expect(size(page)).toHaveText('1.2 km across');
      await page.waitForTimeout(600);

      // Drawing replaces the circle.
      await page.getByRole('button', { name: 'Draw' }).click();
      const [mx, my] = await centreOf(page, '.lp');
      if (name === 'mobile') {
        const cdp = await page.context().newCDPSession(page);
        const touch = (type: string, x: number, y: number) =>
          cdp.send('Input.dispatchTouchEvent', {
            type: type as 'touchStart',
            touchPoints: type === 'touchEnd' ? [] : [{ x, y }],
          });
        await touch('touchStart', mx, my);
        for (let step = 1; step <= 8; step++) await touch('touchMove', mx, my + step * 7);
        await touch('touchEnd', mx, my + 56);
      } else {
        await drag(page, [mx, my], [mx, my + 56]);
      }
      await expect(page.locator('.lp-draw')).toHaveCount(0);
      expect(await metres(page)).not.toBe(1200);
      expect(await metres(page)).toBeGreaterThan(100);
      const drawn = await metres(page);
      await shot(page, '3-drawn');

      // Posting waits until the area is confirmed.
      await page.locator('.publish-btn').click();
      await expect(page.getByText('Tap OK to keep the area')).toBeVisible();
      expect(writes).toHaveLength(0);

      await page.getByRole('button', { name: 'OK', exact: true }).click();
      await expect(page.locator('.lp-address-size')).toContainText('area');
      await expect(page.locator('.feed-preview-author')).toContainText('area');
      await shot(page, '4-saved');

      await page.locator('.publish-btn').click();
      await expect.poll(() => writes.length).toBe(1);
      const radius = writes[0]!['radius_m'] as number;
      expect(Math.abs(radius * 2 - drawn)).toBeLessThanOrEqual(10);
      expect(radius).toBeGreaterThanOrEqual(50);
      expect(radius).toBeLessThanOrEqual(2500);
      expect(errors).toEqual([]);
    });

    test(`${name} cancels, switches back to a pin and posts it without a radius`, async ({
      page,
    }) => {
      const writes = await setUp(page);
      await openPreview(page);
      const area = page.getByRole('button', { name: 'Area', exact: true });
      await area.click();
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(page.locator('.lp-pin')).toBeVisible();
      await area.click();
      await page.getByRole('button', { name: 'OK', exact: true }).click();
      await expect(page.locator('.lp-pin')).toHaveCount(0);
      await page.getByRole('button', { name: 'Pin', exact: true }).click();
      await expect(page.locator('.lp-pin')).toBeVisible();
      await page.locator('.publish-btn').click();
      await expect.poll(() => writes.length).toBe(1);
      expect(writes[0]).not.toHaveProperty('radius_m');
      expect(writes[0]!['lat']).toBeCloseTo(HOME.lat, 1);
    });

    test(`${name} shows the area on details and on the Hood map`, async ({ page }) => {
      await setUp(page);
      await page.goto(`/posts/${PIN_ID}`);
      await expect(page.locator('.directions-row')).toBeVisible();
      await expect(page.locator('app-area-map')).toHaveCount(0);
      await page.goto(`/posts/${STATE_ID}`);
      await expect(page.locator('.detail-body')).toBeVisible();
      await expect(page.locator('app-area-map')).toHaveCount(0);

      await page.goto(`/posts/${AREA_ID}`);
      await page.locator('.directions-row').scrollIntoViewIfNeeded();
      await expect(page.locator('app-area-map')).toContainText('1.2 km across');
      await expect(page.locator('app-area-map canvas')).toBeVisible();
      await shot(page, '5-details');
      await page.getByRole('button', { name: 'Open area on map' }).click();
      await expect(page).toHaveURL(/\/hood/);
      await expect(page.locator('#map canvas')).toBeVisible();
      await shot(page, '6-hood');
    });

    test(`${name} draws the circle when a marker is selected on Hood`, async ({ page }) => {
      await setUp(page);
      const loaded = page.waitForResponse(/fetch_tags_in_bounds/, { timeout: 20_000 });
      await page.goto('/hood');
      await loaded;
      await page.waitForTimeout(1500);
      const [x, y] = await centreOf(page, '#map canvas');
      await page.mouse.click(x, y);
      await expect(page.locator('.maplibregl-popup')).toContainText('Area post');
      await shot(page, '8-hood-selected');
      await page.mouse.click(x - 100, y + 150);
      await expect(page.locator('.maplibregl-popup')).toHaveCount(0);
      await shot(page, '9-hood-cleared');
    });

    test(`${name} edits the location of a published post`, async ({ page }) => {
      const writes = await setUp(page);
      const save = page.getByRole('button', { name: 'Save Changes' });
      await page.goto(`/post/edit/${PIN_ID}`);
      await page.getByRole('button', { name: 'Change', exact: true }).click();
      await page.getByRole('button', { name: 'Area', exact: true }).click({ timeout: 20_000 });
      await shot(page, '7-edit');
      await page.getByRole('button', { name: 'OK', exact: true }).click();
      await save.click();
      await expect.poll(() => writes.length).toBe(1);
      expect(writes[0]!['radius_m']).toBe(250);

      await page.goto(`/post/edit/${AREA_ID}`);
      await expect(page.locator('.location-row')).toContainText('1.2 km area');
      await page.getByRole('button', { name: 'Change', exact: true }).click();
      await page.getByRole('button', { name: 'Edit', exact: true }).waitFor();
      await page.getByRole('button', { name: 'Pin', exact: true }).click();
      await save.click();
      await expect.poll(() => writes.length).toBe(2);
      expect(writes[1]!['radius_m']).toBeNull();

      await page.goto(`/post/edit/${STATE_ID}`);
      await expect(save).toBeVisible();
      await expect(page.locator('.location-row')).toHaveCount(0);
      await save.click();
      await expect.poll(() => writes.length).toBe(3);
      expect(writes[2]).toEqual({ highlight: 'State post' });
    });

    if (name === 'mobile') {
      test('mobile scrolls to the Post button with a finger', async ({ page }) => {
        await setUp(page);
        await openPreview(page);
        const [x, y] = await centreOf(page, '.lp-address');
        const cdp = await page.context().newCDPSession(page);
        const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: number) =>
          cdp.send('Input.dispatchTouchEvent', {
            type,
            touchPoints: at === undefined ? [] : [{ x, y: at }],
          });
        await touch('touchStart', y);
        for (let step = 1; step <= 12; step++) await touch('touchMove', y - step * 18);
        await touch('touchEnd');
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(50);
        await expect(page.locator('.publish-btn')).toBeInViewport({ ratio: 1 });
      });
    }
  });
}

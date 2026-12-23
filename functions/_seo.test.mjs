import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describePost, isIndexable, structuredData } from './_seo.js';
import { STATE_NAMES } from './_states.js';
import { onRequest as sitemap } from './sitemap.xml.js';

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
const now = Date.now();
const row = (over = {}) => ({
  id: '11111111-1111-1111-1111-111111111111',
  highlight: 'Free  yoga\nin the park',
  state: 'KA',
  country: 'India',
  tag: 'notice',
  images: [],
  created_at: new Date(now - 3600e3).toISOString(),
  expires_in: 1440,
  ...over,
});

test('describes a post with the full state name and its first photo, not a video', () => {
  const seo = describePost(row({ images: ['https://x/a.mp4', 'https://x/b.webp'] }), STATE_NAMES);
  assert.equal(seo.title, 'Free yoga in the park – Karnataka | Todbook');
  assert.equal(seo.image, 'https://x/b.webp');
});

test('only live, non-personal posts are indexable', () => {
  assert.equal(isIndexable(row()), true);
  assert.equal(isIndexable(row({ tag: 'dating' })), false);
  assert.equal(isIndexable(row({ expires_in: 10 })), false);
  assert.equal(
    isIndexable(row({ expires_in: 10, event_start: new Date(now + 1e8).toISOString() })),
    true,
  );
});

test('events get Event data, everything else a forum post', () => {
  const event = row({ event_start: '2027-01-01T10:00:00Z', hood_id: 'Cubbon Park, Bengaluru' });
  const data = structuredData(event, describePost(event, STATE_NAMES));
  assert.equal(data['@type'], 'Event');
  assert.equal(data.location.name, 'Cubbon Park');
  assert.equal(structuredData(row(), describePost(row()))['@type'], 'DiscussionForumPosting');
});

test('the sitemap still answers when the database does not', async () => {
  const response = await sitemap({ env: {}, request: new Request('https://todbook.com/sitemap.xml') });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /<loc>https:\/\/todbook\.com\/<\/loc>/);
});

test('state names match the app list', () => {
  const app = [
    ...read('../src/app/core/data/state-codes.ts').matchAll(/code: '(\w+)',\s*name: '([^']+)'/g),
  ];
  assert.deepEqual(STATE_NAMES, Object.fromEntries(app.map((m) => [m[1], m[2]])));
});

test('every app route is listed in _redirects, so it is not served as a 404', () => {
  const routes = [...read('../src/app/app.routes.ts').matchAll(/^ {4}path: '([^']+)'/gm)].map(
    (m) => m[1],
  );
  const listed = read('../public/_redirects')
    .split('\n')
    .map((line) => line.split(' ')[0]);
  assert.ok(routes.length > 8);
  for (const route of routes.filter((r) => r !== 'not-found' && !r.startsWith('posts/'))) {
    const path = `/${route.replace(/:\w+/, '*')}`;
    assert.ok(listed.includes(path), `${path} is missing from public/_redirects`);
  }
});

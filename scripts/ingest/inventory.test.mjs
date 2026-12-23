// Inventory, robots gate and collection guardrails (offline).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchWithRetry, findChanged, fingerprint, ingest, validateItem } from './contract.mjs';
import { buildInventory, loadAppRules, testSignal } from './inventory.mjs';
import { assertRobotsAllowed, clearRobotsCache, isAllowed, parseRobots } from './robots.mjs';

const NOW = Date.parse('2026-12-23T06:00:00Z');
const h = (n) => new Date(NOW + n * 3600_000).toISOString();
const row = (o = {}) => ({ id: Math.random().toString(36), user_id: 'u', username: 'x', highlight: 'Pottery morning', tag: 'around', created_at: h(-1), expires_in: 600, images: [], state: 'Karnataka', country: 'India', lat: 12.9, lng: 77.6, publish_status: 'published', ...o });
const item = (o = {}, n = {}) => ({ source: 'manual_event', externalId: '1', expiresAt: h(5), normalized: { title: 'A', highlight: 'A', tag: 'event', event_start: h(1), event_end: h(3), ...n }, ...o });

test('inventory separates what is visible, hidden by the switch, expired and test', async () => {
  const rules = await loadAppRules();
  const r = buildInventory([
    row(), row({ highlight: 'Bike for sale', tag: 'shop', price: 900 }), row({ highlight: 'Old one', created_at: h(-100) }),
    row({ highlight: 'Meetup', tag: 'event', event_start: h(40), event_end: h(42), created_at: h(-90) }), row({ highlight: 'Meetup', tag: 'event', event_start: h(40), event_end: h(42) }),
    row({ highlight: 'Test' }), row({ highlight: '[E2E Seed] Community meetup event', created_at: h(-90) }), row({ highlight: 'Closed one', current_status: 'closed' }),
    row({ highlight: 'Coded state', state: 'KA' }), row({ highlight: 'Broken date', event_end: 'soon' }), row({ highlight: 'Draft', publish_status: 'draft' }),
    row({ highlight: 'Backwaters walk', state: 'Kerala', lat: null, lng: null }),
  ].map(rules.rowToTag), rules, NOW);
  const b = r.scopes.Karnataka;
  assert.deepEqual([b.published, b.active, b.activeDefault, b.activeAds], [10, 5, 4, 1]);
  assert.deepEqual([b.expired, b.ownerEnded, b.duplicates, b.testConfirmed, b.testActive], [2, 1, 1, 2, 1]);
  assert.deepEqual([b.badTimestamps, b.endingIn24h, b.endingIn72h], [1, 4, 5]);
  assert.deepEqual([b.mix.events, b.mix.local, b.mix.discoveries, b.shortBy], [1, 1, 3, 45]);
  assert.deepEqual([r.scopes.Kerala.active, r.scopes.Kerala.onMap], [1, 0]);
  assert.equal(r.candidates.length, 2);
});

test('test-content check never flags genuine posts that mention a test', () => {
  for (const t of ['Mock test for class 10', 'Test series for PSC exam', 'Free eye test camp', 'Test match screening', 'പുസ്തക മേള', 'Yoga']) {
    assert.equal(testSignal({ highlight: t }), null, t);
  }
  for (const t of ['Test', 'testing 6', 'Test Ads', '[E2E Seed] x', 'Test post – please ignore', '$$']) assert.ok(testSignal({ highlight: t }), t);
});

test('robots: specific disallow beats general allow; our own group beats *', () => {
  const rules = parseRobots('User-Agent: *\nAllow: /\nDisallow: /events/feed.json\nDisallow: /*?*ref=\n\nUser-agent: Googlebot\nDisallow: /');
  assert.equal(isAllowed(rules, 'https://a.in/events/feed.json'), false);
  assert.equal(isAllowed(rules, 'https://a.in/events'), true);
  assert.equal(isAllowed(rules, 'https://a.in/x?a=1&ref=2'), false);
  assert.equal(isAllowed(parseRobots('User-agent: *\nDisallow: /\nUser-agent: TodbookIngest\nDisallow: /private'), 'https://a.in/x'), true);
  assert.equal(isAllowed(parseRobots('User-agent: *\nDisallow:'), 'https://a.in/x'), true);
  assert.equal(isAllowed(parseRobots('User-agent: *\nDisallow: /a$'), 'https://a.in/ab'), true);
});

test('robots: a blocked page is refused before it is requested', async () => {
  clearRobotsCache();
  const fetchImpl = async () => ({ ok: true, text: async () => 'User-agent: *\nDisallow: /feed' });
  await assert.rejects(assertRobotsAllowed('https://b.in/feed', { fetchImpl }), /blocked by robots/);
  await assertRobotsAllowed('https://b.in/open', { fetchImpl });
  clearRobotsCache();
  await assertRobotsAllowed('https://b.in/feed', { fetchImpl: async () => ({ ok: false }) });
  clearRobotsCache();
});

test('unreadable or contradictory dates are rejected, never treated as open-ended', () => {
  const now = new Date(NOW);
  assert.deepEqual(validateItem(item(), now), []);
  assert.ok(validateItem(item({ expiresAt: 'soon' }), now).includes('bad expiresAt'));
  assert.ok(validateItem(item({}, { event_start: 'x' }), now).includes('bad event_start'));
  assert.ok(validateItem(item({}, { event_start: null }), now).includes('event without start'));
  assert.ok(validateItem(item({}, { event_end: h(0) }), now).includes('event ends before it starts'));
  assert.ok(validateItem(item({ expiresAt: h(-1) }), now).includes('expired'));
});

test('rate limiting stops at once; server errors still retry', async () => {
  const real = globalThis.fetch;
  try {
    let calls = 0;
    globalThis.fetch = async () => { calls++; return { status: 429 }; };
    await assert.rejects(fetchWithRetry('https://c.in/'), /429/);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = real; }
});

test('source edits are reported, and an equal time in another offset is not an edit', () => {
  const stored = [{ external_id: '1', expires_at: h(5), normalized: { title: 'A', event_start: '2026-12-23T12:30:00+05:30', event_end: h(3) } }];
  assert.deepEqual(findChanged([item()], stored), []);
  assert.deepEqual(findChanged([item({}, { event_start: h(2) })], stored), ['1']);
  assert.deepEqual(findChanged([item({ externalId: 'new' })], stored), []);
});

test('fingerprint matches across sources but keeps different days apart', () => {
  const a = fingerprint({ title: 'AI Meetup – Bengaluru!', event_start: '2026-12-24T18:00:00+05:30' });
  assert.equal(a, fingerprint({ title: 'ai meetup bengaluru', event_start: '2026-12-24T12:30:00Z' }));
  assert.notEqual(a, fingerprint({ title: 'AI Meetup Bengaluru', event_start: '2026-12-25T18:00:00+05:30' }));
  assert.equal(fingerprint({ title: '!!' }), null);
});

test('dry run is the default and never touches the network', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('network used'); };
  try { assert.equal((await ingest([item()], { now: new Date(NOW) })).counts.inserted, 0); } finally { globalThis.fetch = real; }
});

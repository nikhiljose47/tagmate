// Tests for the shared ingestion contract and BLR Today adapter (offline fixture).
//   npm run test:ingest
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { cleanText, ingest, safeHttpsUrl, validateItem } from './contract.mjs';
import { mapEvent, readEvents } from './sources/blr-today.mjs';

const NOW = new Date('2027-02-20T00:00:00Z');
const ev = (over = {}) => ({
  '@type': 'Event',
  name: 'Teatime <b>Cakes</b>',
  description: 'Learn <script>alert(1)</script> cakes',
  url: 'https://example.org/e/1',
  startDate: '2027-02-22T09:00:00+05:30',
  endDate: '2027-02-22T17:00:00+05:30',
  location: { name: 'Lavonne Academy', address: { addressLocality: 'Bangalore' }, geo: { latitude: 12.96, longitude: 77.63 } },
  ...over,
});

test('cleanText strips HTML and never emits <', () => {
  assert.equal(cleanText('a <b>b</b> <script>x</script> 1 < 2'), 'a b x 1 ‹ 2');
});

test('safeHttpsUrl only accepts https without credentials', () => {
  assert.ok(safeHttpsUrl('https://a.b/c'));
  for (const u of ['http://a.b', 'javascript:alert(1)', 'https://u:p@a.b', 'data:text/html,x', 'nope']) {
    assert.equal(safeHttpsUrl(u), null, u);
  }
});

test('mapEvent normalizes a schema.org event', () => {
  const item = mapEvent({ id: 'abc', url: 'https://example.org/e/1', event_json: JSON.stringify(ev()) }, NOW);
  assert.equal(item.source, 'blr_today');
  assert.equal(item.externalId, 'abc');
  assert.equal(item.normalized.tag, 'event');
  assert.equal(item.normalized.title, 'Teatime Cakes');
  assert.ok(!item.normalized.highlight.includes('<'));
  assert.match(item.normalized.highlight, /IST/);
  assert.equal(item.normalized.lat, 12.96);
  assert.equal(item.expiresAt, new Date('2027-02-22T17:00:00+05:30').toISOString());
  assert.deepEqual(validateItem(item, NOW), []);
});

test('mapEvent drops past, undated and malformed events; unsafe links become null', () => {
  assert.equal(mapEvent({ id: 'p', event_json: JSON.stringify(ev({ startDate: '2026-01-01T00:00:00Z', endDate: null })) }, NOW), null);
  assert.equal(mapEvent({ id: 'u', event_json: JSON.stringify(ev({ startDate: null })) }, NOW), null);
  assert.equal(mapEvent({ id: 'm', event_json: '{nope' }, NOW), null);
  const it = mapEvent({ id: 'j', url: 'javascript:x', event_json: JSON.stringify(ev({ url: 'javascript:x' })) }, NOW);
  assert.equal(it.normalized.product_link, null);
  const noGeo = mapEvent({ id: 'g', event_json: JSON.stringify(ev({ location: { name: 'X' } })) }, NOW);
  assert.equal(noGeo.normalized.lat, null); // unknown stays unknown → admin fills in review
});

test('readEvents reads SQLite fixture within horizon; ingest dry-run counts and dedupes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blr-test-'));
  const file = path.join(dir, 'events.db');
  const db = new DatabaseSync(file);
  db.exec('create table events (url TEXT, event_json TEXT, id TEXT)');
  const ins = db.prepare('insert into events values (?, ?, ?)');
  ins.run('https://example.org/e/1', JSON.stringify(ev()), 'a');
  ins.run('https://example.org/e/2', JSON.stringify(ev({ startDate: '2027-06-01T09:00:00Z', endDate: null })), 'far');
  ins.run('https://example.org/e/3', JSON.stringify(ev({ startDate: '2026-01-01T00:00:00Z', endDate: null })), 'past');
  db.close();
  const items = readEvents(file, { now: NOW, days: 7 });
  assert.deepEqual(items.map((i) => i.externalId), ['a']);

  const bad = { ...items[0], externalId: 'b', normalized: { ...items[0].normalized, tag: '' } };
  const { counts, rows } = await ingest([...items, items[0], bad], { dryRun: true, now: NOW, log: () => {} });
  assert.deepEqual(counts, { fetched: 3, valid: 1, rejected: 1, duplicate: 1, inserted: 0, expired: 0, errors: 0 });
  assert.equal(rows[0].external_id, 'a');
  fs.rmSync(dir, { recursive: true, force: true });
});

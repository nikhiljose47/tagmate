// Sample posts (offline): gaps only, always marked, never a pin or an emergency category.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateItem } from './contract.mjs';
import { build, IDEAS, MARK, NOTE, read, statesOf, TAGS } from './sources/samples.mjs';

const NOW = Date.parse('2026-12-25T06:00:00Z');
const REGIONS = [{ state: 'Karnataka', cities: 'Bengaluru' }, { state: 'Karnataka', cities: 'Mysuru' }, { state: 'Goa', cities: null }];
const states = statesOf(REGIONS);
const tally = (items) => { const m = {}; for (const { normalized: n } of items) m[`${n.state}|${n.tag}`] = (m[`${n.state}|${n.tag}`] ?? 0) + 1; return m; };

test('every state gets 4 in every category, all valid, marked, different and without a pin', () => {
  assert.deepEqual([...states], [['Karnataka', ['Bengaluru', 'Mysuru']], ['Goa', ['Goa']]]);
  for (let run = 0; run < 20; run++) {
    const items = build({ states, now: NOW });
    assert.equal(items.length, 2 * TAGS.length * 4);
    assert.ok(Object.values(tally(items)).every((n) => n === 4));
    assert.equal(new Set(items.map((i) => `${i.normalized.state}|${i.normalized.title}`)).size, items.length);
    for (const i of items) {
      assert.deepEqual(validateItem(i, new Date(NOW)), []);
      const n = i.normalized;
      assert.ok(n.title.startsWith(MARK) && n.highlight.includes(NOTE) && n.lat === null && n.online_only === true && !/\d{6}/.test(n.title + n.highlight));
      const left = Date.parse(i.expiresAt) - NOW;
      assert.ok(left > 864e5 && left <= 7 * 864e5, `${n.tag} ${left / 864e5}`);
    }
  }
});

test('order and content are random', () => {
  const a = build({ states, now: NOW }).map((i) => i.normalized.title); const b = build({ states, now: NOW }).map((i) => i.normalized.title);
  assert.notDeepEqual(a, b);
});

test('never an alert, health or help sample; at least 8 ideas each', () => {
  for (const t of ['alert', 'health', 'help', 'dating']) assert.ok(!TAGS.includes(t));
  for (const [t, list] of Object.entries(IDEAS)) assert.ok(new Set(list.map(([x]) => x)).size >= 8, t);
});

test('real and waiting posts count first, and their titles are not used again', () => {
  const have = [...Array(3)].map((_, n) => ({ state: 'Goa', tag: 'job', title: `Real job ${n}` })).concat([...Array(9)].map(() => ({ state: 'Goa', tag: 'food', title: 'x' })));
  const t = tally(build({ states, have, now: NOW }));
  assert.equal(t['Goa|job'], 1); assert.equal(t['Goa|food'], undefined); assert.equal(t['Karnataka|job'], 4);
});

const db = (live, waiting = []) => async (path) => (path.startsWith('ingest_regions') ? REGIONS : path.startsWith('india_states') ? [{ code: 'KA', name: 'Karnataka' }, { code: 'GA', name: 'Goa' }]
  : path.startsWith('tags') ? live : waiting);
const row = { approval_mode: 'auto', allowed_tags: ['job', 'food', 'alert'], adapter_config: { per_category: 4 } };

test('read: state codes match names, ended posts do not count, only the allowed categories', async () => {
  const post = (o) => ({ state: 'GA', tag: 'job', title: 'Real', created_at: '2026-12-24T06:00:00Z', expires_in: 5 * 1440, ...o });
  const t = tally(await read({ row, rest: db([post(), post({ title: 'Old', expires_in: 60 })]), now: NOW }));
  assert.deepEqual(t, { 'Karnataka|job': 4, 'Karnataka|food': 4, 'Goa|job': 3, 'Goa|food': 4 });
});

test('read: before auto publishing only one preview per category, and not again while it waits', async () => {
  const manual = { ...row, approval_mode: 'manual' };
  const first = await read({ row: manual, rest: db([]), now: NOW });
  assert.equal(first.length, TAGS.length);
  const waiting = first.map((i) => ({ normalized: i.normalized, expires_at: i.expiresAt }));
  assert.equal((await read({ row: manual, rest: db([], waiting), now: NOW })).length, 0);
});

// File 03 regression: auto-approval policy, ledger, calendar IST days (PGlite).  npm run test:db
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const MIGRATIONS = fs.readdirSync(new URL('../migrations/', import.meta.url))
  .filter((f) => /^202612(2\d)/.test(f) && f >= '20261220' && !/cleanup|retention/.test(f) && !/file02/.test(f)).sort()
  .map((f) => new URL(`../migrations/${f}`, import.meta.url));
const A = '00000000-0000-0000-0000-00000000000a';
const U = '00000000-0000-0000-0000-00000000000b';
const SYS = '00000000-0000-0000-0000-00000000000c';
let db;

before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.uid', true), '')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    create function auth.role() returns text language sql stable as $$ select auth.jwt()->>'role' $$;
    grant usage on schema auth to anon, authenticated, service_role;
    grant execute on function auth.uid(), auth.jwt(), auth.role() to anon, authenticated, service_role;
    create table public.tags(id uuid primary key default gen_random_uuid(), user_id text not null, username text not null,
      highlight text not null, title text, tag text not null, lat double precision not null, lng double precision not null,
      expires_in integer not null, created_at timestamptz not null, images text[] not null, event_start timestamptz, event_end timestamptz,
      product_link text, post_type text, template_data jsonb, publish_status text not null default 'published',
      published_at timestamptz, state text, country text, hood_id text);
    grant usage on schema public to anon, authenticated, service_role;
    insert into auth.users values ('${A}'), ('${U}'), ('${SYS}');`);
  const needs = ['20261220000000', '20261220010000', '20261220020000', '20261221000000', '20261222000000', '20261223000000', '20261226000000', '20261227000000', '20261228000000'];
  for (const n of needs) {
    const f = fs.readdirSync(new URL('../migrations/', import.meta.url)).find((x) => x.startsWith(n));
    await db.exec(fs.readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  await db.exec(`insert into ingest_config (system_user_id, system_username) values ('${SYS}', 'todbook');
    insert into ingest_sources (key, name, kind, licensed, rights_state, license, enabled) values
      ('feed_auto', 'Auto feed', 'automatic', true, 'enabled', 'CC BY', true),
      ('feed_manual', 'Manual-mode feed', 'automatic', true, 'enabled', 'CC BY', true);
    update ingest_sources set approval_mode = 'auto', allowed_tags = '{event,notice}' where key = 'feed_auto';`);
});

const CLAIMS = { [A]: { sub: A, role: 'authenticated', app_metadata: { role: 'admin' } }, [U]: { sub: U, role: 'authenticated', app_metadata: {} }, svc: { role: 'service_role' } };
async function as(who, sql) {
  const uid = who === 'svc' ? '' : who;
  await db.exec(`reset role; select set_config('request.uid','${uid}',false); select set_config('request.jwt.claims','${JSON.stringify(CLAIMS[who])}',false);
    set role ${who === 'svc' ? 'service_role' : 'authenticated'};`);
  try { return { rows: (await db.query(sql)).rows }; } catch (e) { return { error: e.message }; } finally { await db.exec('reset role'); }
}
const N = { title: 'Jazz night', tag: 'event', lat: 12.97, lng: 77.59, event_start: '2027-01-01T10:00:00Z', state: 'Karnataka', country: 'India' };
let seq = 0;
async function add(over = {}, cols = {}) {
  const id = `i${++seq}`;
  const c = { source: 'feed_auto', source_url: `https://e.test/${id}`, permission_state: 'source_licence', location_precision: 'venue', region_scope: 'city',
    expires_at: new Date(Date.now() + 5 * 86400_000).toISOString(), ...cols };
  const r = await db.query(`insert into ingested_items (source, external_id, source_url, normalized, expires_at, license, attribution, permission_state, location_precision, region_scope)
    values ($1,$2,$3,$4::jsonb,$5,'CC BY','x',$6,$7,$8) returning id`,
  [c.source, id, c.source_url, JSON.stringify({ ...N, title: `Event ${id}`, ...over }), c.expires_at, c.permission_state, c.location_precision, c.region_scope]);
  return r.rows[0].id;
}
const auto = (id) => as('svc', `select auto_publish_ingested_item('${id}') t`);
const note = async (id) => (await db.query(`select review_status, review_note from ingested_items where id='${id}'`)).rows[0];
const tags = async () => (await db.query('select count(*)::int c from tags')).rows[0].c;
const setGlobal = (v) => db.exec(`update ingest_config set auto_approve_enabled = ${v}`);

test('global toggle off forces manual review; on publishes once as auto with no admin identity', async () => {
  const id = await add();
  assert.equal((await auto(id)).rows[0].t, null);
  assert.match((await note(id)).review_note, /global_auto_off/);
  await setGlobal(true);
  const first = await auto(id);
  assert.ok(first.rows[0].t);
  assert.equal(await tags(), 1);
  assert.equal((await auto(id)).rows[0].t, null, 'replay publishes nothing');
  assert.equal(await tags(), 1);
  const ev = (await db.query(`select action, method, actor from ingest_publication_events where item_id='${id}'`)).rows;
  assert.deepEqual(ev, [{ action: 'published', method: 'auto', actor: null }]);
});

test('manual-mode source, blocked permission, needs_review and unverified location stay pending', async () => {
  await setGlobal(true);
  const cases = [
    [await add({}, { source: 'feed_manual' }), /source_manual_mode/],
    [await add({}, { permission_state: 'blocked' }), /permission_blocked/],
    [await add({ needs_review: true, review_reason: 'x' }), /needs_review:x/],
    [await add({}, { location_precision: 'city' }), /location_not_verified/],
    [await add({ tag: 'job' }), /category_not_allowed/],
    [await add({}, { expires_at: new Date(Date.now() + 600_000).toISOString() }), /expiry_unknown_or_imminent/],
    [await add({ lat: null, lng: null }), /no_coordinates/],
  ];
  const before = await tags();
  for (const [id, re] of cases) {
    assert.equal((await auto(id)).rows[0].t, null);
    const n = await note(id);
    assert.equal(n.review_status, 'pending');
    assert.match(n.review_note, re);
  }
  assert.equal(await tags(), before);
});

test('rights-blocked item cannot be approved by an admin either', async () => {
  const id = await add({}, { permission_state: 'blocked' });
  assert.ok((await as(A, `select approve_ingested_item('${id}')`)).error);
});

test('manual valid record stays pending until the admin approves (method manual)', async () => {
  const id = await add({}, { source: 'feed_manual' });
  assert.equal((await note(id)).review_status, 'pending');
  assert.ok((await as(A, `select approve_ingested_item('${id}')`)).rows[0].approve_ingested_item);
  const [e] = (await db.query(`select method, actor from ingest_publication_events where item_id='${id}'`)).rows;
  assert.deepEqual(e, { method: 'manual', actor: A });
});

test('duplicate source URL is not published twice; failed publication leaves it pending and unlogged', async () => {
  const a = await add({}, { source_url: 'https://e.test/same' });
  const b = await add({ title: 'Different' }, { source_url: 'https://e.test/same' });
  assert.ok((await auto(a)).rows[0].t);
  assert.equal((await auto(b)).rows[0].t, null);
  const n = await note(b);
  assert.equal(n.review_status, 'pending');
  assert.match(n.review_note, /auto_failed: duplicate/);
  assert.equal((await db.query(`select count(*)::int c from ingest_publication_events where item_id='${b}'`)).rows[0].c, 0);
});

test('unlocated state-scope posts: blocked by default, flag needed, never fake coordinates', async () => {
  const id = await add({ tag: 'notice', lat: null, lng: null }, { region_scope: 'state', location_precision: 'state' });
  await auto(id);
  assert.match((await note(id)).review_note, /no_coordinates/);
  await db.exec('update ingest_config set allow_unlocated_posts = true');
  assert.equal((await auto(id)).rows[0].t, null, 'tags.lat NOT NULL => publish fails safely');
  assert.match((await note(id)).review_note, /auto_failed/);
  await db.exec('alter table tags alter column lat drop not null; alter table tags alter column lng drop not null');
  const t = (await auto(id)).rows[0].t;
  assert.ok(t);
  const [row] = (await db.query(`select lat, lng from tags where id='${t}'`)).rows;
  assert.deepEqual(row, { lat: null, lng: null });
});

test('controls are admin/service only', async () => {
  const id = await add();
  assert.ok((await as(U, `select set_ingest_auto_approve(true)`)).error);
  assert.ok((await as(U, `select ingest_automation_status()`)).error);
  assert.ok((await as(U, `select auto_publish_ingested_item('${id}')`)).error);
  assert.ok((await as(A, `select auto_publish_ingested_item('${id}')`)).error, 'admin cannot self-authorize auto');
  const pm = await as(A, `select set_ingest_source_mode('feed_auto','paused')`); assert.ok(pm.rows, pm.error);
  assert.equal((await db.query(`select rights_state from ingest_sources where key='feed_auto'`)).rows[0].rights_state, 'paused');
  const st = (await as(A, `select ingest_automation_status() s`)).rows[0].s;
  assert.equal(st.sources.find((s) => s.key === 'feed_auto').mode, 'paused');
  await setGlobal(true);
  assert.equal((await auto(await add())).rows[0].t, null, 'paused source publishes nothing');
  await as(A, `select set_ingest_source_mode('feed_auto','auto')`);
});

test('calendar groups by IST day and counts each first publication once', async () => {
  const id = await add({ title: 'Cal event' }, { source_url: 'https://e.test/cal' });
  assert.ok((await auto(id)).rows[0].t);
  // 2026-12-21 18:45 UTC == 2026-12-22 00:15 IST
  await db.exec(`update ingested_items set first_published_at = '2026-12-21T18:45:00Z', collected_at = '2026-12-21T18:45:00Z' where id = '${id}'`);
  const m = (await as(A, `select * from admin_calendar_month('2026-12-01')`)).rows;
  const d21 = m.find((r) => r.day.toISOString?.().startsWith('2026-12-21') ?? String(r.day).startsWith('2026-12-21'));
  const d22 = m.find((r) => r.day.toISOString?.().startsWith('2026-12-22') ?? String(r.day).startsWith('2026-12-22'));
  const istCount = async (d) => (await db.query(`select count(*)::int c from ingested_items where (first_published_at at time zone 'Asia/Kolkata')::date = '${d}'`)).rows[0].c;
  assert.equal(d21.first_published, await istCount('2026-12-21'));
  assert.equal(d22.first_published, await istCount('2026-12-22'));
  assert.ok(d22.first_published >= 1 && d22.auto_published >= 1);
  const day = (await as(A, `select admin_calendar_day('2026-12-22') d`)).rows[0].d;
  assert.ok(day.items.some((i) => i.id === id), 'drill-down lists the item on its IST day');
  assert.equal(m.length, 31);
});

test('File 02 source register: all new sources registered disabled, unlicensed, manual; migration is idempotent', async () => {
  const q = `select key, enabled, licensed, approval_mode, rights_state from ingest_sources where key in
    ('techsnap','kerala_psc','kerala_iprd','cuelinks','jooble','adzuna','tinkerhub','myscheme','data_gov_in') order by key`;
  const rows = (await db.query(q)).rows;
  assert.ok(rows.length >= 8);
  for (const r of rows) assert.deepEqual([r.enabled, r.licensed, r.approval_mode], [false, false, 'manual'], r.key);
  const f2 = fs.readdirSync(new URL('../migrations/', import.meta.url)).find((x) => x.startsWith('20261227'));
  await db.exec(fs.readFileSync(new URL(`../migrations/${f2}`, import.meta.url), 'utf8'));
  assert.equal((await db.query(q)).rows.length, rows.length);
  await assert.rejects(db.exec(`update ingest_sources set enabled = true, licensed = false where key = 'techsnap'; update ingest_sources set approval_mode = 'auto' where key = 'techsnap'`));
});

test('File 04: nullable coords, 2-strike cancellation withdrawal, analytics distinguish zero/unavailable', async () => {
  const f4 = fs.readdirSync(new URL('../migrations/', import.meta.url)).find((x) => x.startsWith('20261229'));
  await db.exec(fs.readFileSync(new URL(`../migrations/${f4}`, import.meta.url), 'utf8'));
  await db.exec(`insert into ingest_sources (key, name, kind, licensed, rights_state, license, enabled) values ('feed_cancel', 'Cancel feed', 'automatic', true, 'enabled', 'x', true)`);
  const ev = new Date(Date.now() + 3 * 86400_000).toISOString();
  const idA = await add({ title: 'Stays', event_start: ev }, { source: 'feed_cancel' });
  const idB = await add({ title: 'Cancelled', event_start: ev }, { source: 'feed_cancel' });
  const svc = (p) => as('svc', `select ingest_mark_missing('feed_cancel', ${p}) n`);
  assert.equal((await svc(`array['i${seq - 1}']`)).rows[0].n, 0, 'first miss: warn only');
  assert.equal((await note(idB)).review_status, 'pending');
  assert.equal((await svc(`array['i${seq - 1}']`)).rows[0].n, 1, 'second consecutive miss: withdrawn');
  assert.equal((await note(idB)).review_status, 'withdrawn');
  assert.equal((await note(idA)).review_status, 'pending');
  assert.equal((await svc(`array['i${seq - 1}']`)).rows[0].n, 0, 'withdrawn never re-withdrawn');
  assert.ok((await as(U, `select ingest_mark_missing('feed_cancel', array[]::text[])`)).error);
  assert.ok((await as(U, `select admin_calendar_analytics('2026-12-01','2026-12-31')`)).error, 'non-admin blocked');
  const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const a = (await as(A, `select admin_calendar_analytics('${today}','${today}') a`)).rows[0].a;
  assert.equal(a.areas.length, 13, 'all 13 configured areas listed even with zero posts');
  assert.ok(a.areas.some((r) => r.published === 0), 'zero is a real zero');
  assert.equal(a.totals.duplicates, null, 'no run recorded => unavailable, not 0');
  assert.equal(a.totals.withdrawn, 1);
  assert.equal((await note(idA)).review_status, 'pending', 'present item untouched');
  const items = (await as(A, `select admin_calendar_location_items('${today}','${today}', null, 'Karnataka', 20) i`)).rows[0].i;
  assert.ok(items.some((x) => x.title === 'Stays'));
});

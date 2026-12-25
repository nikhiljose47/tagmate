// Calendar tasks, partner status and the sheet, calendar and fixtures connectors (PGlite, all ingest migrations).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const dir = new URL('../migrations/', import.meta.url);
const sql = (start) => fs.readFileSync(new URL(fs.readdirSync(dir).find((f) => f.startsWith(start)), dir), 'utf8');
const A = '00000000-0000-0000-0000-00000000000a';
const U = '00000000-0000-0000-0000-00000000000b';
const SYS = '00000000-0000-0000-0000-00000000000c';
let db;
async function as(uid, query, claims = {}) {
  await db.query(`select set_config('request.uid', $1, false), set_config('request.jwt.claims', $2, false)`, [uid ?? '', JSON.stringify(claims)]);
  await db.exec(`set role ${uid ? 'authenticated' : claims.role ?? 'anon'}`);
  try { return (await db.query(query)).rows; } finally { await db.exec('reset role'); }
}
const admin = (q) => as(A, q, { app_metadata: { role: 'admin' } });
const service = (q) => as(null, q, { role: 'service_role' });

before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.uid', true), '')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    create function auth.role() returns text language sql stable as $$ select auth.jwt()->>'role' $$;
    grant usage on schema auth, public to anon, authenticated, service_role;
    create function public.canonical_state(s text, c text) returns text language sql immutable as $$ select s $$;
    create table public.users(uid text primary key);
    create table public.tags(id uuid primary key default gen_random_uuid(), user_id text not null, username text not null,
      highlight text not null, title text, tag text not null, lat double precision, lng double precision,
      expires_in integer not null, created_at timestamptz not null, images text[] not null, event_start timestamptz, event_end timestamptz,
      product_link text, post_type text, template_data jsonb, publish_status text not null default 'published',
      published_at timestamptz, state text, country text, hood_id text);
    insert into auth.users values ('${A}'), ('${U}'), ('${SYS}');`);
  for (const m of ['20261220000000', '20261220010000', '20261220020000', '20261221', '20261222', '20261223', '20261226', '20261227', '20261228', '20261229', '20270101', '20270102', '20270103']) await db.exec(sql(m));
  await db.exec(`insert into ingest_config (system_user_id, system_username) values ('${SYS}', 'todbook')`);
  for (const m of ['20270104', '20270105', '20270105', '20270106', '20270106', '20270107', '20270107', '20270108', '20270108', '20270109', '20270109', '20270110', '20270110', '20270111', '20270111', '20270112', '20270112']) await db.exec(sql(m)); // re-running is harmless
});

test('tasks: admins only', async () => {
  await admin(`insert into admin_tasks (title, due_at) values ('Call the turf', now())`);
  assert.equal((await admin(`select * from admin_tasks where title = 'Call the turf'`)).length, 1);
  assert.equal((await as(U, 'select * from admin_tasks')).length, 0);
  await assert.rejects(as(U, `insert into admin_tasks (title, due_at) values ('x', now())`), /row-level security/);
  await assert.rejects(as(null, 'select * from admin_tasks'), /permission denied/);
});

test('new candidates are off with no rights recorded', async () => {
  const rows = (await db.query(`select enabled, licensed, schedule_enabled, approval_mode, rights_state from ingest_sources where key in ('openfootball', 'telangana_gov', 'mandi_prices', 'fca_prices', 'myscheme', 'enam', 'delhi_transit', 'eraktkosh')`)).rows;
  assert.equal(rows.length, 8);
  for (const r of rows) assert.ok(!r.enabled && !r.licensed && !r.schedule_enabled && r.approval_mode === 'manual' && /^pending/.test(r.rights_state));
});

async function item(source, id, n, cols = {}) {
  const c = { url: 'https://turf.example/', scope: null, precision: 'venue', ...cols };
  return (await db.query(`insert into ingested_items (source, external_id, source_url, normalized, expires_at, permission_state, license, region_scope, location_precision)
    values ($1, $2, $3, $4::jsonb, now() + interval '9 days', 'source_licence', 'x', $5, $6) returning id`, [source, id, c.url, JSON.stringify({ tag: 'game', lat: 10, lng: 76, ...n }), c.scope, c.precision])).rows[0].id;
}
const start = (days) => new Date(Date.now() + days * 864e5).toISOString();

test('a partner sheet: allowed, collected once, then publishes by itself; same page is fine, same match is not', async () => {
  await admin(`insert into ingest_sources (key, name, kind, homepage, feed_url, adapter, source_type, allowed_tags, partner_status)
    values ('turf', 'Turf', 'automatic', 'https://turf.example/', 'https://docs.google.com/spreadsheets/d/x', 'sheet', 'sheet', '{game}', 'approved')`);
  await assert.rejects(admin(`select set_ingest_source_mode('turf', 'auto_collect')`), /rights first/);
  await admin(`select set_ingest_source_rights('turf', true, 'Owner agreed in writing', 'Written permission')`);
  await assert.rejects(admin(`select set_ingest_source_mode('turf', 'auto_publish')`), /at least once/);
  await admin(`select set_ingest_source_mode('turf', 'auto_collect')`);
  const [run] = await service(`select * from ingest_claim_source('turf')`);
  await service(`select ingest_release_source('turf', '${run.lease_token}', true)`);
  await admin(`select set_ingest_source_mode('turf', 'auto_publish')`);
  await admin('select set_ingest_auto_approve(true)');
  const auto = async (id) => (await service(`select auto_publish_ingested_item('${id}') t`))[0].t;
  assert.ok(await auto(await item('turf', '1', { title: 'Sunday 5s', event_start: start(2) })));
  assert.ok(await auto(await item('turf', '2', { title: 'Sunday 5s', event_start: start(3) })), 'next date of the same match');
  assert.ok(await auto(await item('turf', '3', { title: 'Cup final', event_start: start(2) })), 'another match on the same page');
  const same = await item('turf', '4', { title: 'Sunday 5s', event_start: (await db.query(`select normalized->>'event_start' s from ingested_items where external_id = '1' and source = 'turf'`)).rows[0].s });
  assert.equal(await auto(same), null);
  assert.equal(await auto(await item('turf', '5', { title: 'Unclear', event_start: start(4), needs_review: true, review_reason: 'unreadable date' })), null);
  await admin(`select set_ingest_pause(true)`);
  assert.equal(await auto(await item('turf', '6', { title: 'While paused', event_start: start(5) })), null);
  await admin(`select set_ingest_pause(false)`);
});

test('fixtures publish without a pin, for every state', async () => {
  await admin(`select set_ingest_source_rights('openfootball', true, 'CC0 licence in the repository', 'CC0 1.0')`);
  const id = await item('openfootball', 'a', { title: 'Premier League: A v B', event_start: start(1), lat: null, lng: null, online_only: true }, { scope: 'international', precision: 'none', url: 'https://github.com/openfootball/football.json' });
  const [{ t }] = await admin(`select approve_ingested_item('${id}') t`);
  assert.equal((await db.query(`select geo_scope from tags where id = '${t}'`)).rows[0].geo_scope, 'international');
});

test('Assam and Noida: every source starts off; warnings are collected by themselves, published by a person, and a cancelled one is hidden', async () => {
  const rows = (await db.query(`select * from ingest_sources where state in ('Assam', 'Uttar Pradesh') or key = 'pb_shabd' or key like 'sachet\\_%' or key like 'gdelt\\_%'`)).rows;
  assert.equal(rows.length, 68);
  for (const r of rows) assert.ok(!r.enabled && !r.licensed && !r.schedule_enabled && r.approval_mode === 'manual' && r.rights_state === 'pending_permission', r.key);
  assert.equal((await db.query(`select count(*)::int n from ingest_sources s where not exists (select 1 from ingest_source_arenas where source_key = s.key) and (state in ('Assam', 'Uttar Pradesh') or adapter = 'sachet')`)).rows[0].n, 0);
  assert.equal((await db.query(`select cities from ingest_regions where key = 'delhi'`)).rows[0].cities, 'New Delhi, Delhi');

  await admin(`select set_ingest_source_rights('sachet_assam', true, 'State feed says public domain', 'Public domain')`);
  await admin(`select set_ingest_source_mode('sachet_assam', 'auto_collect')`);
  await db.query(`update ingest_sources set last_success_at = now() where key = 'sachet_assam'`);
  await assert.rejects(admin(`select set_ingest_source_mode('sachet_assam', 'auto_publish')`), /published by a person/);
  const [run] = await service(`select * from ingest_claim_source('sachet_assam')`);
  assert.equal(run.adapter, 'sachet');
  const id = await item('sachet_assam', '1000009', { title: 'Heavy Rain: Assam', tag: 'alert', lat: null, lng: null, state: 'Assam' }, { scope: 'state', precision: 'state', url: 'https://sachet.ndma.gov.in/cap_public_website/FetchXMLFile?identifier=1000009' });
  const [{ t }] = await admin(`select approve_ingested_item('${id}') t`);
  await assert.rejects(admin(`select ingest_cancel_items('sachet_assam', '{1000009}')`), /permission denied/);
  assert.equal((await service(`select ingest_cancel_items('sachet_assam', '{1000009}') n`))[0].n, 1);
  assert.equal((await db.query(`select publish_status from tags where id = '${t}'`)).rows[0].publish_status, 'draft');
});

test('news leads can be collected daily but never published', async () => {
  await admin(`select set_ingest_source_rights('gdelt_noida', true, 'Terms: free use with a citation', 'GDELT terms')`);
  await admin(`select set_ingest_source_mode('gdelt_noida', 'auto_collect')`);
  const id = await item('gdelt_noida', 'lead', { title: 'Metro timings change', tag: 'notice', lat: null, lng: null, state: 'Uttar Pradesh' }, { scope: 'state', precision: 'none' });
  await db.query(`update ingested_items set permission_state = 'blocked' where id = '${id}'`);
  await assert.rejects(admin(`select approve_ingested_item('${id}')`), /rights not confirmed/);
});

test('Gujarat, Madhya Pradesh, Odisha, Rajasthan: all off and grouped; leads and warnings can be collected on the schedule', async () => {
  const states = `('Gujarat', 'Madhya Pradesh', 'Odisha', 'Rajasthan')`;
  const rows = (await db.query(`select s.*, exists (select 1 from ingest_source_arenas a where a.source_key = s.key) grouped from ingest_sources s where state in ${states}`)).rows;
  assert.equal(rows.length, 21);
  for (const r of rows) assert.ok(r.grouped && !r.enabled && !r.licensed && !r.schedule_enabled && r.rights_state === 'pending_permission', r.key);
  assert.equal((await db.query(`select count(*)::int n from ingest_regions where state in ${states}`)).rows[0].n, 4);
  assert.equal((await db.query(`select count(*)::int n from admin_tasks where source_key is not null and all_day`)).rows[0].n, 21, 'next steps are added once');
  for (const k of ['gdelt_odisha', 'sachet_odisha']) await admin(`select set_ingest_source_rights('${k}', true, 'Open terms', 'terms')`);
  await admin(`select set_ingest_source_mode('gdelt_odisha', 'auto_collect')`);
  await admin(`select set_ingest_source_mode('sachet_odisha', 'auto_collect')`);
});

test('Andhra Pradesh, Bihar, Jharkhand, Punjab: all off and grouped; Bihar press can be scheduled once allowed', async () => {
  const rows = (await db.query(`select s.*, exists (select 1 from ingest_source_arenas a where a.source_key = s.key) grouped from ingest_sources s where state in ('Andhra Pradesh', 'Bihar', 'Jharkhand', 'Punjab')`)).rows;
  assert.equal(rows.length, 26);
  for (const r of rows) assert.ok(r.grouped && !r.enabled && !r.licensed && !r.schedule_enabled && r.rights_state === 'pending_permission', r.key);
  await assert.rejects(admin(`select set_ingest_source_mode('bihar_press', 'auto_collect')`), /rights first/);
  await admin(`select set_ingest_source_rights('bihar_press', true, 'Website policy allows free reuse', 'IPRD policy')`);
  await admin(`select set_ingest_source_mode('bihar_press', 'auto_collect')`);
  assert.equal((await service(`select adapter from ingest_claim_source('bihar_press')`))[0].adapter, 'bihar_press');
});

test('Chhattisgarh, Haryana, Himachal Pradesh, Uttarakhand: all off and grouped, one region each', async () => {
  const states = `('Chhattisgarh', 'Haryana', 'Himachal Pradesh', 'Uttarakhand')`;
  const rows = (await db.query(`select s.*, exists (select 1 from ingest_source_arenas a where a.source_key = s.key) grouped from ingest_sources s where state in ${states}`)).rows;
  assert.equal(rows.length, 20);
  for (const r of rows) assert.ok(r.grouped && !r.enabled && !r.licensed && !r.schedule_enabled && r.rights_state === 'pending_permission', r.key);
  assert.equal((await db.query(`select count(*)::int n from ingest_regions where state in ${states}`)).rows[0].n, 4);
});

test('four states: all off and grouped; the West Bengal events can be scheduled once allowed', async () => {
  const rows = (await db.query(`select s.*, exists (select 1 from ingest_source_arenas a where a.source_key = s.key) grouped from ingest_sources s
    where state in ('Maharashtra', 'Tamil Nadu', 'Telangana', 'West Bengal') and key not in ('tn_gov', 'telangana_gov')`)).rows;
  assert.equal(rows.length, 22);
  for (const r of rows) assert.ok(r.grouped && !r.enabled && !r.licensed && !r.schedule_enabled && r.rights_state === 'pending_permission', r.key);
  assert.equal((await db.query(`select count(*)::int n from ingest_sources where adapter = 'rss' and coalesce(adapter_config->>'tag', allowed_tags[1]) is null and feed_url is not null`)).rows[0].n, 0, 'a feed without a category');
  await assert.rejects(admin(`select set_ingest_source_mode('mahasamvad', 'auto_collect')`), /rights first/);
  await admin(`select set_ingest_source_rights('wb_events', true, 'Copyright page allows free reuse', 'I&CA policy')`);
  await admin(`select set_ingest_source_mode('wb_events', 'auto_collect')`);
  assert.equal((await service(`select adapter from ingest_claim_source('wb_events')`))[0].adapter, 'wb_events');
});

test('the 15 missing states and territories and the national sources: all off and grouped', async () => {
  const rows = (await db.query(`select s.*, exists (select 1 from ingest_source_arenas a where a.source_key = s.key) grouped from ingest_sources s
    where state in ('Arunachal Pradesh', 'Goa', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Sikkim', 'Tripura', 'Andaman and Nicobar Islands', 'Chandigarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Jammu and Kashmir', 'Ladakh', 'Lakshadweep', 'Puducherry')
      or key in ('rbi_press', 'nasa_news', 'gv_india', 'gv_world', 'cricsheet', 'usgs_quakes', 'isro')`)).rows;
  assert.equal(rows.length, 37);
  for (const r of rows) assert.ok(r.grouped && !r.enabled && !r.licensed && !r.schedule_enabled && r.rights_state === 'pending_permission', r.key);
  assert.equal((await db.query('select count(distinct state)::int n from ingest_regions')).rows[0].n, 36, 'every state and territory has a region');
  assert.equal((await db.query(`select count(distinct state)::int n from ingest_sources where adapter = 'sachet'`)).rows[0].n, 36, 'and a warnings feed');
});

test('timer: starts only when something is due, once, and again after a failed start', async () => {
  const check = async () => (await service('select ingest_timer_check() r'))[0].r;
  await assert.rejects(admin('select ingest_timer_check()'), /permission denied/);
  await db.query(`update ingest_sources set next_due_at = now() + interval '1 day', lease_until = null where schedule_enabled`);
  assert.equal((await check()).reason, 'nothing_due');
  await db.query(`update ingest_sources set next_due_at = now() - interval '2 hours' where key = 'bihar_press'`);
  await db.query(`update ingest_sources set next_due_at = now() - interval '1 minute' where key = 'sachet_odisha'`);
  await admin('select set_ingest_pause(true)');
  assert.equal((await check()).reason, 'paused');
  await admin('select set_ingest_pause(false)');
  await db.query(`update ingest_sources set next_due_at = now() - interval '2 hours' where key = 'bihar_press'`);
  await db.query(`update ingest_sources set next_due_at = now() - interval '1 minute' where key = 'sachet_odisha'`);
  assert.equal((await check()).run, true);
  assert.equal((await check()).reason, 'just_started', 'a second timer cannot start another run');
  await service(`select ingest_timer_report('HTTP 403')`);
  assert.equal((await check()).run, true, 'a failed start is tried again');
  await service('select ingest_timer_report(null)');
  await db.query(`update ingest_config set timer_dispatched_at = now() - interval '10 minutes'`);
  await service('select ingest_record_tick()');
  assert.equal((await service('select key from ingest_claim_source()'))[0].key, 'sachet_odisha', 'warnings first');
  assert.equal((await check()).reason, 'running');
  await db.query(`update ingest_config set last_tick_at = now() - interval '25 minutes'`);
  assert.equal((await check()).run, true, 'a run that died does not block the next one');
});

test('sensitive topics always wait for a person; a cricket result publishes by itself', async () => {
  const s = async (t) => (await db.query('select _ingest_sensitive($1) s', [t])).rows[0].s;
  for (const t of ['Two die in Pune road accident', 'Governor condoles demise', 'Three arrested in fraud case', 'सड़क दुर्घटना में दो की मौत', 'Massive explosion at plant']) assert.ok(await s(t), t);
  for (const t of ['CM launches dietary scheme', 'Skill centre opens in Kochi', 'Grapes festival in Nashik', 'New studies on deadlines']) assert.ok(!(await s(t)), t);

  await admin(`select set_ingest_source_rights('cricsheet', true, 'ODC-By 1.0', 'ODC-By 1.0')`);
  await admin(`select set_ingest_source_mode('cricsheet', 'auto_collect')`);
  const [run] = await service(`select * from ingest_claim_source('cricsheet')`);
  await service(`select ingest_release_source('cricsheet', '${run.lease_token}', true)`);
  await admin(`select set_ingest_source_mode('cricsheet', 'auto_publish')`);
  const cols = (n) => ({ scope: 'national', precision: 'none', url: `https://cricsheet.org/matches/#${n}` }); // one page for all matches
  const base = { tag: 'game', lat: null, lng: null, country: 'India', hood_id: 'India', online_only: true };
  const auto = async (id) => (await service(`select auto_publish_ingested_item('${id}') t`))[0].t;
  assert.ok(await auto(await item('cricsheet', 'm1', { ...base, title: 'Result, 19 December 2026: India beat Sri Lanka by 9 wickets', highlight: 'x' }, cols(1))));
  assert.ok(await auto(await item('cricsheet', 'm2', { ...base, title: 'Result, 16 December 2026: India beat Sri Lanka by 96 runs', highlight: 'y' }, cols(2))));
  assert.equal(await auto(await item('cricsheet', 'm3', { ...base, tag: 'notice', title: 'Bus accident near the ground', highlight: 'z' }, cols(3))), null);

  const board = (await admin('select ingest_live_board() b'))[0].b;
  assert.equal(board.sources.cricsheet.today, 3);
  assert.equal(board.sources.cricsheet.auto_today, 2);
  assert.ok(board.week.auto >= 2 && board.week.published >= board.week.auto);
  assert.ok(board.held >= 1);
  await assert.rejects(as(U, 'select ingest_live_board()'), /not authorized/);
});

test('technology: off, own arena, a topic on the post, and a daily limit that the next day lifts', async () => {
  const rows = (await db.query(`select s.* from ingest_sources s join ingest_source_arenas a on a.source_key = s.key and a.arena = 'technology'`)).rows;
  assert.deepEqual(rows.map((r) => r.key).sort(), ['arxiv', 'isro', 'nasa_jpl', 'nasa_news', 'nasa_technology', 'openalex']);
  for (const r of rows) assert.ok(!r.enabled && !r.licensed && !r.schedule_enabled && r.rights_state === 'pending_permission', r.key);
  await admin(`select set_ingest_source_rights('arxiv', true, 'CC0 metadata', 'CC0')`);
  await admin(`select set_ingest_source_mode('arxiv', 'auto_collect')`);
  const [run] = await service(`select * from ingest_claim_source('arxiv')`);
  await service(`select ingest_release_source('arxiv', '${run.lease_token}', true)`);
  await admin(`select set_ingest_source_mode('arxiv', 'auto_publish')`);
  const paper = (n, over = {}) => item('arxiv', n, { tag: 'notice', lat: null, lng: null, title: `A robot that folds paper ${n}`, highlight: 'x', topic: 'Research', research: 'preprint', ...over }, { scope: 'international', precision: 'none', url: `https://arxiv.org/abs/${n}` });
  const auto = async (id) => (await service(`select auto_publish_ingested_item('${id}') t`))[0].t;
  await assert.rejects(as(U, 'select set_technology_daily_cap(5)'), /not authorized/);
  await admin('select set_technology_daily_cap(1)');
  const t = await auto(await paper('1')); assert.ok(t);
  assert.deepEqual((await db.query(`select template_data->'topic' t from tags where id = '${t}'`)).rows[0].t, { id: 'technology', name: 'Research', research: 'preprint' });
  const held = await paper('2');
  assert.equal(await auto(held), null, 'the limit of the day');
  assert.deepEqual((await admin('select ingest_live_board() b'))[0].b.technology, { cap: 1, today: 1 });
  await db.query(`update ingested_items set first_published_at = first_published_at - interval '1 day' where source = 'arxiv' and external_id = '1'`);
  assert.ok((await admin('select ingest_live_board() b'))[0].b.missed >= 1, 'eligible and not out yet');
  await admin('select set_ingest_pause(true)');
  assert.equal(await auto(held), null, 'pause all also stops items that are already collected');
  await admin('select set_ingest_pause(false)');
  assert.ok(await auto(held), 'the next day');
  await admin('select set_technology_daily_cap(15)');
  const odd = await auto(await paper('3', { topic: 'Horoscope' })); assert.ok(odd);
  assert.equal((await db.query(`select template_data->'topic' t from tags where id = '${odd}'`)).rows[0].t, null, 'an unknown topic is dropped');
});

test('an official video and photo credit travel with the post; anything else is dropped', async () => {
  const id = await item('cricsheet', 'm4', { tag: 'game', lat: null, lng: null, country: 'India', online_only: true, title: 'With a video', video: 'dQw4w9WgXcQ', photo_credit: 'Photo: A. Rao, CC BY 4.0' }, { scope: 'national', precision: 'none', url: 'https://cricsheet.org/matches/#4' });
  const [{ t }] = await admin(`select approve_ingested_item('${id}') t`);
  const media = async () => (await db.query(`select template_data->'media' m from tags where id = '${t}'`)).rows[0].m;
  assert.deepEqual(await media(), { video: 'dQw4w9WgXcQ', photo_credit: 'Photo: A. Rao, CC BY 4.0' });
  await db.query(`update ingested_items set normalized = (normalized - 'photo_credit') || '{"video": "\\"><script>"}' where id = '${id}'`);
  assert.equal(await media(), null);
});

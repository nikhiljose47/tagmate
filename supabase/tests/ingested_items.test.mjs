// Regression test for the ingested_items migrations (20261220*).
// Runs the migration on PGlite (real Postgres in WASM) with minimal stubs of
// Supabase's auth schema, roles and the tags columns it writes.
//   npm run test:db
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const MIGRATIONS = [
  '../migrations/20261220000000_ingested_items.sql',
  '../migrations/20261220010000_ingested_items_location_scope.sql',
  '../migrations/20261220020000_ingest_admin_app_metadata.sql',
  '../migrations/20261221000000_ingest_operations.sql',
  '../migrations/20261222000000_ingest_regions.sql',
  '../migrations/20261223000000_ingest_daily_log.sql',
  '../migrations/20261224000000_cleanup_expired_content.sql',
  '../migrations/20261225000000_retention_exempt_users.sql',
  '../migrations/20261226000000_ingest_production_foundation.sql',
].map((f) => new URL(f, import.meta.url));
const A = '00000000-0000-0000-0000-00000000000a'; // admin
const U = '00000000-0000-0000-0000-00000000000b'; // ordinary user
const SYS = '00000000-0000-0000-0000-00000000000c'; // Todbook system account
let db;

before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.uid', true), '')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as
      $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    create function auth.role() returns text language sql stable as
      $$ select auth.jwt()->>'role' $$;
    grant usage on schema auth to anon, authenticated, service_role;
    grant execute on function auth.uid(), auth.jwt(), auth.role() to anon, authenticated, service_role;
    create table public.tags(
      id uuid primary key default gen_random_uuid(), user_id text not null, username text not null,
      highlight text not null, title text, tag text not null, lat double precision not null,
      lng double precision not null, expires_in integer not null, created_at timestamptz not null,
      images text[] not null, event_start timestamptz, event_end timestamptz, product_link text,
      post_type text, template_data jsonb, publish_status text not null default 'published',
      published_at timestamptz, state text, country text, hood_id text);
    grant usage on schema public to anon, authenticated;
    insert into auth.users values ('${A}'), ('${U}'), ('${SYS}');`);
  for (const m of MIGRATIONS) await db.exec(fs.readFileSync(m, 'utf8'));
  await db.exec(`insert into ingest_sources (key, name, kind, licensed, rights_state, license) values ('test_feed', 'Test feed', 'automatic', true, 'enabled', 'test');`);
  await db.exec(`
    insert into ingest_config (system_user_id, system_username) values ('${SYS}', 'todbook');`);
});

// Simulated JWT claims: admin A has trusted app_metadata.role; U tries
// user_metadata.role, which users can set themselves and must be ignored.
const CLAIMS = {
  [A]: { sub: A, app_metadata: { role: 'admin' } },
  [U]: { sub: U, app_metadata: {}, user_metadata: { role: 'admin' } },
};
async function as(uid, sql) {
  const claims = JSON.stringify(CLAIMS[uid] ?? {});
  await db.exec(`reset role; select set_config('request.uid', '${uid}', false);
    select set_config('request.jwt.claims', '${claims}', false); set role authenticated;`);
  try {
    return { rows: (await db.query(sql)).rows };
  } catch (e) {
    return { error: e.message };
  } finally {
    await db.exec('reset role');
  }
}

const N = { title: 'Jazz night', tag: 'event', lat: 12.97, lng: 77.59, expires_in: 1440,
  state: 'Karnataka', country: 'India', hood_id: 'Indiranagar, Bengaluru, Karnataka, 560038, India' };
function item(ext, normalized = N, expiresAt = null) {
  return `insert into ingested_items (source, external_id, source_url, normalized, attribution, license, expires_at)
    values ('test_feed', '${ext}', 'https://blr.today/e/${ext}', '${JSON.stringify(normalized).replace(/'/g, "''")}'::jsonb,
    'BLR Today', 'ODbL', ${expiresAt ? `'${expiresAt}'` : 'null'}) returning id`;
}
async function newItem(ext, normalized, expiresAt) {
  const r = await as(A, item(ext, normalized, expiresAt));
  assert.ok(!r.error, r.error);
  return r.rows[0].id;
}
const tagCount = async () => (await db.query('select count(*)::int c from tags')).rows[0].c;

test('ordinary users cannot touch admin or ingest tables', async () => {
  assert.ok((await as(U, item('x1'))).error, 'insert item');
  assert.equal((await as(U, 'select public.is_admin() as a')).rows[0].a, false, 'user_metadata role ignored');
  assert.equal((await as(A, 'select public.is_admin() as a')).rows[0].a, true, 'app_metadata admin');
  assert.ok((await as(U, `update auth.users set id = id`)).error, 'cannot touch auth.users');
  assert.equal((await db.query(`select to_regclass('public.admin_users') r`)).rows[0].r, null, 'single admin system');
  assert.ok((await as(U, `update ingest_config set system_user_id = '${U}'`)).error, 'change system account');
  assert.equal((await as(U, 'select * from ingested_items')).rows.length, 0);
});

test('only approve/reject functions change review state', async () => {
  const id = await newItem('auth1');
  assert.ok((await as(U, `select approve_ingested_item('${id}')`)).error, 'non-admin approve');
  assert.ok((await as(U, `select reject_ingested_item('${id}', 'x')`)).error, 'non-admin reject');
  assert.ok((await as(A, `update ingested_items set review_status = 'approved' where id = '${id}'`)).error);
  assert.ok((await as(A, `delete from ingested_items where id = '${id}'`)).error, 'no hard delete');
});

test('duplicate (source, external_id) is prevented and reruns are no-ops', async () => {
  await newItem('dup1');
  assert.ok((await as(A, item('dup1'))).error);
  const rerun = await as(A, item('dup1').replace(' returning id', ' on conflict (source, external_id) do nothing returning id'));
  assert.equal(rerun.rows.length, 0);
});

test('approval atomically creates a tag owned by the system account', async () => {
  const id = await newItem('ok1');
  const r = await as(A, `select approve_ingested_item('${id}') as t`);
  assert.ok(!r.error, r.error);
  const [tag] = (await db.query(`select * from tags where id = '${r.rows[0].t}'`)).rows;
  assert.equal(tag.user_id, SYS);
  assert.equal(tag.username, 'todbook');
  assert.equal(tag.expires_in, 1440);
  assert.equal(tag.state, 'Karnataka');
  assert.equal(tag.country, 'India');
  assert.equal(tag.hood_id, N.hood_id);
  assert.equal(tag.template_data.ingest.approved_by, A);
  assert.equal(tag.template_data.ingest.source, 'test_feed');
  const [it] = (await db.query(`select * from ingested_items where id = '${id}'`)).rows;
  assert.equal(it.review_status, 'approved');
  assert.equal(it.reviewed_by, A);
  assert.equal(it.tag_id, tag.id);
  assert.ok((await as(A, `select approve_ingested_item('${id}')`)).error, 'double approval');
});

test('expires_in is remaining validity at publication time', async () => {
  const at = new Date(Date.now() + 90 * 60_000).toISOString(); // 90 min left
  const id = await newItem('exp-pub', { ...N, title: 'Exp pub', expires_in: undefined }, at);
  const t = (await as(A, `select approve_ingested_item('${id}') as t`)).rows[0].t;
  const { expires_in } = (await db.query(`select expires_in from tags where id = '${t}'`)).rows[0];
  assert.ok(expires_in >= 89 && expires_in <= 91, `got ${expires_in}`);
  // A normalized duration longer than the remaining time is capped.
  const id2 = await newItem('exp-cap', { ...N, title: 'Exp cap' }, at);
  const t2 = (await as(A, `select approve_ingested_item('${id2}') as t`)).rows[0].t;
  assert.ok((await db.query(`select expires_in from tags where id = '${t2}'`)).rows[0].expires_in <= 91);
});

test('invalid content is rejected without creating a tag', async () => {
  const before = await tagCount();
  for (const [ext, n] of [
    ['bad-link', { ...N, product_link: 'javascript:alert(1)' }],
    ['bad-html', { ...N, title: '<script>x</script>' }],
    ['bad-loc', { ...N, lat: null }],
    ['bad-exp', { ...N, expires_in: 0 }],
    ['no-tag', { ...N, tag: '' }],
  ]) {
    const id = await newItem(ext, n);
    assert.ok((await as(A, `select approve_ingested_item('${id}')`)).error, ext);
  }
  assert.equal(await tagCount(), before);
});

test('reject records reason; expired items are marked expired, not published', async () => {
  const id = await newItem('rej1');
  assert.ok(!(await as(A, `select reject_ingested_item('${id}', 'off-topic')`)).error);
  const [it] = (await db.query(`select * from ingested_items where id = '${id}'`)).rows;
  assert.equal(it.review_status, 'rejected');
  assert.equal(it.rejection_reason, 'off-topic');

  const before = await tagCount();
  const old = await newItem('old1', N, new Date(Date.now() - 86400_000).toISOString());
  await as(A, `select approve_ingested_item('${old}')`);
  assert.equal((await db.query(`select review_status from ingested_items where id = '${old}'`)).rows[0].review_status, 'expired');
  assert.equal(await tagCount(), before);
});

test('approval refuses a duplicate of a live published post', async () => {
  const n = { ...N, title: 'Dup show' };
  const a = await newItem('dupA', n);
  assert.ok(!(await as(A, `select approve_ingested_item('${a}')`)).error);
  const b = await newItem('dupB', n);
  const r = await as(A, `select approve_ingested_item('${b}')`);
  assert.match(r.error ?? '', /duplicate/);
});

test('permitted images are published; unsafe or unlicensed ones refused', async () => {
  const n = { ...N, title: 'Img ok', images: ['https://cdn.example.com/a.jpg'] };
  const id = await newItem('img1', n);
  const t = (await as(A, `select approve_ingested_item('${id}') as t`)).rows[0].t;
  assert.deepEqual((await db.query(`select images from tags where id = '${t}'`)).rows[0].images, ['https://cdn.example.com/a.jpg']);
  const bad = await newItem('img2', { ...N, title: 'Img bad', images: ['http://x/a.jpg'] });
  assert.match((await as(A, `select approve_ingested_item('${bad}')`)).error ?? '', /unsafe image/);
  const r = await as(A, `insert into ingested_items (source, external_id, normalized) values ('manual_event', 'img3',
    '${JSON.stringify({ ...N, title: 'Img nolic', images: ['https://x.com/a.jpg'] })}'::jsonb) returning id`);
  assert.match((await as(A, `select approve_ingested_item('${r.rows[0].id}')`)).error ?? '', /license/);
});

test('sources and runs are admin-only; automatic sources need licensing to enable', async () => {
  assert.equal((await as(U, 'select * from ingest_sources')).rows?.length ?? 0, 0);
  assert.ok((await as(U, `insert into ingest_sources (key, name) values ('x_src', 'X')`)).error);
  assert.ok((await as(A, `select * from ingest_sources where key = 'blr_today'`)).rows.length === 1);
  assert.ok((await as(A, `update ingest_sources set enabled = true where key = 'cuelinks'`)).error, 'unlicensed auto source');
  assert.ok(!(await as(A, `insert into ingest_sources (key, name) values ('manual_news', 'News')`)).error);
  assert.ok((await as(A, `insert into ingest_runs (source) values ('blr_today')`)).error, 'runs written by service role only');
  assert.equal((await as(U, 'select * from ingest_runs')).rows?.length ?? 0, 0);
});

test('regions are admin-managed; ai_research source starts disabled', async () => {
  assert.equal((await as(U, 'select * from ingest_regions')).rows?.length ?? 0, 0);
  assert.ok((await as(U, `insert into ingest_regions (key, name, state) values ('goa', 'Goa', 'Goa')`)).error);
  assert.equal((await as(A, 'select key from ingest_regions order by key')).rows.map((r) => r.key).join(), 'bengaluru,delhi,haryana,kerala');
  assert.ok(!(await as(A, `insert into ingest_regions (key, name, state, cities) values ('goa', 'Goa', 'Goa', 'Panaji, Margao')`)).error);
  assert.ok((await as(A, `insert into ingest_regions (key, name, state, items_per_day) values ('x1', 'X', 'X', 500)`)).error, 'per-day cap');
  const [src] = (await as(A, `select enabled, licensed from ingest_sources where key = 'ai_research'`)).rows;
  assert.deepEqual(src, { enabled: false, licensed: false });
});

test('daily log is admin-only and one row per day+region', async () => {
  assert.ok((await as(U, `insert into ingest_daily_log (day, region_key) values ('2026-12-23', 'kerala')`)).error);
  assert.ok(!(await as(A, `insert into ingest_daily_log (day, region_key) values ('2026-12-23', 'kerala')`)).error);
  const [row] = (await as(A, `select done, done_by from ingest_daily_log where region_key = 'kerala'`)).rows;
  assert.equal(row.done, true); assert.equal(row.done_by, A);
  assert.ok((await as(A, `insert into ingest_daily_log (day, region_key) values ('2026-12-23', 'kerala')`)).error, 'unique per day+region');
  assert.ok(!(await as(A, `insert into ingest_daily_log (day, region_key) values ('2026-12-23', 'kerala') on conflict (day, region_key) do update set done = false`)).error, 'upsert toggles');
  assert.equal((await as(U, 'select * from ingest_daily_log')).rows?.length ?? 0, 0);
});

test('cleanup deletes expired posts per retention policy', async () => {
  const ins = (user, hoursAgo, mins, title) => db.query(`insert into tags (user_id, username, highlight, title, tag, lat, lng, expires_in, created_at, images)
    values ('${user}', 'x', 'h', '${title}', 'event', 1, 1, ${mins}, now() - interval '${hoursAgo} hours', '{}') returning id`);
  await db.exec(`delete from tags`);
  await ins(SYS, 50, 60, 'sys-expired-2d');      // expired ~49h ago -> deleted (grace 1 day)
  await ins(SYS, 10, 60, 'sys-expired-9h');      // within 1 day grace -> kept
  await ins(SYS, 1, 600, 'sys-live');            // still live -> kept
  await ins(U, 24 * 100, 60, 'user-expired-100d'); // -> deleted (grace 90 days)
  await ins(U, 24 * 10, 60, 'user-expired-10d');   // shown as expired on profile -> kept
  const linked = { id: await newItem('cleanup-linked', { ...N, title: 'Cleanup linked' }) };
  assert.ok(!(await as(A, `select approve_ingested_item('${linked.id}')`)).error);
  await db.query(`update tags set created_at = now() - interval '5 days', expires_in = 60 where id = (select tag_id from ingested_items where id = '${linked.id}')`);
  await db.exec(`insert into ingested_items (source, external_id, normalized, review_status, reviewed_at) values
    ('manual_event', 'old-rej', '{}', 'rejected', now() - interval '40 days'),
    ('manual_event', 'new-rej', '{}', 'rejected', now() - interval '5 days')`);
  assert.ok((await as(A, 'select public.cleanup_expired_content()')).error, 'not callable by app users');
  const r = (await db.query('select public.cleanup_expired_content() as r')).rows[0].r;
  assert.equal(r.system_posts, 2); assert.equal(r.user_posts, 1); assert.equal(r.queue_items, 1);
  const left = (await db.query('select title from tags order by title')).rows.map((x) => x.title);
  assert.ok(left.includes('sys-expired-9h') && left.includes('sys-live') && left.includes('user-expired-10d'));
  assert.ok(!left.includes('sys-expired-2d') && !left.includes('user-expired-100d'));
  const it = (await db.query(`select review_status, tag_id from ingested_items where id = '${linked.id}'`)).rows[0];
  assert.equal(it.review_status, 'approved'); assert.equal(it.tag_id, null, 'approved record kept, link cleared');
  assert.equal((await db.query(`select count(*)::int c from ingested_items where external_id in ('old-rej','new-rej')`)).rows[0].c, 1);
});

test('cleanup never deletes posts of exempt users', async () => {
  await db.exec(`delete from tags; delete from retention_exempt_users;
    insert into retention_exempt_users (user_id, note) values ('${U}', 'keep');`);
  const ins = (user, title) => db.query(`insert into tags (user_id, username, highlight, title, tag, lat, lng, expires_in, created_at, images)
    values ('${user}', 'x', 'h', '${title}', 'event', 1, 1, 60, now() - interval '400 days', '{}')`);
  await ins(U, 'exempt-old');
  await ins(A, 'normal-old');
  const r = (await db.query('select public.cleanup_expired_content() as r')).rows[0].r;
  assert.equal(r.user_posts, 1);
  assert.deepEqual((await db.query('select title from tags')).rows.map((x) => x.title), ['exempt-old']);
  assert.equal((await as(A, 'select * from retention_exempt_users')).error?.includes('permission denied'), true, 'not readable by app users');
});

test('auto publish: service role only, policy-gated, no legacy backfill; audit + calendar', async () => {
  await db.exec(`update ingest_sources set kind = 'automatic', licensed = true, rights_state = 'enabled' where key = 'test_feed'`);
  const [{ id: legacy }] = (await db.query(item('auto-legacy', { ...N, title: 'legacy' }))).rows;
  await db.exec(`update ingested_items set permission_state = 'source_licence', collected_at = now() - interval '1 day', updated_at = now() - interval '1 day' where id = '${legacy}'`);
  await db.exec(`update ingest_sources set approval_mode = 'auto', allowed_tags = '{event}' where key = 'test_feed'`);
  const [{ id }] = (await db.query(item('auto-new', { ...N, title: 'auto new', lat: 10.1 }))).rows;
  await db.exec(`update ingested_items set permission_state = 'source_licence' where id = '${id}'`);
  assert.match((await as(A, `select auto_publish_ingested_item('${id}')`)).error, /permission denied|not authorized/);
  const svc = async (sql) => { await db.exec(`select set_config('request.jwt.claims', '{"role":"service_role"}', false); set role service_role;`); try { return (await db.query(sql)).rows; } finally { await db.exec('reset role'); } };
  assert.equal((await svc(`select auto_publish_ingested_item('${legacy}') as t`))[0].t, null, 'legacy pending not auto-published');
  assert.ok((await svc(`select auto_publish_ingested_item('${id}') as t`))[0].t);
  const [ev] = (await db.query(`select * from ingest_publication_events where item_id = '${id}'`)).rows;
  assert.equal(ev.method, 'auto'); assert.equal(ev.action, 'published'); assert.equal(ev.actor, null);
  const m = (await as(A, `select * from admin_calendar_month(current_date) where auto_published > 0`)).rows;
  assert.equal(m.length, 1);
  assert.match((await as(U, `select * from admin_calendar_month(current_date)`)).error, /not authorized/);
  assert.equal((await as(A, `select withdraw_ingested_item('${id}', 'test')`)).error, undefined);
  await db.exec(`update ingest_sources set rights_state = 'pending_permission', approval_mode = 'manual' where key = 'test_feed'`);
  assert.match((await as(A, `select approve_ingested_item('${legacy}')`)).error, /rights not confirmed/);
});

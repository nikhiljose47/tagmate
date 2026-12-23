// Withdrawal hides events at once; source-rights decisions are admin-only and audited (PGlite).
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
let old;

async function as(uid, query, claims = {}) {
  await db.query(`select set_config('request.uid', $1, false), set_config('request.jwt.claims', $2, false)`, [uid ?? '', JSON.stringify(claims)]);
  await db.exec(`set role ${uid ? 'authenticated' : claims.role ?? 'anon'}`);
  try { return (await db.query(query)).rows; } finally { await db.exec('reset role'); }
}
const admin = (q) => as(A, q, { app_metadata: { role: 'admin' } });
const visible = async (tag) => (await as(null, `select id from tags where id = '${tag}'`)).length === 1;
async function publish(id, source = 'manual_event') {
  await db.query(`insert into ingested_items (source, external_id, source_url, normalized, expires_at) values ($1, $2, $3, $4::jsonb, now() + interval '9 days')`,
    [source, id, `https://e.test/${id}`, JSON.stringify({ title: `Event ${id}`, tag: 'event', lat: 10, lng: 76, event_start: new Date(Date.now() + 5 * 864e5), event_end: new Date(Date.now() + 6 * 864e5) })]);
  const [{ id: item }] = (await db.query(`select id from ingested_items where external_id = '${id}'`)).rows;
  const [{ t }] = await admin(`select approve_ingested_item('${item}') t`);
  return { item, tag: t };
}

before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.uid', true), '')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    create function auth.role() returns text language sql stable as $$ select auth.jwt()->>'role' $$;
    grant usage on schema auth, public to anon, authenticated, service_role;
    create table public.users(uid text primary key);
    create table public.tags(id uuid primary key default gen_random_uuid(), user_id text not null, username text not null,
      highlight text not null, title text, tag text not null, lat double precision not null, lng double precision not null,
      expires_in integer not null, created_at timestamptz not null, images text[] not null, event_start timestamptz, event_end timestamptz,
      product_link text, post_type text, template_data jsonb, publish_status text not null default 'published',
      published_at timestamptz, state text, country text, hood_id text);
    alter table public.tags enable row level security;
    grant select on public.tags to anon, authenticated;
    create policy "tags: select all" on public.tags for select using (true);
    insert into auth.users values ('${A}'), ('${U}'), ('${SYS}');`);
  for (const m of ['20261220000000', '20261220010000', '20261220020000', '20261221', '20261222', '20261223', '20261226', '20261227', '20261228', '20261229', '20270101']) await db.exec(sql(m));
  await db.exec(`insert into ingest_config (system_user_id, system_username) values ('${SYS}', 'todbook')`);
  old = await publish('old');
  await admin(`select withdraw_ingested_item('${old.item}', 'before the fix')`);
  assert.equal(await visible(old.tag), true, 'the fault this migration fixes');
  await db.exec(sql('20270102'));
  await db.exec(sql('20270102')); // re-running is harmless
});

test('posts withdrawn before the fix are hidden by it', async () => {
  assert.equal(await visible(old.tag), false);
});

test('withdrawing hides a future event from everyone, keeps the row and records who and why', async () => {
  const { item, tag } = await publish('a');
  assert.equal(await visible(tag), true);
  await assert.rejects(as(U, `select withdraw_ingested_item('${item}', 'nope')`), /not authorized/);
  await assert.rejects(admin(`select withdraw_ingested_item('${item}', ' ')`), /reason/);
  await admin(`select withdraw_ingested_item('${item}', 'No permission')`);
  assert.equal(await visible(tag), false);
  assert.equal((await db.query(`select publish_status s from tags where id = '${tag}'`)).rows[0].s, 'draft');
  const [e] = (await db.query(`select actor, reason from ingest_publication_events where item_id = '${item}' and action = 'withdrawn'`)).rows;
  assert.deepEqual(e, { actor: A, reason: 'No permission' });
  await assert.rejects(admin(`select withdraw_ingested_item('${item}', 'again')`), /not published/);
});

test('an event its source drops twice is hidden too', async () => {
  const { tag } = await publish('gone');
  const miss = () => as(null, `select ingest_mark_missing('manual_event', array[]::text[])`, { role: 'service_role' });
  await miss();
  assert.equal(await visible(tag), true);
  await miss();
  assert.equal(await visible(tag), false);
});

test('rights: admin only, evidence and licence required, fetching stays off', async () => {
  const set = (args) => `select set_ingest_source_rights('technopark', ${args})`;
  await assert.rejects(as(U, set(`true, 'Written permission', 'Facts and link'`)), /not authorized/);
  await assert.rejects(admin(set(`true, 'ok', 'Facts and link'`)), /evidence/);
  await assert.rejects(admin(set(`true, 'Written permission'`)), /no licence/);
  await admin(set(`true, 'Written permission by email', 'Facts and link'`));
  const row = async () => (await db.query(`select licensed, enabled, rights_state, approval_mode from ingest_sources where key = 'technopark'`)).rows[0];
  assert.deepEqual(await row(), { licensed: true, enabled: false, rights_state: 'enabled', approval_mode: 'manual' });
  await db.exec(`update ingest_sources set enabled = true, allowed_tags = '{job}', approval_mode = 'auto' where key = 'technopark'`);
  await admin(set(`false, 'Permission was withdrawn'`));
  assert.deepEqual(await row(), { licensed: false, enabled: false, rights_state: 'pending_permission', approval_mode: 'manual' });
});

test('a blocked source cannot publish; allowing a new manual source makes it publishable', async () => {
  await assert.rejects(publish('t', 'technopark'), /rights not confirmed/);
  await admin(`insert into ingest_sources (key, name, kind, enabled) values ('manual_club', 'Club', 'manual', true)`);
  await assert.rejects(publish('c1', 'manual_club'), /rights not confirmed/);
  await admin(`select set_ingest_source_rights('manual_club', true, 'Club secretary agreed by email', 'Owner permission')`);
  assert.equal(await visible((await publish('c2', 'manual_club')).tag), true);
});

test('every rights change is logged with its actor; only admins read the log and nobody edits it', async () => {
  const log = await admin(`select actor, before, after from ingest_source_events where source_key = 'technopark' order by id`);
  assert.equal(log[0].before, null);
  assert.equal(log[1].actor, A);
  assert.equal(log[1].before.licensed, false);
  assert.equal(log[1].after.rights_evidence, 'Written permission by email');
  assert.equal(log.at(-1).after.rights_state, 'pending_permission');
  assert.equal((await as(U, 'select * from ingest_source_events')).length, 0);
  await assert.rejects(admin('delete from ingest_source_events'), /permission denied/);
});

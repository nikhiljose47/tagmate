// Post status changes and draft privacy (PGlite; no PostGIS or pg_cron).  npm run test:db
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const sql = fs.readFileSync(
  new URL('../migrations/20270101000000_post_status_privacy_and_cron.sql', import.meta.url),
  'utf8',
);
const AUTHOR = '00000000-0000-0000-0000-00000000000a';
const OTHER = '00000000-0000-0000-0000-00000000000b';
const LIVE = '10000000-0000-0000-0000-000000000001';
const DRAFT = '10000000-0000-0000-0000-000000000002';
let db;

/** Runs one query as an API caller, then returns to the owner role. */
async function as(role, uid, query, admin = false) {
  await db.query(`select set_config('t.uid', $1, false), set_config('t.admin', $2, false)`, [
    uid ?? '',
    String(admin),
  ]);
  await db.exec(`set role ${role}`);
  try {
    return (await db.query(query)).rows;
  } finally {
    await db.exec('reset role');
  }
}
const setStatus = (uid, status, { actor = uid, admin = false, role = 'authenticated' } = {}) =>
  as(
    role,
    uid,
    `insert into post_status_history(post_id, actor_id, status) values ('${LIVE}', '${actor}', '${status}')`,
    admin,
  );
const liveStatus = async () =>
  (await db.query(`select current_status s from tags where id = '${LIVE}'`)).rows[0].s;

before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('t.uid', true), '')::uuid $$;
    create function public.is_admin() returns boolean language sql stable as
      $$ select current_setting('t.admin', true) = 'true' $$;
    grant usage on schema auth to anon, authenticated;
    create table public.users(uid text primary key);
    create table public.tags(id uuid primary key, user_id text not null,
      publish_status text not null default 'published');
    alter table public.tags enable row level security;
    grant select on public.tags to anon, authenticated;
    create policy "tags: select all" on public.tags for select using (true);
    insert into users values ('${AUTHOR}'), ('${OTHER}');
    insert into tags values ('${LIVE}', '${AUTHOR}', 'published'), ('${DRAFT}', '${AUTHOR}', 'draft');`);
  await db.exec(sql);
  await db.exec(sql); // re-running is harmless
});

test('existing posts start active and the author can end their own post', async () => {
  assert.equal(await liveStatus(), 'active');
  await setStatus(AUTHOR, 'cancelled');
  assert.equal(await liveStatus(), 'cancelled');
});

test('nobody else can change it, or pose as the author', async () => {
  await assert.rejects(setStatus(OTHER, 'active'), /row-level security/);
  await assert.rejects(setStatus(OTHER, 'active', { actor: AUTHOR }), /row-level security/);
  await assert.rejects(setStatus(AUTHOR, 'active', { role: 'anon' }), /permission denied/);
  assert.equal(await liveStatus(), 'cancelled');
});

test('an admin can change any post, and unknown statuses are refused', async () => {
  await setStatus(OTHER, 'closed', { admin: true });
  assert.equal(await liveStatus(), 'closed');
  await assert.rejects(setStatus(AUTHOR, 'bogus'), /check constraint/);
});

test('drafts are visible only to their author', async () => {
  const ids = async (role, uid) =>
    (await as(role, uid, 'select id from tags order by id')).map((r) => r.id);
  assert.deepEqual(await ids('anon', null), [LIVE]);
  assert.deepEqual(await ids('authenticated', OTHER), [LIVE]);
  assert.deepEqual(await ids('authenticated', AUTHOR), [LIVE, DRAFT]);
});

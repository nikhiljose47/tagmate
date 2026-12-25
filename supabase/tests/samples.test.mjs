// Sample posts: publish by themselves once allowed, and one call removes them all (PGlite, all ingest migrations).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { build, statesOf } from '../../scripts/ingest/sources/samples.mjs';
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
  for (const m of ['20270104', '20270105', '20270105', '20270106', '20270106', '20270107', '20270107', '20270108', '20270108', '20270109', '20270109', '20270110', '20270110', '20270111', '20270111']) await db.exec(sql(m)); // re-running is harmless
});

const save = async (items) => { const ids = []; for (const i of items) ids.push((await db.query(`insert into ingested_items (source, external_id, source_url, normalized, expires_at, permission_state, license, attribution, region_scope, location_precision)
  values ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10) returning id`, [i.source, i.externalId, i.sourceUrl, JSON.stringify(i.normalized), i.expiresAt, i.permissionState, i.license, i.attribution, i.regionScope, i.locationPrecision])).rows[0].id); return ids; };
const states = statesOf([{ state: 'Kerala', cities: 'Kochi, Thrissur' }, { state: 'Assam', cities: 'Guwahati' }]);

test('samples start off; allowed and read once, all of them publish by themselves', async () => {
  const [s] = (await db.query(`select * from ingest_sources where key = 'samples'`)).rows;
  assert.ok(!s.enabled && !s.licensed && !s.schedule_enabled && s.approval_mode === 'manual');
  await admin(`select set_ingest_source_rights('samples', true, 'Written by Todbook itself', 'Own content')`);
  await admin(`select set_ingest_source_mode('samples', 'auto_collect')`);
  const [run] = await service(`select * from ingest_claim_source('samples')`);
  await service(`select ingest_release_source('samples', '${run.lease_token}', true)`);
  await admin(`select set_ingest_source_mode('samples', 'auto_publish')`);
  await admin('select set_ingest_auto_approve(true)');
  const ids = await save(build({ states }));
  assert.equal(ids.length, 2 * 15 * 4);
  for (const id of ids) {
    const [{ t }] = await service(`select auto_publish_ingested_item('${id}') t`);
    assert.ok(t, (await db.query(`select review_note from ingested_items where id = '${id}'`)).rows[0].review_note);
  }
  const live = (await db.query(`select state, tag, count(*)::int n from tags where publish_status = 'published' group by 1, 2`)).rows;
  assert.equal(live.length, 30); assert.ok(live.every((r) => r.n === 4));
  assert.equal((await db.query(`select count(*)::int n from tags where title not like 'Sample: %' or lat is not null`)).rows[0].n, 0);
});

test('an alert sample would still wait for a person', async () => {
  const [i] = build({ states, tags: ['job'], per: 1 }); i.normalized.tag = 'alert';
  const [id] = await save([i]);
  assert.equal((await service(`select auto_publish_ingested_item('${id}') t`))[0].t, null);
});

test('remove all: admins only, other posts stay, and the source is off', async () => {
  await db.exec(`insert into tags (user_id, username, highlight, title, tag, lat, lng, expires_in, created_at, images) values ('x', 'x', 'Real', 'Real', 'job', 1, 1, 9999, now(), '{}')`);
  await assert.rejects(as(U, 'select remove_sample_posts()'), /not authorized/);
  assert.equal((await admin('select remove_sample_posts() n'))[0].n, 120);
  assert.deepEqual((await db.query(`select title from tags where publish_status = 'published'`)).rows, [{ title: 'Real' }]);
  assert.equal((await db.query(`select count(*)::int n from ingested_items where source = 'samples' and review_status in ('pending', 'approved')`)).rows[0].n, 0);
  assert.equal((await db.query(`select count(*)::int n from ingest_publication_events where action = 'withdrawn'`)).rows[0].n, 120);
  assert.equal((await db.query(`select enabled from ingest_sources where key = 'samples'`)).rows[0].enabled, false);
});

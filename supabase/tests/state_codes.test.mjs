// State codes: backfill, write triggers, non-Indian regions (PGlite).  npm run test:db
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const sql = read('../migrations/20261230000000_state_codes.sql');
let db;
const states = async () => (await db.query('select id, state from tags order by id')).rows.map((r) => r.state);

before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated;
    create table public.tags(id serial primary key, state text, country text);
    create table public.users(uid text primary key, home_state text not null, home_country text);
    create function cooldown() returns trigger language plpgsql as $$ begin
      if new.home_state is distinct from old.home_state then raise exception 'HOME_HOOD_COOLDOWN'; end if;
      return new; end $$;
    create trigger home_hood_cooldown before update on public.users for each row execute function cooldown();
    insert into tags(state, country) values ('Karnataka','India'), (' karnataka ',null), ('KA','India'),
      ('Jammu & Kashmir','India'), ('Punjab','Pakistan'), ('Somewhere','India'), (null,'India');
    insert into users values ('u','Kerala','India');`);
  await db.exec(sql);
  await db.exec(sql); // re-running is harmless
  await db.exec(read('../migrations/20261231000000_state_alias_telengana.sql'));
});

test('existing rows are converted without tripping the home-hood limit', async () => {
  assert.deepEqual(await states(), ['KA', 'KA', 'KA', 'JK', 'Punjab', 'Somewhere', null]);
  assert.equal((await db.query('select home_state s from users')).rows[0].s, 'KL');
});

test('old clients writing the full name are converted, and the limit still works', async () => {
  const r = await db.query(`insert into tags(state, country) values ('New Delhi','India') returning state`);
  assert.equal(r.rows[0].state, 'DL');
  assert.equal((await db.query(`insert into tags(state, country) values ('Telengana','India') returning state`)).rows[0].state, 'TS');
  await db.query(`update users set home_state = 'Kerala'`);
  await assert.rejects(db.query(`update users set home_state = 'Goa'`), /HOME_HOOD_COOLDOWN/);
});

test('the database list matches the app list', async () => {
  const ts = read('../../src/app/core/data/state-codes.ts');
  const app = [...ts.matchAll(/code: '(\w+)',\s*name: '([^']+)'/g)].map((m) => `${m[1]}:${m[2]}`).sort();
  const rows = (await db.query('select code, name from india_states')).rows;
  assert.deepEqual(rows.map((r) => `${r.code}:${r.name}`).sort(), app);
});

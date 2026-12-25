// Post area radius: limits, old posts and posts without a position (PGlite).  npm run test:db
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const sql = fs.readFileSync(
  new URL('../migrations/20270113000000_post_area_radius.sql', import.meta.url),
  'utf8',
);
let db;
const add = (lat, lng, radius) =>
  db.query('insert into tags(lat, lng, radius_m) values ($1, $2, $3)', [lat, lng, radius]);

before(async () => {
  db = new PGlite();
  await db.exec(`create table public.tags (id serial primary key, lat float8, lng float8);
    insert into tags(lat, lng) values (10, 76), (null, null);`);
  await db.exec(sql);
  await db.exec(sql); // safe to re-run
});

test('existing posts, with or without a position, stay valid and have no area', async () => {
  const { rows } = await db.query('select radius_m from tags');
  assert.deepEqual(rows, [{ radius_m: null }, { radius_m: null }]);
});

test('accepts a pin, both limits and a post without a position', async () => {
  await add(10, 76, null);
  await add(10, 76, 50);
  await add(10, 76, 2500);
  await add(null, null, null);
});

test('rejects a radius outside 50-2500 m, or without a position', async () => {
  for (const args of [[10, 76, 49], [10, 76, 2501], [10, 76, -1], [null, null, 250], [10, null, 250]])
    await assert.rejects(add(...args), /tags_radius_m_check/);
});

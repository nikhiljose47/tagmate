import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indianState, onRequest } from './location.js';

const get = (cf, method = 'GET') => onRequest({ request: { method, cf } });

test('maps the spellings Cloudflare may use to the stored state code', () => {
  for (const [regionCode, region, code] of [
    ['KA', 'Karnataka', 'KA'],
    ['IN-KL', undefined, 'KL'],
    [undefined, 'Kerala', 'KL'],
    [undefined, 'Karnātaka', 'KA'],
    ['TG', 'Telangana', 'TS'],
    ['OR', undefined, 'OD'],
    ['AS', 'Assam', 'AS'],
  ]) {
    assert.equal(indianState({ country: 'IN', regionCode, region }), code);
  }
});

test('missing, malformed and foreign metadata is unknown', () => {
  for (const cf of [
    undefined,
    {},
    { country: 'IN' },
    { country: 'IN', regionCode: 'constructor', region: '??' },
    { country: 'T1' },
    { country: 'US', regionCode: 'KA', region: 'Karnataka' },
  ]) {
    assert.equal(indianState(cf), null);
  }
});

test('returns only the state and is never cached by a shared cache', async () => {
  const res = await get({
    country: 'IN',
    regionCode: 'KL',
    region: 'Kerala',
    city: 'Kochi',
    latitude: '9.9',
    longitude: '76.2',
  });
  assert.deepEqual(await res.json(), { country: 'India', state: 'KL', source: 'ip' });
  assert.equal(res.headers.get('Cache-Control'), 'private, no-store');

  const unknown = await get(undefined);
  assert.equal(unknown.status, 200);
  assert.deepEqual(await unknown.json(), { country: null, state: null, source: 'unknown' });
});

test('names a foreign country without its region, and rejects codes that are not countries', async () => {
  const abroad = await get({ country: 'PT', regionCode: '11', region: 'Lisbon' });
  assert.deepEqual(await abroad.json(), { country: 'Portugal', state: null, source: 'ip' });
  for (const country of ['T1', 'XX', '', null]) {
    assert.equal((await (await get({ country })).json()).country, null);
  }
});

test('only GET is allowed', async () => {
  assert.equal((await get({}, 'POST')).status, 405);
});

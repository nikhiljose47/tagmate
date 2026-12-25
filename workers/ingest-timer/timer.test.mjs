import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { tick } from './timer.js';

const env = { SUPABASE_URL: 'https://db.example', SUPABASE_SERVICE_ROLE_KEY: 'service', GITHUB_TOKEN: 'gh', GITHUB_REPO: 'o/r' };
const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; });

function fake(answer, github = 204) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), auth: init.headers.Authorization, body: JSON.parse(init.body) });
    if (String(url).startsWith('https://api.github.com/')) return new Response(null, { status: github });
    return String(url).endsWith('check') ? Response.json(answer) : new Response(null, { status: 204 });
  };
  return calls;
}

test('nothing due, paused or already running: no run is started', async () => {
  const calls = fake({ run: false, reason: 'nothing_due' });
  assert.equal((await tick(env)).reason, 'nothing_due');
  assert.equal(calls.length, 1);
});

test('due: one run is started and reported; each key goes only to its own service', async () => {
  const calls = fake({ run: true, due: 3 });
  await tick(env);
  assert.deepEqual(calls.map((c) => c.url), ['https://db.example/rest/v1/rpc/ingest_timer_check', 'https://api.github.com/repos/o/r/actions/workflows/ingest.yml/dispatches', 'https://db.example/rest/v1/rpc/ingest_timer_report']);
  assert.deepEqual(calls[1].body, { ref: 'main', inputs: { mode: 'write', source: 'due' } });
  assert.deepEqual(calls.map((c) => c.auth), ['Bearer service', 'Bearer gh', 'Bearer service']);
  assert.equal(calls[2].body.p_error, null);
});

test('a refused start is recorded, so the next check tries again', async () => {
  const calls = fake({ run: true }, 403);
  await assert.rejects(tick(env), /HTTP 403/);
  assert.match(calls.at(-1).body.p_error, /HTTP 403/);
  await assert.rejects(tick({ ...env, GITHUB_TOKEN: '' }), /GITHUB_TOKEN/);
});

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { onRequestOptions, onRequestPost } from './ingest.js';

const env = {
  SUPABASE_URL: 'https://p.supabase.co', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'svc',
  GITHUB_TOKEN: 'gh', GITHUB_REPO: 'o/r', ADMIN_ORIGIN: 'https://admin.example.com',
};
let ip = 0;
const req = (body, auth = 'Bearer user-token') => new Request('https://x/api/admin/ingest', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: auth, 'CF-Connecting-IP': `10.0.0.${++ip}`, Origin: 'https://admin.example.com' },
  body: JSON.stringify(body),
});

function mockFetch({ admin = true, source = { enabled: true, licensed: true }, ghOk = true } = {}) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    calls.push({ u, init });
    const ok = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
    if (u.endsWith('/auth/v1/user')) return ok({ id: 'admin-1' });
    if (u.endsWith('/rpc/is_admin')) return ok(admin);
    if (u.includes('ingest_sources')) return ok(source ? [source] : []);
    if (u.includes('ingest_runs') && init.method === 'POST') return ok([{ id: 'run-1' }], 201);
    if (u.includes('ingest_runs')) return ok([]);
    if (u.includes('api.github.com')) return new Response(null, { status: ghOk ? 204 : 404 });
    throw new Error(`unexpected ${u}`);
  };
  return calls;
}

describe('POST /api/admin/ingest', () => {
  let orig;
  beforeEach(() => { orig = globalThis.fetch; });
  afterEach(() => { globalThis.fetch = orig; });

  test('the hosted admin page may read the answer; other sites may not', async () => {
    const allowed = async (Origin) => (await onRequestOptions({ request: new Request('https://x/api/admin/ingest', { method: 'OPTIONS', headers: { Origin } }), env })).headers.get('Access-Control-Allow-Origin');
    assert.equal(await allowed('https://todbook-admin.pages.dev'), 'https://todbook-admin.pages.dev');
    assert.equal(await allowed('https://evil.pages.dev'), null);
  });

  test('rejects non-admins and anonymous callers', async () => {
    mockFetch({ admin: false });
    assert.equal((await onRequestPost({ request: req({ source: 'blr_today' }), env })).status, 403);
    assert.equal((await onRequestPost({ request: req({ source: 'blr_today' }, ''), env })).status, 403);
  });

  test('refuses sources without an adapter (Jooble) or not licensed', async () => {
    mockFetch();
    assert.equal((await onRequestPost({ request: req({ source: 'jooble' }), env })).status, 400);
    mockFetch({ source: { enabled: true, licensed: false } });
    assert.equal((await onRequestPost({ request: req({ source: 'blr_today' }), env })).status, 409);
  });

  test('records a run and dispatches the workflow in write mode', async () => {
    const calls = mockFetch();
    const res = await onRequestPost({ request: req({ source: 'blr_today' }), env });
    assert.equal(res.status, 202);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), env.ADMIN_ORIGIN);
    assert.deepEqual(await res.json(), { runId: 'run-1' });
    const gh = calls.find((c) => c.u.includes('api.github.com'));
    assert.match(gh.u, /repos\/o\/r\/actions\/workflows\/ingest\.yml\/dispatches/);
    assert.deepEqual(JSON.parse(gh.init.body).inputs, { mode: 'write', run_id: 'run-1', source: 'blr_today' });
    const runInsert = calls.find((c) => c.u.includes('ingest_runs') && c.init.method === 'POST');
    assert.equal(JSON.parse(runInsert.init.body).requested_by, 'admin-1');
  });

  test('every adapter the workflow offers can be fetched, but only once it is allowed', async () => {
    for (const source of ['kerala_districts', 'technopark', 'asap_kerala', 'bic_bengaluru']) {
      mockFetch({ source: { enabled: false, licensed: false } });
      assert.equal((await onRequestPost({ request: req({ source }), env })).status, 409);
      mockFetch();
      assert.equal((await onRequestPost({ request: req({ source }), env })).status, 202);
    }
  });

  test('marks the run failed when dispatch fails', async () => {
    const calls = mockFetch({ ghOk: false });
    assert.equal((await onRequestPost({ request: req({ source: 'blr_today' }), env })).status, 502);
    const patch = calls.find((c) => c.init.method === 'PATCH');
    assert.equal(JSON.parse(patch.init.body).status, 'failed');
  });
});

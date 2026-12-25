// POST /api/admin/ingest  { source: 'blr_today' }  → { runId }
//                         { source: 'due' }        → { started: true }: the sources that are due, as the timer does
// "Fetch latest content" from the Todbook admin app. Server-side only:
//  1. verifies the caller's Supabase session and is_admin() (JWT app_metadata),
//  2. checks the source is enabled + licensed in public.ingest_sources,
//  3. records a queued public.ingest_runs row (service role),
//  4. dispatches the existing GitHub Actions ingest workflow in write mode.
// The runner updates the run row with counts; the admin app polls it.
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY,
//      GITHUB_TOKEN (fine-grained, Actions: write on this repo only),
//      GITHUB_REPO ("owner/repo"), optional GITHUB_REF (default "main"),
//      ADMIN_ORIGIN (extra admin app origins for CORS, separated by commas, e.g. http://localhost:3000).
import { isRateLimited, json, readJson } from '../auth/_shared.js';
import { serviceRoleRest } from '../integrations/_shared.js';

// Sources with an automatic adapter → workflow file. Each source is still gated by its own
// ingest_sources row (enabled + licensed), so an unauthorized source (e.g. cuelinks) just refuses.
const ADAPTERS = {
  blr_today: 'ingest.yml',
  techsnap: 'ingest.yml',
  kerala_psc: 'ingest.yml',
  kerala_iprd: 'ingest.yml',
  kerala_districts: 'ingest.yml',
  technopark: 'ingest.yml',
  asap_kerala: 'ingest.yml',
  bic_bengaluru: 'ingest.yml',
  openfootball: 'ingest.yml',
  cricsheet: 'ingest.yml',
  usgs_quakes: 'ingest.yml',
  arxiv: 'ingest.yml',
  openalex: 'ingest.yml',
  wb_events: 'ingest.yml',
  samples: 'ingest.yml',
  bihar_press: 'ingest.yml',
  cuelinks: 'ingest.yml',
  ai_research: 'research.yml',
};
// Adapters that work for any registered feed (public.ingest_sources.adapter).
const GENERIC = ['rss', 'json_feed', 'sheet', 'ics', 'html_list', 'sachet', 'gdelt'];

/** CORS only lets the page read the answer; the caller's admin session is what authorizes. */
function cors(request, env, response) {
  const allowed = [
    'https://admin.todbook.com',
    'https://todbook-admin.pages.dev',
    ...(env.ADMIN_ORIGIN ?? '').split(','),
  ].map((o) => o.trim());
  const origin = request.headers.get('Origin');
  if (origin && allowed.includes(origin)) {
    response.headers.set('Access-Control-Allow-Origin', origin);
  }
  response.headers.set('Vary', 'Origin');
  return response;
}

export function onRequestOptions({ request, env }) {
  const r = new Response(null, { status: 204 });
  r.headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  r.headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  r.headers.set('Access-Control-Max-Age', '600');
  return cors(request, env, r);
}

async function adminUid(request, env) {
  const token = (request.headers.get('Authorization') ?? '').match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return null;
  const headers = { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` };
  const user = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, { headers });
  if (!user.ok) return null;
  const { id } = await user.json();
  // Same check Postgres uses everywhere else: is_admin() on the caller's own JWT.
  const rpc = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/is_admin`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: '{}',
  });
  return rpc.ok && (await rpc.json()) === true ? id : null;
}

const dispatch = (env, workflow, inputs) =>
  fetch(
    `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/${workflow}/dispatches`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'todbook-admin',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ref: env.GITHUB_REF || 'main', inputs }),
    },
  );

export async function onRequestPost({ request, env }) {
  const reply = (body, status) => cors(request, env, json(body, status));
  if (isRateLimited(request, 'admin-ingest', 5)) return reply({ error: 'Too many requests.' }, 429);
  for (const k of [
    'SUPABASE_URL',
    'SUPABASE_ANON_KEY',
    'SUPABASE_SERVICE_ROLE_KEY',
    'GITHUB_TOKEN',
    'GITHUB_REPO',
  ]) {
    if (!env[k]) return reply({ error: `Server not configured (${k}).` }, 503);
  }

  const uid = await adminUid(request, env);
  if (!uid) return reply({ error: 'Admin sign-in required.' }, 403);

  const source = (await readJson(request))?.source;
  if (typeof source !== 'string' || !/^[a-z0-9_-]{2,40}$/.test(source)) {
    return reply({ error: 'Unknown source.' }, 400);
  }
  if (source === 'due') {
    const started = await dispatch(env, 'ingest.yml', { mode: 'write', source });
    return started.ok
      ? reply({ started: true }, 202)
      : reply({ error: `Workflow dispatch failed (HTTP ${started.status}).` }, 502);
  }
  const known = Object.hasOwn(ADAPTERS, source) ? ADAPTERS[source] : null;

  const srcRes = await serviceRoleRest(
    env,
    `ingest_sources?key=eq.${source}&select=enabled,licensed${known ? '' : ',adapter'}`,
  );
  const [src] = srcRes.ok ? await srcRes.json() : [];
  const workflow = known ?? (GENERIC.includes(src?.adapter) ? 'ingest.yml' : null);
  if (!workflow) return reply({ error: 'No automatic adapter for this source.' }, 400);
  if (!src?.enabled || !src?.licensed) {
    return reply(
      { error: 'Source is disabled or its licensing is not confirmed (see Sources).' },
      409,
    );
  }

  const runRes = await serviceRoleRest(env, 'ingest_runs', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ source, mode: 'write', status: 'queued', requested_by: uid }),
  });
  if (!runRes.ok) return reply({ error: 'Could not record run.' }, 502);
  const [run] = await runRes.json();

  const gh = await dispatch(env, workflow, {
    mode: 'write',
    run_id: run.id,
    ...(workflow === 'ingest.yml' ? { source } : {}),
  });
  if (!gh.ok) {
    const error = `Workflow dispatch failed (HTTP ${gh.status}).`;
    await serviceRoleRest(env, `ingest_runs?id=eq.${run.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'failed', error, finished_at: new Date().toISOString() }),
    });
    return reply({ error, runId: run.id }, 502);
  }
  return reply({ runId: run.id }, 202);
}

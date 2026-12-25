// Cloudflare timer for the ingestion runner. Every 10 minutes it asks the database whether a source is due;
// only then does it start one run of .github/workflows/ingest.yml. The database keeps two runs from overlapping
// (ingest_timer_check), and records a failed start so that the next check tries again.
// Secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, GITHUB_TOKEN (fine-grained, Actions: write on this repository only).
// It has no public address: nobody outside can start it.
const rpc = async (env, name, body = {}) => {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST', signal: AbortSignal.timeout(15000), body: JSON.stringify(body),
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json' },
  });
  if (!res.ok) throw new Error(`${name} HTTP ${res.status}`);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
};

async function dispatch(env) {
  const res = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/ingest.yml/dispatches`, {
    method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'todbook-ingest-timer', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: env.GITHUB_REF || 'main', inputs: { mode: 'write', source: 'due' } }),
  });
  if (!res.ok) throw new Error(`GitHub did not start the run (HTTP ${res.status})`);
}

export async function tick(env) {
  const missing = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'GITHUB_TOKEN', 'GITHUB_REPO'].filter((k) => !env[k]);
  if (missing.length) throw new Error(`not configured: ${missing.join(', ')}`);
  const check = await rpc(env, 'ingest_timer_check');
  if (!check?.run) return check;
  let error = null;
  try { await dispatch(env); } catch (e) { error = e.message; }
  await rpc(env, 'ingest_timer_report', { p_error: error });
  if (error) throw new Error(error);
  return check;
}

export default {
  async scheduled(_event, env, ctx) { ctx.waitUntil(tick(env).then((r) => console.log(JSON.stringify(r)))); },
};

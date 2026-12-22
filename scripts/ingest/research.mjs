// Daily AI research run: every enabled region in public.ingest_regions →
// Claude web research → validate/geocode/dedupe → ingested_items (pending).
//   node scripts/ingest/research.mjs [--write] [--run-id <uuid>] [--region <key>]
// Env: ANTHROPIC_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
//      INGEST_AI_RESEARCH_ENABLED=true (kill-switch, write mode),
//      optional MAX_RUN_USD (default 3), MAX_REGIONS (default 8), MAX_SEARCHES (default 8).
// Dry-run (default) researches and prints, but writes nothing.
import Anthropic from '@anthropic-ai/sdk';
import { ingest, validateItem } from './contract.mjs';
import * as ai from './sources/ai-research.mjs';

const args = process.argv.slice(2);
const write = args.includes('--write');
const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const runId = /^[0-9a-f-]{36}$/i.test(arg('--run-id') ?? '') ? arg('--run-id') : null;
const onlyRegion = arg('--region');
const env = process.env;
const MAX_RUN_USD = Number(env.MAX_RUN_USD || 3);
const MAX_REGIONS = Number(env.MAX_REGIONS || 8);
const MAX_SEARCHES = Number(env.MAX_SEARCHES || 8);

async function rest(path, init = {}) {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) throw new Error(`${path.split('?')[0]} HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.status === 204 ? null : res.json();
}

let currentRun = runId;
async function report(patch) {
  if (!write) return;
  try {
    if (!currentRun) {
      const [row] = await rest('ingest_runs', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ source: ai.SOURCE, mode: 'write', status: 'running' }) });
      currentRun = row.id;
    }
    await rest(`ingest_runs?id=eq.${currentRun}`, { method: 'PATCH', body: JSON.stringify(patch) });
  } catch (e) {
    console.error('run report failed:', e.message);
  }
}

// OSM Nominatim: max 1 request/second, identify the app.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function geocode(q) {
  await sleep(15500); // Nominatim policy: scheduled scripts <= 4 requests/minute
  const res = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=in&q=${encodeURIComponent(q)}`, {
    headers: { 'User-Agent': 'TodbookIngest/1.0 (content review pipeline)' },
  });
  const [hit] = res.ok ? await res.json() : [];
  return hit ? { lat: Number(hit.lat), lng: Number(hit.lon) } : null;
}

async function main() {
  for (const k of ['ANTHROPIC_API_KEY', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) if (!env[k]) throw new Error(`missing env ${k}`);
  if (write && env.INGEST_AI_RESEARCH_ENABLED !== 'true') throw new Error('ai_research disabled (INGEST_AI_RESEARCH_ENABLED)');
  await report({ status: 'running' });

  if (write) {
    const [src] = await rest(`ingest_sources?key=eq.${ai.SOURCE}&select=enabled,licensed`);
    if (!src?.enabled || !src?.licensed) throw new Error('ai_research is not enabled+licensed in Sources');
  }
  let regions = await rest('ingest_regions?enabled=eq.true&select=*&order=key');
  if (onlyRegion) regions = regions.filter((r) => r.key === onlyRegion);
  regions = regions.slice(0, MAX_REGIONS);
  if (!regions.length) throw new Error('no enabled regions');

  const client = new Anthropic();
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const total = { regions: 0, fetched: 0, valid: 0, rejected: 0, duplicate: 0, inserted: 0, expired: 0, errors: 0, located: 0, usd: 0 };
  const usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, web_searches: 0 };
  const failures = [];

  for (const region of regions) {
    if (ai.estimateUsd(usage) >= MAX_RUN_USD) { failures.push(`budget reached before ${region.key}`); break; }
    try {
      // Recent URLs for this region, so the model looks for new things.
      const recent = await rest(`ingested_items?source=eq.${ai.SOURCE}&normalized->>region=eq.${region.key}&select=source_url&order=collected_at.desc&limit=60`);
      const known = new Set(recent.map((r) => r.source_url));
      const { rows, usage: u } = await ai.researchRegion(client, region, { today, exclude: [...known], maxSearches: MAX_SEARCHES });
      for (const k of Object.keys(usage)) usage[k] += u[k];

      const items = [];
      for (const row of rows) {
        const it = ai.mapResearchItem(row, region);
        if (!it) { total.fetched++; total.rejected++; continue; }
        if (known.has(it.sourceUrl)) { total.fetched++; total.duplicate++; continue; }
        if (!validateItem(it).length && (it.normalized.lat == null || it.normalized.lng == null) && it.normalized.hood_id) {
          const g = await geocode(it.normalized.hood_id).catch(() => null);
          if (g) { Object.assign(it.normalized, g); total.located++; }
        }
        items.push(it);
      }
      const { counts, rows: valid } = await ingest(items, { env, dryRun: !write });
      for (const k of ['fetched', 'valid', 'rejected', 'duplicate', 'inserted', 'expired', 'errors']) total[k] += counts[k];
      total.regions++;
      console.log(JSON.stringify({ region: region.key, ...counts, sample: write ? undefined : valid.slice(0, 2).map((r) => r.normalized.title) }));
    } catch (e) {
      total.errors++;
      failures.push(`${region.key}: ${e.message}`);
      console.error(`region ${region.key} failed:`, e.message);
    }
  }

  total.usd = Math.round(ai.estimateUsd(usage) * 100) / 100;
  console.log(JSON.stringify({ source: ai.SOURCE, mode: write ? 'write' : 'dry-run', ...total, usage, failures }));
  await report({
    status: total.regions ? 'succeeded' : 'failed',
    counts: total,
    error: failures.length ? failures.join(' | ').slice(0, 500) : null,
    finished_at: new Date().toISOString(),
  });
  if (!total.regions) process.exitCode = 1;
}

main().catch(async (e) => {
  console.error('research failed:', e.message);
  await report({ status: 'failed', error: String(e.message).slice(0, 500), finished_at: new Date().toISOString() });
  process.exit(1);
});

// Ingestion runner. Dry-run by default; pass --write to insert pending items.
//   npm run ingest:daily                                       # permitted sources -> ../todbook-private/daily/<date>.json
//   node scripts/ingest/run.mjs <source|all> [--export candidates.json]   # dry run, saved for admin import
//   node scripts/ingest/run.mjs <source|all> [--write] [--scheduled] [--db path/to/events.db] [--run-id <uuid>]
// Sources: blr_today, techsnap, kerala_psc, kerala_iprd, kerala_districts, technopark, asap_kerala, bic_bengaluru, cuelinks.
// Each source has its own kill-switch env flag (INGEST_<NAME>_ENABLED=true) so a blocked or
// unauthorized source never affects the others. Write mode also requires the source to be
// enabled AND licensed (and rights_state 'enabled') in public.ingest_sources.
// Env (write mode): SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. Cuelinks also CUELINKS_API_KEY.
// Overlap protection: the GitHub Actions `concurrency` group plus the
// UNIQUE(source, external_id) insert make reruns/overlaps idempotent.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fetchWithRetry, findChanged, ingest } from './contract.mjs';
import * as blrToday from './sources/blr-today.mjs';
import * as techsnap from './sources/techsnap.mjs';
import * as keralaPsc from './sources/kerala-psc.mjs';
import * as keralaIprd from './sources/kerala-iprd.mjs';
import * as cuelinks from './sources/cuelinks.mjs';
import * as technopark from './sources/technopark.mjs';
import * as asapKerala from './sources/asap-kerala.mjs';
import * as keralaDistricts from './sources/kerala-districts.mjs';
import * as bic from './sources/bic.mjs';
import { toImport } from './export.mjs';

const args = process.argv.slice(2);
const source = args[0];
const write = args.includes('--write');
const dbArg = args.includes('--db') ? args[args.indexOf('--db') + 1] : null;
const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10); // IST
const exportTo = args.includes('--export') ? args[args.indexOf('--export') + 1] : source === 'daily' ? path.resolve('..', 'todbook-private', 'daily', `${today}.json`) : null;
if (exportTo && write) throw new Error('--export and daily are dry runs; do not combine them with --write');
const exported = [];
const runIdArg = args.includes('--run-id') ? args[args.indexOf('--run-id') + 1] : null;
const argRunId = /^[0-9a-f-]{36}$/i.test(runIdArg ?? '') ? runIdArg : null;
const trigger = args.includes('--scheduled') ? 'scheduled' : 'manual';

// blr_today keeps its SQLite reader; every other adapter exposes read({ env }).
const ADAPTERS = {
  [blrToday.SOURCE]: { flag: 'INGEST_BLR_TODAY_ENABLED', read: async () => blrToday.readEvents(dbArg ?? (await downloadDb())) },
  [techsnap.SOURCE]: { flag: techsnap.ENV_FLAG, read: () => techsnap.read(), enrich: techsnap.enrich },
  [keralaPsc.SOURCE]: { flag: keralaPsc.ENV_FLAG, read: () => keralaPsc.read() },
  [keralaIprd.SOURCE]: { flag: keralaIprd.ENV_FLAG, read: () => keralaIprd.read() },
  [keralaDistricts.SOURCE]: { flag: keralaDistricts.ENV_FLAG, read: () => keralaDistricts.read() },
  [technopark.SOURCE]: { flag: technopark.ENV_FLAG, read: () => technopark.read() },
  [asapKerala.SOURCE]: { flag: asapKerala.ENV_FLAG, read: () => asapKerala.read() },
  [bic.SOURCE]: { flag: bic.ENV_FLAG, read: () => bic.read() },
  [cuelinks.SOURCE]: { flag: cuelinks.ENV_FLAG, read: () => cuelinks.read({ env: process.env }) },
};

// Sources whose pages allow collection and that need no key or licence decision beyond facts plus a link.
const DAILY = [keralaPsc, keralaIprd, keralaDistricts, technopark, asapKerala, bic].map((a) => a.SOURCE);

const restHeaders = () => ({
  apikey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
  'Content-Type': 'application/json',
});

/** PostgREST helper (service role). Never logs URLs/headers. */
async function rest(pathAndQuery, { method = 'GET', body, prefer } = {}) {
  const res = await fetchWithRetry(`${process.env.SUPABASE_URL}/rest/v1/${pathAndQuery}`, {
    method, headers: { ...restHeaders(), ...(prefer ? { Prefer: prefer } : {}) }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${pathAndQuery.split('?')[0]} HTTP ${res.status}`);
  return res.status === 204 ? null : res.json();
}

/** Run ledger (ingest_runs): created at actual start unless the admin button already queued one. */
async function startRun(key, queuedId) {
  const startedAt = new Date().toISOString();
  if (queuedId) { await rest(`ingest_runs?id=eq.${queuedId}`, { method: 'PATCH', body: { status: 'running', started_at: startedAt } }); return queuedId; }
  const [row] = await rest('ingest_runs', { method: 'POST', prefer: 'return=representation', body: { source: key, mode: 'write', status: 'running', trigger, started_at: startedAt } });
  return row.id;
}
async function finishRun(id, patch) {
  if (!id) return;
  try { await rest(`ingest_runs?id=eq.${id}`, { method: 'PATCH', body: { ...patch, finished_at: new Date().toISOString() } }); }
  catch (e) { console.error('run report failed:', e.message); }
}

/** Write mode: the register must show the source enabled, licensed and rights-confirmed (paused stops retrieval). */
async function registerRow(key) {
  const [row] = await rest(`ingest_sources?key=eq.${key}&select=enabled,licensed,rights_state,approval_mode`);
  const ready = !!row && row.enabled && row.licensed && (!row.rights_state || row.rights_state === 'enabled');
  return { row, ready };
}

async function downloadDb() {
  const res = await fetchWithRetry(blrToday.DB_URL, { redirect: 'follow' }, { timeoutMs: 120000 });
  if (!res.ok) throw new Error(`download HTTP ${res.status}`);
  const len = Number(res.headers.get('content-length') ?? 0);
  if (len > blrToday.MAX_DB_BYTES) throw new Error(`db too large: ${len}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > blrToday.MAX_DB_BYTES) throw new Error(`db too large: ${buf.length}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blr-'));
  const file = path.join(dir, 'events.db');
  fs.writeFileSync(file, buf);
  return file;
}

/** Items already stored (incl. rejected/withdrawn): never re-geocoded, never re-inserted. */
async function existingItems(key) {
  return rest(`ingested_items?source=eq.${key}&select=external_id,expires_at,normalized&limit=5000`);
}

/** Server-side policy decides; the runner only asks. Null = not eligible (stays pending for review). */
async function autoPublish(ids, runId, counts) {
  for (const id of ids) {
    try {
      const tag = await rest('rpc/auto_publish_ingested_item', { method: 'POST', body: { p_item_id: id, p_run_id: runId } });
      if (tag) counts.auto_published++; else counts.pending++;
    } catch (e) { counts.failed++; console.error('auto publish failed:', e.message); }
  }
}

/** One source, fully isolated. Returns { source, status, counts?, error?, skipped? }. */
async function runSource(key, { explicit }) {
  const adapter = ADAPTERS[key];
  if (!adapter) throw new Error(`unknown source: ${key ?? '(none)'} (known: ${Object.keys(ADAPTERS).join(', ')})`);
  let runId = null;
  try {
    let reg = null;
    if (write) {
      if (process.env[adapter.flag] !== 'true') {
        if (explicit) throw new Error(`${key} disabled (${adapter.flag})`);
        return { source: key, status: 'skipped', reason: 'flag off' };
      }
      for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) if (!process.env[k]) throw new Error(`missing env ${k}`);
      reg = await registerRow(key);
      if (!reg.ready) {
        if (explicit) throw new Error(`${key} is not enabled+licensed+rights-confirmed in ingest_sources`);
        return { source: key, status: 'skipped', reason: 'not enabled/licensed/rights-confirmed' };
      }
      runId = await startRun(key, explicit ? argRunId : null);
    }
    const items = await adapter.read();
    const stored = write ? await existingItems(key) : [];
    if (write && adapter.enrich) await adapter.enrich(items, { existingIds: new Set(stored.map((r) => r.external_id)), log: console.error });
    const changed = findChanged(items, stored);
    const { counts, rows, insertedIds } = await ingest(items, { env: process.env, dryRun: !write, runId });
    if (write && items.presentIds && !counts.errors) {
      try {
        counts.withdrawn = await rest('rpc/ingest_mark_missing', { method: 'POST', body: { p_source: key, p_present: items.presentIds, p_run_id: runId } });
      } catch (e) { console.error('cancellation check failed:', e.message); }
    }
    Object.assign(counts, { new: counts.inserted, blocked: counts.rejected, pending: 0, auto_published: 0, manual_published: 0, failed: counts.errors, source_changed: changed.length });
    if (changed.length) console.log(`changed at source, please re-check in admin: ${changed.slice(0, 20).join(' ')}`);
    if (write && reg.row.approval_mode === 'auto') await autoPublish(insertedIds, runId, counts);
    else counts.pending = counts.inserted;
    if (exportTo) exported.push(...rows.map(toImport));
    else if (!write) for (const r of rows.slice(0, 3)) console.log(JSON.stringify(r.normalized).slice(0, 300));
    console.log(JSON.stringify({ source: key, mode: write ? 'write' : 'dry-run', ...counts }));
    await finishRun(runId, { status: counts.failed ? 'failed' : 'succeeded', counts });
    return { source: key, status: counts.failed ? 'failed' : 'succeeded', counts };
  } catch (e) {
    console.error(`ingest failed (${key}):`, e.message);
    await finishRun(runId, { status: 'failed', error: String(e.message).slice(0, 500) });
    return { source: key, status: 'failed', error: e.message };
  }
}

async function main() {
  if (source === 'all' || source === 'daily') {
    // Scheduled path: every source independently; one failing/blocked source never stops the rest.
    const results = [];
    for (const key of source === 'daily' ? DAILY : Object.keys(ADAPTERS)) results.push(await runSource(key, { explicit: false }));
    console.log(JSON.stringify(results.map((r) => ({ source: r.source, status: r.status, reason: r.reason, error: r.error }))));
    if (results.some((r) => r.status === 'failed')) process.exitCode = 1;
    return;
  }
  const r = await runSource(source, { explicit: true });
  if (r.status === 'failed') process.exitCode = 1;
}

main().then(() => {
  if (!exportTo) return;
  fs.mkdirSync(path.dirname(path.resolve(exportTo)), { recursive: true });
  fs.writeFileSync(exportTo, JSON.stringify(exported, null, 1));
  console.log(`${exported.length} candidate(s) saved for admin import: ${exportTo}`);
});

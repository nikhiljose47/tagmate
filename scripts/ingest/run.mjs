// Ingestion runner. Dry-run by default; pass --write to insert pending items.
//   npm run ingest:daily                                       # permitted sources -> ../todbook-private/daily/<date>.json
//   node scripts/ingest/run.mjs <source|all> [--export candidates.json]   # dry run, saved for admin import
//   node scripts/ingest/run.mjs <source> [--write] [--db path/to/events.db] [--run-id <uuid>]
//   node scripts/ingest/run.mjs due --write --scheduled          # the scheduler tick
// Sources: the adapters below, or any row of public.ingest_sources that uses the rss, json_feed, sheet, ics, html_list, sachet or gdelt adapter.
// Which sources may run, and when, is decided by public.ingest_sources: enabled, licensed, rights_state
// 'enabled', not leased by another worker and, for a tick, scheduled and due with no global pause.
// INGEST_<NAME>_ENABLED=false is an extra kill switch outside the database.
// Env (write mode): SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. Cuelinks also CUELINKS_API_KEY.
// Overlap protection: the GitHub Actions `concurrency` group plus the
// UNIQUE(source, external_id) insert make reruns/overlaps idempotent.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fetchWithRetry, findChanged, ingest, requestsMade, startRequestCount, validateItem } from './contract.mjs';
import * as blrToday from './sources/blr-today.mjs';
import * as techsnap from './sources/techsnap.mjs';
import * as keralaPsc from './sources/kerala-psc.mjs';
import * as keralaIprd from './sources/kerala-iprd.mjs';
import * as cuelinks from './sources/cuelinks.mjs';
import * as technopark from './sources/technopark.mjs';
import * as asapKerala from './sources/asap-kerala.mjs';
import * as keralaDistricts from './sources/kerala-districts.mjs';
import * as bic from './sources/bic.mjs';
import * as genericFeed from './sources/generic-feed.mjs';
import * as wbEvents from './sources/wb-events.mjs';
import * as biharPress from './sources/bihar-press.mjs';
import * as sachet from './sources/sachet.mjs';
import * as gdelt from './sources/gdelt.mjs';
import * as openfootball from './sources/openfootball.mjs';
import * as cricsheet from './sources/cricsheet.mjs';
import * as usgs from './sources/usgs.mjs';
import * as technology from './sources/technology.mjs';
import * as samples from './sources/samples.mjs';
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
  [openfootball.SOURCE]: { flag: openfootball.ENV_FLAG, read: () => openfootball.read() },
  [cricsheet.SOURCE]: { flag: cricsheet.ENV_FLAG, read: () => cricsheet.read() },
  usgs: { flag: usgs.ENV_FLAG, read: () => usgs.read() },
  [technology.ARXIV]: { flag: 'INGEST_ARXIV_ENABLED', read: () => technology.readArxiv() },
  [technology.OPENALEX]: { flag: 'INGEST_OPENALEX_ENABLED', read: () => technology.readOpenAlex({ env: process.env }) },
  [wbEvents.SOURCE]: { flag: wbEvents.ENV_FLAG, read: () => wbEvents.read() },
  // Reads our own database, to see which gaps to fill.
  [samples.SOURCE]: { flag: samples.ENV_FLAG, read: (row) => samples.read({ row, rest: write ? rest : null }) },
  [biharPress.SOURCE]: { flag: biharPress.ENV_FLAG, read: () => biharPress.read() },
  [cuelinks.SOURCE]: { flag: cuelinks.ENV_FLAG, read: () => cuelinks.read({ env: process.env }) },
};

// Adapters that read any registered address of their kind: the row holds it.
const READERS = { rss: genericFeed, json_feed: genericFeed, sheet: genericFeed, ics: genericFeed, html_list: genericFeed, sachet, gdelt };
const GENERIC = Object.keys(READERS);

// Sources whose pages allow collection and that need no key or licence decision beyond facts plus a link.
const DAILY = [keralaPsc, keralaIprd, keralaDistricts, technopark, asapKerala, bic, wbEvents, biharPress].map((a) => a.SOURCE);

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

const rpc = async (name, body = {}) => {
  const res = await fetchWithRetry(`${process.env.SUPABASE_URL}/rest/v1/rpc/${name}`, { method: 'POST', headers: restHeaders(), body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${name} HTTP ${res.status}`);
  const text = await res.text(); // void functions answer 204 with no body
  return text ? JSON.parse(text) : null;
};

/** Takes the named source, or the longest overdue one. Null when none may run now. */
const claim = async (key = null) => (await rpc('ingest_claim_source', { p_key: key }))[0] ?? null;

async function release(row, ok, { error = null, retryAfter = null, cache = {} } = {}) {
  try {
    await rpc('ingest_release_source', { p_key: row.key, p_token: row.lease_token, p_ok: ok, p_error: error?.slice(0, 400) ?? null,
      p_retry_seconds: retryAfter, p_etag: cache.etag ?? null, p_last_modified: cache.lastModified ?? null });
  } catch (e) { console.error('release failed (the lease will expire):', e.message); }
}

/** Items the source changed: the database decides whether to update, flag or ignore each one. */
async function applyChanges(key, items, changed, runId, counts) {
  const byId = new Map(items.map((i) => [String(i.externalId), i]));
  for (const id of changed) {
    const it = byId.get(id);
    if (validateItem(it).length) continue;
    try {
      const did = await rpc('ingest_apply_source_change', { p_source: key, p_external_id: id, p_normalized: it.normalized, p_expires_at: it.expiresAt ?? null, p_run_id: runId });
      if (did === 'updated') counts.updated++; else if (did === 'flagged') counts.flagged++;
    } catch (e) { console.error('update failed:', e.message); }
  }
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

/** Drops new items another source, a person or an import already brought in, matched by their page address. */
async function dropKnownElsewhere(key, items, stored) {
  const mine = new Set(stored.map((r) => r.external_id));
  const elsewhere = new Set();
  const fresh = [...new Set(items.filter((i) => i.sourceUrl && !mine.has(String(i.externalId))).map((i) => i.sourceUrl))];
  for (let n = 0; n < fresh.length; n += 25) {
    const list = fresh.slice(n, n + 25).map((u) => `"${u.replace(/["\\]/g, '\\$&')}"`).join(',');
    for (const r of await rest(`ingested_items?source=neq.${key}&source_url=in.(${encodeURIComponent(list)})&select=source_url`)) elsewhere.add(r.source_url);
  }
  let dropped = 0;
  for (let n = items.length - 1; n >= 0; n--) if (elsewhere.has(items[n].sourceUrl) && !mine.has(String(items[n].externalId))) { items.splice(n, 1); dropped++; }
  return dropped;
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

const withTimeout = (promise, minutes) => {
  let timer;
  return Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(new Error(`stopped after ${minutes} minutes`)), minutes * 60_000); })])
    .finally(() => clearTimeout(timer));
};

/** One source, fully isolated. `row` is its claimed register row (write mode). Returns { source, status, counts?, error? }. */
async function runSource(key, { row = null, queuedId = null } = {}) {
  let runId = queuedId;
  try {
    const name = row?.adapter ?? key;
    const adapter = GENERIC.includes(name) ? { read: () => READERS[name].read(row) } : ADAPTERS[name];
    if (!adapter) throw new Error(`no adapter for ${key}`);
    if (write && process.env[adapter.flag] === 'false') throw new Error(`${key} disabled (${adapter.flag}=false)`);
    if (write) runId = await startRun(key, queuedId);
    startRequestCount(row?.max_requests);
    const items = await withTimeout(adapter.read(row), row?.max_run_minutes ?? 10);
    if (row && items.length > row.max_items) items.length = row.max_items;
    const leaseOk = () => rpc('ingest_lease_ok', { p_key: key, p_token: row.lease_token, p_scheduled: trigger === 'scheduled' });
    const stored = write ? await existingItems(key) : [];
    const known = write ? await dropKnownElsewhere(key, items, stored) : 0;
    if (write && adapter.enrich) await adapter.enrich(items, { existingIds: new Set(stored.map((r) => r.external_id)), log: console.error });
    if (write && !(await leaseOk())) throw new Error('paused, blocked or changed while running; nothing was saved');
    const changed = findChanged(items, stored);
    const { counts, rows, insertedIds } = await ingest(items, { env: process.env, dryRun: !write, runId });
    counts.duplicate += known;
    // A feed that marks cancellations: everything stored is still on, except those.
    if (items.cancelledIds?.length && !items.presentIds) items.presentIds = stored.map((r) => r.external_id).filter((id) => !items.cancelledIds.includes(id));
    if (write && items.presentIds && !counts.errors) {
      try {
        counts.withdrawn = await rest('rpc/ingest_mark_missing', { method: 'POST', body: { p_source: key, p_present: items.presentIds, p_run_id: runId } });
      } catch (e) { console.error('cancellation check failed:', e.message); }
    }
    // Cancelled by its issuer: hidden at once. A failure here fails the run, so the cancellation is read again.
    if (write && items.withdrawnIds?.length) counts.withdrawn = await rpc('ingest_cancel_items', { p_source: key, p_ids: items.withdrawnIds, p_run_id: runId });
    Object.assign(counts, { new: counts.inserted, blocked: counts.rejected, pending: 0, auto_published: 0, manual_published: 0, failed: counts.errors, source_changed: changed.length, updated: 0, flagged: 0, requests: requestsMade() });
    if (write) await applyChanges(key, items, changed, runId, counts);
    if (write && row.approval_mode === 'auto') {
      await autoPublish(insertedIds, runId, counts);
      // Technology posts held back by the daily limit get another try, newest first.
      const waiting = await rest(`ingested_items?source=eq.${key}&review_status=eq.pending&normalized->>topic=not.is.null&select=id&order=collected_at.desc&limit=20`);
      const again = { auto_published: 0, pending: 0, failed: 0 };
      await autoPublish(waiting.map((r) => r.id).filter((id) => !insertedIds.includes(id)), runId, again);
      counts.auto_published += again.auto_published; counts.failed += again.failed;
    } else counts.pending = counts.inserted;
    if (exportTo) exported.push(...rows.map(toImport));
    else if (!write) for (const r of rows.slice(0, 3)) console.log(JSON.stringify(r.normalized).slice(0, 300));
    console.log(JSON.stringify({ source: key, mode: write ? 'write' : 'dry-run', ...counts }));
    await finishRun(runId, { status: counts.failed ? 'failed' : 'succeeded', counts });
    if (write) await release(row, !counts.failed, counts.failed ? { error: `${counts.failed} item(s) could not be saved` } : { cache: items.cache });
    return { source: key, status: counts.failed ? 'failed' : 'succeeded', counts };
  } catch (e) {
    console.error(`ingest failed (${key}):`, e.message);
    await finishRun(runId, { status: 'failed', error: String(e.message).slice(0, 500) });
    if (write) await release(row, false, { error: e.message, retryAfter: e.retryAfter });
    return { source: key, status: 'failed', error: e.message };
  }
}

/** Scheduler tick: due sources one after another, until none is left or the time is used up. */
async function runDue() {
  await rpc('ingest_record_tick', { p_cron: process.env.TICK_CRON || null });
  const stopAt = Date.now() + 10 * 60_000; // the job is stopped at 20 minutes; the longest source takes 10
  const results = [];
  while (Date.now() < stopAt && results.length < 60) {
    const row = await claim();
    if (!row) break;
    results.push(await runSource(row.key, { row }));
  }
  return results;
}

async function main() {
  if (write) for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) if (!process.env[k]) throw new Error(`missing env ${k}`);
  if (source === 'due' && !write) throw new Error('due needs --write; use "all" or a source name for a dry run');
  if (source === 'all' && write) throw new Error('all is a dry run; use "due --write"');
  if (source === 'all' || source === 'daily' || source === 'due') {
    // One failing source never stops the rest.
    const results = source === 'due' ? await runDue() : [];
    if (source !== 'due') for (const key of source === 'daily' ? DAILY : Object.keys(ADAPTERS)) results.push(await runSource(key));
    console.log(JSON.stringify(results.map((r) => ({ source: r.source, status: r.status, reason: r.reason, error: r.error }))));
    if (results.some((r) => r.status === 'failed')) process.exitCode = 1;
    return;
  }
  if (!/^[a-z0-9_-]{2,40}$/.test(source ?? '')) throw new Error('name a source');
  let row = null;
  if (write) {
    row = await claim(source);
    if (!row) {
      const error = `${source} cannot run: it is already running, or it is not enabled, allowed and connected to an adapter`;
      await finishRun(argRunId, { status: 'failed', error });
      throw new Error(error);
    }
  } else if (!ADAPTERS[source]) {
    // Dry run of a registered feed: reads its settings, takes no lease and saves nothing.
    if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) [row] = await rest(`ingest_sources?key=eq.${source}&adapter=in.(${GENERIC})&feed_url=not.is.null&select=*`);
    if (!row) throw new Error(`unknown source: ${source} (known: ${Object.keys(ADAPTERS).join(', ')}, or a registered feed)`);
  }
  const r = await runSource(source, { row, queuedId: argRunId });
  if (r.status === 'failed') process.exitCode = 1;
}

main().then(() => {
  if (!exportTo) return;
  fs.mkdirSync(path.dirname(path.resolve(exportTo)), { recursive: true });
  fs.writeFileSync(exportTo, JSON.stringify(exported, null, 1));
  console.log(`${exported.length} candidate(s) saved for admin import: ${exportTo}`);
});

// Ingestion runner. Dry-run by default; pass --write to insert pending items.
//   node scripts/ingest/run.mjs blr_today [--write] [--db path/to/events.db]
// Env (write mode): SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
//   INGEST_BLR_TODAY_ENABLED=true (source kill-switch, off by default).
// Overlap protection: the GitHub Actions `concurrency` group plus the
// UNIQUE(source, external_id) insert make reruns/overlaps idempotent.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fetchWithRetry, ingest } from './contract.mjs';
import * as blrToday from './sources/blr-today.mjs';

const args = process.argv.slice(2);
const source = args[0];
const write = args.includes('--write');
const dbArg = args.includes('--db') ? args[args.indexOf('--db') + 1] : null;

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

async function main() {
  if (source !== blrToday.SOURCE) throw new Error(`unknown source: ${source ?? '(none)'}`);
  if (write) {
    if (process.env.INGEST_BLR_TODAY_ENABLED !== 'true') throw new Error('blr_today disabled (INGEST_BLR_TODAY_ENABLED)');
    for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) if (!process.env[k]) throw new Error(`missing env ${k}`);
  }
  const dbPath = dbArg ?? (await downloadDb());
  const items = blrToday.readEvents(dbPath);
  const { counts, rows } = await ingest(items, { env: process.env, dryRun: !write });
  if (!write) for (const r of rows.slice(0, 3)) console.log(JSON.stringify(r.normalized).slice(0, 300));
  console.log(JSON.stringify({ source, mode: write ? 'write' : 'dry-run', ...counts }));
  if (counts.errors) process.exitCode = 1;
}

main().catch((e) => {
  console.error('ingest failed:', e.message);
  process.exit(1);
});

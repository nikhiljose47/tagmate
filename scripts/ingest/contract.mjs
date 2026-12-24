// Shared ingestion contract: every source adapter yields NormalizedItem
// objects; this module validates, deduplicates and writes them to
// public.ingested_items as `pending` (review required — never publishes).
//
// NormalizedItem = {
//   source, externalId, sourceUrl?, expiresAt?, attribution?, license?,
//   normalized: { title, highlight, tag, lat, lng, event_start?, event_end?,
//                 product_link?, expires_in? }   // expires_in = minutes
// }

export const MAX_TEXT = 2000;

/** Strip HTML/control chars, collapse whitespace, bound length. Never returns '<'. */
export function cleanText(value, max = MAX_TEXT) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/</g, '‹')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);
}

/** Only absolute https URLs without credentials; returns canonical string or null. */
export function safeHttpsUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** ISO timestamp or null (unknown dates stay unknown). */
export function isoOrNull(value) {
  if (typeof value !== 'string' || !value) return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/** Returns a list of problems; empty means the item may be queued for review. */
export function validateItem(item, now = new Date()) {
  const errors = [];
  if (!/^[a-z0-9_-]{2,40}$/.test(item?.source ?? '')) errors.push('bad source');
  if (!item?.externalId || String(item.externalId).length > 512) errors.push('bad externalId');
  const n = item?.normalized ?? {};
  if (!n.title && !n.highlight) errors.push('missing title');
  if (!n.tag) errors.push('missing tag');
  if (item.sourceUrl != null && !safeHttpsUrl(item.sourceUrl)) errors.push('unsafe sourceUrl');
  if (n.product_link != null && !safeHttpsUrl(n.product_link)) errors.push('unsafe product_link');
  // An unreadable date must never pass as "no limit".
  const expires = item.expiresAt ? Date.parse(item.expiresAt) : null;
  if (Number.isNaN(expires)) errors.push('bad expiresAt');
  else if (expires !== null && expires <= now.getTime()) errors.push('expired');
  if (!item.expiresAt && !(Number(n.expires_in) > 0)) errors.push('no expiry');
  const start = n.event_start ? Date.parse(n.event_start) : null;
  const end = n.event_end ? Date.parse(n.event_end) : null;
  if (Number.isNaN(start)) errors.push('bad event_start');
  if (Number.isNaN(end)) errors.push('bad event_end');
  if (n.tag === 'event' && start === null) errors.push('event without start');
  if (start !== null && end !== null && end < start) errors.push('event ends before it starts');
  // Missing coordinates are allowed (admin fills them in review), but must be valid if present.
  if (n.lat != null && !(Math.abs(n.lat) <= 90)) errors.push('bad lat');
  if (n.lng != null && !(Math.abs(n.lng) <= 180)) errors.push('bad lng');
  return errors;
}

// Requests to content providers in the current source's run, and the most it may make.
const requests = { made: 0, max: Infinity };
export function startRequestCount(max = Infinity) { requests.made = 0; requests.max = max; }
export const requestsMade = () => requests.made;
export function countRequest() {
  if (requests.made >= requests.max) throw Object.assign(new Error(`request limit reached (${requests.max})`), { stop: true });
  requests.made++;
}

/** Bounded-retry fetch with timeout. Stops at once when the provider says to slow down (429). */
export async function fetchWithRetry(url, init = {}, { retries = 3, timeoutMs = 30000 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 429) throw Object.assign(new Error('HTTP 429 (rate limited, stopped)'), { stop: true, retryAfter: Number(res.headers?.get('retry-after')) || undefined });
      if (res.status >= 500) throw new Error(`HTTP ${res.status}`);
      return res;
    } catch (e) {
      if (e.stop) throw e;
      lastError = e;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
  }
  throw lastError;
}

/** Day in IST plus normalized title: the same event listed by two sources gets the same print. */
export function fingerprint({ title, event_start: start }) {
  const words = String(title ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
  const t = start ? Date.parse(start) : NaN;
  const day = Number.isNaN(t) ? '' : new Date(t + 5.5 * 3600_000).toISOString().slice(0, 10);
  return words ? `${words}|${day}` : null;
}

/**
 * Stored items whose title, time or expiry changed at the source. Reported only: stored text may
 * hold an editor's corrections and a published or rejected decision, so a rerun never overwrites it.
 */
export function findChanged(items, stored) {
  const same = (a, b) => (a ?? null) === (b ?? null) || Date.parse(a) === Date.parse(b);
  const byId = new Map(stored.map((r) => [r.external_id, r]));
  return items.filter((it) => {
    const old = byId.get(String(it.externalId));
    if (!old) return false;
    const n = it.normalized;
    const o = old.normalized ?? {};
    return n.title !== o.title || !same(n.event_start, o.event_start) || !same(n.event_end, o.event_end) || !same(it.expiresAt, old.expires_at);
  }).map((it) => String(it.externalId));
}

/** Foundation (20261226) columns; only sent when the adapter supplied them. */
function provenance(item, runId) {
  const p = {};
  if (item.permissionState) p.permission_state = item.permissionState;
  if (item.areaKey) p.area_key = item.areaKey;
  if (item.regionScope) p.region_scope = item.regionScope;
  if (item.locationPrecision) p.location_precision = item.locationPrecision;
  if (item.sourcePublishedAt) p.source_published_at = item.sourcePublishedAt;
  if (item.sourceUpdatedAt) p.source_updated_at = item.sourceUpdatedAt;
  if (runId) p.run_id = runId;
  return p;
}

/** Validate, dedupe and (unless dryRun) insert as pending. Returns per-run counts. */
export async function ingest(items, { env, dryRun = true, now = new Date(), log = console.log, runId = null } = {}) {
  const counts = { fetched: 0, valid: 0, rejected: 0, duplicate: 0, inserted: 0, expired: 0, errors: 0 };
  const seen = new Set();
  const rows = [];
  for (const item of items) {
    counts.fetched++;
    const errors = validateItem(item, now);
    if (errors.includes('expired')) { counts.expired++; continue; }
    if (errors.length) { counts.rejected++; log('rejected', item?.externalId, errors.join(',')); continue; }
    const key = `${item.source}\u0000${item.externalId}`;
    if (seen.has(key)) { counts.duplicate++; continue; }
    seen.add(key);
    counts.valid++;
    rows.push({
      source: item.source,
      external_id: String(item.externalId),
      source_url: item.sourceUrl ?? null,
      expires_at: item.expiresAt ?? null,
      normalized: item.normalized,
      attribution: item.attribution ?? null,
      license: item.license ?? null,
      ...provenance(item, runId),
    });
  }
  const insertedIds = [];
  if (dryRun || rows.length === 0) return { counts, rows, insertedIds };

  // PostgREST bulk insert needs identical keys in every object (PGRST102), and optional
  // provenance columns vary per item. Group by key set so omitted columns keep their defaults.
  const groups = new Map();
  for (const r of rows) {
    const sig = Object.keys(r).sort().join(',');
    if (!groups.has(sig)) groups.set(sig, []);
    groups.get(sig).push(r);
  }
  const batches = [];
  for (const g of groups.values()) for (let i = 0; i < g.length; i += 100) batches.push(g.slice(i, i + 100));

  for (const batch of batches) {
    try {
      // ON CONFLICT (source, external_id) DO NOTHING — atomic, safe for overlapping runs.
      const res = await fetchWithRetry(
        `${env.SUPABASE_URL}/rest/v1/ingested_items?on_conflict=source,external_id`,
        {
          method: 'POST',
          headers: {
            apikey: env.SUPABASE_SERVICE_ROLE_KEY,
            Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
            'Content-Type': 'application/json',
            Prefer: 'resolution=ignore-duplicates,return=representation',
          },
          body: JSON.stringify(batch),
        },
      );
      if (!res.ok) throw new Error(`insert HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const insertedRows = await res.json();
      const inserted = insertedRows.length;
      for (const r of insertedRows) if (r.id) insertedIds.push(r.id);
      counts.inserted += inserted;
      counts.duplicate += batch.length - inserted;
    } catch (e) {
      counts.errors++;
      log('insert error', e.message);
    }
  }
  return { counts, rows, insertedIds };
}

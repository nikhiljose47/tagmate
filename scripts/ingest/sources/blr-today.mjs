// BLR Today adapter (https://github.com/blr-today/dataset).
// Verified 2026-12-20: release events.db (~6.8 MB) is SQLite with table
// events(url, event_json, id); event_json is schema.org Event JSON-LD with
// name/description/startDate/endDate/location.geo. 1338/1396 rows had geo.
// License: ODbL (database) + DbCL (contents) — attribution required;
// share-alike applies to adapted databases. Owner must accept before enabling.
import { DatabaseSync } from 'node:sqlite';
import { cleanText, isoOrNull, safeHttpsUrl } from '../contract.mjs';

export const SOURCE = 'blr_today';
export const DB_URL = 'https://github.com/blr-today/dataset/releases/latest/download/events.db';
export const MAX_DB_BYTES = 50 * 1024 * 1024;
export const ATTRIBUTION = 'Event data: blr.today dataset (https://github.com/blr-today/dataset)';
export const LICENSE = 'ODbL-1.0 / DbCL-1.0';

/** Map one events row to a NormalizedItem, or null if unusable. */
export function mapEvent(row, now = new Date()) {
  let e;
  try {
    e = JSON.parse(row.event_json);
  } catch {
    return null;
  }
  if (!e || typeof e !== 'object') return null;
  const start = isoOrNull(e.startDate);
  const end = isoOrNull(e.endDate);
  // Unknown end: assume 3h after start; unknown start: unusable for an event feed.
  if (!start) return null;
  const expiresAt = end ?? new Date(Date.parse(start) + 3 * 3600_000).toISOString();
  if (Date.parse(expiresAt) <= now.getTime()) return null;

  const title = cleanText(e.name, 200);
  const venue = cleanText(e.location?.name, 120);
  const locality = cleanText(e.location?.address?.addressLocality, 60);
  const when = new Date(start).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
  });
  // Some sources store literal "\n" sequences; turn them into real newlines.
  const summary = cleanText(String(e.description ?? '').replace(/\\n/g, '\n'), 280);
  const highlight = [title, `🗓 ${when} IST`, venue && `📍 ${[venue, locality].filter(Boolean).join(', ')}`, summary]
    .filter(Boolean).join('\n');

  const lat = Number(e.location?.geo?.latitude);
  const lng = Number(e.location?.geo?.longitude);
  const link = safeHttpsUrl(e.url) ?? safeHttpsUrl(row.url);

  return {
    source: SOURCE,
    externalId: String(row.id || row.url || '').slice(0, 512),
    sourceUrl: link,
    expiresAt,
    attribution: ATTRIBUTION,
    license: LICENSE,
    normalized: {
      title,
      highlight,
      tag: 'event',
      lat: Number.isFinite(lat) ? lat : null,
      lng: Number.isFinite(lng) ? lng : null,
      event_start: start,
      event_end: end,
      product_link: link,
      // Feed scopes filter on state/country/hood_id (client fills them from Nominatim).
      state: cleanText(e.location?.address?.addressRegion, 100) || 'Karnataka',
      country: 'India',
      hood_id: [venue, locality, cleanText(e.location?.address?.postalCode, 12)].filter(Boolean).join(', ') || null,
    },
  };
}

/** Read items from a local SQLite file, upcoming within `days`, at most `limit`. */
export function readEvents(dbPath, { now = new Date(), days = 7, limit = 60 } = {}) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const horizon = now.getTime() + days * 86400_000;
    const out = [];
    for (const row of db.prepare('select url, event_json, id from events').iterate()) {
      const item = mapEvent(row, now);
      if (!item || Date.parse(item.normalized.event_start) > horizon) continue;
      out.push(item);
    }
    out.sort((a, b) => a.normalized.event_start.localeCompare(b.normalized.event_start));
    return out.slice(0, limit);
  } finally {
    db.close();
  }
}

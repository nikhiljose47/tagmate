// Techsnap events adapter. Verified 2026-12-22: https://techsnap.in/events/feed.json is a public
// no-key JSON feed (454 items, ~136 physical/hybrid in Bengaluru/Delhi NCR/Kochi). The feed states
// "CC BY 4.0: free to use with a link to techsnap.in"; attribution text is stored AND appended
// to the post text. The feed has no coordinates: lat/lng stay null (admin locates in review).
import { cleanText, safeHttpsUrl } from '../contract.mjs';
import { getText, istDateOf, istEndOfDay, istToIso } from './common.mjs';
import { geocodeVenue, MAX_PER_RUN } from '../geocode.mjs';

export const SOURCE = 'techsnap';
export const ENV_FLAG = 'INGEST_TECHSNAP_ENABLED';
export const FEED_URL = 'https://techsnap.in/events/feed.json';
export const LICENSE = 'CC BY 4.0';
export const ATTRIBUTION = 'Tech events in India, by Techsnap (https://techsnap.in/events)';
export const PERMISSION = 'source_licence';

// Feed city -> target region. Cities outside target regions are skipped (feed is national).
export const CITY_MAP = {
  Bangalore: { state: 'Karnataka', states: ['Karnataka'], area: null, label: 'Bengaluru' },
  'Delhi NCR': { state: 'Delhi', states: ['Delhi', 'Haryana', 'Uttar Pradesh'], area: 'delhi', label: 'Delhi NCR' },
  Kochi: { state: 'Kerala', states: ['Kerala'], area: 'kochi', label: 'Kochi' },
  Chandigarh: null,
};

export function mapEvent(e, now = new Date()) {
  const city = CITY_MAP[e?.city];
  if (!city || !['in_person', 'hybrid'].includes(e.mode)) return null;
  const url = safeHttpsUrl(e.url);
  const start = istToIso(e.start_date, e.start_time_ist);
  if (!url || !start || !e.title) return null;
  const endDate = e.end_date || e.start_date;
  // Known end time on a single day, else end of the last known IST day.
  const end = !e.end_date && e.end_time_ist ? istToIso(e.start_date, e.end_time_ist) : istEndOfDay(endDate);
  const title = cleanText(e.title, 200);
  const venue = cleanText(e.venue, 120);
  const when = new Date(start).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  const price = e.free === true ? 'Free' : e.free === false ? 'Paid' : null;
  const highlight = [
    title,
    `🗓 ${when} IST`,
    `📍 ${[venue, city.label].filter(Boolean).join(', ')}`,
    [cleanText(e.organiser, 80) && `By ${cleanText(e.organiser, 80)}`, price].filter(Boolean).join(' · '),
    'Source: techsnap.in/events (CC BY 4.0)',
  ].filter(Boolean).join('\n');
  return {
    source: SOURCE,
    externalId: url,
    sourceUrl: url,
    expiresAt: end,
    attribution: ATTRIBUTION,
    license: LICENSE,
    permissionState: PERMISSION,
    areaKey: city.area,
    regionScope: 'city',
    // City-level until a venue-level geocode succeeds in enrich(); no coordinates are guessed.
    locationPrecision: 'city',
    sourcePublishedAt: e.last_verified_at ?? null,
    normalized: {
      title,
      highlight,
      tag: 'event',
      lat: null,
      lng: null,
      event_start: start,
      event_end: end,
      product_link: safeHttpsUrl(e.register_url) ?? url,
      state: city.state,
      country: 'India',
      hood_id: [venue, city.label].filter(Boolean).join(', '),
      event_day: istDateOf(start),
      venue,
      city_key: e.city,
      needs_location: true,
    },
  };
}

/** Resolve venue coordinates (free Nominatim) for NEW items only. Unresolved items stay unlocated. */
export async function enrich(items, { existingIds = new Set(), geocode = geocodeVenue, log = () => {}, max = MAX_PER_RUN } = {}) {
  let resolved = 0; let asked = 0;
  for (const it of items) {
    if (existingIds.has(it.externalId)) continue; // already stored (cached outcome): no repeat geocoding
    if (asked >= max) break; // Nominatim policy: bounded requests per scheduled run; unresolved stay unlocated
    asked++;
    const n = it.normalized;
    const city = CITY_MAP[n.city_key];
    try {
      const hit = await geocode(n.venue, city.label, city.states);
      if (hit) {
        n.lat = hit.lat; n.lng = hit.lng; n.state = hit.state; n.needs_location = false;
        it.locationPrecision = 'venue';
        resolved++;
      }
    } catch (e) { log('geocode failed', it.externalId, e.message); }
  }
  return resolved;
}

export async function read({ now = new Date(), days = 14, limit = 80 } = {}) {
  const feed = JSON.parse(await getText(FEED_URL));
  if (!Array.isArray(feed?.items)) throw new Error('malformed feed: no items[]');
  const horizon = now.getTime() + days * 86400_000;
  const out = [];
  const present = [];
  for (const e of feed.items) {
    const item = mapEvent(e, now);
    if (!item) continue;
    present.push(item.externalId);
    if (Date.parse(item.normalized.event_start) > horizon) continue;
    out.push(item);
  }
  out.sort((a, b) => a.normalized.event_start.localeCompare(b.normalized.event_start));
  const result = out.slice(0, limit);
  // Complete-listing evidence for cancellation detection: only a healthy, non-trivial feed counts.
  // A failed/short/malformed read never reaches here, so an outage is never a cancellation.
  result.presentIds = feed.items.length >= 50 && present.length > 0 ? present : null;
  return result;
}

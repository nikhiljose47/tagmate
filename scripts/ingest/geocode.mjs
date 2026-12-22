// Free geocoding via OSM Nominatim (the same service the app/admin already use).
// Usage policy (https://operations.osmfoundation.org/policies/nominatim/, read 2026-12-22): max 1 req/s,
// but scripts run at regular intervals are limited to 4 requests/MINUTE, results must be cached and the
// same query must not repeat. So: >=15 s between requests, callers cap requests per run, geocode only NEW items and results are accepted only when they are venue-level and in the
// expected state. Anything weaker returns null: coordinates are never guessed or city-centroid'd.
const VENUE_CATEGORIES = new Set(['amenity', 'building', 'office', 'shop', 'tourism', 'leisure', 'craft', 'historic', 'man_made']);
const UA = 'TodbookIngest/1.0 (content review pipeline; https://todbook.com)';
let last = 0;
export const MIN_GAP_MS = 15_500; // 4 requests/minute for scheduled scripts
export const MAX_PER_RUN = 12; // bounded runtime (~3 min); the rest wait for the next daily run

/** Pure acceptance rule (unit tested). */
export function acceptHit(hit, allowedStates) {
  if (!hit) return null;
  const lat = Number(hit.lat); const lng = Number(hit.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (!VENUE_CATEGORIES.has(hit.category)) return null;
  const state = hit.address?.state;
  if (!state || (allowedStates && !allowedStates.includes(state))) return null;
  return { lat, lng, state, precision: 'venue', displayName: String(hit.display_name ?? '').slice(0, 300) };
}

export const UNUSABLE_VENUE = /^(online|virtual|tba|tbd|to be announced|zoom|google meet|inperson\/online)$/i;

export async function geocodeVenue(venue, cityLabel, allowedStates, { fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  if (!venue || venue.length < 4 || UNUSABLE_VENUE.test(venue.trim())) return null;
  const wait = MIN_GAP_MS - (Date.now() - last);
  if (wait > 0) await sleep(wait);
  last = Date.now();
  const q = `${venue}, ${cityLabel}`;
  const res = await fetchImpl(
    `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&addressdetails=1&countrycodes=in&q=${encodeURIComponent(q)}`,
    { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) },
  );
  if (!res.ok) return null;
  const [hit] = await res.json();
  return acceptHit(hit, allowedStates);
}

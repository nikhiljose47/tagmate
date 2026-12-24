// Cloudflare populates `request.cf` from the edge the request hit — a free,
// instant, no-permission-dialog IP geolocation with no external call needed.
// Not available outside Cloudflare's network (e.g. local `ng serve`), so
// callers must treat a null country, or India without a state, as "unknown".
// Only the Indian state or foreign country is returned: the feed needs nothing
// finer, so city and coordinates never leave the edge.
import { STATE_NAMES } from '../../_states.js';

/** ISO 3166-2:IN codes that differ from the ones this app stores. */
const ISO_ALIASES = { CT: 'CG', DN: 'DH', DD: 'DH', OR: 'OD', TG: 'TS', UT: 'UK' };

const fold = (value) =>
  value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

const CODE_BY_NAME = new Map(Object.entries(STATE_NAMES).map(([code, name]) => [fold(name), code]));

const COUNTRY_NAMES = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });

/** Null for codes that are not countries, e.g. "T1" (Tor) and "XX" (unknown). */
export function countryName(code) {
  try {
    return COUNTRY_NAMES.of(code) ?? null;
  } catch {
    return null;
  }
}

export function indianState(cf) {
  if (cf?.country !== 'IN') return null;
  const iso = String(cf.regionCode ?? '')
    .trim()
    .toUpperCase()
    .replace(/^IN-/, '');
  const code = ISO_ALIASES[iso] ?? iso;
  if (Object.hasOwn(STATE_NAMES, code)) return code;
  return CODE_BY_NAME.get(fold(String(cf.region ?? ''))) ?? null;
}

export async function onRequest(context) {
  if (context.request.method !== 'GET') {
    return new Response(JSON.stringify({ error: 'Method Not Allowed' }), {
      status: 405,
      headers: { Allow: 'GET', 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  }

  const cf = context.request.cf;
  // Names, not codes: posts store "India", and the feed is queried by that name.
  const country = countryName(cf?.country);
  const body = { country, state: indianState(cf), source: country ? 'ip' : 'unknown' };

  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
  });
}

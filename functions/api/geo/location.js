// Cloudflare populates `request.cf` from the edge the request hit — a free,
// instant, no-permission-dialog IP geolocation with no external call needed.
// Not available outside Cloudflare's network (e.g. local `ng serve`), so
// callers must treat a null state as "unknown". Only the state is returned:
// the feed needs nothing finer, so city and coordinates never leave the edge.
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

  const state = indianState(context.request.cf);
  // "India", not "IN": posts store the name, and app versions still open in a browser query by it.
  const body = state
    ? { country: 'India', state, source: 'ip' }
    : { country: null, state: null, source: 'unknown' };

  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
  });
}

// Bangalore International Centre calendar. Checked 2026-12-23: the site's own events API
// (/wp-json/tribe/events/v1/events) is public and allowed by robots.txt. Dates, titles and links
// only: descriptions and photographs belong to BIC and are not copied.
import { cleanText, safeHttpsUrl } from '../contract.mjs';
import { decodeEntities, getText, istToIso } from './common.mjs';

export const SOURCE = 'bic_bengaluru';
export const ENV_FLAG = 'INGEST_BIC_BENGALURU_ENABLED';
export const API = 'https://bangaloreinternationalcentre.org/wp-json/tribe/events/v1/events';
export const LICENSE = 'Fact summary; link to source';
export const ATTRIBUTION = 'Bangalore International Centre (https://bangaloreinternationalcentre.org/events/)';
const ADDRESS = 'Bangalore International Centre, 4th Main Road, Domlur 2nd Stage, Bengaluru, Karnataka 560071';

const iso = (s) => (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(s ?? '') ? istToIso(s.slice(0, 10), s.slice(11, 16)) : null);

export function mapEvent(e) {
  const url = safeHttpsUrl(e?.url);
  const start = iso(e?.start_date);
  const end = iso(e?.end_date);
  const title = cleanText(decodeEntities(e?.title ?? ''), 160);
  if (!url || !start || !end || !title) return null;
  if (e.venue?.venue && !/bangalore international centre/i.test(e.venue.venue)) return null; // elsewhere or online
  const kinds = (e.categories ?? []).map((c) => decodeEntities(c.name)).slice(0, 2).join(' and ').toLowerCase();
  const when = new Date(start).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  return {
    source: SOURCE, externalId: String(e.id ?? new URL(url).pathname), sourceUrl: url, expiresAt: end, attribution: ATTRIBUTION, license: LICENSE,
    regionScope: 'city', locationPrecision: 'venue',
    normalized: {
      title,
      highlight: `${kinds ? `${kinds[0].toUpperCase()}${kinds.slice(1)} programme` : 'Programme'} at Bangalore International Centre, Domlur. Starts ${when} IST. See the event page for details and entry.`,
      tag: 'event', lat: null, lng: null, event_start: start, event_end: end, product_link: url,
      state: 'Karnataka', country: 'India', hood_id: ADDRESS,
    },
  };
}

export async function read({ now = new Date(), get = getText } = {}) {
  const today = new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const body = JSON.parse(await get(`${API}?per_page=50&start_date=${today}`));
  if (!Array.isArray(body?.events)) throw new Error('malformed response: no events[]');
  return body.events.map(mapEvent).filter(Boolean);
}

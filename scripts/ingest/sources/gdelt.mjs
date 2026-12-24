// GDELT DOC 2.0: finds which pages wrote about a region today. Leads only: GDELT's own data is free to use with a
// citation, but it gives no right to the articles. Every item carries permission_state 'blocked', which
// the database refuses to publish, by hand or automatically. The editor looks for an official page instead.
// Only title, address, site and the time GDELT saw the page are kept; never the article or its picture.
import { cleanText } from '../contract.mjs';
import { cleanUrl, safeGet } from './generic-feed.mjs';

const HOURS = 48;
const GAP = 6000; // GDELT allows one request every 5 seconds
let last = 0;

/** "20261224T101500Z" */
export const seen = (v) => {
  const m = String(v ?? '').match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  const t = m ? Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`) : NaN;
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

export function parse(text, row) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(`GDELT answered: ${cleanText(text, 120) || 'nothing'}`); } // errors come as plain text
  const titles = new Set();
  return (Array.isArray(data?.articles) ? data.articles : []).flatMap((a) => {
    const url = cleanUrl(a?.url); const at = seen(a?.seendate);
    const title = cleanText(a?.title, 200).replace(/\s+/g, ' '); const key = title.toLowerCase();
    if (!url || !at || !title || titles.has(key)) return [];
    titles.add(key);
    return [{
      source: row.key, externalId: url.slice(0, 512), sourceUrl: url, expiresAt: new Date(Date.parse(at) + HOURS * 3600_000).toISOString(),
      attribution: 'Found with the GDELT Project (https://www.gdeltproject.org/)', license: null, permissionState: 'blocked',
      regionScope: row.district ? 'district' : 'state', locationPrecision: 'none',
      normalized: {
        title, highlight: `Lead only, seen on ${new URL(url).hostname}. Find an official page and write your own item.`, tag: 'notice', lat: null, lng: null,
        state: row.state, country: 'India', hood_id: [row.district, row.state].filter(Boolean).join(', '), needs_review: true, review_reason: 'lead_only',
      },
    }];
  });
}

export async function read(row, { fetchPage = safeGet, gap = GAP } = {}) {
  const wait = last + gap - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  try {
    const res = await fetchPage(row.feed_url, { hosts: row.allowed_hosts, timeoutMs: 60000 });
    if (res.status !== 200) throw Object.assign(new Error(`HTTP ${res.status}`), { retryAfter: Number(res.headers['retry-after']) || undefined });
    return parse(res.body, row);
  } finally { last = Date.now(); }
}

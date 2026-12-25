// Bihar Chief Minister press releases, from the state's Information & Public Relations Department (IPRD).
// Website policy: free reuse if accurate, not misleading and acknowledged; third-party material excluded. robots.txt allows all.
// The list gives a date, a release number, a Hindi headline and a PDF. Only the headline is used, word for word. Many releases
// are political, so a person reviews every one, reads the PDF and never publishes a headline that only praises the government.
import { cleanText } from '../contract.mjs';
import { decodeEntities, istToIso } from './common.mjs';
import { safeGet } from './generic-feed.mjs';

export const SOURCE = 'bihar_press';
export const ENV_FLAG = 'INGEST_BIHAR_PRESS_ENABLED';
export const PAGE = 'https://betastate.bihar.gov.in/iprdwebsite/DyPageView?PageTitleID=1571';
export const LICENSE = 'Bihar IPRD website policy (free reuse with acknowledgement)';
export const ATTRIBUTION = 'Source: Information & Public Relations Department, Government of Bihar (https://betastate.bihar.gov.in/iprdwebsite/)';
export const TTL_DAYS = 3; // owner decision: local announcements stay 72 hours

const DAY = 86400_000;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// Tributes, greetings, condolences, courtesy calls and review meetings give a reader nothing to do.
const CEREMONY = ['नमन', 'श्रद्धांजलि', 'पुण्यतिथि', 'शोक', 'बधाई', 'शुभकामना', 'शिष्टाचार', 'मुलाकात', 'समीक्षा'];
const text = (h) => cleanText(decodeEntities(String(h ?? '').replace(/<[^>]*>/g, ' ')), 600).replace(/\s+/g, ' ').trim();

/** Rows of the list. A row without a readable date, number, headline or PDF is left out, never guessed. */
export function parseRows(html) {
  const s = String(html); const start = s.indexOf('id="GridView1"');
  if (start < 0) return null; // the site sometimes answers with an empty page
  return [...s.slice(start).matchAll(/<tr class="grid-row"[\s\S]*?<\/tr>/g)].map(([row]) => {
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => text(m[1]));
    const [, d, m, y] = cells[1]?.match(/^(\d{2}) ([A-Za-z]{3}) (\d{4})$/) ?? [];
    const month = MONTHS.indexOf(m?.toLowerCase()) + 1;
    const pdf = row.match(/href='(\/file_2\/FileUpload\/[\w/.-]+\.pdf)'/i)?.[1];
    return { date: month ? `${y}-${String(month).padStart(2, '0')}-${d}` : null, number: cells[2], title: cells[3], pdf };
  }).filter((r) => r.date && /^\d+$/.test(r.number) && r.title && r.pdf && !r.pdf.includes('..'));
}

export function mapRow(r, now = Date.now()) {
  const published = Date.parse(istToIso(r.date) ?? '');
  const expires = published + (TTL_DAYS + 1) * DAY;
  if (!(published <= now) || expires <= now || CEREMONY.some((w) => r.title.includes(w))) return null;
  const url = `https://betastate.bihar.gov.in${r.pdf}`;
  const title = cleanText(r.title, 200);
  return {
    source: SOURCE, externalId: `${r.date.slice(0, 4)}-${r.number}`, sourceUrl: url, expiresAt: new Date(expires).toISOString(),
    attribution: ATTRIBUTION, license: LICENSE, permissionState: 'official_public', regionScope: 'state', locationPrecision: 'state',
    sourcePublishedAt: new Date(published).toISOString(),
    normalized: {
      title, highlight: [r.title, `Published ${r.date}`, ATTRIBUTION].join('\n'), tag: 'notice', lat: null, lng: null, product_link: url,
      state: 'Bihar', country: 'India', hood_id: 'Bihar (statewide)', language: 'hi', needs_review: true, review_reason: 'headline_only_read_the_release',
    },
  };
}

/** The page holds the whole year (over 5 MB in December), so it is read once a day. */
async function getPage() {
  const res = await safeGet(PAGE, { hosts: ['betastate.bihar.gov.in'], timeoutMs: 90_000, maxBytes: 15_000_000 });
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  return res.body;
}

export async function read({ now = Date.now(), get = getPage, waitMs = 10_000 } = {}) {
  let rows = parseRows(await get());
  if (!rows) { await new Promise((r) => setTimeout(r, waitMs)); rows = parseRows(await get()); }
  if (!rows) throw new Error('the site sent a page without the list; try again later');
  // On 1 January the new year's list may really be empty. Rows we cannot read are another matter.
  return rows.map((r) => mapRow(r, now)).filter(Boolean);
}

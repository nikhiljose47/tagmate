// West Bengal Information & Cultural Affairs: upcoming cultural programmes (https://icad.wb.gov.in/events/upcoming-events.php).
// Copyright page: free reuse in any format without permission if accurate and acknowledged, third-party material excluded.
// Text is copied word for word; pictures are never taken. The page names a hall, not a position, so a person places
// every event on the map and checks its time before it can be published.
import { cleanText } from '../contract.mjs';
import { decodeEntities, istEndOfDay, istToIso } from './common.mjs';
import { safeGet } from './generic-feed.mjs';

export const SOURCE = 'wb_events';
export const ENV_FLAG = 'INGEST_WB_EVENTS_ENABLED';
export const PAGE = 'https://icad.wb.gov.in/events/upcoming-events.php';
export const LICENSE = 'West Bengal I&CA copyright policy (free reuse with acknowledgement)';
export const ATTRIBUTION = 'Source: Information & Cultural Affairs Department, Government of West Bengal (https://icad.wb.gov.in)';

const MONTHS = [['জানুয়ারি', 'জানুয়ারী', 'january', 'jan'], ['ফেব্রুয়ারি', 'ফেব্রুয়ারী', 'february', 'feb'], ['মার্চ', 'march', 'mar'], ['এপ্রিল', 'april', 'apr'], ['মে', 'may'], ['জুন', 'june', 'jun'],
  ['জুলাই', 'july', 'jul'], ['আগস্ট', 'আগষ্ট', 'august', 'aug'], ['সেপ্টেম্বর', 'september', 'sept', 'sep'], ['অক্টোবর', 'october', 'oct'], ['নভেম্বর', 'november', 'nov'], ['ডিসেম্বর', 'december', 'dec']];
// The letter "য়" is written in two ways; the names above and the page are brought to one.
const plain = (s) => String(s).normalize('NFC').toLowerCase().replace(/[০-৯]/g, (d) => String(d.charCodeAt(0) - 0x9e6));
const MONTH_OF = new Map(MONTHS.flatMap((names, i) => names.map((n) => [plain(n), i + 1])));
const DAYS = new RegExp(`(\\d{1,2})(?:\\s*(?:-|–|ও|and|&)\\s*(\\d{1,2}))?\\s*(${[...MONTH_OF.keys()].sort((a, b) => b.length - a.length).join('|')})(?![\\p{L}\\p{M}])`, 'gu');
const clean = (h, max = 600) => cleanText(decodeEntities(String(h ?? '').replace(/<[^>]*>/g, ' ')), max).replace(/\s+/g, ' ').trim();
const pad = (n) => String(n).padStart(2, '0');

/** First and last day, "YYYY-MM-DD". Null unless the text gives day, month and year. */
export function daysIn(text) {
  const t = plain(text); const year = Number(t.match(/(?<!\d)20\d{2}(?!\d)/)?.[0]);
  const found = [...t.matchAll(DAYS)].flatMap(([, a, b, m]) => [a, b].filter(Boolean).map((d) => ({ d: Number(d), m: MONTH_OF.get(m) })));
  if (!year || !found.length) return null;
  const first = found[0]; const last = found.at(-1);
  const iso = ({ d, m }, y) => { const x = new Date(Date.UTC(y, m - 1, d)); return x.getUTCDate() === d && x.getUTCMonth() === m - 1 ? x.toISOString().slice(0, 10) : null; };
  const end = iso(last, year); const start = iso(first, first.m > last.m ? year - 1 : year); // 30 December - 2 January 2027
  return start && end && start <= end ? { start, end } : null;
}

/** "বিকেল ৫:৩০" or "11am" as HH:MM, or null: a bare number is not taken for a time. */
export function timeIn(text) {
  const t = plain(text);
  const bn = t.match(new RegExp(`(${['সকাল', 'দুপুর', 'বিকেল', 'বিকাল', 'সন্ধ্যে', 'সন্ধ্যা', 'সন্ধে'].map(plain).join('|')})\\s*(\\d{1,2})(?:[:.](\\d{2}))?`));
  const en = bn ? null : t.match(/(?<!\d)(\d{1,2})(?:[:.](\d{2}))?\s*([ap])\.?m\b/);
  if (!bn && !en) return null;
  let h = Number(bn ? bn[2] : en[1]); const min = Number((bn ? bn[3] : en[2]) ?? 0);
  if (h < 1 || h > 12 || min > 59) return null;
  const morning = bn ? bn[1] === plain('সকাল') || (bn[1] === plain('দুপুর') && h === 11) : en[3] === 'a';
  h = (h % 12) + (morning ? 0 : 12);
  return `${pad(h)}:${pad(min)}`;
}

export function parseCards(html) {
  return String(html).split('class="upcoming_event_blocks"').slice(1).map((c) => ({
    id: c.match(/href="https:\/\/icad\.wb\.gov\.in\/events\/upcoming-events\/(\d+)"/)?.[1],
    title: clean(c.match(/<h5>([\s\S]*?)<\/h5>/)?.[1], 200),
    when: clean(c.match(/class="date_div">([\s\S]*?)<\/div>/)?.[1], 200), where: clean(c.match(/class="venue_div">([\s\S]*?)<\/div>/)?.[1], 300),
  }));
}

/** Null for announcements without a full date and for programmes that are over. */
export function mapCard(c, now = Date.now()) {
  const days = c.id && c.title ? daysIn(c.when) : null;
  const end = days && istEndOfDay(days.end);
  if (!end || Date.parse(end) <= now) return null;
  const time = timeIn(c.when) ?? timeIn(c.where);
  const url = `https://icad.wb.gov.in/events/upcoming-events/${c.id}`;
  return {
    source: SOURCE, externalId: c.id, sourceUrl: url, expiresAt: end, attribution: ATTRIBUTION, license: LICENSE,
    permissionState: 'official_public', locationPrecision: 'none',
    normalized: {
      title: c.title, highlight: [c.title, c.when, c.where, ATTRIBUTION].filter(Boolean).join('\n'), tag: 'event', lat: null, lng: null,
      event_start: istToIso(days.start, time ?? '00:00'), event_end: end, product_link: url, state: 'West Bengal', country: 'India', hood_id: c.where || null, language: 'bn',
      needs_review: true, review_reason: time ? 'confirm_place' : 'confirm_time_and_place',
    },
  };
}

/** This server's TLS is too old for Node's defaults. */
async function getPage(url) {
  const res = await safeGet(url, { hosts: ['icad.wb.gov.in'], oldTls: true });
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  return res.body;
}

export async function read({ now = Date.now(), get = getPage } = {}) {
  const html = await get(PAGE);
  if (!/Upcoming Events<\/strong>/i.test(html)) throw new Error('not the events page (layout changed?)');
  const cards = parseCards(html);
  if (cards.length && !cards.some((c) => c.id && c.title)) throw new Error('no events parsed (page layout changed?)');
  return cards.map((c) => mapCard(c, now)).filter(Boolean); // an empty page is a normal answer
}

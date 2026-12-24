// Kerala I&PRD district notices: jobs, courses, benefit deadlines, fairs and road closures from the
// 14 district pages of https://pressrelease.kerala.gov.in. Same portal, robots.txt (nothing
// disallowed) and copyright policy (free reuse if accurate and acknowledged) as kerala-iprd.mjs.
// Text stays in Malayalam, word for word. Only notices with a readable future date are kept. Each applies to
// its whole district. One that names several dates, or a road closure or fair, needs a person to check it.
import { cleanText, safeHttpsUrl } from '../contract.mjs';
import { decodeEntities, getText, istEndOfDay } from './common.mjs';

export const SOURCE = 'kerala_districts';
export const ENV_FLAG = 'INGEST_KERALA_DISTRICTS_ENABLED';
export const HOME = 'https://pressrelease.kerala.gov.in/';
export const LICENSE = 'Kerala Govt copyright policy (free reuse with acknowledgement)';
export const ATTRIBUTION = 'Source: Information & Public Relations Department, Government of Kerala (https://pressrelease.kerala.gov.in)';
export const PERMISSION = 'official_public';

export const DISTRICTS = {
  'തിരുവനന്തപുരം': 'Thiruvananthapuram', 'കൊല്ലം': 'Kollam', 'പത്തനംതിട്ട': 'Pathanamthitta', 'ആലപ്പുഴ': 'Alappuzha', 'കോട്ടയം': 'Kottayam',
  'ഇടുക്കി': 'Idukki', 'എറണാകുളം': 'Ernakulam', 'തൃശ്ശൂർ': 'Thrissur', 'പാലക്കാട്': 'Palakkad', 'മലപ്പുറം': 'Malappuram',
  'കോഴിക്കോട്': 'Kozhikode', 'വയനാട്': 'Wayanad', 'കണ്ണൂർ': 'Kannur', 'കാസർഗോഡ്': 'Kasaragod',
};
const MONTHS = { 'ജനുവരി': 1, 'ഫെബ്രുവരി': 2, 'മാർച്ച്': 3, 'ഏപ്രിൽ': 4, 'മേയ്': 5, 'ജൂൺ': 6, 'ജൂലൈ': 7, 'ഓഗസ്റ്റ്': 8, 'സെപ്റ്റംബർ': 9, 'ഒക്ടോബർ': 10, 'നവംബർ': 11, 'ഡിസംബർ': 12 };
const NUMBER_WORDS = { 'ഒന്ന്': 1, 'രണ്ട്': 2, 'മൂന്ന്': 3, 'നാല്': 4, 'അഞ്ച്': 5, 'ആറ്': 6, 'ഏഴ്': 7, 'എട്ട്': 8, 'ഒമ്പത്': 9, 'പത്ത്': 10 };
const CHILLU = { 'ണ്': 'ൺ', 'ന്': 'ൻ', 'ര്': 'ർ', 'ല്': 'ൽ', 'ള്': 'ൾ' };

/** One spelling for old and new chillu letters, for matching only. */
const plain = (s) => s.replace(/([ണനരലള]്)\u200d/g, (_, c) => CHILLU[c]).replace(/[\u200b-\u200d]/g, '');
const clean = (h) => decodeEntities(String(h).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

export function districtLinks(html) {
  const out = [];
  for (const m of html.matchAll(/<a[^>]+href="(https:\/\/pressrelease\.kerala\.gov\.in\/district\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    const name = DISTRICTS[plain(clean(m[2]))];
    if (name && !out.some((d) => d.name === name)) out.push({ name, url: m[1] });
  }
  return out;
}

export function parseCards(html) {
  const out = [];
  for (const card of html.match(/<article class="card news-card-modern[\s\S]*?<\/article>/g) ?? []) {
    const id = card.match(/PRD-\d+--(\d+)/)?.[1];
    const date = Date.parse(`${card.match(/(\d{1,2} [A-Z][a-z]{2} \d{4})/)?.[1]} UTC`);
    const url = safeHttpsUrl(card.match(/href="(https:\/\/pressrelease\.kerala\.gov\.in\/readpradesika\/[^"]+)"/)?.[1] ?? null);
    const title = clean(card.match(/<h2[^>]*>([\s\S]*?)<\/h2>/)?.[1] ?? '').replace(/\*+/g, '').trim();
    const body = clean(card.match(/<p class="text-secondary[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? '').replace(/\*+/g, '');
    if (id && url && title && !Number.isNaN(date)) out.push({ id, url, title, body, date: new Date(date).toISOString().slice(0, 10) });
  }
  return out;
}

/** The different calendar dates named in the text, from publication to 120 days after it, in order. */
export function datesIn(text, published) {
  const t = plain(text);
  const from = Date.parse(published);
  const found = [];
  const add = (d, m, y) => {
    const years = y ? [y] : [new Date(from).getUTCFullYear(), new Date(from).getUTCFullYear() + 1];
    for (const year of years) {
      const ms = Date.UTC(year, m - 1, d);
      if (new Date(ms).getUTCDate() === d && ms >= from && ms <= from + 120 * 86400_000) { found.push(ms); return; }
    }
  };
  for (const m of t.matchAll(/(?<!\d)(\d{1,2})[./-](\d{1,2})[./-](20\d{2})(?!\d)/g)) add(+m[1], +m[2], +m[3]);
  const names = Object.keys(MONTHS).join('|');
  for (const m of t.matchAll(new RegExp(`(?:(20\\d{2})\\s*)?(${names})\\s*(\\d{1,2}(?!\\d)(?:\\s*,\\s*\\d{1,2}(?!\\d))*|${Object.keys(NUMBER_WORDS).map((w) => w.slice(0, -1)).join('|')})`, 'g'))) {
    const days = /\d/.test(m[3]) ? m[3].split(',').map(Number) : [Object.entries(NUMBER_WORDS).find(([w]) => w.startsWith(m[3]))?.[1]];
    for (const d of days) if (d) add(d, MONTHS[m[2]], m[1] ? +m[1] : null);
  }
  return [...new Set(found)].sort((a, b) => a - b).map((ms) => new Date(ms).toISOString().slice(0, 10));
}
export const lastDate = (text, published) => datesIn(text, published).at(-1) ?? null;

const has = (t, words) => words.some((w) => t.includes(w));
/** What a resident can act on; null for reports of past functions, tenders and official meetings. */
export function classify(title, body) {
  const t = plain(`${title} ${body}`);
  const head = plain(title);
  if (has(t, ['ടെൻഡർ', 'ടെണ്ടർ', 'ക്വട്ടേഷൻ', 'താത്പര്യപത്രം', 'താല്പര്യപത്രം', 'അവലോകന', 'ലേലം'])) return null;
  if (has(head, ['നിയമനം', 'ഒഴിവ്', 'അഭിമുഖം', 'തൊഴിൽമേള', 'ഇന്റർവ്യൂ'])) return 'job';
  if (has(t, ['ഗതാഗത നിയന്ത്രണ', 'ഗതാഗത നിരോധന', 'ഗതാഗതം പൂർണമായി', 'വൈദ്യുതി മുടങ്ങ', 'ജലവിതരണം'])) return 'alert';
  if (has(head, ['കോഴ്', 'പരിശീലന', 'അഡ്മിഷൻ', 'പ്രവേശന'])) return has(head, ['സംഘടിപ്പിച്ചു']) ? null : 'learn';
  if (has(head, ['മേള', 'പ്രദർശന', 'ഉത്സവ', 'ഫെസ്റ്റ', 'അരങ്ങേറ്റ'])) return 'around';
  if (has(t, ['അപേക്ഷ', 'സിറ്റിംഗ്', 'അദാലത്ത്', 'രജിസ്ട്രേഷൻ', 'ധനസഹായ', 'സ്കോളർഷിപ്പ്'])) return 'notice';
  return null;
}

/** The page cuts long notices mid-word; end at the last full sentence instead. */
const wholeSentences = (s) => (/[.!?]$/.test(s) ? s : s.slice(0, Math.max(s.lastIndexOf('. '), s.lastIndexOf('.')) + 1) || `${s}…`);

export function mapCard(c, district, now = new Date()) {
  const tag = classify(c.title, c.body);
  const dates = tag ? datesIn(`${c.title} ${c.body}`, c.date) : [];
  const last = dates.at(-1);
  const expiresAt = last && istEndOfDay(last);
  if (!expiresAt || Date.parse(expiresAt) <= now.getTime()) return null;
  const clear = dates.length === 1 && ['notice', 'job', 'learn'].includes(tag);
  return {
    source: SOURCE, externalId: c.id, sourceUrl: c.url, expiresAt, attribution: ATTRIBUTION, license: LICENSE,
    permissionState: PERMISSION, regionScope: 'district', locationPrecision: 'district', sourcePublishedAt: `${c.date}T00:00:00.000Z`,
    normalized: {
      title: cleanText(c.title, 200),
      highlight: [cleanText(wholeSentences(c.body), 1200), ATTRIBUTION].join('\n'),
      tag, lat: null, lng: null, product_link: c.url, state: 'Kerala', country: 'India',
      hood_id: `${district}, Kerala`, language: 'ml',
      ...(clear ? {} : { needs_review: true, review_reason: 'confirm_date_and_place' }),
    },
  };
}

export async function read({ now = new Date(), get = getText } = {}) {
  const districts = districtLinks(await get(HOME));
  if (!districts.length) throw new Error('no district links parsed (page layout changed?)');
  const out = [];
  const seen = new Set();
  let cards = 0;
  for (const d of districts) {
    for (const c of parseCards(await get(d.url))) {
      cards++;
      const item = mapCard(c, d.name, now);
      const key = plain(c.title);
      if (!item || seen.has(key)) continue; // the same notice often runs in several districts
      seen.add(key);
      out.push(item);
    }
  }
  if (!cards) throw new Error('no cards parsed (page layout changed?)');
  return out;
}

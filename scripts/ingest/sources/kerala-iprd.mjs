// Kerala I&PRD press releases (statewide) adapter. Verified 2026-12-22: the PIB RSS feed
// returns an empty channel, so Kerala's own portal is the free official source. Listing
// https://pressrelease.kerala.gov.in/statewide is public HTML (20 cards: date, category badge,
// title, summary, detail link). Copyright page: free reproduction in any format if accurate,
// not misleading, source acknowledged; third-party material excluded.
// Releases are Malayalam; text is copied verbatim (no translation). Category comes from deterministic
// keyword rules (classify); anything unmatched or emergency-like stays 'notice'. Emergency and civic
// releases, and those naming more than one coming date, are flagged needs_review and never publish by
// themselves (uncertain -> manual review). The rest are dated statewide news, word for word.
import crypto from 'node:crypto';
import { cleanText, safeHttpsUrl } from '../contract.mjs';
import { decodeEntities, getText, istEndOfDay } from './common.mjs';
import { classify as actionable, datesIn } from './kerala-districts.mjs';

export const SOURCE = 'kerala_iprd';
export const ENV_FLAG = 'INGEST_KERALA_IPRD_ENABLED';
export const LIST_URL = 'https://pressrelease.kerala.gov.in/statewide';
export const LICENSE = 'Kerala Govt copyright policy (free reuse with acknowledgement)';
export const ATTRIBUTION = 'Source: Information & Public Relations Department, Government of Kerala (https://pressrelease.kerala.gov.in)';
export const PERMISSION = 'official_public';
export const TTL_DAYS = 3; // owner decision: local announcements stay 72 hours

const MONTHS = { 'ജനുവരി': 1, 'ഫെബ്രുവരി': 2, 'മാർച്ച്': 3, 'ഏപ്രിൽ': 4, 'മേയ്': 5, 'ജൂൺ': 6, 'ജൂലൈ': 7, 'ഓഗസ്റ്റ്': 8, 'സെപ്റ്റംബർ': 9, 'ഒക്ടോബർ': 10, 'നവംബർ': 11, 'ഡിസംബർ': 12 };
const text = (h) => decodeEntities(h.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

export function parseCards(html) {
  const out = [];
  for (const card of html.match(/<article class="card news-card-modern[\s\S]*?<\/article>/g) ?? []) {
    const nums = [...card.matchAll(/<span class="d-block h5[^>]*>([\s\S]*?)<\/span>/g)].map((m) => text(m[1]));
    const smalls = [...card.matchAll(/<small class="d-block[^>]*>([\s\S]*?)<\/small>/g)].map((m) => text(m[1]));
    const day = Number(nums[0]); const month = MONTHS[smalls[0]]; const year = Number(smalls[1]);
    const title = text(card.match(/<h2[^>]*>([\s\S]*?)<\/h2>/)?.[1] ?? '');
    const body = text(card.match(/<p class="text-secondary[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? '');
    const href = card.match(/href="(https:\/\/pressrelease\.kerala\.gov\.in\/samsthnathalalist\/[^"]+)"/)?.[1];
    if (!day || !month || !year || !title || !href) continue; // unknown month spelling => skip, never guess
    out.push({ date: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`, title, body, href });
  }
  return out;
}

const strip = (s) => s.replace(/[‌‍]/g, '').toLowerCase();
// Emergency / high-consequence wording wins over everything: never routed as routine civic.
const EMERGENCY = ['മുന്നറിയിപ്പ്', 'ജാഗ്രത', 'ചുഴലിക്കാറ്റ്', 'ദുരന്ത', 'അതിതീവ്ര', 'ഓറഞ്ച് അലർട്ട്', 'റെഡ് അലർട്ട്', 'ഒഴിപ്പിക്ക', 'warning', 'alert', 'cyclone', 'evacuat'];
const BENEFIT = ['പദ്ധതി', 'ധനസഹായം', 'സ്കോളർഷിപ്പ്', 'പെൻഷൻ', 'ആനുകൂല്യ', 'സബ്സിഡി', 'വായ്പ', 'scheme', 'scholarship', 'pension', 'subsidy', 'financial assistance'];
const CIVIC = ['വൈദ്യുതി തടസ', 'വൈദ്യുതി മുടങ്ങ', 'കുടിവെള്ള', 'ജലവിതരണം', 'ഗതാഗത നിയന്ത്രണ', 'ഗതാഗതം നിയന്ത്രിച്ച', 'റോഡ് അടച്ച', 'power cut', 'water supply', 'traffic'];

/** Deterministic routing: returns { category: 'emergency'|'benefit'|'civic'|'other', tag }. */
export function classify(title, body) {
  const t = strip(`${title} ${body}`);
  const hit = (list) => list.some((k) => t.includes(strip(k)));
  if (hit(EMERGENCY)) return { category: 'emergency', tag: 'notice' };
  if (hit(CIVIC)) return { category: 'civic', tag: 'alert' };
  if (hit(BENEFIT)) return { category: 'benefit', tag: 'notice' };
  return { category: 'other', tag: 'notice' };
}

export function mapCard(c) {
  const url = safeHttpsUrl(c.href);
  if (!url) return null;
  const published = new Date(`${c.date}T00:00:00+05:30`);
  // A closing date named in the text beats the default lifetime.
  const dates = datesIn(`${c.title} ${c.body}`, c.date);
  const last = dates.at(-1);
  const expiresAt = (last && last > c.date && istEndOfDay(last)) || new Date(published.getTime() + (TTL_DAYS + 1) * 86400_000).toISOString();
  const title = cleanText(c.title, 200);
  const cls = classify(c.title, c.body);
  const clear = ['benefit', 'other'].includes(cls.category) && dates.filter((d) => d > c.date).length <= 1;
  const highlight = [title, cleanText(c.body, 600), `Published ${c.date}`, ATTRIBUTION].filter(Boolean).join('\n');
  return {
    source: SOURCE,
    // Detail URL tokens are encrypted/unstable, so identity = date + title + summary.
    externalId: crypto.createHash('sha256').update(`${c.date}|${c.title}|${c.body.slice(0, 200)}`).digest('hex').slice(0, 32),
    sourceUrl: url,
    expiresAt,
    attribution: ATTRIBUTION,
    license: LICENSE,
    permissionState: PERMISSION,
    areaKey: null,
    regionScope: 'state',
    locationPrecision: 'state',
    sourcePublishedAt: published.toISOString(),
    normalized: {
      title, highlight, tag: cls.tag, category: cls.category, lat: null, lng: null, product_link: url, state: 'Kerala', country: 'India',
      hood_id: 'Kerala (statewide)', language: 'ml',
      ...(clear ? {} : { needs_review: true, review_reason: cls.category === 'emergency' ? 'emergency_or_high_consequence' : 'eligibility_deadline_area_unverified' }),
    },
  };
}

export async function read() {
  const cards = parseCards(await getText(LIST_URL));
  if (!cards.length) throw new Error('no cards parsed (page layout changed?)');
  // Tenders and reports of official meetings give a reader nothing to do.
  return cards.filter((c) => actionable(c.title, c.body)).map(mapCard).filter(Boolean);
}

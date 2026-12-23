// ASAP Kerala (state skills agency) course list. Checked 2026-12-23: https://asapkerala.gov.in/courses/
// is public HTML, robots.txt allows it; 50 courses marked "Applications Open" with a closing date.
// Many share one round closing date (e.g. 1 January), so review should check the course page.
import { cleanText, safeHttpsUrl } from '../contract.mjs';
import { decodeEntities, getText, istEndOfDay } from './common.mjs';

export const SOURCE = 'asap_kerala';
export const ENV_FLAG = 'INGEST_ASAP_KERALA_ENABLED';
export const LIST_URL = 'https://asapkerala.gov.in/courses/';
export const LICENSE = 'Fact summary; link to source';
export const ATTRIBUTION = 'ASAP Kerala, Government of Kerala (https://asapkerala.gov.in/courses/)';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const text = (h) => cleanText(decodeEntities(String(h ?? '')), 200).replace(/\s+/g, ' ');

/** "1 Jan, 2027" -> "2027-01-01"; anything else is null, never guessed. */
export function parseDate(s) {
  const m = String(s ?? '').match(/^(\d{1,2}) ([A-Za-z]{3})[a-z]*,? (\d{4})$/);
  const month = m ? MONTHS.indexOf(m[2].toLowerCase()) + 1 : 0;
  return month ? `${m[3]}-${String(month).padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
}

export function parseCourses(html) {
  return html.split(/<li\s+class="course-item/).slice(1).map((part) => {
    const li = part.split('</li>')[0];
    return {
      open: li.includes('Applications Open'),
      url: safeHttpsUrl(li.match(/href="?(https:\/\/asapkerala\.gov\.in\/course\/[^\s>"]+)/)?.[1] ?? null),
      title: text(li.match(/class="title[^"]*"[^>]*>([\s\S]*?)<\/a>/)?.[1]).split(' | ')[0],
      closes: parseDate(li.match(/Application Closes:<\/label>\s*([^<]+?)\s*</)?.[1]),
      duration: text(li.match(/Duration: <\/label>\s*([^<]*)/)?.[1]),
      mode: text(li.match(/icon-simple-line-target"?><\/i>\s*([^<]+)</)?.[1]),
    };
  });
}

export function mapCourse(c) {
  const expiresAt = istEndOfDay(c.closes);
  if (!c.open || !c.url || !c.title || !expiresAt) return null;
  const last = new Date(expiresAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' });
  const facts = [c.mode && `${c.mode} course`, /\d/.test(c.duration) && c.duration].filter(Boolean).join(', ');
  return {
    source: SOURCE, externalId: new URL(c.url).pathname, sourceUrl: c.url, expiresAt, attribution: ATTRIBUTION, license: LICENSE,
    permissionState: undefined, regionScope: 'state', locationPrecision: 'state',
    normalized: {
      title: c.title,
      highlight: `Applications are open for ${c.title}, run by ASAP Kerala, the state government's skills agency.${facts ? ` ${facts}.` : ''} Apply by ${last}. Fees, eligibility and centre are on the course page.`,
      tag: 'learn', lat: null, lng: null, product_link: c.url, state: 'Kerala', country: 'India',
      hood_id: 'ASAP Kerala, Thiruvananthapuram, Kerala', needs_review: true, review_reason: 'confirm_centre_and_fee',
    },
  };
}

export async function read({ get = getText } = {}) {
  const courses = parseCourses(await get(LIST_URL));
  if (!courses.length) throw new Error('no courses parsed (page layout changed?)');
  return courses.map(mapCourse).filter(Boolean);
}

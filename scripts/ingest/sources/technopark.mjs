// Technopark (Thiruvananthapuram) job listing. Checked 2026-12-23: the public job page reads
// https://technopark.in/api/paginated-jobs?page=N (no key, robots.txt allows it): 331 open posts,
// each with a posted date and a closing date. Facts and a link only; no company text or logos.
import { cleanText } from '../contract.mjs';
import { calmCase, getText, istEndOfDay } from './common.mjs';

export const SOURCE = 'technopark';
export const ENV_FLAG = 'INGEST_TECHNOPARK_ENABLED';
export const API = 'https://technopark.in/api/paginated-jobs';
export const LICENSE = 'Fact summary; link to source';
export const ATTRIBUTION = 'Technopark, Thiruvananthapuram (https://technopark.in/job-search)';
const PER_COMPANY = 3; // one employer must not fill the feed

export function mapJob(j) {
  const expiresAt = istEndOfDay(j?.closing_date);
  const title = calmCase(cleanText(j?.job_title, 140).replace(/\s*[-–]\s*$/, ''));
  const company = calmCase(cleanText(j?.company?.company, 100).replace(/\s*\(P\)\s*Ltd\.?$/i, ' Pvt Ltd')).replace(/\s+/g, ' ');
  if (!j?.id || !expiresAt || !title || !company) return null;
  const last = new Date(expiresAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' });
  const url = `https://technopark.in/job-details/${Number(j.id)}`;
  return {
    source: SOURCE, externalId: String(j.id), sourceUrl: url, expiresAt, attribution: ATTRIBUTION, license: LICENSE,
    areaKey: 'trivandrum', regionScope: 'city', locationPrecision: 'venue', sourcePublishedAt: istEndOfDay(j.posted_date),
    normalized: {
      title: `${title} at ${company}`,
      highlight: `${company}, a company at Technopark, is hiring: ${title}. ${j.is_walk_in ? 'Walk-in drive. ' : ''}Apply by ${last}. Check duties, experience and how to apply on the Technopark page.`,
      tag: 'job', lat: null, lng: null, product_link: url,
      state: 'Kerala', country: 'India', hood_id: 'Technopark, Kazhakkoottam, Thiruvananthapuram, Kerala', employer: company,
    },
  };
}

/** Newest posts that stay open for at least `minDays`, at most three per employer. */
export async function read({ pages = 4, limit = 40, minDays = 3, now = new Date(), get = getText } = {}) {
  const out = [];
  const perCompany = new Map();
  for (let page = 1; page <= pages && out.length < limit; page++) {
    const body = JSON.parse(await get(`${API}?page=${page}`));
    if (!Array.isArray(body?.data)) throw new Error('malformed response: no data[]');
    for (const j of body.data) {
      const item = mapJob(j);
      if (!item || Date.parse(item.expiresAt) - now.getTime() < minDays * 86400_000) continue;
      const n = perCompany.get(item.normalized.employer) ?? 0;
      if (n >= PER_COMPANY || out.length >= limit) continue;
      perCompany.set(item.normalized.employer, n + 1);
      out.push(item);
    }
    if (page >= (body.last_page ?? pages)) break;
  }
  return out;
}

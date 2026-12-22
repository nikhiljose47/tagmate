// Cuelinks affiliate offers adapter (DISABLED until publisher access exists).
// Verified 2026-12-22: GET https://developers.cuelinks.com/pub_api/v3/offers answers
// 401 {"error":"API key required. Pass Authorization: Token <key>"}. Response schema is from the
// official reference (data[].id,title,description,terms,coupon_code,offer_type,campaign_id,
// campaign_name,tracking_url,status,start_date,end_date; pagination.next_page/total_pages).
// NOT yet verified against a real authorized response. Fails closed without CUELINKS_API_KEY.
import { cleanText, safeHttpsUrl } from '../contract.mjs';
import { fetchWithRetry } from '../contract.mjs';
import { istEndOfDay, UA } from './common.mjs';

export const SOURCE = 'cuelinks';
export const ENV_FLAG = 'INGEST_CUELINKS_ENABLED';
export const API = 'https://developers.cuelinks.com/pub_api/v3/offers';
export const LICENSE = 'Cuelinks publisher terms (affiliate)';
export const ATTRIBUTION = 'Affiliate offer via Cuelinks - Todbook may earn a commission';
export const PERMISSION = 'source_licence';

export function mapOffer(o, now = new Date()) {
  const link = safeHttpsUrl(o?.tracking_url);
  const expiresAt = typeof o?.end_date === 'string' ? istEndOfDay(o.end_date.slice(0, 10)) : null;
  if (!o?.id || !link || !expiresAt || !o.title) return null; // validity must be known
  if (/^(inactive|expired|paused|rejected)$/i.test(String(o.status ?? ''))) return null;
  const title = cleanText(`${o.campaign_name ? o.campaign_name + ': ' : ''}${o.title}`, 200);
  const highlight = [
    title,
    o.coupon_code && `Code: ${cleanText(String(o.coupon_code), 40)}`,
    cleanText(o.terms, 300) && `Terms: ${cleanText(o.terms, 300)}`,
    `Valid till ${o.end_date.slice(0, 10)} · Online offer`,
    ATTRIBUTION,
  ].filter(Boolean).join('\n');
  return {
    source: SOURCE,
    externalId: String(o.id),
    sourceUrl: link,
    expiresAt,
    attribution: ATTRIBUTION,
    license: LICENSE,
    permissionState: PERMISSION,
    areaKey: null,
    regionScope: 'national',
    locationPrecision: 'none',
    sourcePublishedAt: o.created_at ?? null,
    sourceUpdatedAt: o.updated_at ?? null,
    normalized: { title, highlight, tag: 'shop', lat: null, lng: null, product_link: link, country: 'India', online_only: true, affiliate: true },
  };
}

export async function read({ env, pages = 3, perPage = 100 } = {}) {
  if (!env?.CUELINKS_API_KEY) throw new Error('CUELINKS_API_KEY not set (source stays disabled)');
  const out = [];
  for (let page = 1; page <= pages; page++) {
    const res = await fetchWithRetry(`${API}?page=${page}&per_page=${perPage}`, {
      headers: { Authorization: `Token ${env.CUELINKS_API_KEY}`, 'User-Agent': UA, Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`Cuelinks HTTP ${res.status}`); // never echo URL/headers
    const body = await res.json();
    if (!Array.isArray(body?.data)) throw new Error('malformed response: no data[]');
    for (const o of body.data) { const it = mapOffer(o); if (it) out.push(it); }
    if (!(body.pagination?.next_page ?? body.next_page)) break;
  }
  return out;
}

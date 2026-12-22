// Kerala PSC notifications adapter. Verified 2026-12-22: https://www.keralapsc.gov.in/notifications
// is a public Drupal table (title, category numbers, last date) with a ?page=N pager.
// Copyright page: material may be reproduced free of charge without permission if accurate,
// not misleading and the source is acknowledged; third-party material excluded.
// Only the notification facts + a link to the official page are stored (no documents copied).
import { cleanText, safeHttpsUrl } from '../contract.mjs';
import { decodeEntities, getText, istEndOfDay } from './common.mjs';

export const SOURCE = 'kerala_psc';
export const ENV_FLAG = 'INGEST_KERALA_PSC_ENABLED';
export const BASE = 'https://www.keralapsc.gov.in';
export const LIST_URL = `${BASE}/notifications`;
export const LICENSE = 'Kerala PSC copyright policy (free reuse with acknowledgement)';
export const ATTRIBUTION = 'Source: Kerala Public Service Commission (https://www.keralapsc.gov.in/notifications)';
export const PERMISSION = 'official_public';

export function parseRows(html) {
  const rows = [];
  for (const tr of html.match(/<tr>[\s\S]*?<\/tr>/g) ?? []) {
    const a = tr.match(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/);
    const cat = [...tr.matchAll(/<a href="[^"]+"[^>]*>([^<]+)<\/a>/g)][1]?.[1];
    const last = tr.match(/<time datetime="[^"]*">(\d{2})-(\d{2})-(\d{4})<\/time>/);
    if (!a || !last) continue;
    rows.push({
      href: a[1],
      title: decodeEntities(a[2]).trim(),
      cat: cat ? decodeEntities(cat).trim() : null,
      lastDate: `${last[3]}-${last[2]}-${last[1]}`,
    });
  }
  return rows;
}

export function mapRow(r) {
  const url = safeHttpsUrl(new URL(r.href, BASE).toString());
  const expiresAt = istEndOfDay(r.lastDate);
  if (!url || !expiresAt) return null;
  const title = cleanText(`Kerala PSC: ${r.title}`, 200);
  const lastLabel = new Date(Date.parse(expiresAt)).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' });
  const highlight = [
    title,
    r.cat && `Category no.: ${cleanText(r.cat, 120)}`,
    `Last date to apply: ${lastLabel}`,
    'Apply only via the official Kerala PSC portal (One Time Registration). Statewide recruitment.',
    ATTRIBUTION,
  ].filter(Boolean).join('\n');
  return {
    source: SOURCE,
    externalId: new URL(url).pathname,
    sourceUrl: url,
    expiresAt,
    attribution: ATTRIBUTION,
    license: LICENSE,
    permissionState: PERMISSION,
    areaKey: null,
    regionScope: 'state',
    locationPrecision: 'state',
    normalized: {
      title, highlight, tag: 'job', lat: null, lng: null,
      product_link: url, state: 'Kerala', country: 'India', hood_id: 'Kerala (statewide)',
      employer: 'Kerala Public Service Commission', last_date: r.lastDate,
    },
  };
}

export async function read({ pages = 2 } = {}) {
  const out = [];
  for (let p = 0; p < pages; p++) {
    const rows = parseRows(await getText(`${LIST_URL}?tid=All&page=${p}`));
    if (!rows.length) { if (p === 0) throw new Error('no rows parsed (page layout changed?)'); break; }
    for (const r of rows) { const it = mapRow(r); if (it) out.push(it); }
  }
  return out;
}

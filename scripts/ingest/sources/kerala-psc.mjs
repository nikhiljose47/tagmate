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

/** Department notes that are not part of the job title: quota rounds and recruitment parts. */
const stripNotes = (s) => s
  .replace(/\([^()]*\bNCA\b[^()]*\)/gi, ' ')
  .replace(/\(?\s*\bPart\s*-?\s*I+\b\s*(?:\(\s*(?:Grl\.?|General|Society)\s*\.?\s*Category\s*\))?\s*\)?/gi, ' ')
  .replace(/\s+/g, ' ').trim();

const COMMUNITY = { SC: 'Scheduled Castes', ST: 'Scheduled Tribes', SCCC: 'Scheduled Caste converts to Christianity', 'LC/AI': 'Latin Catholics/Anglo-Indians',
  E: 'Ezhava', T: 'Thiyya', B: 'Billava', M: 'Muslim', V: 'Viswakarma', D: 'Dheevara', HN: 'Hindu Nadar', OBC: 'Other Backward Classes' };
/** "I NCA-SC&LC/AI" → "Scheduled Castes, Latin Catholics/Anglo-Indians (PSC code: SC&LC/AI)". Unknown codes stay as printed. */
export function reservedFor(label) {
  const code = label.match(/\bNCA\s*-\s*([^()]+?)\s*\)/i)?.[1];
  if (!code) return null;
  const names = code.replace(/LC\/AI/g, 'LC|AI').split(/[/&,]/).map((c) => c.trim().replace('|', '/')).filter(Boolean).map((c) => COMMUNITY[c] ?? c);
  return cleanText(`${names.join(', ')} (PSC code: ${code})`, 300);
}

/** The individual vacancy notices on one gazette page: [{ url, post, dept, cat, reserved, reservedFor }]. */
export function parsePosts(html) {
  return [...html.matchAll(/<a[^>]+href="([^"]+\.pdf)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => {
    const label = decodeEntities(m[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    const cat = label.match(/\(\s*Cat\.?\s*No\.?\s*([^)]+)\)\s*$/i);
    if (!cat) return null;
    // "Post - Department": the dash has a space after it, unlike the one in "Co-operative".
    const [post, ...rest] = stripNotes(label.slice(0, cat.index)).split(/\s*[-–]\s+/).filter(Boolean);
    const url = safeHttpsUrl(new URL(m[1], BASE).toString().replace(/^http:/, 'https:'));
    if (!url || !rest.length) return null;
    return { url, post: post.replace(/[\s(-]+$/, ''), dept: rest.join(' - ').replace(/\.$/, '').trim(), cat: cat[1].trim(), reserved: /\bNCA\b/i.test(label), reservedFor: reservedFor(label) };
  }).filter(Boolean);
}

/** One vacancy. NCA notices are reserved for named communities, so that is said up front. */
export function mapPost(p, row) {
  const expiresAt = istEndOfDay(row.lastDate);
  if (!expiresAt) return null;
  const post = cleanText(p.post, 120);
  const last = new Date(Date.parse(expiresAt)).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' });
  return {
    source: SOURCE, externalId: `cat-${p.cat.replace(/\s+/g, '')}`, sourceUrl: p.url, expiresAt, attribution: ATTRIBUTION, license: LICENSE,
    permissionState: PERMISSION, areaKey: null, regionScope: 'state', locationPrecision: 'state',
    normalized: {
      title: `Kerala PSC: ${post}, ${cleanText(p.dept, 80)}${p.reserved ? ` (reserved vacancy, ${p.cat})` : ''}`,
      highlight: [
        `Kerala PSC invites applications for ${post} in ${cleanText(p.dept, 100)} (category no. ${p.cat}).`,
        p.reserved && (p.reservedFor ? `Reserved: only candidates from ${p.reservedFor} can apply.` : 'This notice is only for candidates of the communities named in it.'),
        'Check the age limit and qualifications in the official notice before you apply.',
        `Last date to apply: ${last}. Apply through the official Kerala PSC One Time Registration portal.`,
        ATTRIBUTION,
      ].filter(Boolean).join('\n'),
      tag: 'job', lat: null, lng: null, product_link: p.url, state: 'Kerala', country: 'India',
      hood_id: 'Kerala Public Service Commission, Pattom, Thiruvananthapuram, Kerala',
      employer: 'Kerala Public Service Commission', last_date: row.lastDate, reserved: p.reserved, ...(p.reservedFor ? { reserved_for: p.reservedFor } : {}),
    },
  };
}

/** A whole gazette batch: used only when its page lists no separate notices. */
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

export async function read({ pages = 2, now = new Date(), get = getText } = {}) {
  const out = [];
  for (let p = 0; p < pages; p++) {
    const rows = parseRows(await get(`${LIST_URL}?tid=All&page=${p}`));
    if (!rows.length) { if (p === 0) throw new Error('no rows parsed (page layout changed?)'); break; }
    for (const r of rows) {
      const batch = mapRow(r);
      if (!batch || Date.parse(batch.expiresAt) <= now.getTime()) continue; // closed: do not fetch its page
      const posts = parsePosts(await get(batch.sourceUrl)).map((x) => mapPost(x, r)).filter(Boolean);
      out.push(...(posts.length ? posts : [batch]));
    }
  }
  return out;
}

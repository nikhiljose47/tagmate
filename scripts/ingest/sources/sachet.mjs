// NDMA SACHET public warnings, one state feed per source row (rss/rss_<state>.xml on the official feed page).
// The "RSS" is an HTML list of links to CAP 1.2 files; the facts are read from the CAP file only.
// The warning is copied word for word. Every item waits for a person: this is not an emergency service.
// adapter_config.districts = LGD district codes to keep (empty = the whole state).
// NDMA requires If-None-Match on repeat reads, so the row's etag column holds "<id>=<etag>;..." of the newest files.
import { cleanText } from '../contract.mjs';
import { decodeEntities } from './common.mjs';
import { safeGet } from './generic-feed.mjs';

const FILE = 'https://sachet.ndma.gov.in/cap_public_website/FetchXMLFile?identifier=';
const MAX_AGE = 3 * 86400_000;
const CACHED = 7; // the column holds 500 characters
const clean = (s, max) => cleanText(decodeEntities(String(s ?? '')), max).replace(/\s+/g, ' ');

/** Links and times of the state page, newest first. */
export function parseList(html) {
  if (!/CAP Disaster Alert Feeds/i.test(html)) throw new Error('not a SACHET state feed (page layout changed?)');
  return [...html.matchAll(/FetchXMLFile\?identifier=(\d{6,30})"[\s\S]*?<span class="comments">([^<]+)<\/span>/g)]
    .map((m) => ({ id: m[1], at: Date.parse(m[2]) }))
    .filter((e) => !Number.isNaN(e.at)).sort((a, b) => b.at - a.at);
}

const get = (xml, name) => clean(xml.match(new RegExp(`<cap:${name}>([\\s\\S]*?)</cap:${name}>`))?.[1], 2000);

export function parseCap(xml) {
  if (!/<cap:alert[\s>]/.test(xml)) throw new Error('not a CAP alert');
  const infos = [...xml.matchAll(/<cap:info>([\s\S]*?)<\/cap:info>/g)].map(([, x]) => ({
    language: get(x, 'language').toLowerCase(), event: get(x, 'event'), headline: get(x, 'headline'), description: get(x, 'description'),
    instruction: get(x, 'instruction'), effective: get(x, 'effective'), expires: get(x, 'expires'), area: get(x, 'areaDesc'),
    districts: [...x.matchAll(/<cap:valueName>LGD District Code<\/cap:valueName>\s*<cap:value>(\d+)<\/cap:value>/g)].map((m) => m[1]),
  }));
  return { sender: get(xml, 'sender'), sent: get(xml, 'sent'), status: get(xml, 'status'), type: get(xml, 'msgType'), scope: get(xml, 'scope'), references: get(xml, 'references'), infos };
}

const ist = (iso) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** Null for tests, private, expired or undated warnings, and for other districts. */
export function mapAlert(id, cap, row, now = Date.now()) {
  if (cap.status !== 'Actual' || cap.scope !== 'Public' || !['Alert', 'Update'].includes(cap.type)) return null;
  const main = cap.infos.find((i) => i.language.startsWith('en')) ?? cap.infos[0];
  const expires = Date.parse(main?.expires); const sent = Date.parse(cap.sent);
  if (!main?.headline || !(expires > now) || Number.isNaN(sent)) return null;
  const want = (row.adapter_config?.districts ?? []).map(String);
  if (want.length && !cap.infos.some((i) => i.districts.some((d) => want.includes(d)))) return null;
  const from = Date.parse(main.effective);
  const other = cap.infos.find((i) => i !== main && i.headline && i.headline !== main.headline);
  const area = row.district || row.state;
  return {
    source: row.key, externalId: id, sourceUrl: FILE + id, expiresAt: new Date(expires).toISOString(),
    attribution: row.attribution_text ?? `Source: ${row.name}`, license: row.license, permissionState: 'official_public',
    regionScope: row.district ? 'district' : 'state', locationPrecision: row.district ? 'district' : 'state', sourcePublishedAt: new Date(sent).toISOString(),
    normalized: {
      // The end time also keeps tomorrow's fog from looking like a copy of today's.
      title: clean(`${main.event || 'Warning'}: ${area}, until ${ist(expires)}`, 200),
      highlight: [main.headline, main.description, other?.headline, main.instruction, `${from > now ? `Valid from ${ist(from)} to` : 'Valid until'} ${ist(expires)} (India time). Issued by ${cap.sender}.`].filter(Boolean).join('\n').slice(0, 2000),
      tag: 'alert', lat: null, lng: null, state: row.state, country: 'India', hood_id: row.district ? `${row.district}, ${row.state}` : row.state,
      needs_review: true, review_reason: 'official_warning',
    },
  };
}

export async function read(row, { now = Date.now(), fetchPage = safeGet } = {}) {
  const hosts = row.allowed_hosts;
  const list = await fetchPage(row.feed_url, { hosts });
  if (list.status !== 200) throw new Error(`HTTP ${list.status}`);
  const known = new Map((row.etag ?? '').split(';').map((p) => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)]).filter(([k]) => k));
  const seen = []; const items = []; const cancelled = new Set();
  for (const { id } of parseList(list.body).filter((e) => now - e.at < MAX_AGE)) {
    const etag = known.get(id);
    const res = await fetchPage(FILE + id, { hosts, headers: etag ? { 'If-None-Match': `"${etag}"` } : {} });
    if (res.status === 304) { seen.push(`${id}=${etag}`); continue; } // stored by the last successful run
    if (res.status !== 200) throw new Error(`warning ${id}: HTTP ${res.status}`);
    const fresh = res.headers.etag?.match(/^(?:W\/)?"([^";]{1,60})"$/)?.[1];
    if (fresh) seen.push(`${id}=${fresh}`);
    const cap = parseCap(res.body);
    if (cap.type === 'Cancel') for (const c of [id, ...[...cap.references.matchAll(/IN-(\d+)/g)].map((m) => m[1])]) cancelled.add(c);
    else { const item = mapAlert(id, cap, row, now); if (item) items.push(item); }
  }
  const kept = items.filter((i) => !cancelled.has(i.externalId));
  return Object.assign(kept, { withdrawnIds: [...cancelled], cache: { etag: seen.slice(0, CACHED).join(';') || undefined } });
}

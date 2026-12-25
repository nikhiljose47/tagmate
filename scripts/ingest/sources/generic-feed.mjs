// RSS/Atom, JSON, partner sheet and calendar feeds described by a row in public.ingest_sources, so a new permitted feed
// needs no code. The address comes from an admin form, so every connection is checked: https on
// port 443, a host the source lists, a public IP address (checked on the address really used),
// few redirects, and limits on size and time. Content is data only: nothing in it is run.
import { constants } from 'node:crypto';
import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';
import { cleanText, countRequest, isoOrNull, safeHttpsUrl } from '../contract.mjs';
import { assertRobotsAllowed } from '../robots.mjs';
import { UA, decodeEntities, istEndOfDay } from './common.mjs';
import { parseIcs, parseSheet, sheetCsvUrl, tagOf } from './structured.mjs';

const MAX_BYTES = 5_000_000;
const MAX_REDIRECTS = 3;
const HTML = /^text\/html\b/i;
const TYPES = /^(application|text)\/([a-z0-9.+-]+\+)?(json|xml|rss|atom|plain|csv|calendar)\b/i;

const privateRanges = new net.BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]]) privateRanges.addSubnet(ip, bits, 'ipv4');
const publicV6 = new net.BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
const oddV6 = new net.BlockList(); // documentation, 6to4 and Teredo can point at private addresses
for (const [ip, bits] of [['2001:db8::', 32], ['2002::', 16], ['2001::', 32]]) oddV6.addSubnet(ip, bits, 'ipv6');

export function isPublicIp(address) {
  if (net.isIPv4(address)) return !privateRanges.check(address, 'ipv4');
  return net.isIPv6(address) && publicV6.check(address, 'ipv6') && !oddV6.check(address, 'ipv6');
}

// Used by the socket itself, so the address that was checked is the address that is connected to.
function safeLookup(host, options, done) {
  dns.lookup(host, { ...options, all: true }, (err, all) => {
    if (err) return done(err);
    const list = all.filter((a) => isPublicIp(a.address));
    if (!list.length) return done(new Error('host does not resolve to a public address'));
    return options.all ? done(null, list) : done(null, list[0].address, list[0].family);
  });
}

function checkUrl(url, hosts) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.port || u.username || u.password || net.isIP(u.hostname.replace(/^\[|\]$/g, ''))) throw new Error('feed address must be plain https on a named host');
  if (!hosts.includes(u.hostname.toLowerCase())) throw new Error(`host not allowed for this source: ${u.hostname}`);
  return u;
}

function request(u, headers, timeoutMs, oldTls, maxBytes, binary) {
  countRequest();
  return new Promise((resolve, reject) => {
    const req = https.get(u, { ...(oldTls ? { secureOptions: constants.SSL_OP_LEGACY_SERVER_CONNECT } : {}), lookup: safeLookup, signal: AbortSignal.timeout(timeoutMs), headers: { 'User-Agent': UA, 'Accept-Encoding': 'identity', ...headers } }, (res) => {
      const chunks = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (size > maxBytes) req.destroy(new Error('response too large')); else chunks.push(c); });
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: binary ? Buffer.concat(chunks) : Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
  });
}

/**
 * Guarded GET. Returns { status, headers, body }. Redirects must stay on allowed hosts. binary: body is a Buffer.
 * oldTls: for a public page on a server without secure renegotiation (RFC 5746). The certificate is still checked. Never send a key with it.
 */
export async function safeGet(url, { hosts, headers = {}, timeoutMs = 20000, robots = true, oldTls = false, maxBytes = MAX_BYTES, binary = false }) {
  for (let hop = 0, next = url; hop <= MAX_REDIRECTS; hop++) {
    const u = checkUrl(next, hosts);
    if (robots) {
      await assertRobotsAllowed(u.href, { fetchImpl: async (r) => {
        const res = await safeGet(r, { hosts, robots: false, timeoutMs, oldTls });
        if (res.status >= 500) throw new Error(`robots.txt HTTP ${res.status}`);
        return { ok: res.status === 200, text: async () => res.body };
      } });
    }
    const res = await request(u, headers, timeoutMs, oldTls, maxBytes, binary);
    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location) { next = new URL(res.headers.location, u).href; continue; }
    return res;
  }
  throw new Error('too many redirects');
}

const clean = (v, max) => cleanText(decodeEntities(String(v ?? '')), max).replace(/\s+/g, ' ');

/** A date without a zone is Indian time. Null when it cannot be read. */
export function feedDate(v) {
  if (typeof v === 'number') return isoOrNull(new Date(v < 1e11 ? v * 1000 : v).toISOString());
  const s = String(v ?? '').trim();
  if (/^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/.test(s)) return null; // 3/4/2027 is April in India and March to a computer: never guess
  const local = s.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(:\d{2})?)?$/);
  if (/^(\w{3}, )?\d{1,2} \w{3} \d{4} \d{2}:\d{2}(:\d{2})?$/.test(s)) return isoOrNull(`${s} +0530`);
  return isoOrNull(local ? `${local[1]}T${local[2] ?? '00:00'}${local[3] ?? ':00'}+05:30` : s);
}

/** An end or last date without a time means the whole of that day. */
const lastMoment = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? '').trim()) ? istEndOfDay(String(v).trim()) : feedDate(v));

/** Same page, same address: drops tracking parameters and the fragment. */
export function cleanUrl(v) {
  const safe = safeHttpsUrl(typeof v === 'string' ? decodeEntities(v.trim()) : v);
  if (!safe) return null;
  const u = new URL(safe);
  for (const k of [...u.searchParams.keys()]) if (/^(utm_\w+|fbclid|gclid)$/i.test(k)) u.searchParams.delete(k);
  u.hash = '';
  return u.href;
}

/** RSS 2.0 and Atom entries as flat records. */
export function parseFeed(xml) {
  if (!/<(rss|feed|rdf:RDF)[\s>]/i.test(xml)) throw new Error('not an RSS or Atom feed');
  return [...xml.matchAll(/<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi)].map(([, , x]) => {
    const get = (...names) => {
      for (const n of names) {
        const m = x.match(new RegExp(`<${n}(?:\\s[^>]*)?>([\\s\\S]*?)</${n}>`, 'i'));
        if (m) { const cdata = m[1].match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/); return (cdata ? cdata[1] : decodeEntities(m[1])).trim(); }
      }
      return '';
    };
    const links = [...x.matchAll(/<link\s([^>]*?)\/?>/gi)].map((m) => m[1]);
    const alt = links.find((a) => /rel=["']alternate["']/i.test(a)) ?? links.find((a) => !/\brel=/i.test(a));
    const point = get('georss:point').split(/[\s,]+/);
    return {
      id: get('guid', 'id'), title: get('title'), description: get('description', 'summary', 'content'),
      url: get('link') || (alt?.match(/href=["']([^"']+)["']/i)?.[1] ?? ''), published: get('pubDate', 'published', 'dc:date', 'updated'),
      author: get('dc:creator'), lat: get('geo:lat') || point[0], lng: get('geo:long') || point[1],
    };
  });
}

const FIELDS = ['id', 'title', 'description', 'url', 'published', 'start', 'end', 'expires', 'lat', 'lng', 'location', 'state', 'status', 'tag', 'scope', 'online', 'district'];
const SCOPES = ['district', 'state', 'national', 'international'];
const at = (o, path) => (path ? String(path).split('.').reduce((v, k) => (v != null && Object.hasOwn(Object(v), k) ? v[k] : undefined), o) : undefined);

/** adapter_config = { items: "data.events", fields: { title: "name", start: "starts_at", ... } } */
export function parseJson(text, config) {
  const data = JSON.parse(text);
  const list = config.items ? at(data, config.items) : data;
  if (!Array.isArray(list)) throw new Error('the item list was not found in the JSON (check "items")');
  return list.map((r) => Object.fromEntries(FIELDS.map((k) => [k, at(r, config.fields?.[k] ?? k)])));
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "22 Dec 2026", "22nd Dec 26" or "December 22, 2026" anywhere in a text, as a day. Numbers alone (3/4/2026) are never guessed. */
function dayIn(text) {
  const m = text.match(/\b(\d{1,2})\s*(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\.?,?\s+(\d{4}|\d{2})\b/); const us = m ? null : text.match(/\b([A-Za-z]{3,9})\s+(\d{1,2}),\s*(\d{4})\b/);
  const [d, name, y] = m ? [m[1], m[2], m[3]] : us ? [us[2], us[1], us[3]] : [];
  const month = MONTHS.indexOf(String(name).slice(0, 3).toLowerCase()) + 1;
  return month ? `${y.length === 2 ? `20${y}` : y}-${String(month).padStart(2, '0')}-${d.padStart(2, '0')}` : '';
}

/**
 * A dated list on a web page. adapter_config = { row: "<tr", link: "/post/", title: "strong" }: where a row starts,
 * what its link contains, and the element with the title when that is not the link itself.
 */
export function parseHtmlList(html, row) {
  const cfg = row.adapter_config ?? {};
  const out = html.replace(/<!--[\s\S]*?-->/g, '').split(cfg.row).slice(1).flatMap((x) => {
    const a = [...x.matchAll(/<a\s[^>]*?href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)].find((m) => m[1].includes(cfg.link));
    if (!a) return [];
    const title = cfg.title ? x.match(new RegExp(`<${cfg.title}(?:\\s[^>]*)?>([\\s\\S]*?)</${cfg.title}>`, 'i'))?.[1] : a[2];
    // The link may carry other texts in its attributes, so the date is read from what comes after it, or else from the whole row.
    const words = (s) => s.replace(/<sup>\s*(st|nd|rd|th)\s*<\/sup>/gi, '').replace(/<[^>]*>/g, ' ');
    return [{ title: clean(title, 200), url: new URL(decodeEntities(a[1]), row.feed_url).href, published: dayIn(words(x.slice(a.index + a[0].length))) || dayIn(words(x.slice(0, a.index))) }];
  });
  if (!out.length) throw new Error('no rows found on the page (page layout changed?)');
  return out;
}

const hasWord = (text, words) => words.some((w) => new RegExp(`(^|[^\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'iu').test(text));
/** adapter_config.skip / only: whole words or phrases in the title. */
export function wanted(r, cfg = {}) {
  const title = clean(r.title, 300);
  return !(cfg.skip?.length && hasWord(title, cfg.skip)) && !(cfg.only?.length && !hasWord(title, cfg.only));
}

/** At most `max` characters, cut after a sentence when there is one. */
export function shorten(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max); const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('। '));
  return stop > max / 3 ? cut.slice(0, stop + 1) : `${cut.slice(0, cut.lastIndexOf(' '))}…`;
}

// Rows of a sheet or calendar are items themselves; the publisher's own page stands in when a row has no link.
const OWN_PAGE = ['sheet', 'ics'];

/** One record to the shared contract. Nothing is invented: a missing place or date stays missing. */
export function toItem(r, row) {
  const cfg = row.adapter_config ?? {};
  const url = cleanUrl(r.url) ?? (OWN_PAGE.includes(row.adapter) ? cleanUrl(row.homepage) : null);
  const title = clean(r.title, 200);
  const published = feedDate(r.published);
  const start = feedDate(r.start); const end = lastMoment(r.end);
  const expires = lastMoment(r.expires) ?? end ?? (start ? new Date(Date.parse(start) + 86400_000).toISOString() : null)
    ?? (published && row.ttl_hours ? new Date(Date.parse(published) + row.ttl_hours * 3600_000).toISOString() : null);
  const number = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? null : Number(v));
  let lat = number(r.lat); let lng = number(r.lng);
  if (lat === null || lng === null || (lat === 0 && lng === 0)) lat = lng = null;
  const bad = ['start', 'end', 'expires'].filter((k) => r[k] && !feedDate(r[k]));
  const problem = bad.length ? `unreadable date: ${bad.join(', ')}` : r.problem;
  const scope = SCOPES.includes(r.scope) ? r.scope : SCOPES.includes(cfg.scope) ? cfg.scope : null;
  // A ground or club that always hosts at one address: the owner checked and saved its position once.
  const home = !scope && !r.online && lat === null && !r.location && typeof cfg.place?.lat === 'number' && typeof cfg.place?.lng === 'number' ? cfg.place : null;
  if (home) ({ lat, lng } = home);
  if (scope) lat = lng = null;
  const district = clean(r.district, 100) || row.district; const state = clean(r.state, 100) || row.state || null;
  // The text is copied only when the recorded permission covers it; photos never are.
  const text = (row.permitted_fields ?? []).includes('description') ? clean(r.description, 1200) : '';
  // announce: a short post made only of the source's own words, who wrote them, and the source line under it.
  const by = cfg.byline ? clean(r.author, 100) : '';
  const short = [title, text && text !== title ? shorten(text, 320) : '', by && `By ${by}`].filter(Boolean).join('\n');
  const abroad = scope === 'international';
  const source = row.attribution_text ?? `Source: ${row.name}`;
  const place = clean(r.location, 300) || clean(home?.name, 300) || [district, state].filter(Boolean).join(', ') || (abroad ? 'International' : null);
  const review = problem ?? cfg.review;
  return {
    source: row.key, externalId: clean(r.id, 512) || url, sourceUrl: url, expiresAt: expires,
    attribution: by ? `${source} (by ${by})` : source, license: row.license, permissionState: 'source_licence',
    regionScope: scope ?? (district ? 'district' : state ? 'state' : 'national'),
    locationPrecision: lat !== null ? 'venue' : district ? 'district' : state ? 'state' : 'none',
    sourcePublishedAt: published,
    normalized: {
      title, highlight: cfg.announce ? short : text || title, tag: tagOf(r.tag) ?? cfg.tag ?? row.allowed_tags?.[0] ?? null, lat, lng, event_start: start, event_end: end,
      product_link: url, state, country: abroad ? null : 'India', hood_id: place,
      ...(cfg.topic ? { topic: cfg.topic } : {}), ...(r.online === true ? { online_only: true } : {}), ...(review ? { needs_review: true, review_reason: review } : {}),
    },
  };
}

/** Reads a source row. `cache` = { etag, lastModified } to save after a successful run. */
export async function read(row) {
  const headers = {};
  if (row.etag) headers['If-None-Match'] = row.etag;
  if (row.last_modified) headers['If-Modified-Since'] = row.last_modified;
  const res = await safeGet(row.adapter === 'sheet' ? sheetCsvUrl(row.feed_url) : row.feed_url, { hosts: row.allowed_hosts, headers });
  if (res.status === 304) return Object.assign([], { cache: { etag: row.etag, lastModified: row.last_modified } });
  if (res.status !== 200) {
    const wait = res.headers['retry-after'];
    const seconds = /^\d+$/.test(wait ?? '') ? Number(wait) : Math.round((Date.parse(wait) - Date.now()) / 1000);
    throw Object.assign(new Error(`HTTP ${res.status}`), { retryAfter: seconds > 0 ? seconds : undefined });
  }
  const type = res.headers['content-type'] ?? '';
  if (!(row.adapter === 'html_list' ? HTML : TYPES).test(type)) throw new Error(`not a feed (content type ${type.split(';')[0] || 'missing'})`);
  const records = row.adapter === 'rss' ? parseFeed(res.body) : row.adapter === 'sheet' ? parseSheet(res.body) : row.adapter === 'ics' ? parseIcs(res.body) : row.adapter === 'html_list' ? parseHtmlList(res.body, row) : parseJson(res.body, row.adapter_config ?? {});
  const off = (r) => /cancel/i.test(String(r.status ?? ''));
  const open = records.filter((r) => !off(r) && wanted(r, row.adapter_config ?? {}));
  const items = open.map((r) => toItem(r, row));
  // Said to be cancelled: hidden even when the feed does not list everything.
  items.cancelledIds = records.filter(off).map((r) => String(toItem(r, row).externalId));
  // Only when the owner says the feed always lists everything may a missing item count as cancelled.
  if (row.adapter_config?.complete === true && items.length) items.presentIds = items.map((i) => String(i.externalId));
  return Object.assign(items, { cache: { etag: res.headers.etag, lastModified: res.headers['last-modified'] } });
}

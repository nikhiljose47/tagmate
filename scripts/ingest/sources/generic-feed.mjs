// RSS/Atom and JSON feeds described by a row in public.ingest_sources, so a new permitted feed
// needs no code. The address comes from an admin form, so every connection is checked: https on
// port 443, a host the source lists, a public IP address (checked on the address really used),
// few redirects, and limits on size and time. Content is data only: nothing in it is run.
import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';
import { cleanText, countRequest, isoOrNull, safeHttpsUrl } from '../contract.mjs';
import { assertRobotsAllowed } from '../robots.mjs';
import { UA, decodeEntities } from './common.mjs';

const MAX_BYTES = 5_000_000;
const MAX_REDIRECTS = 3;
const TYPES = /^(application|text)\/([a-z0-9.+-]+\+)?(json|xml|rss|atom|plain)\b/i;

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

function request(u, headers, timeoutMs) {
  countRequest();
  return new Promise((resolve, reject) => {
    const req = https.get(u, { lookup: safeLookup, signal: AbortSignal.timeout(timeoutMs), headers: { 'User-Agent': UA, 'Accept-Encoding': 'identity', ...headers } }, (res) => {
      const chunks = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (size > MAX_BYTES) req.destroy(new Error('response too large')); else chunks.push(c); });
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
  });
}

/** Guarded GET. Returns { status, headers, body }. Redirects must stay on allowed hosts. */
export async function safeGet(url, { hosts, headers = {}, timeoutMs = 20000, robots = true }) {
  for (let hop = 0, next = url; hop <= MAX_REDIRECTS; hop++) {
    const u = checkUrl(next, hosts);
    if (robots) {
      await assertRobotsAllowed(u.href, { fetchImpl: async (r) => {
        const res = await safeGet(r, { hosts, robots: false, timeoutMs });
        if (res.status >= 500) throw new Error(`robots.txt HTTP ${res.status}`);
        return { ok: res.status === 200, text: async () => res.body };
      } });
    }
    const res = await request(u, headers, timeoutMs);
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
  const local = s.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(:\d{2})?)?$/);
  return isoOrNull(local ? `${local[1]}T${local[2] ?? '00:00'}${local[3] ?? ':00'}+05:30` : s);
}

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
      lat: get('geo:lat') || point[0], lng: get('geo:long') || point[1],
    };
  });
}

const FIELDS = ['id', 'title', 'description', 'url', 'published', 'start', 'end', 'expires', 'lat', 'lng', 'location', 'state', 'status'];
const at = (o, path) => (path ? String(path).split('.').reduce((v, k) => (v != null && Object.hasOwn(Object(v), k) ? v[k] : undefined), o) : undefined);

/** adapter_config = { items: "data.events", fields: { title: "name", start: "starts_at", ... } } */
export function parseJson(text, config) {
  const data = JSON.parse(text);
  const list = config.items ? at(data, config.items) : data;
  if (!Array.isArray(list)) throw new Error('the item list was not found in the JSON (check "items")');
  return list.map((r) => Object.fromEntries(FIELDS.map((k) => [k, at(r, config.fields?.[k] ?? k)])));
}

/** One record to the shared contract. Nothing is invented: a missing place or date stays missing. */
export function toItem(r, row) {
  const cfg = row.adapter_config ?? {};
  const url = cleanUrl(r.url);
  const title = clean(r.title, 200);
  const published = feedDate(r.published);
  const start = feedDate(r.start); const end = feedDate(r.end);
  const expires = feedDate(r.expires) ?? end ?? (start ? new Date(Date.parse(start) + 86400_000).toISOString() : null)
    ?? (published && row.ttl_hours ? new Date(Date.parse(published) + row.ttl_hours * 3600_000).toISOString() : null);
  const number = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? null : Number(v));
  let lat = number(r.lat); let lng = number(r.lng);
  if (lat === null || lng === null || (lat === 0 && lng === 0)) lat = lng = null;
  // The text is copied only when the recorded permission covers it; photos never are.
  const text = (row.permitted_fields ?? []).includes('description') ? clean(r.description, 1200) : '';
  const place = clean(r.location, 300) || [row.district, row.state].filter(Boolean).join(', ') || null;
  return {
    source: row.key, externalId: clean(r.id, 512) || url, sourceUrl: url, expiresAt: expires,
    attribution: row.attribution_text ?? `Source: ${row.name}`, license: row.license, permissionState: 'source_licence',
    regionScope: row.district ? 'district' : row.state ? 'state' : 'national',
    locationPrecision: lat !== null ? 'venue' : row.district ? 'district' : row.state ? 'state' : 'none',
    sourcePublishedAt: published,
    normalized: {
      title, highlight: text || title, tag: cfg.tag ?? row.allowed_tags?.[0] ?? null, lat, lng, event_start: start, event_end: end,
      product_link: url, state: clean(r.state, 100) || row.state || null, country: 'India', hood_id: place,
    },
  };
}

/** Reads a source row. `cache` = { etag, lastModified } to save after a successful run. */
export async function read(row) {
  const headers = {};
  if (row.etag) headers['If-None-Match'] = row.etag;
  if (row.last_modified) headers['If-Modified-Since'] = row.last_modified;
  const res = await safeGet(row.feed_url, { hosts: row.allowed_hosts, headers });
  if (res.status === 304) return Object.assign([], { cache: { etag: row.etag, lastModified: row.last_modified } });
  if (res.status !== 200) {
    const wait = res.headers['retry-after'];
    const seconds = /^\d+$/.test(wait ?? '') ? Number(wait) : Math.round((Date.parse(wait) - Date.now()) / 1000);
    throw Object.assign(new Error(`HTTP ${res.status}`), { retryAfter: seconds > 0 ? seconds : undefined });
  }
  const type = res.headers['content-type'] ?? '';
  if (!TYPES.test(type)) throw new Error(`not a feed (content type ${type.split(';')[0] || 'missing'})`);
  const records = row.adapter === 'rss' ? parseFeed(res.body) : parseJson(res.body, row.adapter_config ?? {});
  const open = records.filter((r) => !/cancel/i.test(String(r.status ?? '')));
  const items = open.map((r) => toItem(r, row));
  // Only when the owner says the feed always lists everything may a missing item count as cancelled.
  if (row.adapter_config?.complete === true && items.length) items.presentIds = items.map((i) => String(i.externalId));
  return Object.assign(items, { cache: { etag: res.headers.etag, lastModified: res.headers['last-modified'] } });
}

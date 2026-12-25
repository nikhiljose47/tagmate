// Cricket results from Cricsheet (ODC-By 1.0): https://cricsheet.org/matches/
// Facts only: teams, result, series, ground and date. The files arrive one to several days after a match,
// so a post says "Result" with its date and is never called live.
import zlib from 'node:zlib';
import { safeGet } from './generic-feed.mjs';

export const SOURCE = 'cricsheet';
export const ENV_FLAG = 'INGEST_CRICSHEET_ENABLED';
const FILE = 'https://cricsheet.org/downloads/recently_added_7_json.zip';
const DAYS = 7; // counted from the match; 48 hours would drop nearly every result before it arrives
const INDIAN = /Indian Premier League|Women's Premier League|Ranji Trophy|Syed Mushtaq Ali|Vijay Hazare|Duleep Trophy|Irani Cup/i;

/** The .json files of a ZIP archive. Sizes are limited, and nothing is written to disk. */
export function unzipJson(buf, { maxFiles = 500, maxFile = 20_000_000, maxTotal = 200_000_000 } = {}) {
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('not a ZIP file');
  const count = buf.readUInt16LE(end + 10);
  if (count > maxFiles) throw new Error(`too many files in the ZIP (${count})`);
  const files = []; let total = 0;
  for (let i = 0, p = buf.readUInt32LE(end + 16); i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('damaged ZIP file');
    const method = buf.readUInt16LE(p + 10); const size = buf.readUInt32LE(p + 20);
    const nameLength = buf.readUInt16LE(p + 28); const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLength);
    p += 46 + nameLength + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
    if (!name.endsWith('.json')) continue;
    const from = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(from, from + size);
    if (method !== 0 && method !== 8) throw new Error(`unknown ZIP method ${method}`);
    const body = method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: maxFile }) : raw;
    if ((total += body.length) > maxTotal) throw new Error('ZIP content too large');
    files.push({ name, text: body.toString('utf8') });
  }
  return files;
}

const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** One match file to an item. Null when it has nothing to do with India, has no result or is too old. */
export function mapMatch(id, data, now = Date.now()) {
  const i = data?.info; const teams = i?.teams; const day = i?.dates?.at(-1);
  if (!Array.isArray(teams) || teams.length !== 2 || !/^\d{4}-\d{2}-\d{2}$/.test(day ?? '')) return null;
  const event = String(i.event?.name ?? '');
  if (!(i.team_type === 'international' && teams.includes('India')) && !INDIAN.test(event)) return null;
  const expires = Date.parse(`${day}T23:59:59+05:30`) + DAYS * 86400_000;
  if (expires <= now) return null;
  const women = i.gender === 'female';
  const name = (t) => (women && i.team_type === 'international' ? `${t} Women` : t);
  const o = i.outcome ?? {}; const won = o.winner ?? o.eliminator ?? o.bowl_out;
  const loser = teams.find((t) => t !== won);
  const by = o.by ?? {};
  const margin = [by.innings && 'an innings', by.runs && plural(by.runs, 'run'), by.wickets && plural(by.wickets, 'wicket')].filter(Boolean).join(' and ');
  const result = won ? `${name(won)} beat ${name(loser)}${margin ? ` by ${margin}` : o.winner ? '' : ' in the tie-breaker'}${o.method ? ` (${o.method})` : ''}`
    : o.result === 'draw' ? `${name(teams[0])} and ${name(teams[1])} drew` : o.result === 'tie' ? `${name(teams[0])} and ${name(teams[1])} tied`
      : o.result === 'no result' ? `${name(teams[0])} v ${name(teams[1])}: no result` : null;
  if (!result) return null;
  const date = new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });
  const about = [event, i.event?.stage ?? (i.event?.match_number && `match ${i.event.match_number}`), i.match_type].filter(Boolean).join(', ');
  const best = (i.player_of_match ?? []).join(', ');
  return {
    source: SOURCE, externalId: String(id), sourceUrl: `https://cricsheet.org/matches/#${id}`, expiresAt: new Date(expires).toISOString(),
    attribution: 'Source: Cricsheet (ODC-By 1.0)', license: 'ODC-By 1.0', permissionState: 'source_licence', regionScope: 'national', locationPrecision: 'none',
    sourcePublishedAt: new Date(`${day}T00:00:00Z`).toISOString(),
    normalized: {
      title: `Result, ${date}: ${result}`.slice(0, 200),
      highlight: [`${result}.`, `${about}. Played at ${i.venue ?? i.city ?? 'a ground not named'} on ${date}.`, best && `Player of the match: ${best}.`].filter(Boolean).join('\n'),
      tag: 'game', lat: null, lng: null, product_link: null, state: null, country: 'India', hood_id: 'India', online_only: true,
    },
  };
}

export async function read(now = Date.now()) {
  const res = await safeGet(FILE, { hosts: ['cricsheet.org'], binary: true, maxBytes: 30_000_000, timeoutMs: 60000 });
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  return unzipJson(res.body).map((f) => mapMatch(f.name.replace(/\.json$/, ''), JSON.parse(f.text), now)).filter(Boolean)
    .sort((a, b) => b.sourcePublishedAt.localeCompare(a.sourcePublishedAt));
}

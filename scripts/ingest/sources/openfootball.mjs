// Premier League fixtures from openfootball (public domain, CC0): https://github.com/openfootball/football.json
// Facts only: teams, round and kick-off, shown in Indian time. Matches of the next few days, so the feed is not flooded.
import { safeGet } from './generic-feed.mjs';
import { zoned } from './structured.mjs';

export const SOURCE = 'openfootball';
export const ENV_FLAG = 'INGEST_OPENFOOTBALL_ENABLED';
const DAYS_AHEAD = 4;
const PAGE = 'https://github.com/openfootball/football.json';

/** Seasons start in August: 2026-27 until July 2027. */
export function season(now) {
  const d = new Date(now); const y = d.getUTCMonth() >= 6 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
  return `${y}-${String(y + 1).slice(2)}`;
}
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const short = (s) => s.replace(/^AFC | (A?FC)$/g, '');

export function parse(text, now = Date.now()) {
  const data = JSON.parse(text);
  if (!Array.isArray(data.matches)) throw new Error('no match list in the file');
  return data.matches.flatMap((m) => {
    const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(m.date ?? ''); const t = /^(\d{2}):(\d{2})$/.exec(m.time ?? '');
    if (!d || !t || !m.team1 || !m.team2 || m.score) return []; // no kick-off time yet, or already played
    const start = zoned(+d[1], +d[2], +d[3], +t[1], +t[2], 0, 'Europe/London');
    if (Date.parse(start) <= now || Date.parse(start) > now + DAYS_AHEAD * 86400_000) return [];
    const end = new Date(Date.parse(start) + 2 * 3600_000).toISOString();
    const ist = new Date(start).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });
    const teams = `${short(m.team1)} v ${short(m.team2)}`;
    return [{
      // Each pair meets once at each ground in a season, so a moved match keeps its id.
      source: SOURCE, externalId: `en.1|${season(now)}|${slug(m.team1)}|${slug(m.team2)}`, sourceUrl: PAGE, expiresAt: end,
      attribution: 'Source: openfootball (public domain)', license: 'CC0 1.0', permissionState: 'source_licence', regionScope: 'international', locationPrecision: 'none',
      normalized: {
        title: `Premier League: ${teams}`, highlight: `${teams}, ${m.round ?? 'Premier League'}. Kick-off ${ist} (India time). Kick-off times can change.`, tag: 'game', lat: null, lng: null,
        event_start: start, event_end: end, product_link: null, state: null, country: null, hood_id: 'International', online_only: true,
      },
    }];
  });
}

export async function read(now = Date.now()) {
  const res = await safeGet(`https://raw.githubusercontent.com/openfootball/football.json/master/${season(now)}/en.1.json`, { hosts: ['raw.githubusercontent.com'] });
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  return parse(res.body, now);
}

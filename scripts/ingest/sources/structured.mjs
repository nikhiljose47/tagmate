// Partner sheets (CSV) and public event calendars (ICS), read into the flat records generic-feed uses.
// Content is data only. A value that cannot be read stays missing and is named in `problem`.
export const TAGS = ['event', 'job', 'biz', 'notice', 'alert', 'around', 'shop', 'food', 'service', 'health', 'fitness', 'learn', 'travel', 'space', 'beauty', 'auto', 'help', 'game'];
// Partners may write the arena instead of the category.
const ARENA_TAG = { news: 'notice', sports: 'game', sport: 'game', match: 'game', events: 'event', fun: 'event', social: 'event', jobs: 'job', trade: 'biz', business: 'biz', offers: 'shop', offer: 'shop', courses: 'learn', course: 'learn' };
export const tagOf = (v) => { const t = String(v ?? '').trim().toLowerCase(); return TAGS.includes(t) ? t : ARENA_TAG[t] ?? null; };

/** RFC 4180 rows: quotes, commas and line breaks inside quotes. */
export function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let quoted = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) { if (c !== '"') cell += c; else if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell.replace(/\r$/, '')); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim()));
}

// The first name is the one in the template the admin page hands out. Any other column (a phone number,
// a private note) is ignored and never stored.
const COLUMNS = {
  id: ['id', 'item_id'], tag: ['category', 'arena', 'type'], title: ['title'], description: ['description', 'details'], scope: ['scope'], online: ['online'],
  location: ['location', 'venue'], district: ['district'], state: ['state'], lat: ['lat', 'latitude'], lng: ['lng', 'longitude'],
  start: ['starts_at', 'start'], end: ['ends_at', 'end'], expires: ['expires_at', 'expiry'], url: ['source_url', 'link', 'url'], status: ['status'],
};

export function parseSheet(text) {
  const [head, ...rows] = parseCsv(text);
  const names = (head ?? []).map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_'));
  if (!names.includes('title')) throw new Error('the first row must hold the column names, with "title" among them');
  return rows.map((r) => {
    const get = (k) => { for (const n of COLUMNS[k]) { const i = names.indexOf(n); if (i >= 0 && r[i]?.trim()) return r[i].trim(); } return ''; };
    const x = Object.fromEntries(Object.keys(COLUMNS).map((k) => [k, get(k)]));
    x.id ||= [x.title, x.start || x.expires].join('|');
    if (x.tag && !tagOf(x.tag)) x.problem = `unknown category: ${x.tag.slice(0, 40)}`;
    x.online = /^(yes|true|1)$/i.test(x.online);
    return x;
  }).filter((x) => x.title);
}

/** Local wall time in a named zone -> ISO. Null for a zone this computer does not know. */
export function zoned(y, mo, d, h, mi, s, timeZone) {
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  try {
    const f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    const offset = (t) => { const p = Object.fromEntries(f.formatToParts(t).map((x) => [x.type, Number(x.value)])); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - t; };
    return new Date(wall - offset(wall - offset(wall))).toISOString();
  } catch { return null; }
}

const IST = 'Asia/Kolkata';
function icsTime({ value, params }) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(value ?? '');
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map((v) => Number(v ?? 0));
  const allDay = m[4] === undefined;
  const zone = m[7] ? 'UTC' : allDay ? IST : params.TZID ?? IST; // no zone: local time, and the listings are Indian
  const iso = zoned(y, mo, d, h, mi, s, zone);
  return iso && { iso, allDay, zone, wall: Date.UTC(y, mo - 1, d, h, mi, s) };
}
const at = (wall, zone) => { const d = new Date(wall); return zoned(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), zone); };

const DAY = 86400_000;
const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
/** Next daily or weekly occurrence that ends after `now`. undefined = a rule this reader does not know; null = no more. */
function nextOccurrence(start, length, rule, skip, now) {
  const r = Object.fromEntries(rule.split(';').map((p) => p.split('=')));
  if (!['DAILY', 'WEEKLY'].includes(r.FREQ) || Object.keys(r).some((k) => !['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'WKST'].includes(k))) return undefined;
  const byDay = r.BYDAY?.split(',');
  if (byDay && (r.FREQ !== 'WEEKLY' || byDay.some((d) => !DAYS.includes(d)))) return undefined;
  const every = Number(r.INTERVAL ?? 1); let left = Number(r.COUNT ?? Infinity);
  if (!(every >= 1) || Number.isNaN(left)) return undefined;
  const until = r.UNTIL ? icsTime({ value: r.UNTIL, params: { TZID: start.zone } }) : null;
  if (r.UNTIL && !until) return undefined;
  const last = until ? Date.parse(until.iso) + (until.allDay ? DAY - 1 : 0) : Infinity;
  const weekday = new Date(start.wall).getUTCDay();
  const from = (d) => (d + 7 - DAYS.indexOf(r.WKST ?? 'MO')) % 7; // days since the start of the week
  for (let n = 0; n < 7300 && left > 0; n++) {
    const wall = start.wall + n * DAY; const day = new Date(wall).getUTCDay();
    if (r.FREQ === 'DAILY' ? n % every : !(byDay ? byDay.includes(DAYS[day]) : day === weekday) || Math.floor((n + from(weekday)) / 7) % every) continue;
    const iso = at(wall, start.zone);
    if (Date.parse(iso) > last) return null;
    left--;
    if (!skip.has(iso) && Date.parse(iso) + length > now) return iso;
  }
  return null;
}

/** VEVENTs that have not ended. A repeating event gives its next date only, so one class does not fill the queue. */
export function parseIcs(text, now = Date.now()) {
  if (!/^\uFEFF?BEGIN:VCALENDAR/i.test(text.trimStart())) throw new Error('not a calendar file');
  const unescape = (v) => v.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
  const events = [...text.replace(/\r?\n[ \t]/g, '').matchAll(/^BEGIN:VEVENT\r?\n([\s\S]*?)^END:VEVENT/gim)].map(([, body]) => {
    const p = {};
    // Alarms inside an event have their own description and dates.
    for (const line of body.replace(/^BEGIN:VALARM[\s\S]*?^END:VALARM/gim, '').split(/\r?\n/)) {
      const m = /^([A-Z-]+)((?:;[A-Z-]+=(?:"[^"]*"|[^;:]*))*):(.*)$/i.exec(line);
      if (!m) continue;
      const params = Object.fromEntries([...m[2].matchAll(/;([A-Z-]+)=(?:"([^"]*)"|([^;:]*))/gi)].map((x) => [x[1].toUpperCase(), x[2] ?? x[3]]));
      (p[m[1].toUpperCase()] ??= []).push({ value: m[3].trim(), params });
    }
    return p;
  });
  const text1 = (p, k) => unescape(p[k]?.[0].value ?? '');
  const times = (list) => (list ?? []).flatMap((x) => x.value.split(',').map((value) => icsTime({ value, params: x.params })?.iso));
  const moved = {}; // dates of a series that have their own entry
  for (const p of events) if (p['RECURRENCE-ID']) (moved[text1(p, 'UID')] ??= []).push(icsTime(p['RECURRENCE-ID'][0])?.iso);
  const out = [];
  for (const p of events) {
    const uid = text1(p, 'UID'); const start = p.DTSTART && icsTime(p.DTSTART[0]);
    if (!uid || !start) continue;
    let end = p.DTEND && icsTime(p.DTEND[0]);
    const dur = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:\d+S)?)?$/.exec(p.DURATION?.[0].value ?? '');
    const span = end ? Date.parse(end.iso) - Date.parse(start.iso) : dur ? ((Number(dur[1] ?? 0) * 7 + Number(dur[2] ?? 0)) * 24 * 60 + Number(dur[3] ?? 0) * 60 + Number(dur[4] ?? 0)) * 60_000 : start.allDay ? DAY : 0;
    const length = span || 3 * 3600_000; // only decides whether it is over; an unknown end is not published
    let begins = start.iso; let id = uid; let problem = null;
    if (p.RRULE) {
      const next = nextOccurrence(start, length, p.RRULE[0].value, new Set([...times(p.EXDATE), ...(moved[uid] ?? [])]), now);
      if (next === null) continue;
      if (next === undefined && Date.parse(begins) + length <= now) continue; // cannot tell the next date
      if (next === undefined) problem = 'repeats in a way that must be checked by hand';
      else begins = next;
      id = `${uid}|${begins}`;
    } else if (p['RECURRENCE-ID']) id = `${uid}|${icsTime(p['RECURRENCE-ID'][0])?.iso}`;
    if (Date.parse(begins) + length <= now) continue;
    // An all-day end is the first day after the event.
    const ends = span ? new Date(Date.parse(begins) + span - (start.allDay ? 1000 : 0)).toISOString() : null;
    const [lat, lng] = (p.GEO?.[0].value ?? '').split(';');
    out.push({ id, title: text1(p, 'SUMMARY'), description: text1(p, 'DESCRIPTION'), url: text1(p, 'URL'), location: text1(p, 'LOCATION'), start: begins, end: ends, lat, lng,
      status: text1(p, 'STATUS'), tag: null, problem });
  }
  return out;
}

/** The address people share -> the address that gives the sheet as CSV. Anything else is left alone. */
export function sheetCsvUrl(url) {
  const u = new URL(url);
  const id = u.hostname === 'docs.google.com' && /^\/spreadsheets\/d\/([\w-]{20,})(?:\/|$)/.exec(u.pathname)?.[1];
  if (!id) return url;
  const gid = /[#?&]gid=(\d+)/.exec(url)?.[1];
  return `https://docs.google.com/spreadsheets/d/${id}/gviz/tq?tqx=out:csv&headers=1${gid ? `&gid=${gid}` : ''}`;
}

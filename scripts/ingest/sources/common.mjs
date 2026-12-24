// Shared helpers for official/licensed feed adapters (IST handling, bounded fetch).
import { countRequest, fetchWithRetry } from '../contract.mjs';
import { assertRobotsAllowed } from '../robots.mjs';

export const UA = 'TodbookIngest/1.0 (+https://todbook.com; content aggregation, respects robots and terms)';
const IST = '+05:30';

/** 'YYYY-MM-DD' (+ optional 'HH:MM') in IST -> ISO string, or null. */
export function istToIso(date, time = '00:00') {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) return null;
  const t = /^\d{2}:\d{2}$/.test(time ?? '') ? time : '00:00';
  const ms = Date.parse(`${date}T${t}:00${IST}`);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/** End of the given IST day (23:59:59). */
export function istEndOfDay(date) {
  const iso = istToIso(date, '23:59');
  return iso ? new Date(Date.parse(iso) + 59_000).toISOString() : null;
}

export function istDateOf(iso) {
  return new Date(Date.parse(iso) + 5.5 * 3600_000).toISOString().slice(0, 10);
}

export async function getText(url, { headers = {}, timeoutMs = 30000, maxBytes = 5_000_000 } = {}) {
  await assertRobotsAllowed(url);
  countRequest();
  const res = await fetchWithRetry(url, { headers: { 'User-Agent': UA, ...headers }, redirect: 'follow' }, { timeoutMs });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  if (text.length > maxBytes) throw new Error('response too large');
  return text;
}

/** "GAUDE BUSINESS" -> "Gaude Business"; short acronyms and mixed-case text are left alone. */
export function calmCase(s) {
  const words = String(s).split(' ');
  const shouting = words.filter((w) => /^[^a-z]*$/.test(w) && /[A-Z]{4,}/.test(w)).length;
  return shouting && shouting >= words.filter((w) => /[A-Za-z]{4,}/.test(w)).length / 2
    ? words.map((w) => (/^[^a-z]*$/.test(w) && /[A-Z]{4,}/.test(w) ? w[0] + w.slice(1).toLowerCase() : w)).join(' ')
    : String(s);
}

export function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'").replace(/&nbsp;/g, ' ');
}

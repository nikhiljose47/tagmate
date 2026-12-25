// Earthquakes of magnitude 4.5 and above in and around India, from the U.S. Geological Survey (public domain).
// Measured facts only: no advice and no forecast. Every item waits for a person.
import { cleanText, safeHttpsUrl } from '../contract.mjs';
import { safeGet } from './generic-feed.mjs';

export const SOURCE = 'usgs_quakes';
export const ENV_FLAG = 'INGEST_USGS_ENABLED';
const FEED = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson';
const HOURS = 24;
const near = (lat, lng) => lat >= 2 && lat <= 38 && lng >= 66 && lng <= 99;

export function parse(text, now = Date.now()) {
  const data = JSON.parse(text);
  if (!Array.isArray(data.features)) throw new Error('no earthquake list in the file');
  const items = []; const withdrawn = [];
  for (const f of data.features) {
    const p = f.properties ?? {}; const [lng, lat, depth] = f.geometry?.coordinates ?? [];
    if (p.type !== 'earthquake' || !near(lat, lng) || typeof p.mag !== 'number' || typeof p.time !== 'number') continue;
    if (p.status === 'deleted') { withdrawn.push(String(f.id)); continue; }
    const expires = p.time + HOURS * 3600_000;
    if (expires <= now) continue;
    const place = cleanText(p.place ?? '', 150) || 'near India'; const inIndia = /\bIndia$/.test(place);
    const at = new Date(p.time).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });
    const mag = p.mag.toFixed(1);
    items.push({
      source: SOURCE, externalId: String(f.id), sourceUrl: safeHttpsUrl(p.url), expiresAt: new Date(expires).toISOString(),
      attribution: 'Source: U.S. Geological Survey', license: 'Public domain (USGS)', permissionState: 'official_public',
      regionScope: inIndia ? 'national' : 'international', locationPrecision: 'none', sourcePublishedAt: new Date(p.time).toISOString(),
      normalized: {
        title: `Magnitude ${mag} earthquake: ${place}, ${at}`,
        highlight: `An earthquake of magnitude ${mag} was measured ${place} on ${at} (India time)${typeof depth === 'number' ? `, ${Math.round(depth)} km deep` : ''}. First measurements can change. For safety advice follow NDMA and your local authorities.`,
        tag: 'alert', lat: null, lng: null, product_link: safeHttpsUrl(p.url), state: null, country: inIndia ? 'India' : null, hood_id: inIndia ? 'India' : 'International',
        needs_review: true, review_reason: 'official_warning',
      },
    });
  }
  return Object.assign(items, { withdrawnIds: withdrawn });
}

export async function read(now = Date.now()) {
  const res = await safeGet(FEED, { hosts: ['earthquake.usgs.gov'] });
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  return parse(res.body, now);
}

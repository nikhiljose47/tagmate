// Adapter tests (File 02/03). Fixtures are trimmed copies of real responses observed 2026-12-22.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ingest } from './contract.mjs';
import * as techsnap from './sources/techsnap.mjs';
import * as psc from './sources/kerala-psc.mjs';
import * as iprd from './sources/kerala-iprd.mjs';
import * as cuelinks from './sources/cuelinks.mjs';
import { acceptHit, geocodeVenue } from './geocode.mjs';

const NOW = new Date('2026-12-22T06:00:00Z');
const ev = (o = {}) => ({
  title: 'Namma Bengaluru Startups Meetup', url: 'https://techsnap.in/events/namma-800e1380', register_url: 'https://lu.ma/fqb7sfxt',
  start_date: '2026-12-23', end_date: null, start_time_ist: '18:00', end_time_ist: '20:00', mode: 'in_person', city: 'Bangalore',
  venue: 'Kaarya Shared Workspaces', organiser: 'Namma', free: false, last_verified_at: '2026-12-22T12:10:00Z', ...o,
});

test('techsnap: maps IST times, attribution, no invented coordinates; skips online/non-target/out-of-city', () => {
  const it = techsnap.mapEvent(ev(), NOW);
  assert.equal(it.normalized.event_start, '2026-12-23T12:30:00.000Z');
  assert.equal(it.normalized.event_end, '2026-12-23T14:30:00.000Z');
  assert.equal(it.normalized.lat, null);
  assert.equal(it.locationPrecision, 'city');
  assert.match(it.normalized.highlight, /techsnap\.in/);
  assert.equal(it.permissionState, 'source_licence');
  assert.equal(techsnap.mapEvent(ev({ mode: 'online' }), NOW), null);
  assert.equal(techsnap.mapEvent(ev({ city: 'Pune' }), NOW), null);
  assert.equal(techsnap.mapEvent(ev({ start_date: null }), NOW), null);
});

test('techsnap: multi-day events expire at end of the last IST day', () => {
  const it = techsnap.mapEvent(ev({ end_date: '2026-12-25', end_time_ist: null }), NOW);
  assert.equal(it.expiresAt, '2026-12-25T18:29:59.000Z');
});

test('techsnap enrich: only venue-level hits get coordinates; stored items are not re-geocoded', async () => {
  const a = techsnap.mapEvent(ev(), NOW);
  const b = techsnap.mapEvent(ev({ url: 'https://techsnap.in/events/b', venue: 'TBA' }), NOW);
  const c = techsnap.mapEvent(ev({ url: 'https://techsnap.in/events/c' }), NOW);
  const calls = [];
  const geocode = async (venue) => { calls.push(venue); return venue === 'Kaarya Shared Workspaces' ? { lat: 12.9, lng: 77.6, state: 'Karnataka' } : null; };
  const n = await techsnap.enrich([a, b, c], { existingIds: new Set([c.externalId]), geocode });
  assert.equal(n, 1);
  assert.deepEqual([a.normalized.lat, a.locationPrecision, b.normalized.lat], [12.9, 'venue', null]);
  assert.deepEqual(calls, ['Kaarya Shared Workspaces', 'TBA']);
});

test('geocode: rejects city centroids, wrong state and non-venue classes', async () => {
  const hit = { lat: '12.9', lon: '77.6', category: 'amenity', address: { state: 'Karnataka' } };
  assert.ok(acceptHit(hit, ['Karnataka']));
  assert.equal(acceptHit({ ...hit, category: 'boundary' }, ['Karnataka']), null);
  assert.equal(acceptHit(hit, ['Kerala']), null);
  assert.equal(acceptHit({ ...hit, address: {} }, ['Karnataka']), null);
  assert.equal(await geocodeVenue('Online', 'Bengaluru', ['Karnataka'], { fetchImpl: () => { throw new Error('no call'); } }), null);
});

const PSC_HTML = `<table><tbody><tr>
<td class="views-field"><a href="/extra-ordinary-gazette-date-16122026" hreflang="en">EXTRA ORDINARY GAZETTE DATE 16/12/2026</a></td>
<td class="views-field"><a href="/extra-ordinary-gazette-date-16122026" hreflang="en">CAT.NO.221/2026 TO CAT.NO.253/2026</a></td>
<td class="views-field"><time datetime="2027-01-20T12:00:00Z">20-01-2027</time></td></tr></tbody></table>`;
test('kerala psc: parses table, statewide scope, expires end of last date IST', () => {
  const [row] = psc.parseRows(PSC_HTML);
  assert.equal(row.lastDate, '2027-01-20');
  const it = psc.mapRow(row);
  assert.equal(it.expiresAt, '2027-01-20T18:29:59.000Z');
  assert.equal(it.regionScope, 'state');
  assert.equal(it.normalized.tag, 'job');
  assert.equal(it.sourceUrl, 'https://www.keralapsc.gov.in/extra-ordinary-gazette-date-16122026');
  assert.equal(psc.parseRows('<html>changed layout</html>').length, 0);
});

const card = (day, month, title, body) => `<article class="card news-card-modern border-0"><span class="d-block h5 mb-0 fw-bold">${day}</span>
<small class="d-block text-uppercase">${month}</small><small class="d-block text-muted">2026</small><h2 class="h5">${title}</h2>
<p class="text-secondary small mb-3">${body}</p><a href="https://pressrelease.kerala.gov.in/samsthnathalalist/abc123">വായിക്കുക</a></article>`;
test('kerala iprd: parses Malayalam dates, never guesses unknown months, flags what is unclear or serious', () => {
  const cards = iprd.parseCards(card(22, 'ഡിസംബർ', 'ബിഡ് ക്ഷണിച്ചു', 'വിവരങ്ങൾ') + card(5, 'തെറ്റ്', 'x', 'y'));
  assert.equal(cards.length, 1);
  const it = iprd.mapCard(cards[0]);
  assert.equal(cards[0].date, '2026-12-22');
  assert.equal(it.normalized.needs_review, undefined);
  const flag = (title, body) => iprd.mapCard({ ...cards[0], title, body }).normalized.needs_review;
  assert.equal(flag('ചുഴലിക്കാറ്റ് മുന്നറിയിപ്പ്', ''), true);
  assert.equal(flag('കുടിവെള്ള വിതരണം മുടങ്ങും', ''), true);
  assert.equal(flag('അപേക്ഷ', 'ജനുവരി 5 വരെ, അഭിമുഖം ജനുവരി 9 ന്'), true);
  assert.equal(it.externalId.length, 32);
  assert.equal(it.permissionState, 'official_public');
});
test('kerala iprd: deterministic classification, emergencies never routine', () => {
  assert.equal(iprd.classify('പെൻഷൻ വിതരണം', '').category, 'benefit');
  assert.equal(iprd.classify('കുടിവെള്ള വിതരണം മുടങ്ങും', '').category, 'civic');
  assert.equal(iprd.classify('ഗസ്റ്റ് ലക്ചറർ', '').category, 'other');
  assert.equal(iprd.classify('ചുഴലിക്കാറ്റ് മുന്നറിയിപ്പ്', 'പെൻഷൻ').category, 'emergency');
});

test('cuelinks: needs known validity and tracking link; online scope; fails closed without key', async () => {
  const o = { id: 7, title: '10% off', campaign_name: 'HealthKart', coupon_code: 'MIXF10', tracking_url: 'https://track.example/x', end_date: '2027-03-31', status: 'active' };
  const it = cuelinks.mapOffer(o);
  assert.equal(it.regionScope, 'national');
  assert.equal(it.normalized.online_only, true);
  assert.match(it.normalized.highlight, /Affiliate/);
  assert.equal(cuelinks.mapOffer({ ...o, end_date: null }), null);
  assert.equal(cuelinks.mapOffer({ ...o, tracking_url: 'http://x' }), null);
  await assert.rejects(cuelinks.read({ env: {} }), /CUELINKS_API_KEY/);
});

test('ingest(): adapter provenance reaches the row; expired and duplicate items are not new', async () => {
  const a = techsnap.mapEvent(ev(), NOW);
  const old = techsnap.mapEvent(ev({ url: 'https://techsnap.in/events/old', start_date: '2026-12-20' }), NOW);
  const { counts, rows } = await ingest([a, a, old], { dryRun: true, now: NOW, runId: 'r1', log: () => {} });
  assert.deepEqual([counts.valid, counts.duplicate, counts.expired], [1, 1, 1]);
  assert.deepEqual([rows[0].permission_state, rows[0].location_precision, rows[0].region_scope, rows[0].run_id], ['source_licence', 'city', 'city', 'r1']);
});

// SACHET warnings and GDELT leads (offline). The CAP sample is a shortened official warning, footer "public domain".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateItem } from './contract.mjs';
import * as gdelt from './sources/gdelt.mjs';
import * as sachet from './sources/sachet.mjs';
import * as bihar from './sources/bihar-press.mjs';
import * as wb from './sources/wb-events.mjs';

const NOW = Date.parse('2026-12-24T12:00:00Z');
const row = { key: 'sachet_noida', name: 'SACHET', state: 'Uttar Pradesh', district: 'Gautam Buddha Nagar', adapter_config: { districts: ['144'] }, allowed_hosts: ['sachet.ndma.gov.in'], feed_url: 'https://sachet.ndma.gov.in/cap_public_website/rss/rss_uttar.xml', license: 'x' };
const cap = ({ type = 'Update', status = 'Actual', expires = '2026-12-25T10:00:00+05:30', code = '144', refs = '' } = {}) => `<cap:alert xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2"><cap:sender>Uttar-Pradesh-SDMA</cap:sender><cap:sent>2026-12-24T15:00:58+05:30</cap:sent><cap:status>${status}</cap:status><cap:msgType>${type}</cap:msgType><cap:scope>Public</cap:scope><cap:references>${refs}</cap:references>
${[['HI', 'घना कोहरा छा सकता है'], ['en-IN', 'Dense Fog is possible over GBN &amp; Baghpat']].map(([l, h]) => `<cap:info><cap:language>${l}</cap:language><cap:event>Dense Fog</cap:event><cap:effective>2026-12-24T22:00:00+05:30</cap:effective><cap:expires>${expires}</cap:expires><cap:headline>${h}</cap:headline><cap:description/><cap:area><cap:geocode><cap:valueName>LGD District Code</cap:valueName>
<cap:value>${code}</cap:value></cap:geocode></cap:area></cap:info>`).join('')}</cap:alert>`;
const list = (...e) => `<a>Uttar Pradesh: CAP Disaster Alert Feeds</a>${e.map(([id, at]) => `<dd><a href="https://sachet.ndma.gov.in/cap_public_website/FetchXMLFile?identifier=${id}">x</a></dd><dt><br><span class="comments">${at}</span></dt>`).join('')}`;
const map = (o, r = row) => sachet.mapAlert('1798103683374013', sachet.parseCap(cap(o)), r, NOW);

test('sachet: official words, validity and district are kept; a person must review it', () => {
  const i = map();
  assert.deepEqual(validateItem(i, new Date(NOW)), []);
  assert.match(i.normalized.title, /^Dense Fog: Gautam Buddha Nagar, until 25 Dec, 10:00/);
  assert.match(i.normalized.highlight, /^Dense Fog is possible over GBN & Baghpat\nघना/);
  assert.match(i.normalized.highlight, /Issued by Uttar-Pradesh-SDMA/);
  assert.equal(i.expiresAt, '2026-12-25T04:30:00.000Z');
  assert.deepEqual([i.normalized.tag, i.normalized.needs_review, i.regionScope], ['alert', true, 'district']);
  assert.equal(map({}, { ...row, district: null, adapter_config: {} }).regionScope, 'state');
});

test('sachet: tests, expired, undated, cancelled and other districts are dropped', () => {
  for (const o of [{ status: 'Test' }, { status: 'Exercise' }, { expires: '2026-12-24T10:00:00+05:30' }, { expires: '' }, { type: 'Cancel' }, { code: '145' }]) assert.equal(map(o), null, JSON.stringify(o));
  assert.throws(() => sachet.parseCap('<html>'), /CAP/);
  assert.throws(() => sachet.parseList('<html>new layout</html>'), /layout/);
  assert.equal(sachet.parseList(list()).length, 0, 'an empty state page is not an error');
});

test('sachet: repeat reads send the saved ETag; a cancellation takes down the warning it names', async () => {
  const at = 'Thu, 24 Dec 2026 09:31:04 GMT'; const asked = [];
  const pages = { 1000001: { status: 200, headers: { etag: '"new="' }, body: cap() }, 1000002: { status: 304, headers: {}, body: '' },
    1000003: { status: 200, headers: {}, body: cap({ type: 'Cancel', refs: 'IMD-Lucknow,IN-1000009_58,2026-12-24T14:43:43+05:30' }) } };
  const fetchPage = async (url, { headers } = {}) => {
    const id = url.match(/identifier=(\d+)/)?.[1];
    if (!id) return { status: 200, headers: {}, body: list(['1000001', at], ['1000002', at], ['1000003', at], ['1000004', 'Mon, 14 Dec 2026 09:00:00 GMT']) };
    asked.push([id, headers['If-None-Match']]);
    return pages[id];
  };
  const out = await sachet.read({ ...row, etag: '1000002=old=' }, { now: NOW, fetchPage });
  assert.deepEqual(asked, [['1000001', undefined], ['1000002', '"old="'], ['1000003', undefined]], 'old warnings are not read');
  assert.deepEqual(out.map((i) => i.externalId), ['1000001']);
  assert.deepEqual(out.withdrawnIds, ['1000003', '1000009']);
  assert.equal(out.cache.etag, '1000001=new=;1000002=old=');
});

test('gdelt: leads are marked as not publishable; pictures and repeats are not kept', () => {
  const a = (o) => ({ url: 'https://news.example/a?utm_source=x', title: 'Metro  timings change', seendate: '20261224T101500Z', socialimage: 'https://news.example/p.jpg', ...o });
  const g = { key: 'gdelt_noida', state: 'Uttar Pradesh', district: 'Gautam Buddha Nagar' };
  const out = gdelt.parse(JSON.stringify({ articles: [a(), a({ url: 'https://other.example/b' }), a({ title: 'No date', seendate: 'soon' }), a({ title: 'Plain', url: 'http://news.example/' })] }), g);
  assert.equal(out.length, 1);
  assert.deepEqual(validateItem(out[0], new Date(NOW)), []);
  assert.equal(out[0].permissionState, 'blocked');
  assert.equal(out[0].sourceUrl, 'https://news.example/a');
  assert.ok(!JSON.stringify(out).includes('p.jpg'));
  assert.deepEqual(gdelt.parse('{}', g), []);
  assert.throws(() => gdelt.parse('Please limit requests to one every 5 seconds', g), /Please limit/);
});

test('gdelt: a refusal fails the run and keeps the waiting time', async () => {
  await assert.rejects(gdelt.read({ feed_url: 'x' }, { gap: 0, fetchPage: async () => ({ status: 429, headers: { 'retry-after': '60' }, body: '' }) }), (e) => e.retryAfter === 60);
});

test('west bengal: the date and time styles its pages really use', () => {
  const d = (t) => { const x = wb.daysIn(t); return x && `${x.start} ${x.end}`; };
  assert.equal(d('২৫ ডিসেম্বর ২০২৬'), '2026-12-25 2026-12-25');
  assert.equal(d('৮-১০ ডিসেম্বর, ২০২৬ । সন্ধ্যে ৫:৩০ টায়'), '2026-12-08 2026-12-10');
  assert.equal(d('২৫ ও ২৬ জুলাই ২০২৬ । সকাল ১০ টা'), '2026-07-25 2026-07-26');
  assert.equal(d('৩ সেপ্টেম্বর - ৬ সেপ্টেম্বর , ২০২৬'), '2026-09-03 2026-09-06');
  assert.equal(d('2 - 30 November, 2026 । 11am Onwards'), '2026-11-02 2026-11-30');
  assert.equal(d('৩০ ডিসেম্বর - ২ জানুয়ারি ২০২৭'), '2026-12-30 2027-01-02');
  for (const t of ['', 'শীঘ্রই', '২৫ ডিসেম্বর', '৩১ জুন ২০২৬']) assert.equal(d(t), null, t);
  assert.deepEqual(['বিকেল ৫টা', 'সন্ধ্যে ৫:৩০ টায়', 'সকাল ১০টা', 'দুপুর ১টা', 'দুপুর ১২টা', '11am Onwards', 'বিকেল ৫.৩০টা', '১১:৩০ মিনিট'].map(wb.timeIn), ['17:00', '17:30', '10:00', '13:00', '12:00', '11:00', '17:30', null]);
});

test('west bengal: only dated, coming programmes; the picture is left out and a person sets the place', async () => {
  const block = (id, title, when, where) => `<div class="upcoming_event_blocks"><img src="https://icad.wb.gov.in/p.jpeg"><h5>${title}</h5><div class="date_div"><i></i> ${when} </div><div class="venue_div"><i></i> ${where} </div><a href="https://icad.wb.gov.in/events/upcoming-events/${id}">View More</a></div>`;
  const page = (...b) => `<h2><strong>Upcoming Events</strong></h2>${b.join('')}`;
  const out = await wb.read({ now: NOW, get: async () => page(block(53, 'সুশাসন দিবস', '২৫ ডিসেম্বর ২০২৬', 'সেবা ভবন সভাঘর । বিকেল ৫টা'), block(54, 'পূজা সংখ্যা', '', 'প্রকাশনায়'), block(55, 'Old', '২ অক্টোবর , ২০২৬', 'x')) });
  assert.equal(out.length, 1);
  assert.deepEqual(validateItem(out[0], new Date(NOW)), []);
  assert.equal(out[0].normalized.event_start, '2026-12-25T11:30:00.000Z');
  assert.equal(out[0].normalized.needs_review, true);
  assert.ok(!JSON.stringify(out).includes('jpeg'));
  assert.deepEqual(await wb.read({ now: NOW, get: async () => page() }), []);
  await assert.rejects(wb.read({ get: async () => '<html>maintenance</html>' }), /layout/);
});

const biharRow = (n, date, title, pdf = `/file_2/FileUpload/2026/Dec/x/${n}.pdf`) => `<tr class="grid-row" data-id="${pdf}"><td class="text-center">
 1 </td><td>${date}</td><td>${n}</td><td>${title}</td><td><a href='${pdf}' target='_blank'><img /></a></td></tr>`;
const biharPage = (...rows) => `<table id="other"></table><table id="GridView1"><tr><th>Date</th></tr>${rows.join('')}</table>`;

test('bihar press: recent headlines wait for a person; tributes, old and unreadable rows are left out', async () => {
  const page = biharPage(biharRow(884, '22 Dec 2026', 'ट्रक ड्राइवर के बच्चों को छात्रवृत्ति &amp; मेला'), biharRow(885, '23 Dec 2026', 'जयंती पर नमन किया'), biharRow(700, '01 Dec 2026', 'पुराना'),
    biharRow(886, '26 Dec 2026', 'भविष्य'), biharRow(887, '23/12/2026', 'तारीख'), biharRow(888, '23 Dec 2026', 'बाहर', 'https://evil.example/a.pdf'));
  const items = await bihar.read({ now: NOW, get: async () => page });
  assert.deepEqual(items.map((i) => i.externalId), ['2026-884']);
  const [i] = items;
  assert.deepEqual(validateItem(i, new Date(NOW)), []);
  assert.match(i.normalized.highlight, /छात्रवृत्ति & मेला\nPublished 2026-12-22\nSource: Information/);
  assert.deepEqual([i.normalized.needs_review, i.regionScope, i.sourceUrl], [true, 'state', 'https://betastate.bihar.gov.in/file_2/FileUpload/2026/Dec/x/884.pdf']);
});

test('bihar press: an empty page is tried again, then reported as a failure', async () => {
  const pages = ['<html></html>', biharPage(biharRow(1, '24 Dec 2026', 'सूचना'))];
  assert.equal((await bihar.read({ now: NOW, waitMs: 0, get: async () => pages.shift() })).length, 1);
  await assert.rejects(bihar.read({ now: NOW, waitMs: 0, get: async () => '<html></html>' }), /without the list/);
});

// Adapters added for the Karnataka/Kerala supply work. Fixtures are trimmed copies of pages read 2026-12-23.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ingest } from './contract.mjs';
import { toImport } from './export.mjs';
import * as asap from './sources/asap-kerala.mjs';
import * as bic from './sources/bic.mjs';
import * as districts from './sources/kerala-districts.mjs';
import * as psc from './sources/kerala-psc.mjs';
import * as technopark from './sources/technopark.mjs';

const NOW = new Date('2026-12-23T06:00:00Z');
const job = (o = {}) => ({ id: 1, job_title: 'Data Analyst', closing_date: '2027-01-10', posted_date: '2026-12-22', company: { company: 'Acme Labs' }, ...o });

test('technopark: needs a closing date, skips jobs about to close, at most three per employer', async () => {
  assert.equal(technopark.mapJob(job({ closing_date: null })), null);
  const data = [1, 2, 3, 4].map((id) => job({ id })).concat(job({ id: 9, closing_date: '2026-12-24', company: { company: 'Other' } }));
  const items = await technopark.read({ now: NOW, get: async () => JSON.stringify({ data, last_page: 1 }) });
  assert.deepEqual(items.map((i) => i.externalId), ['1', '2', '3']);
  assert.equal(items[0].expiresAt, '2027-01-10T18:29:59.000Z');
  await assert.rejects(technopark.read({ now: NOW, get: async () => '{}' }), /malformed/);
});

test('asap kerala: only open courses with a readable closing date', async () => {
  const li = (status, closes) => `<li class="course-item"><span>${status}</span><a class="title" href="https://asapkerala.gov.in/course/x/">Drone Pilot</a><label>Application Closes:</label> ${closes} <br></li>`;
  assert.equal(asap.parseDate('1 Jan, 2027'), '2027-01-01');
  assert.equal(asap.parseDate('soon'), null);
  const items = await asap.read({ get: async () => li('Applications Open', '9 Jan, 2027') + li('Closed', '9 Jan, 2027') + li('Applications Open', 'soon') });
  assert.equal(items.length, 1);
  assert.equal(items[0].normalized.tag, 'learn');
  assert.equal(items[0].normalized.needs_review, true);
});

test('bic: keeps IST times and skips events held elsewhere', () => {
  const e = { id: 5, url: 'https://bangaloreinternationalcentre.org/event/a/', title: 'A &amp; B', start_date: '2027-01-05 18:30:00', end_date: '2027-01-05 20:00:00', venue: { venue: 'Bangalore International Centre' } };
  assert.equal(bic.mapEvent(e).normalized.event_start, '2027-01-05T13:00:00.000Z');
  assert.equal(bic.mapEvent(e).normalized.title, 'A & B');
  assert.equal(bic.mapEvent({ ...e, venue: { venue: 'Town Hall' } }), null);
  assert.equal(bic.mapEvent({ ...e, start_date: null }), null);
});

test('kerala districts: Malayalam dates roll into the new year; tenders and undated notices are dropped', () => {
  assert.equal(districts.lastDate('അപേക്ഷ ജനുവരി 5 വരെ', '2026-12-22'), '2027-01-05');
  assert.equal(districts.lastDate('അഭിമുഖം 28.12.2026 ന്', '2026-12-22'), '2026-12-28');
  assert.equal(districts.lastDate('ഡിസംബർ 1 ന് നടന്നു', '2026-12-22'), null);
  const card = { id: '1', url: 'https://pressrelease.kerala.gov.in/readpradesika/x', date: '2026-12-22', title: 'താത്കാലിക നിയമനം', body: 'അഭിമുഖം ജനുവരി 5 ന്.' };
  const item = districts.mapCard(card, 'Kollam', NOW);
  assert.equal(item.normalized.tag, 'job');
  assert.equal(item.normalized.needs_review, undefined);
  assert.equal(item.regionScope, 'district');
  assert.equal(districts.mapCard({ ...card, body: 'അപേക്ഷ ജനുവരി 5 വരെ. അഭിമുഖം ജനുവരി 9 ന്.' }, 'Kollam', NOW).normalized.needs_review, true);
  assert.equal(districts.mapCard({ ...card, title: 'ടെൻഡർ ക്ഷണിച്ചു' }, 'Kollam', NOW), null);
  assert.equal(districts.mapCard({ ...card, body: 'ഉടൻ' }, 'Kollam', NOW), null);
});

test('kerala psc: separate vacancies, hyphenated names stay whole, reserved notices say so', () => {
  const posts = psc.parsePosts(
    '<a href="/sites/a.pdf">Clerk - Kerala State Co-operative Bank (Cat.No.12/2026)</a>' +
    '<a href="/sites/b.pdf">Driver (I NCA-SC) - Police (Cat.No.13/2026)</a><a href="/sites/c.pdf">General conditions</a>');
  assert.deepEqual(posts.map((p) => [p.post, p.dept, p.reserved]), [['Clerk', 'Kerala State Co-operative Bank', false], ['Driver', 'Police', true]]);
  const row = { lastDate: '2027-01-14' };
  assert.match(psc.mapPost(posts[1], row).normalized.title, /reserved vacancy, 13\/2026/);
  assert.notEqual(psc.mapPost(posts[0], row).externalId, psc.mapPost(posts[1], row).externalId);
});

test('export: admin import shape keeps source, dates, attribution and never asks for a guessed pin', async () => {
  const { rows } = await ingest([technopark.mapJob(job())], { dryRun: true, now: NOW, runId: 'r', log: () => {} });
  const out = toImport(rows[0]);
  assert.deepEqual([out.id, out.type, out.category], ['technopark:1', 'job', 'job']);
  assert.ok(out.lat > 8.5 && out.lng > 76.8 && !('find_location' in out)); // fixed office
  const elsewhere = toImport({ ...rows[0], normalized: { ...rows[0].normalized, hood_id: 'Some hall, Kollam' } });
  assert.deepEqual([elsewhere.lat, elsewhere.find_location], [null, false]);
  assert.equal(out.source_url, 'https://technopark.in/job-details/1');
  assert.ok(out.expires_at && out.attribution && out.license);
  assert.ok(!('review_status' in out));
});

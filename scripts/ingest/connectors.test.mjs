// Partner sheet, event calendar and fixtures connectors (offline).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateItem } from './contract.mjs';
import { feedDate, toItem } from './sources/generic-feed.mjs';
import { parse as parseFixtures, season } from './sources/openfootball.mjs';
import { parseCsv, parseIcs, parseSheet, sheetCsvUrl, zoned } from './sources/structured.mjs';

const NOW = Date.parse('2027-01-01T00:00:00Z');
const row = (over = {}) => ({ key: 'turf_one', name: 'Turf One', adapter: 'sheet', homepage: 'https://turf.example/', state: 'Kerala', allowed_tags: ['game'], permitted_fields: ['description'], adapter_config: {}, license: 'Written permission', ...over });
const sheet = (lines) => parseSheet(['id,category,title,description,location,lat,lng,starts_at,ends_at,expires_at,source_url,status,phone', ...lines].join('\r\n'));

test('csv: quotes, commas and line breaks inside a cell', () => {
  assert.deepEqual(parseCsv('﻿a,"b, ""c""\nd"\r\n\r\n1,'), [['a', 'b, "c"\nd'], ['1', '']]);
});

test('sheet: a complete row becomes a valid item; unknown columns are never stored', () => {
  const [r] = sheet(['m1,sports,Sunday 5s,"Bring boots, water",Turf One,9.98,76.28,2027-01-10 18:30,2027-01-10 20:00,,,,98470 12345']);
  const i = toItem(r, row());
  assert.deepEqual(validateItem(i, new Date(NOW)), []);
  assert.equal(i.normalized.tag, 'game');
  assert.equal(i.normalized.event_start, '2027-01-10T13:00:00.000Z');
  assert.equal(i.locationPrecision, 'venue');
  assert.equal(i.sourceUrl, 'https://turf.example/');
  assert.ok(!JSON.stringify(i).includes('98470'));
});

test('sheet: a last date covers its whole day; unclear dates and categories wait for a person', () => {
  const [a, b, c] = sheet(['1,offers,Half price,,,,,,,2027-01-10,,,', '2,sports,Match,,,,,10/01/2027 18:00,,2027-01-10,,,', '3,wrestling,Bout,,,,,2027-01-09,,,,,']);
  assert.equal(toItem(a, row()).expiresAt, '2027-01-10T18:29:59.000Z');
  assert.equal(feedDate('10/01/2027 18:00'), null);
  assert.match(toItem(b, row()).normalized.review_reason, /unreadable date: start/);
  assert.match(toItem(c, row()).normalized.review_reason, /unknown category/);
  assert.throws(() => parseSheet('name,when\nx,y'), /column names/);
});

test("the owner's saved position is used only for rows without their own place", () => {
  const place = { name: 'Turf One, Kochi', lat: 9.98, lng: 76.28 };
  const [a, b] = sheet(['1,sports,Here,,,,,2027-01-10 18:00,,,,,', '2,sports,Away,,Other ground,,,2027-01-10 18:00,,,,,']);
  assert.equal(toItem(a, row({ adapter_config: { place } })).normalized.lat, 9.98);
  assert.equal(toItem(b, row({ adapter_config: { place } })).normalized.lat, null);
});

test('sheet addresses as people share them', () => {
  const id = '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms';
  assert.equal(sheetCsvUrl(`https://docs.google.com/spreadsheets/d/${id}/edit?usp=sharing#gid=7`), `https://docs.google.com/spreadsheets/d/${id}/gviz/tq?tqx=out:csv&headers=1&gid=7`);
  assert.equal(sheetCsvUrl('https://club.example/list.csv'), 'https://club.example/list.csv');
});

const ics = (...events) => parseIcs(`BEGIN:VCALENDAR\r\n${events.map((e) => `BEGIN:VEVENT\r\n${e.join('\r\n')}\r\nEND:VEVENT\r\n`).join('')}END:VCALENDAR`, NOW);

test('calendar: zones, folded lines, escapes, all-day and past events', () => {
  const out = ics(
    ['UID:a', 'SUMMARY:Run\\, walk', ' & talk', 'DTSTART;TZID=Asia/Kolkata:20270110T063000', 'DTEND;TZID=Asia/Kolkata:20270110T080000', 'GEO:9.98;76.28', 'BEGIN:VALARM', 'DESCRIPTION:Alarm', 'END:VALARM'],
    ['UID:b', 'SUMMARY:Fair', 'DTSTART;VALUE=DATE:20270115', 'DTEND;VALUE=DATE:20270117'],
    ['UID:c', 'SUMMARY:Old', 'DTSTART:20261201T100000Z', 'DTEND:20261201T110000Z'],
    ['UID:d', 'SUMMARY:Off', 'DTSTART:20270120T100000Z', 'DTEND:20270120T110000Z', 'STATUS:CANCELLED']);
  assert.deepEqual(out.map((e) => e.id), ['a', 'b', 'd']);
  assert.equal(out[0].title, 'Run, walk& talk');
  assert.equal(out[0].start, '2027-01-10T01:00:00.000Z');
  assert.equal(out[0].description, '');
  assert.equal(out[1].end, '2027-01-16T18:29:59.000Z', 'the end date itself is not part of the event');
  assert.equal(out[2].status, 'CANCELLED');
});

test('calendar: a weekly class gives its next date; skipped, moved and finished dates are respected', () => {
  const weekly = (rule, ...more) => ['UID:w', 'SUMMARY:Yoga', 'DTSTART;TZID=Asia/Kolkata:20261207T070000', 'DTEND;TZID=Asia/Kolkata:20261207T080000', `RRULE:${rule}`, ...more];
  assert.equal(ics(weekly('FREQ=WEEKLY;BYDAY=MO,WE'))[0].start, '2027-01-04T01:30:00.000Z');
  assert.equal(ics(weekly('FREQ=WEEKLY;BYDAY=MO,WE', 'EXDATE;TZID=Asia/Kolkata:20270104T070000'))[0].start, '2027-01-06T01:30:00.000Z');
  assert.equal(ics(weekly('FREQ=WEEKLY;INTERVAL=2'))[0].start, '2027-01-04T01:30:00.000Z');
  assert.equal(ics(weekly('FREQ=WEEKLY;COUNT=2')).length, 0);
  assert.equal(ics(weekly('FREQ=WEEKLY;UNTIL=20261231')).length, 0);
  assert.equal(ics(weekly('FREQ=MONTHLY;BYDAY=1MO')).length, 0, 'an unknown rule is not guessed');
});

test('zones with summer time', () => {
  assert.equal(zoned(2027, 1, 2, 15, 0, 0, 'Europe/London'), '2027-01-02T15:00:00.000Z');
  assert.equal(zoned(2027, 4, 3, 15, 0, 0, 'Europe/London'), '2027-04-03T14:00:00.000Z');
  assert.equal(zoned(2027, 1, 2, 15, 0, 0, 'Not/AZone'), null);
});

test('fixtures: only the next days, with a known kick-off, in Indian time', () => {
  const m = (date, over = {}) => ({ round: 'Matchday 20', date, time: '15:00', team1: 'Arsenal FC', team2: 'AFC Bournemouth', ...over });
  const out = parseFixtures(JSON.stringify({ matches: [m('2027-01-02'), m('2027-01-02', { time: undefined }), m('2027-01-02', { score: { ft: [1, 0] } }), m('2027-02-02'), m('2026-12-30')] }), NOW);
  assert.equal(out.length, 1);
  assert.equal(out[0].normalized.title, 'Premier League: Arsenal v Bournemouth');
  assert.match(out[0].normalized.highlight, /8:30 pm \(India time\)/);
  assert.deepEqual(validateItem(out[0], new Date(NOW)), []);
  assert.equal(season(Date.parse('2027-05-01')), '2026-27');
  assert.equal(season(Date.parse('2027-08-01')), '2027-28');
});

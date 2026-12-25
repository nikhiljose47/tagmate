// Cricsheet, USGS, dated web lists and short announcements (offline).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { validateItem } from './contract.mjs';
import { mapMatch, unzipJson } from './sources/cricsheet.mjs';
import { feedDate, parseFeed, parseHtmlList, toItem, wanted } from './sources/generic-feed.mjs';
import { parse as parseQuakes } from './sources/usgs.mjs';

const NOW = Date.parse('2026-12-25T06:00:00Z');
const row = (over = {}) => ({ key: 'x_press', name: 'X', adapter: 'rss', homepage: 'https://x.example/', feed_url: 'https://x.example/list', allowed_tags: ['notice'], permitted_fields: ['description'], ttl_hours: 48, license: 'terms', attribution_text: 'Source: X', adapter_config: { announce: true }, ...over });

function zip(name, text) {
  const raw = zlib.deflateRawSync(text); const n = Buffer.from(name);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(n.length, 26);
  const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(raw.length, 20); c.writeUInt16LE(n.length, 28);
  const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(1, 10); e.writeUInt32LE(30 + n.length + raw.length, 16);
  return Buffer.concat([local, n, raw, c, n, e]);
}
const match = (over = {}) => ({ info: { teams: ['Sri Lanka', 'India'], team_type: 'international', gender: 'male', match_type: 'ODI', dates: ['2026-12-19'], venue: 'Narendra Modi Stadium, Ahmedabad',
  event: { name: 'Sri Lanka tour of India', match_number: 3 }, outcome: { winner: 'India', by: { wickets: 9 } }, player_of_match: ['Shubman Gill'], ...over } });

test('cricket: a zipped match becomes a dated result, never a live score', () => {
  const [f] = unzipJson(zip('1529237.json', JSON.stringify(match())));
  const i = mapMatch('1529237', JSON.parse(f.text), NOW);
  assert.deepEqual(validateItem(i, new Date(NOW)), []);
  assert.equal(i.normalized.title, 'Result, 19 December 2026: India beat Sri Lanka by 9 wickets');
  assert.equal(i.expiresAt, '2026-12-26T18:29:59.000Z');
  assert.doesNotMatch(JSON.stringify(i), /live/i);
  assert.throws(() => unzipJson(Buffer.from('<html>not a zip</html>')), /not a ZIP/);
  assert.throws(() => unzipJson(zip('a.json', 'x'.repeat(5000)), { maxFile: 100 }));
});

test('cricket: women, draws, Indian tournaments; old and foreign matches are left out', () => {
  assert.match(mapMatch('1', match({ gender: 'female', outcome: { winner: 'India', by: { runs: 1 } } }), NOW).normalized.title, /India Women beat Sri Lanka Women by 1 run$/);
  assert.match(mapMatch('1', match({ outcome: { result: 'draw' } }), NOW).normalized.title, /drew$/);
  assert.match(mapMatch('1', match({ outcome: { winner: 'India', by: { innings: 1, runs: 12 } } }), NOW).normalized.title, /by an innings and 12 runs$/);
  assert.ok(mapMatch('1', match({ teams: ['Kerala', 'Goa'], team_type: 'club', event: { name: 'Ranji Trophy' }, outcome: { winner: 'Goa' } }), NOW));
  assert.equal(mapMatch('1', match({ teams: ['Mali', 'Gambia'] }), NOW), null);
  assert.equal(mapMatch('1', match({ dates: ['2026-12-10'] }), NOW), null);
});

test('earthquakes: near India, reviewed, dated; a deleted one is taken back', () => {
  const q = (id, over = {}, c = [76.3, 32.2, 10]) => ({ id, properties: { mag: 5, place: '9 km N of Dharamsala, India', time: NOW - 3600_000, url: 'https://earthquake.usgs.gov/earthquakes/eventpage/x', type: 'earthquake', status: 'reviewed', ...over }, geometry: { coordinates: c } });
  const items = parseQuakes(JSON.stringify({ features: [q('a'), q('b', {}, [140, 35, 10]), q('c', { status: 'deleted' }), q('d', { place: '3 km S of Kodari, Nepal' })] }), NOW);
  assert.deepEqual(items.map((i) => [i.externalId, i.regionScope]), [['a', 'national'], ['d', 'international']]);
  assert.deepEqual(items.withdrawnIds, ['c']);
  assert.ok(items[0].normalized.needs_review);
  assert.deepEqual(validateItem(items[0], new Date(NOW)), []);
});

test('web lists: title, link and date of each row', () => {
  const page = (rows, over) => parseHtmlList(rows, row({ adapter: 'html_list', adapter_config: { row: '<tr', link: '/post/', ...over } }));
  const [a] = page('<table><tr><th>Subject</th></tr><tr><td><a class="x" href="/post/a-b">Workshop on &amp; good governance</a></td><td><span>24 Dec 2026</span><span>24 December 2026</span></td></tr></table>');
  assert.deepEqual(a, { title: 'Workshop on & good governance', url: 'https://x.example/post/a-b', published: '2026-12-24' });
  const [b] = page('<li><a href="/post/ev" data-content="x">25 EV scooters</a><small>Dated: 22<sup>nd</sup> Dec 26 2:32 PM</small></li>', { row: '<li>' });
  assert.equal(b.published, '2026-12-22');
  const [c] = page('<tr><strong>Press Release </strong><i>-20 Dec 2026</i><a href="/media/press-info?name=P&id=9">View</a></tr>', { link: 'press-info?', title: 'strong' });
  assert.deepEqual([c.title, c.url, c.published], ['Press Release', 'https://x.example/media/press-info?name=P&id=9', '2026-12-20']);
  assert.throws(() => page('<html>moved</html>'), /no rows/);
});

test('announcements: short, with author and source; terms can forbid any added text', () => {
  const xml = `<rss><item><title>A new telescope</title><link>https://x.example/1</link><dc:creator><![CDATA[Asha Rao]]></dc:creator><pubDate>Thu, 24 Dec 2026 17:00:00</pubDate><description>${'First sentence here. '.repeat(40)}</description></item></rss>`;
  const [r] = parseFeed(xml);
  const i = toItem(r, row({ adapter_config: { announce: true, byline: true, scope: 'international' } }));
  assert.ok(i.normalized.highlight.length < 420);
  assert.match(i.normalized.highlight, /\nBy Asha Rao\n?/);
  assert.equal(i.attribution, 'Source: X (by Asha Rao)');
  assert.equal(i.regionScope, 'international');
  assert.equal(i.normalized.country, null);
  assert.equal(i.expiresAt, '2026-12-26T11:30:00.000Z', 'no zone means Indian time; news lasts 48 hours');
  assert.equal(toItem(r, row({ permitted_fields: [] })).normalized.highlight, 'A new telescope');
  assert.equal(feedDate('Thu, 24 Dec 2026 17:00:00 GMT'), '2026-12-24T17:00:00.000Z');
});

test('skip words match whole words only', () => {
  const cfg = { skip: ['auction', 'vrr'] };
  assert.ok(!wanted({ title: 'Government Stock - Full Auction Results' }, cfg));
  assert.ok(wanted({ title: 'RBI Bulletin - December 2026' }, cfg));
  assert.ok(wanted({ title: 'Auctioneers meet' }, cfg));
  assert.ok(!wanted({ title: 'Other' }, { only: ['bulletin'] }));
});

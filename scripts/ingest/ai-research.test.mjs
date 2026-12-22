// AI research adapter tests (no network, no API key): fake Claude client.
//   node --test scripts/ingest/ai-research.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as ai from './sources/ai-research.mjs';
import { validateItem } from './contract.mjs';

const region = { key: 'kerala', name: 'Kerala', state: 'Kerala', cities: 'Kochi, Thiruvananthapuram', items_per_day: 10 };
const now = new Date('2026-12-22T00:00:00Z');
const row = {
  type: 'event', title: 'Cochin Carnival', description: 'Year-end celebrations in Fort Kochi.',
  location: 'Fort Kochi, Kochi, Kerala', state: 'Kerala', lat: null, lng: null,
  starts_at: '2026-12-28T18:00:00+05:30', ends_at: '2027-01-01T23:59:00+05:30', expires_at: null,
  source_url: 'https://cochincarnival.org/', link: null, attribution: 'Cochin Carnival',
};

test('maps a research row to a valid pending item', () => {
  const it = ai.mapResearchItem(row, region, now);
  assert.equal(it.source, 'ai_research');
  assert.equal(it.normalized.tag, 'event');
  assert.equal(it.normalized.region, 'kerala');
  assert.equal(it.expiresAt, '2027-01-01T18:29:00.000Z', 'events expire at their end');
  assert.match(it.attribution, /AI research/);
  assert.equal(it.externalId.length, 64);
  assert.deepEqual(validateItem(it, now), []);
  assert.equal(ai.mapResearchItem(row, region, now).externalId, it.externalId, 'stable id → reruns dedupe');
});

test('rejects unusable rows and sanitizes text', () => {
  assert.equal(ai.mapResearchItem({ ...row, type: 'gossip' }, region, now), null);
  assert.equal(ai.mapResearchItem({ ...row, source_url: 'http://insecure.example' }, region, now), null);
  assert.equal(ai.mapResearchItem({ ...row, title: '' }, region, now), null);
  const it = ai.mapResearchItem({ ...row, title: '<b>Fest</b>', link: 'javascript:alert(1)', lat: 999 }, region, now);
  assert.ok(!it.normalized.title.includes('<'));
  assert.equal(it.normalized.product_link, null);
  assert.equal(it.normalized.lat, null);
});

test('defaults and caps expiry', () => {
  const noDates = ai.mapResearchItem({ ...row, type: 'scheme', starts_at: null, ends_at: null }, region, now);
  assert.equal(Date.parse(noDates.expiresAt) - now.getTime(), 14 * 864e5);
  const far = ai.mapResearchItem({ ...row, type: 'job', starts_at: null, ends_at: null, expires_at: '2030-01-01' }, region, now);
  assert.equal(Date.parse(far.expiresAt) - now.getTime(), 90 * 864e5);
});

test('extracts the JSON array from fenced or chatty output', () => {
  assert.equal(ai.extractJsonArray('Here you go:\n```json\n[{"a":1}]\n```').length, 1);
  assert.throws(() => ai.extractJsonArray('sorry, nothing found'));
});

function fakeClient(replies) {
  const calls = [];
  return {
    calls,
    beta: { messages: { stream: (params) => { calls.push(structuredClone(params)); const m = replies.shift(); return { finalMessage: async () => m }; } } },
  };
}
const msg = (stop, text, searches = 2) => ({
  stop_reason: stop,
  content: [{ type: 'server_tool_use', id: 's1', name: 'web_search', input: {} }, ...(text ? [{ type: 'text', text }] : [])],
  usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, server_tool_use: { web_search_requests: searches } },
});

test('researchRegion resumes pause_turn, sums usage and sends web search config', async () => {
  const client = fakeClient([msg('pause_turn', null), msg('end_turn', JSON.stringify([row]))]);
  const out = await ai.researchRegion(client, region, { today: '2026-12-22', exclude: ['https://old.example/'] });
  assert.equal(out.rows.length, 1);
  assert.equal(client.calls.length, 2);
  assert.equal(client.calls[1].messages.at(-1).role, 'assistant', 'paused turn sent back');
  const p = client.calls[0];
  assert.equal(p.model, 'claude-opus-5-5');
  assert.equal(p.fallbacks, 'default');
  assert.equal(p.tools[0].type, 'web_search_20260209');
  assert.equal(p.tools[0].user_location.region, 'Kerala');
  assert.match(p.messages[0].content, /old\.example/);
  assert.deepEqual(out.usage, { input_tokens: 2000, output_tokens: 1000, cache_read_input_tokens: 0, web_searches: 4 });
  assert.equal(Math.round(ai.estimateUsd(out.usage) * 1000) / 1000, 0.068);
});

test('researchRegion surfaces refusals and truncation', async () => {
  await assert.rejects(ai.researchRegion(fakeClient([{ ...msg('refusal', ''), stop_details: { category: 'cyber' } }]), region, { today: 'x' }), /refused/);
  await assert.rejects(ai.researchRegion(fakeClient([msg('max_tokens', '[')]), region, { today: 'x' }), /max_tokens/);
});

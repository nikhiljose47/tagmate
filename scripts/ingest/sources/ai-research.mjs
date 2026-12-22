// AI research adapter: Claude + server-side web search finds current local
// items (events, jobs, offers, schemes, notices, civic alerts) per region.
// Output is mapped to the shared NormalizedItem contract and goes to
// public.ingested_items as PENDING; nothing is published without review.
import crypto from 'node:crypto';
import { cleanText, safeHttpsUrl, isoOrNull } from '../contract.mjs';

export const SOURCE = 'ai_research';
export const MODEL = 'claude-opus-5-5';
export const LICENSE = 'Fact summary; link to source';

// Content type → Todbook category (tag).
export const TYPE_TAG = { event: 'event', job: 'job', business: 'biz', scheme: 'notice', gov: 'notice', civic: 'alert' };

// Stable instructions (kept identical across regions so they cache).
export const SYSTEM = `You research local content for Todbook, a location-based community app in India.
Use web search to find CURRENT and UPCOMING items for the region you are given:
- event: concerts, festivals, exhibitions, fairs, workshops, sports, cultural events
- job: real job openings and recruitment drives
- business: genuine local offers or new openings
- scheme: government welfare schemes people can apply for now
- gov: official notices (exams, deadlines, office announcements)
- civic: water/power cuts, road closures, traffic diversions, health camps, transport changes

Rules:
1. Every item must come from a real https page you actually found in search results; put that exact page in source_url. Prefer official or organizer pages over aggregators. Never invent items, dates or links; leave an item out if unsure.
2. Only items still valid after today. Skip finished or expired ones.
3. Write title and description in your own words: factual, no copied paragraphs, no HTML, no emojis. Title at most 100 characters; description 1-3 sentences, at most 400 characters.
4. location: specific place + city + state. Give lat/lng only if confident, else null.
5. Dates in ISO 8601 with +05:30. Events: starts_at and ends_at. Others: expires_at = last relevant date; if unknown, 14 days from today.
6. image_urls: always [] (image rights are reviewed separately).
7. attribution: the publisher's name. No political campaigning, gambling/alcohol promotions, or personal data about private people.
8. Mix types; favour items that matter to many residents.

Your final message must be ONLY a JSON array (no prose, no code fences) of objects with exactly these keys:
type, title, description, location, state, lat, lng, starts_at, ends_at, expires_at, source_url, link, attribution.
type is one of event, job, business, scheme, gov, civic. Use null for unknown values.`;

export function regionPrompt(region, today, exclude = []) {
  const avoid = exclude.length ? `\nAlready collected (do not repeat these source URLs):\n${exclude.slice(0, 60).join('\n')}` : '';
  return `Region: ${region.name} (state: ${region.state}). Focus cities: ${region.cities || region.name}.
Today is ${today}. Find up to ${region.items_per_day ?? 12} items for this region.${avoid}`;
}

/** Pulls the JSON array out of the model's final text (tolerates fences/prose). */
export function extractJsonArray(text) {
  const t = String(text ?? '').replace(/```(?:json)?/g, '');
  const start = t.indexOf('[');
  const end = t.lastIndexOf(']');
  if (start < 0 || end <= start) throw new Error('no JSON array in response');
  const arr = JSON.parse(t.slice(start, end + 1));
  if (!Array.isArray(arr)) throw new Error('response is not an array');
  return arr;
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Maps one research row to a NormalizedItem, or null if unusable. */
export function mapResearchItem(r, region, now = new Date()) {
  const tag = TYPE_TAG[String(r?.type ?? '').toLowerCase()];
  const sourceUrl = safeHttpsUrl(r?.source_url);
  const title = cleanText(r?.title, 200);
  if (!tag || !sourceUrl || !title) return null;
  const startsAt = isoOrNull(r.starts_at);
  const endsAt = isoOrNull(r.ends_at);
  const day = 864e5;
  let expiresAt = isoOrNull(r.expires_at) ?? endsAt
    ?? (startsAt ? new Date(Date.parse(startsAt) + day).toISOString() : new Date(now.getTime() + 14 * day).toISOString());
  const cap = now.getTime() + 90 * day; // never keep an AI item around longer than ~3 months
  if (Date.parse(expiresAt) > cap) expiresAt = new Date(cap).toISOString();
  const lat = num(r.lat), lng = num(r.lng);
  return {
    source: SOURCE,
    externalId: crypto.createHash('sha256').update(`${sourceUrl}\u0000${title.toLowerCase()}`).digest('hex'),
    sourceUrl,
    expiresAt,
    attribution: `${cleanText(r.attribution, 150) || new URL(sourceUrl).hostname} (found by AI research)`,
    license: LICENSE,
    normalized: {
      title,
      highlight: cleanText(r.description, 2000) || title,
      tag,
      lat: lat != null && Math.abs(lat) <= 90 ? lat : null,
      lng: lng != null && Math.abs(lng) <= 180 ? lng : null,
      hood_id: cleanText(r.location, 300) || null,
      state: cleanText(r.state, 100) || region.state,
      country: 'India',
      event_start: startsAt,
      event_end: endsAt,
      product_link: safeHttpsUrl(r.link) ?? null,
      region: region.key,
    },
  };
}

/**
 * One region: Claude researches with web search; resumes pause_turn.
 * `client` is an Anthropic SDK client (injected for tests).
 * Returns { rows, usage, stop }.
 */
export async function researchRegion(client, region, { today, exclude = [], maxSearches = 8, maxContinues = 4 } = {}) {
  const messages = [{ role: 'user', content: regionPrompt(region, today, exclude) }];
  const usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, web_searches: 0 };
  let message;
  for (let turn = 0; turn <= maxContinues; turn++) {
    const stream = client.beta.messages.stream({
      model: MODEL,
      max_tokens: 32000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium' },
      cache_control: { type: 'ephemeral' },
      system: SYSTEM,
      tools: [{
        type: 'web_search_20260209',
        name: 'web_search',
        max_uses: maxSearches,
        user_location: { type: 'approximate', country: 'IN', region: region.state, city: region.cities?.split(',')[0]?.trim() || undefined, timezone: 'Asia/Kolkata' },
      }],
      messages,
    });
    message = await stream.finalMessage();
    const u = message.usage ?? {};
    usage.input_tokens += u.input_tokens ?? 0;
    usage.output_tokens += u.output_tokens ?? 0;
    usage.cache_read_input_tokens += u.cache_read_input_tokens ?? 0;
    usage.web_searches += u.server_tool_use?.web_search_requests ?? 0;
    if (message.stop_reason !== 'pause_turn') break;
    messages.push({ role: 'assistant', content: message.content });
  }
  if (message.stop_reason === 'refusal') throw new Error(`refused (${message.stop_details?.category ?? 'unknown'})`);
  if (message.stop_reason === 'pause_turn') throw new Error('still paused after max continues');
  if (message.stop_reason === 'max_tokens') throw new Error('hit max_tokens');
  const text = message.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  return { rows: extractJsonArray(text), usage, stop: message.stop_reason };
}

// Claude Opus 5.5: $4 / $20 per MTok (cache reads $0.20); web search $10 / 1k searches.
export function estimateUsd(u) {
  return ((u.input_tokens * 4 + u.cache_read_input_tokens * 0.2 + u.output_tokens * 20) / 1e6) + u.web_searches * 0.01;
}

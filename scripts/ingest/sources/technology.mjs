// Research records for the Technology arena: new arXiv preprints and new Indian journal articles from OpenAlex.
// Both publish their metadata as CC0. Only metadata is read: no paper, figure or PDF. The post says what the record says
// and what kind of record it is; it never claims a result or a peer review that the record does not state.
import { cleanText, safeHttpsUrl } from '../contract.mjs';
import { decodeEntities } from './common.mjs';
import { safeGet, shorten } from './generic-feed.mjs';

const DAY = 86400_000;
const FRESH_DAYS = 7;
export const ARXIV = 'arxiv';
export const OPENALEX = 'openalex';

const clean = (v, max) => cleanText(decodeEntities(String(v ?? '')).replace(/&amp;?/g, '&'), max).replace(/\s+/g, ' ').trim();
// Left out altogether: health claims, weapons and attacks, and money advice need an expert, not a feed.
const UNSUITABLE = /\b(cancer|tumou?rs?|patients?|clinic\w*|diseases?|diagnos\w*|medic\w*|surg\w+|health\w*|therap\w*|drugs?|pharma\w*|vaccin\w*|covid\w*|diabet\w*|brain|cardi\w*|mri|ct scans?|x-ray|lesions?|pathology|suicid\w*|weapon\w*|militar\w*|warfare|missiles?|malware|jailbreak\w*|exploit\w*|attacks?|adversarial|deepfakes?|porn\w*|stocks?|trading|crypto\w*|invest\w*|retract\w*|withdrawn)\b/i;
const FORMULA = /\$|\\[a-z]+|<\/?[a-z]+:?math/i; // unreadable as plain text
const readable = (title, text = '') => title.length >= 15 && !FORMULA.test(title) && !UNSUITABLE.test(`${title} ${text}`);
const people = (names) => (names.length > 2 ? `${names[0]}, ${names[1]} and ${names.length - 2} other${names.length > 3 ? 's' : ''}` : names.join(' and '));
const day = (iso) => new Date(iso).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });

/** Takes the first of each group, then the second, so that no field fills the list. */
function mix(items, groupOf, perGroup) {
  const groups = new Map();
  for (const i of items) { const k = groupOf(i); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); }
  return Array.from({ length: perGroup }, (_, n) => [...groups.values()].flatMap((g) => g[n] ?? [])).flat();
}

const post = (source, { id, url, title, lines, published, kind, scope, attribution, license }) => ({
  source, externalId: id, sourceUrl: url, expiresAt: new Date(Date.parse(published) + FRESH_DAYS * DAY).toISOString(),
  attribution, license, permissionState: 'source_licence', regionScope: scope, locationPrecision: 'none', sourcePublishedAt: published,
  normalized: {
    title, highlight: [title, ...lines].filter(Boolean).join('\n'), tag: 'notice', lat: null, lng: null, product_link: url,
    state: null, country: scope === 'national' ? 'India' : null, hood_id: scope === 'national' ? 'India' : 'International', topic: 'Research', research: kind,
  },
});

// ---------- arXiv: the official RSS feeds, once a day (its API host asks robots to stay away) ----------
const CATEGORIES = ['cs.AI', 'cs.CV', 'cs.RO', 'cs.LG', 'cs.GR'];

export function parseArxiv(xml, now = Date.now()) {
  if (!/<rss[\s>]/i.test(xml)) throw new Error('not an RSS feed');
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].flatMap(([, x]) => {
    const get = (n) => x.match(new RegExp(`<${n}(?:\\s[^>]*)?>([\\s\\S]*?)</${n}>`))?.[1] ?? '';
    if (get('arxiv:announce_type').trim() !== 'new') return []; // replacements and cross-listings are older papers
    const id = get('link').match(/\/abs\/([\w.-]+?)(?:v\d+)?\s*$/)?.[1];
    const title = clean(get('title'), 200); const abstract = clean(get('description'), 5000).replace(/^.*?Abstract:\s*/, '');
    const published = Date.parse(get('pubDate'));
    if (!id || !(published + FRESH_DAYS * DAY > now) || FORMULA.test(abstract) || !readable(title, abstract)) return [];
    const authors = clean(get('dc:creator'), 5000).split(/,\s+/).filter(Boolean);
    return [{ group: get('category').trim(), item: post(ARXIV, {
      id, url: `https://arxiv.org/abs/${id}`, title, published: new Date(published).toISOString(), kind: 'preprint', scope: 'international',
      lines: [authors.length ? `By ${people(authors)}` : '', shorten(abstract, 320), 'Research preprint on arXiv. It may not have been peer reviewed.'],
      attribution: 'Source: arXiv', license: 'CC0 1.0 (metadata only)',
    }) }];
  });
  return mix(items, (i) => i.group, 2).map((i) => i.item);
}

export async function readArxiv() {
  const res = await safeGet(`https://rss.arxiv.org/rss/${CATEGORIES.join('+')}`, { hosts: ['rss.arxiv.org'], timeoutMs: 60000, maxBytes: 10_000_000 });
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  return parseArxiv(res.body);
}

// ---------- OpenAlex: journal articles with an author in India, one request per run ----------
export function openAlexUrl(now = Date.now(), key = '') {
  const date = (t) => new Date(t).toISOString().slice(0, 10);
  const q = new URLSearchParams({
    filter: [`from_publication_date:${date(now - FRESH_DAYS * DAY)}`, `to_publication_date:${date(now)}`, 'primary_topic.field.id:17|22', 'authorships.countries:IN',
      'type:article', 'language:en', 'has_doi:true', 'is_retracted:false', 'primary_location.source.type:journal', 'primary_location.source.is_core:true'].join(','),
    sort: 'publication_date:desc', per_page: '50', select: 'id,doi,title,publication_date,authorships,primary_topic,primary_location',
  });
  if (key) q.set('api_key', key);
  return `https://api.openalex.org/works?${q}`;
}

export function parseOpenAlex(text, now = Date.now()) {
  const data = JSON.parse(text);
  if (!Array.isArray(data.results)) throw new Error('no list of works in the answer');
  const items = data.results.flatMap((w) => {
    const title = clean(w.title, 200); const journal = clean(w.primary_location?.source?.display_name, 150); const field = clean(w.primary_topic?.display_name, 100);
    const doi = safeHttpsUrl(w.doi); const at = Date.parse(`${w.publication_date}T00:00:00+05:30`);
    if (!doi || !journal || !(at <= now) || !(at + FRESH_DAYS * DAY > now) || !readable(title, `${journal} ${field}`)) return [];
    const arxiv = doi.match(/^https:\/\/doi\.org\/10\.48550\/arxiv\.([\w.-]+)$/i)?.[1]; // the same address as from arXiv, so it is recognised as known
    const authors = (w.authorships ?? []).map((a) => clean(a.author?.display_name, 80)).filter(Boolean);
    return [{ group: w.primary_topic?.subfield?.display_name ?? '', item: post(OPENALEX, {
      id: doi.replace('https://doi.org/', '').toLowerCase(), url: arxiv ? `https://arxiv.org/abs/${arxiv}` : doi, title, published: new Date(at).toISOString(), kind: arxiv ? 'preprint' : 'article', scope: 'national',
      lines: [authors.length ? `By ${people(authors)}` : '', `Journal article in ${journal}, ${day(at)}, with an author at an Indian institution.`, field && `Field: ${field}. Open the paper for its findings.`],
      attribution: 'Source: OpenAlex', license: 'CC0 1.0 (metadata only)',
    }) }];
  });
  return mix(items, (i) => i.group, 1).map((i) => i.item);
}

export async function readOpenAlex({ env = {} } = {}) {
  const res = await safeGet(openAlexUrl(Date.now(), env.OPENALEX_API_KEY), { hosts: ['api.openalex.org'], timeoutMs: 60000 });
  if (res.status !== 200) throw Object.assign(new Error(`HTTP ${res.status}${res.status === 429 && !env.OPENALEX_API_KEY ? ': the shared free budget is used up; add a free OPENALEX_API_KEY' : ''}`), { retryAfter: Number(res.headers['retry-after']) || undefined });
  return parseOpenAlex(res.body);
}

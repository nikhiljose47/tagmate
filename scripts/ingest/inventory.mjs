// Content inventory: what people can actually see now, what is running out and what is missing.
// Read-only. Uses the app's public key, so it counts exactly what a signed-out visitor could load.
//   npm run ingest:inventory                              # live public posts, all launch scopes
//   npm run ingest:inventory -- --file rows.json          # replay a saved export instead
//   npm run ingest:inventory -- --candidates out.json     # also save a PRIVATE test-post review list
//   npm run ingest:inventory -- --json                    # machine-readable report
// Pending and source-run figures need an admin session: see Content supply in the admin app.
// Counts only: no post text or ids are printed. Never commit an export or a candidate list.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fingerprint } from './contract.mjs';

/** Launch scopes by stored state code. Karnataka stands in for Bengaluru: posts carry no city field. */
export const SCOPES = { Karnataka: 'KA', Kerala: 'KL' };
const HOUR = 3600_000;

/** Soft operating targets per scope (50 in total). */
export const TARGETS = {
  events: { label: 'Events and workshops', want: 10, tags: ['event'] },
  jobs: { label: 'Jobs and freelance', want: 10, tags: ['job'] },
  local: { label: 'Local products/services', want: 10, tags: ['shop', 'service', 'food', 'beauty', 'auto', 'space', 'biz', 'available', 'sale'] },
  discoveries: { label: 'Local discoveries', want: 10, tags: ['around', 'travel', 'hot-now'] },
  civic: { label: 'Public/civic notices', want: 5, tags: ['notice', 'alert'] },
  community: { label: 'Community information', want: 5, tags: null },
};
const bucketOf = (post) =>
  (post.postSubtype === 'job' ? 'jobs' : Object.keys(TARGETS).find((k) => TARGETS[k].tags?.includes(post.tag))) ?? 'community';

/**
 * Suspected test content. Whole-text patterns only: "test" alone also appears in genuine posts
 * ("mock test for class 10"), so nothing here is enough to remove a post without a person looking.
 */
export function testSignal(post) {
  const title = String(post.title || post.highlight || '').split('\n')[0].trim();
  if (/^\[e2e seed\]/i.test(title)) return { confidence: 'confirmed', reason: 'E2E seed marker' };
  if (/^(test|testing)([\s:\-–]*(post|ads?|entry|today|tday|\d+))*\W*$/i.test(title) || /^test post\b.*\bignore\b/i.test(title)) {
    return { confidence: 'confirmed', reason: 'only test wording' };
  }
  if (post.templateData?.ingest?.license === 'Test entry') return { confidence: 'confirmed', reason: 'licence says test entry' };
  if (/^test(ing)?\s*[:\-–]/i.test(title) || /^test posttday$/i.test(title)) return { confidence: 'suspected', reason: 'starts with a test label' };
  if (/^check image$/i.test(title)) return { confidence: 'suspected', reason: 'upload check wording' };
  if (!/\p{L}{2,}/u.test(title)) return { confidence: 'suspected', reason: 'no readable words' };
  if (/^\p{L}+$/u.test(title) && (/test$/i.test(title) || title.length <= 3)) return { confidence: 'suspected', reason: 'single unreadable word' };
  return null;
}

const readable = (iso) => !Number.isNaN(Date.parse(iso));
const badDate = (p) => [p.createdAt, p.publishedAt, p.eventStart, p.eventEnd].some((v) => v && !readable(v)) || !(p.expiresIn > 0);

/** `posts` are app-shaped (rowToTag); `rules` are the app's own isPostLive/postEndsAt/isAvailablePost. */
export function buildInventory(posts, rules, now = Date.now()) {
  const scopeOf = (p) => Object.keys(SCOPES).find((k) => p.state === SCOPES[k]) ?? 'Elsewhere'; // rowToTag gives codes
  const empty = () => ({
    published: 0, active: 0, activeDefault: 0, activeAds: 0, activeImported: 0, onMap: 0, expired: 0, ownerEnded: 0,
    testConfirmed: 0, testSuspected: 0, testActive: 0, badTimestamps: 0, duplicates: 0, endingIn24h: 0, endingIn72h: 0,
    mix: Object.fromEntries(Object.keys(TARGETS).map((k) => [k, 0])),
  });
  const scopes = Object.fromEntries([...Object.keys(SCOPES), 'Elsewhere'].map((k) => [k, empty()]));
  const seen = Object.fromEntries(Object.keys(scopes).map((k) => [k, new Set()]));
  const candidates = [];

  for (const p of posts) {
    if (p.tag === 'bulletin' || (p.publishStatus && p.publishStatus !== 'published')) continue;
    const scope = scopeOf(p);
    const s = scopes[scope];
    s.published++;
    if (badDate(p)) s.badTimestamps++;
    const live = rules.isPostLive(p, now);
    const test = testSignal(p);
    if (test) {
      s[test.confidence === 'confirmed' ? 'testConfirmed' : 'testSuspected']++;
      if (live) s.testActive++;
      candidates.push({ id: p.id, preview: String(p.title || p.highlight || '').slice(0, 80), category: p.tag, created: p.createdAt, live, ...test });
    }
    if (p.currentStatus && p.currentStatus !== 'active') { s.ownerEnded++; continue; }
    if (!live) { s.expired++; continue; }
    if (test) continue; // test content is never stock
    const print = fingerprint({ title: p.title || p.highlight?.split('\n')[0], event_start: p.eventStart });
    if (print && seen[scope].has(print)) { s.duplicates++; continue; }
    seen[scope].add(print);
    s.active++;
    if (rules.isAvailablePost(p)) s.activeAds++; else s.activeDefault++;
    if (p.templateData?.ingest) s.activeImported++;
    if (p.lat != null && p.lng != null) s.onMap++;
    s.mix[bucketOf(p)]++;
    const ends = rules.postEndsAt(p);
    if (ends !== null && ends - now <= 24 * HOUR) s.endingIn24h++;
    if (ends !== null && ends - now <= 72 * HOUR) s.endingIn72h++;
  }
  for (const s of Object.values(scopes)) {
    s.deficit = Object.fromEntries(Object.entries(TARGETS).map(([k, t]) => [k, Math.max(0, t.want - s.mix[k])]));
    s.shortBy = Object.values(s.deficit).reduce((a, b) => a + b, 0);
  }
  return { asOf: new Date(now).toISOString(), scopes, candidates };
}

/** The app's real rules, bundled from TypeScript so this report can never drift from the feed. */
export async function loadAppRules() {
  const { build } = await import('esbuild'); // installed with the Angular CLI
  const { outputFiles } = await build({
    stdin: {
      contents: `export { isPostLive, postEndsAt } from './shared/utils/post-lifetime.util';
        export { isAvailablePost } from './shared/constants/available-post-categories';
        export { rowToTag } from './core/services/tag.mapper';`,
      resolveDir: resolve('src/app'), loader: 'ts',
    },
    bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error',
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
}

async function fetchPublicRows() {
  const env = readFileSync(resolve('src/app/environments/environment.prod.ts'), 'utf8');
  const url = process.env.SUPABASE_URL ?? env.match(/supabaseUrl:\s*'([^']+)'/)?.[1];
  const key = env.match(/supabaseAnonKey:\s*'([^']+)'/)?.[1];
  const rows = [];
  for (let offset = 0; ; offset += 500) {
    const res = await fetch(`${url}/rest/v1/tags?select=*&order=created_at.desc,id.desc&offset=${offset}&limit=500`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new Error(`could not read public posts: HTTP ${res.status}`);
    const page = await res.json();
    rows.push(...page);
    if (page.length < 500) return rows;
  }
}

function print(report) {
  const ist = new Date(report.asOf).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  console.log(`Content inventory as of ${ist} IST (${report.asOf})`);
  const names = Object.keys(report.scopes);
  const row = (label, get) => console.log(label.padEnd(36) + names.map((n) => String(get(report.scopes[n])).padStart(11)).join(''));
  console.log(''.padEnd(36) + names.map((n) => n.padStart(11)).join(''));
  row('Published (all time, public)', (s) => s.published);
  row('Current, test posts excluded', (s) => s.active);
  row('  shown by default', (s) => s.activeDefault);
  row('  ads and services (switch on)', (s) => s.activeAds);
  row('  imported by a source', (s) => s.activeImported);
  row('  has a map position', (s) => s.onMap);
  row('Ending within 24 h / 72 h', (s) => `${s.endingIn24h} / ${s.endingIn72h}`);
  row('Expired', (s) => s.expired);
  row('Ended by owner', (s) => s.ownerEnded);
  row('Test posts sure / likely', (s) => `${s.testConfirmed} / ${s.testSuspected}`);
  row('  of those still showing', (s) => s.testActive);
  row('Unusable dates', (s) => s.badTimestamps);
  row('Repeats of a current post', (s) => s.duplicates);
  for (const [k, t] of Object.entries(TARGETS)) row(`${t.label} (goal ${t.want})`, (s) => s.mix[k]);
  row('Short of the 50 goal by', (s) => s.shortBy);
  console.log('Waiting for review, blocked by licence, last source runs: not visible to the public key; see the admin app.');
  const main = names.slice(0, -1).sort((a, b) => report.scopes[a].shortBy - report.scopes[b].shortBy)[0];
  const worst = Object.entries(report.scopes[main].deficit).sort((a, b) => b[1] - a[1])[0];
  console.log(`Next step: ${report.candidates.some((c) => c.live) ? 'review the test posts still showing; then ' : ''}add ${TARGETS[worst[0]].label.toLowerCase()} for ${main} (${worst[1]} short).`);
}

async function main() {
  const args = process.argv.slice(2);
  const value = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
  const rules = await loadAppRules();
  const rows = value('--file') ? JSON.parse(readFileSync(value('--file'), 'utf8')) : await fetchPublicRows();
  const report = buildInventory(rows.map(rules.rowToTag), rules);
  const { candidates, ...counts } = report;
  if (value('--candidates')) {
    writeFileSync(value('--candidates'), JSON.stringify(candidates, null, 1));
    console.error(`Private review list saved: ${candidates.length} item(s). Do not commit it.`);
  }
  if (args.includes('--json')) console.log(JSON.stringify(counts, null, 1));
  else print(report);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => { console.error('inventory failed:', e.message); process.exitCode = 1; });
}

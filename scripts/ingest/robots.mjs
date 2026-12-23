// robots.txt gate for every page or feed an adapter reads (RFC 9309 rules).
// A disallowed path is never fetched, whatever the source's licence says: permission to reuse
// data and permission to collect it automatically are separate. There is deliberately no override
// flag; if a provider grants access in writing, change the adapter in a reviewed commit.
import { fetchWithRetry } from './contract.mjs';

const AGENT = 'todbookingest';

/** Rules for our agent, else for `*`. Returns [{ allow, path }]. */
export function parseRobots(text) {
  const groups = [];
  let group = null;
  let readingAgents = false;
  for (const raw of String(text).split(/\r?\n/)) {
    const m = raw.replace(/#.*$/, '').match(/^\s*([a-z-]+)\s*:\s*(.*?)\s*$/i);
    if (!m) continue;
    const key = m[1].toLowerCase();
    if (key === 'user-agent') {
      if (!readingAgents) groups.push((group = { agents: [], rules: [] }));
      group.agents.push(m[2].toLowerCase());
      readingAgents = true;
    } else if (key === 'allow' || key === 'disallow') {
      readingAgents = false;
      if (group && m[2]) group.rules.push({ allow: key === 'allow', path: m[2] });
    }
  }
  const own = groups.filter((g) => g.agents.includes(AGENT));
  return (own.length ? own : groups.filter((g) => g.agents.includes('*'))).flatMap((g) => g.rules);
}

function matches(path, rule) {
  const pattern = rule.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\$(?!$)/g, '\\$');
  return new RegExp(`^${pattern}`).test(path);
}

/** Longest matching rule wins; allow wins a tie; no match means allowed. */
export function isAllowed(rules, url) {
  const u = new URL(url);
  const path = u.pathname + u.search;
  let best = null;
  for (const r of rules) {
    if (!matches(path, r.path)) continue;
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
  }
  return !best || best.allow;
}

const cache = new Map();

/** Throws when robots.txt forbids the URL, or cannot be read because the server is failing. */
export async function assertRobotsAllowed(url, { fetchImpl = fetchWithRetry, ua = 'TodbookIngest/1.0' } = {}) {
  const { origin } = new URL(url);
  if (!cache.has(origin)) {
    const res = await fetchImpl(`${origin}/robots.txt`, { headers: { 'User-Agent': ua } });
    // No robots.txt (4xx) means no restrictions; a server error throws in fetchImpl.
    cache.set(origin, res.ok ? parseRobots(await res.text()) : []);
  }
  if (!isAllowed(cache.get(origin), url)) {
    throw new Error(`blocked by robots.txt: ${origin}${new URL(url).pathname}`);
  }
}
export const clearRobotsCache = () => cache.clear();

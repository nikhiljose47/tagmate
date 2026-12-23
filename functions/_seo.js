// Shared by the server-rendered <head> of /posts/:id and by /sitemap.xml.
// Keep the wording and indexing rules in step with src/app/core/services/seo.service.ts.
export const SITE_URL = 'https://todbook.com';
const DEFAULT_IMAGE = `${SITE_URL}/icons/og-image.png`;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const isPostId = (id) => UUID.test(id);

/** Reads public posts with the public key, so row-level security decides what is visible. */
export async function fetchPosts(env, query) {
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) throw new Error('Supabase is not configured.');
  const response = await fetch(new URL(`/rest/v1/tags?${query}`, env.SUPABASE_URL), {
    headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${env.SUPABASE_ANON_KEY}` },
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error(`Supabase answered ${response.status}.`);
  return response.json();
}

const time = (iso) => (iso ? new Date(iso).getTime() : NaN);

/** Same rule as isPostLive in src/app/shared/utils/post-lifetime.util.ts. */
export function isLive(row, now = Date.now()) {
  if (row.current_status && row.current_status !== 'active') return false;
  const end = time(row.event_end);
  if (!Number.isNaN(end)) return end > now;
  if (time(row.event_start) > now) return true;
  const anchor = time(row.published_at ?? row.created_at);
  if (Number.isNaN(anchor) || !(row.expires_in > 0)) return true;
  return anchor + row.expires_in * 60_000 > now;
}

/** Expired posts are stale answers, and dating posts are personal: neither belongs in search. */
export const isIndexable = (row, now) =>
  row.tag !== 'dating' && row.tag !== 'bulletin' && isLive(row, now);

const squash = (text) => (text ?? '').replace(/\s+/g, ' ').trim();
const clip = (text, max) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);

export function describePost(row, stateNames = {}) {
  const text = squash(row.highlight);
  const heading = clip(squash(row.title) || text || 'Local post', 60);
  const india = !row.country || row.country === 'India';
  const place = (india && stateNames[row.state]) || row.state || '';
  const image = (row.images ?? []).find((url) => url && !/\.(mp4|webm|mov)(\?|$)/i.test(url));
  return {
    heading,
    text,
    place,
    title: `${heading}${place ? ` – ${place}` : ''} | Todbook`,
    description: clip(text, 160) || 'A local post on Todbook.',
    image: image || DEFAULT_IMAGE,
    hasPhoto: !!image,
    url: `${SITE_URL}/posts/${row.id}`,
  };
}

/** Structured data: an Event when the post has a start time, otherwise a community post. */
export function structuredData(row, seo) {
  const image = seo.hasPhoto ? { image: [seo.image] } : {};
  if (row.event_start) {
    const area = squash(row.hood_id) || seo.place;
    return {
      '@context': 'https://schema.org',
      '@type': 'Event',
      name: seo.heading,
      description: seo.text,
      url: seo.url,
      startDate: row.event_start,
      ...(row.event_end ? { endDate: row.event_end } : {}),
      eventStatus: `https://schema.org/Event${row.current_status === 'cancelled' ? 'Cancelled' : 'Scheduled'}`,
      ...(area
        ? {
            location: {
              '@type': 'Place',
              name: area.split(',')[0],
              address: {
                '@type': 'PostalAddress',
                streetAddress: area,
                addressRegion: seo.place || undefined,
                addressCountry: row.country || 'India',
              },
            },
          }
        : {}),
      ...image,
    };
  }
  return {
    '@context': 'https://schema.org',
    '@type': 'DiscussionForumPosting',
    headline: seo.heading,
    text: seo.text,
    url: seo.url,
    datePublished: row.published_at ?? row.created_at,
    author: { '@type': 'Person', name: row.business_name || row.username || 'Anonymous' },
    ...image,
  };
}

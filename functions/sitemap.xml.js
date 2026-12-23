// GET /sitemap.xml — the home page plus every live public post, so search engines find new
// posts without having to scroll the feed.
import { fetchPosts, isIndexable, SITE_URL } from './_seo.js';

export async function onRequestGet({ env }) {
  let posts = [];
  let maxAge = 3600;
  try {
    const rows = await fetchPosts(
      env,
      'publish_status=eq.published&order=created_at.desc&limit=1000&select=id,tag,created_at,' +
        'published_at,updated_at,expires_in,event_start,event_end,current_status',
    );
    posts = rows.filter((row) => isIndexable(row));
  } catch (error) {
    console.error('Sitemap posts failed:', error.message);
    maxAge = 60;
  }

  const urls = posts.map((row) => {
    const changed = new Date(row.updated_at ?? row.published_at ?? row.created_at);
    const lastmod = Number.isNaN(changed.getTime())
      ? ''
      : `<lastmod>${changed.toISOString()}</lastmod>`;
    return `  <url><loc>${SITE_URL}/posts/${row.id}</loc>${lastmod}</url>`;
  });
  const body = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    `  <url><loc>${SITE_URL}/</loc></url>`,
    ...urls,
    '</urlset>',
    '',
  ].join('\n');
  return new Response(body, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': `public, max-age=${maxAge}`,
    },
  });
}

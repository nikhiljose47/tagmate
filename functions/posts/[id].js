// GET or HEAD /posts/:id — the normal app page, with this post's own title, description, photo and
// text already in the HTML. WhatsApp, Facebook and many crawlers never run the app's script,
// so without this every shared link looks the same.
import { STATE_NAMES } from '../_states.js';
import { describePost, fetchPosts, isIndexable, isPostId, structuredData } from '../_seo.js';

const escapeHtml = (text) =>
  text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export async function onRequest(context) {
  const { env, params, request } = context;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  const page = await env.ASSETS.fetch(new URL('/', request.url));

  let post = null;
  if (isPostId(params.id)) {
    try {
      const rows = await fetchPosts(
        env,
        `id=eq.${params.id}&publish_status=eq.published&select=*&limit=1`,
      );
      post = rows[0] ?? null;
    } catch (error) {
      // Never let a database hiccup take the page down, or look like a deleted post.
      console.error('Post preview failed:', error.message);
      return page;
    }
  }

  if (!post) {
    const missing = new HTMLRewriter()
      .on('title', { element: (el) => void el.setInnerContent('Post not found | Todbook') })
      .on('head', {
        element: (el) => void el.append('<meta name="robots" content="noindex">', { html: true }),
      })
      .transform(page);
    return new Response(missing.body, { status: 404, headers: missing.headers });
  }

  const seo = describePost(post, STATE_NAMES);
  const content = (value) => ({ element: (el) => void el.setAttribute('content', value) });
  const jsonLd = JSON.stringify(structuredData(post, seo)).replace(/</g, '\\u003c');

  return (
    new HTMLRewriter()
      .on('title', { element: (el) => void el.setInnerContent(seo.title) })
      .on('meta[name="description"]', content(seo.description))
      .on('meta[property="og:type"]', content('article'))
      .on('meta[property="og:title"]', content(seo.title))
      .on('meta[property="og:description"]', content(seo.description))
      .on('meta[property="og:url"]', content(seo.url))
      .on('meta[property="og:image"]', content(seo.image))
      // These describe the default banner, not the post's own photo.
      .on('meta[property^="og:image:"]', { element: (el) => void (seo.hasPhoto && el.remove()) })
      .on('head', {
        element: (el) =>
          void el.append(
            `<meta name="robots" content="${isIndexable(post) ? 'index, follow' : 'noindex'}">` +
              `<link rel="canonical" href="${escapeHtml(seo.url)}">` +
              `<script type="application/ld+json">${jsonLd}</script>`,
            { html: true },
          ),
      })
      // Readable without script; the app replaces it as soon as it starts.
      .on('app-root', {
        element: (el) =>
          void el.setInnerContent(
            `<main><h1>${escapeHtml(seo.heading)}</h1><p>${escapeHtml(seo.text)}</p>` +
              `${seo.place ? `<p>${escapeHtml(seo.place)}</p>` : ''}<a href="/">Todbook</a></main>`,
            { html: true },
          ),
      })
      .transform(page)
  );
}

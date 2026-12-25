import { DOCUMENT } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import { Meta, Title } from '@angular/platform-browser';
import { RouterStateSnapshot, TitleStrategy } from '@angular/router';
import { stateName } from '../data/state-codes';
import { Tag } from '../models/tag.model';
import { isPostLive } from '../../shared/utils/post-lifetime.util';
import { isVideoUrl } from '../../shared/utils/media.util';

const SITE_URL = 'https://todbook.com';
const DEFAULT_TITLE = 'Todbook — Local News, Events & Offers Near You';
const DEFAULT_DESCRIPTION =
  'See what is happening near you: local news, events, offers, jobs and safety alerts, posted by people in your neighbourhood.';
const DEFAULT_IMAGE = `${SITE_URL}/icons/og-image.png`;

/** Pages a visitor can read without logging in; everything else stays out of search results. */
const INDEXABLE = [/^\/$/, /^\/posts\/[^/]+$/, /^\/login(\/signup)?$/];

/**
 * Sets the tab title and search/share tags on every navigation. functions/_seo.js puts the
 * same post tags in the HTML for crawlers that do not run script: keep the two in step.
 */
@Injectable({ providedIn: 'root' })
export class SeoService extends TitleStrategy {
  private readonly title = inject(Title);
  private readonly meta = inject(Meta);
  private readonly document = inject(DOCUMENT);

  override updateTitle(snapshot: RouterStateSnapshot): void {
    const path = snapshot.url.split(/[?#]/)[0] || '/';
    const routeTitle = this.buildTitle(snapshot);
    this.apply(routeTitle ? `${routeTitle} | Todbook` : DEFAULT_TITLE, DEFAULT_DESCRIPTION);
    this.setIndexable(INDEXABLE.some((pattern) => pattern.test(path)));

    const url = SITE_URL + path;
    this.meta.updateTag({ property: 'og:url', content: url });
    let link = this.document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!link) {
      link = this.document.createElement('link');
      link.rel = 'canonical';
      this.document.head.appendChild(link);
    }
    link.href = url;
  }

  /** Describes a loaded post, or keeps the page out of search when the post does not exist. */
  setPost(post: Tag | null): void {
    if (!post) {
      this.apply('Post not found | Todbook', DEFAULT_DESCRIPTION);
      this.setIndexable(false);
      return;
    }
    const text = post.highlight.replace(/\s+/g, ' ').trim();
    const heading = this.clip(post.title?.trim() || text || 'Local post', 60);
    // People search for "Karnataka", not "KA".
    const place = stateName(post.state, post.country);
    this.apply(
      `${heading}${place ? ` – ${place}` : ''} | Todbook`,
      this.clip(text, 160) || DEFAULT_DESCRIPTION,
      post.images.find((url) => url && !isVideoUrl(url)),
    );
    // Expired posts are stale answers, and dating posts are personal: neither belongs in search.
    this.setIndexable(post.tag !== 'dating' && post.tag !== 'bulletin' && isPostLive(post));
  }

  private apply(title: string, description: string, image = DEFAULT_IMAGE): void {
    this.title.setTitle(title);
    this.meta.updateTag({ name: 'description', content: description });
    this.meta.updateTag({ property: 'og:title', content: title });
    this.meta.updateTag({ property: 'og:description', content: description });
    this.meta.updateTag({ property: 'og:image', content: image });
  }

  private setIndexable(indexable: boolean): void {
    this.meta.updateTag({ name: 'robots', content: indexable ? 'index, follow' : 'noindex' });
  }

  private clip(text: string, max: number): string {
    return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
  }
}

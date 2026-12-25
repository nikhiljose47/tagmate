import { Tag } from '../../core/models/tag.model';

export interface PostSource {
  /** The publisher's name as stored with the post, e.g. "Kerala Public Service Commission". */
  readonly name: string;
  readonly url: string;
}

const PREFIX = /^\s*(?:source|event data):\s*/i;
const TRAILING_URL = /\s*\(https?:\/\/[^)]*\)\s*$/i;
const WRITTEN_SOURCE = /\s*\bSource:\s*[^\n]+$/;
/** Licences whose terms ask for them to be named beside the credit. */
const NAMED_LICENSE = /^(?:CC BY|ODbL)/i;

/**
 * Who published an imported post, from the attribution saved with it. Null when none was saved:
 * `ingest.source` is an internal importer id ("manual_gov") and must never be shown.
 */
export function postSource(post: Pick<Tag, 'templateData'>): PostSource | null {
  const ingest = post.templateData?.['ingest'] as Record<string, unknown> | null | undefined;
  const text = (key: string) => {
    const value = ingest?.[key];
    return typeof value === 'string' ? value.trim() : '';
  };

  const name = text('attribution').replace(PREFIX, '').replace(TRAILING_URL, '').slice(0, 300);
  if (!name) return null;
  const license = text('license');
  const url = text('source_url');
  return {
    name: NAMED_LICENSE.test(license) ? `${name} (${license})` : name,
    url: url.startsWith('https://') ? url : '',
  };
}

/** Post text without the closing "Source: ..." line, for places that show the source themselves. */
export function withoutWrittenSource(text: string): string {
  return text.replace(WRITTEN_SOURCE, '').trim();
}

/** An official YouTube video and the photo credit saved with an imported post. */
export function postMedia(post: Pick<Tag, 'templateData'> | null): {
  readonly video: string | null;
  readonly photoCredit: string | null;
} {
  const media = post?.templateData?.['media'] as Record<string, unknown> | null | undefined;
  const video = media?.['video'];
  const credit = media?.['photo_credit'];
  return {
    video: typeof video === 'string' && /^[\w-]{11}$/.test(video) ? video : null,
    photoCredit: typeof credit === 'string' && credit.trim() ? credit.trim().slice(0, 300) : null,
  };
}

export interface PostTopic {
  readonly id: string;
  /** What is shown, e.g. "Technology · Space" or "Technology · Research (preprint)". */
  readonly label: string;
}

/** The topic an imported post is filed under. Only Technology uses one so far. */
export function postTopic(post: Pick<Tag, 'templateData'> | null): PostTopic | null {
  const topic = post?.templateData?.['topic'] as Record<string, unknown> | null | undefined;
  const name = topic?.['name'];
  if (topic?.['id'] !== 'technology' || typeof name !== 'string') return null;
  const kind = { preprint: ' (preprint)', article: ' (journal article)' }[
    String(topic['research'])
  ];
  return { id: 'technology', label: `Technology · ${name.slice(0, 40)}${kind ?? ''}` };
}

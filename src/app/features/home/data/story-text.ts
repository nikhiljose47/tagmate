import { Tag } from '../../../core/models/tag.model';
import { postSource, withoutWrittenSource } from '../../../shared/utils/post-source.util';

export interface StoryText {
  readonly title: string;
  readonly body: string;
}

/**
 * Joined emojis only: a bare U+200D must survive, because Malayalam and other Indic scripts
 * need it to spell words correctly.
 */
const EMOJI =
  /\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier}|\u200D\p{Extended_Pictographic})*[ \t]?/gu;

/** Splits a post into headline and summary, without emojis, repeated text or the source line. */
export function storyText(post: Pick<Tag, 'title' | 'highlight' | 'templateData'>): StoryText {
  let body = (post.highlight ?? '').replace(EMOJI, '').trim();
  let title = (post.title ?? '').replace(EMOJI, '').trim();

  if (postSource(post)) body = withoutWrittenSource(body);

  if (!title) {
    const [first = '', ...rest] = body.split('\n');
    title = first.trim();
    body = rest.join('\n').trim();
  } else if (body === title || body.startsWith(`${title}\n`)) {
    body = body.slice(title.length).trim();
  }

  return { title, body };
}

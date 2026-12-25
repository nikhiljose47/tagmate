import type { Tag } from '../../core/models/tag.model';
import { MINUTE_MS } from '../../core/constants/time.constants';

type PostLifetime = Pick<
  Tag,
  'createdAt' | 'publishedAt' | 'expiresIn' | 'eventStart' | 'eventEnd' | 'currentStatus'
>;

const time = (iso?: string | null): number => (iso ? new Date(iso).getTime() : NaN);

/**
 * When a post stops being current, in epoch ms. `null` = no known limit (missing or unreadable
 * dates). An event without an end time keeps its time limit, but never ends before it starts.
 */
export function postEndsAt(post: PostLifetime): number | null {
  const end = time(post.eventEnd);
  if (!Number.isNaN(end)) return end;

  const anchor = time(post.publishedAt ?? post.createdAt);
  if (Number.isNaN(anchor) || !(post.expiresIn > 0)) return null;
  const limit = anchor + post.expiresIn * MINUTE_MS;
  const start = time(post.eventStart);
  return Number.isNaN(start) ? limit : Math.max(limit, start);
}

/**
 * The one rule for whether a post still belongs in active discovery. Expired posts are only
 * left out of the feeds: they stay reachable by link, in Saved and in the owner's My Posts.
 *
 *  - ended by its owner (resolved / cancelled / closed): not live
 *  - event with an end time: live until it ends
 *  - event that has not started: live, whatever its time limit says
 *  - everything else: live for `expiresIn` minutes after publication (creation if never drafted)
 *
 * Missing or unreadable dates never hide a post.
 */
export function isPostLive(post: PostLifetime, now = Date.now()): boolean {
  if (post.currentStatus && post.currentStatus !== 'active') return false;
  const endsAt = postEndsAt(post);
  return endsAt === null || endsAt > now;
}

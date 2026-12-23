import { Tag } from '../../core/models/tag.model';

type PostLifetime = Pick<
  Tag,
  'createdAt' | 'publishedAt' | 'expiresIn' | 'eventStart' | 'eventEnd' | 'currentStatus'
>;

const time = (iso?: string | null): number => (iso ? new Date(iso).getTime() : NaN);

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

  const end = time(post.eventEnd);
  if (!Number.isNaN(end)) return end > now;
  if (time(post.eventStart) > now) return true;

  const anchor = time(post.publishedAt ?? post.createdAt);
  if (Number.isNaN(anchor) || !(post.expiresIn > 0)) return true;
  return anchor + post.expiresIn * 60_000 > now;
}

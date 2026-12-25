import { TagCategory } from '../../../core/enums/tag-category.enum';
import { Tag } from '../../../core/models/tag.model';
import { postEndsAt } from '../../../shared/utils/post-lifetime.util';

export type FeedFilterId = 'live' | 'today' | 'nearby' | 'weekend' | 'free' | 'deals' | 'ending';

export interface FeedFilter {
  readonly id: FeedFilterId;
  readonly label: string;
  /** Shown when nothing matches. */
  readonly empty: string;
}

/** Quick filters on the regular feed. They share the `category` address parameter with the stories. */
export const FEED_FILTERS: readonly FeedFilter[] = [
  { id: 'live', label: 'Live', empty: 'Nothing is happening right now' },
  { id: 'today', label: 'Today', empty: 'Nothing new or on today' },
  { id: 'nearby', label: 'Nearby', empty: 'Nothing with an exact place within 25 km' },
  { id: 'weekend', label: 'Weekend', empty: 'Nothing listed for the weekend yet' },
  { id: 'free', label: 'Free', empty: 'Nothing marked as free' },
  { id: 'deals', label: 'Offers', empty: 'No current offers' },
  { id: 'ending', label: 'Ending soon', empty: 'Nothing ends in the next 24 hours' },
];

export type Position = readonly [lat: number, lng: number];

const HOUR = 3600_000;
const NEARBY_KM = 25;
/** News simply runs out, so "ending soon" is kept for things a reader can still act on. */
const NEWS_TAGS: readonly string[] = [
  TagCategory.Notice,
  TagCategory.Alert,
  TagCategory.Around,
  TagCategory.HotNow,
];
/** "Free entry" and "for free" count; "toll-free", "smoke free" and "free from" do not. */
const FREE =
  /(?<![\w-])free (?:entry|admission|of (?:cost|charge)|event|class|course|training|workshop|session|camp|checkup|check-up|show|screening|demo|trial|registration|tickets?|for all)\b|\b(?:entry|admission|registration|for)(?: is)?:? free(?![\w-]| from)|\bno (?:entry )?fee\b/i;

const time = (iso?: string | null): number => (iso ? new Date(iso).getTime() : NaN);

export function distanceKm(a: Position, b: Position): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b[0] - a[0]) * rad) / 2) ** 2 +
    Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(((b[1] - a[1]) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/** An event takes place between two moments. One without an end counts for its first two hours. */
function happensWithin(post: Tag, from: number, to: number): boolean {
  const start = time(post.eventStart);
  if (Number.isNaN(start)) return false;
  const end = time(post.eventEnd);
  return start < to && (Number.isNaN(end) ? start + 2 * HOUR : end) > from;
}

function dayStart(now: number, addDays = 0): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + addDays).getTime();
}

/** This Saturday and Sunday, or the coming ones. */
function weekend(now: number): readonly [number, number] {
  const day = new Date(now).getDay();
  const first = dayStart(now, day === 0 ? -1 : 6 - day);
  return [first, dayStart(first, 2)];
}

const placeOf = (post: Tag): Position | null =>
  Number.isFinite(post.lat) && Number.isFinite(post.lng) ? [post.lat!, post.lng!] : null;

function matches(post: Tag, id: FeedFilterId, now: number, here: Position | null): boolean {
  switch (id) {
    case 'live':
      return happensWithin(post, now, now + 1) || post.tag === TagCategory.HotNow;
    case 'today':
      return post.eventStart
        ? happensWithin(post, Math.max(now, dayStart(now)), dayStart(now, 1))
        : time(post.publishedAt ?? post.createdAt) >= dayStart(now);
    case 'nearby': {
      const at = placeOf(post);
      return !!here && !!at && distanceKm(here, at) <= NEARBY_KM;
    }
    case 'weekend': {
      const [from, to] = weekend(now);
      return happensWithin(post, Math.max(now, from), to);
    }
    case 'free':
      return post.price === 0 || FREE.test(`${post.title ?? ''}\n${post.highlight}`);
    case 'deals':
      return post.intent === 'offer' || post.tag === TagCategory.Shop;
    case 'ending': {
      const ends = postEndsAt(post);
      return !NEWS_TAGS.includes(post.tag) && ends !== null && ends - now <= 24 * HOUR;
    }
  }
}

/** The matching posts in the order that suits the question: nearest, soonest or newest first. */
export function applyFeedFilter(
  posts: readonly Tag[],
  id: FeedFilterId,
  now = Date.now(),
  here: Position | null = null,
): Tag[] {
  const found = posts.filter((post) => matches(post, id, now, here));
  const rank = (post: Tag): number => {
    if (id === 'nearby') return distanceKm(here!, placeOf(post)!);
    if (id === 'ending') return postEndsAt(post)!;
    if (id === 'weekend') return time(post.eventStart);
    return -time(post.createdAt);
  };
  return found.sort((a, b) => rank(a) - rank(b));
}

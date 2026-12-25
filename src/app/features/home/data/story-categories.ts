import { TagCategory } from '../../../core/enums/tag-category.enum';
import { Tag } from '../../../core/models/tag.model';
import { postTopic } from '../../../shared/utils/post-source.util';

/**
 * The Todbook account that publishes imported and admin news (`ingest_config.system_user_id`).
 * Matched by id, not username: a username can be chosen by anyone.
 */
export const NEWS_AUTHOR_ID = '1cf0e9f7-0857-42fe-956d-4a4025a2fb0f';

export type StoryCategoryId =
  | 'hot-now'
  | 'local'
  | 'technology'
  | 'exams'
  | 'sports'
  | 'jobs'
  | 'events'
  | 'offers'
  | 'food';

export interface StoryCategory {
  readonly id: StoryCategoryId;
  readonly label: string;
  /** Bootstrap Icons class. */
  readonly icon: string;
  readonly tone: string;
  /** Post tags that can belong here. */
  readonly tags: readonly TagCategory[];
  /** True when the news in this category is read here instead of in the feed. */
  readonly leavesFeed: boolean;
  /** Set when posts belong here by their topic, whatever their tag. */
  readonly topic?: string;
}

export const STORY_CATEGORIES: readonly StoryCategory[] = [
  {
    id: 'hot-now',
    label: 'Hot Now',
    icon: 'bi-fire',
    tone: '#dc2626',
    tags: [TagCategory.HotNow],
    leavesFeed: false,
  },
  {
    id: 'local',
    label: 'News', // it also holds national and international news
    icon: 'bi-geo-alt',
    tone: '#3f6f64',
    tags: [TagCategory.Notice, TagCategory.Alert, TagCategory.Around],
    leavesFeed: true,
  },
  {
    id: 'technology',
    label: 'Technology',
    icon: 'bi-cpu',
    tone: '#3b6ea5',
    tags: [TagCategory.Notice],
    leavesFeed: true,
    topic: 'technology',
  },
  {
    id: 'exams',
    label: 'Exams',
    icon: 'bi-mortarboard',
    tone: '#4a5a8c',
    tags: [TagCategory.Job, TagCategory.Notice],
    leavesFeed: true,
  },
  {
    id: 'sports',
    label: 'Sports',
    icon: 'bi-trophy',
    tone: '#7a6433',
    tags: [TagCategory.Game],
    leavesFeed: true,
  },
  {
    id: 'jobs',
    label: 'Jobs',
    icon: 'bi-briefcase',
    tone: '#4c6478',
    tags: [TagCategory.Job],
    leavesFeed: false,
  },
  {
    id: 'events',
    label: 'Events',
    icon: 'bi-calendar-event',
    tone: '#6d5580',
    tags: [TagCategory.Event],
    leavesFeed: false,
  },
  {
    id: 'offers',
    label: 'Offers',
    icon: 'bi-tag',
    tone: '#8a5568',
    tags: [TagCategory.Shop],
    leavesFeed: false,
  },
  {
    id: 'food',
    label: 'Food',
    icon: 'bi-cup-hot',
    tone: '#8a5f45',
    tags: [TagCategory.Food],
    leavesFeed: false,
  },
];

/** Public service commissions (keralapsc.gov.in, tgpsc.gov.in, upsc.gov.in) and the SSC. */
const EXAM_HOST = /(?:psc|(?:^|\.)ssc)\.gov\.in$/i;

function hostOf(url: string | undefined): string {
  try {
    return url ? new URL(url).hostname : '';
  } catch {
    return '';
  }
}

/** The one category a post belongs to, whoever wrote it. */
export function storyCategoryOf(
  post: Pick<Tag, 'tag' | 'productLink' | 'templateData'>,
): StoryCategory | undefined {
  const topic = postTopic(post)?.id;
  if (topic) return STORY_CATEGORIES.find((category) => category.topic === topic);
  const matches = STORY_CATEGORIES.filter(
    (category) => !category.topic && (category.tags as readonly string[]).includes(post.tag),
  );
  const isExam = EXAM_HOST.test(hostOf(post.productLink));
  return (
    (isExam && matches.find(({ id }) => id === 'exams')) || matches.find(({ id }) => id !== 'exams')
  );
}

/** Posts entered on the admin's "Local posts" page (todbook-admin local.js). They stay in the feed. */
function isHandAdded(post: Pick<Tag, 'templateData'>): boolean {
  const ingest = post.templateData?.['ingest'] as { external_id?: unknown } | null | undefined;
  return typeof ingest?.external_id === 'string' && ingest.external_id.startsWith('local:');
}

/** News that is read in the stories bar and therefore not repeated in the feed. */
export function isStoryOnly(
  post: Pick<Tag, 'tag' | 'productLink' | 'userId' | 'templateData'>,
): boolean {
  return (
    post.userId === NEWS_AUTHOR_ID && !isHandAdded(post) && !!storyCategoryOf(post)?.leavesFeed
  );
}

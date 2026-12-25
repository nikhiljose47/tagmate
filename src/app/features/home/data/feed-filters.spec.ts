import { Tag } from '../../../core/models/tag.model';
import { applyFeedFilter, FeedFilterId } from './feed-filters';

describe('feed filters', () => {
  const now = new Date(2026, 11, 25, 15, 0).getTime(); // Friday, 15:00
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString();
  const post = (id: string, over: Partial<Tag> = {}) =>
    ({
      id,
      tag: 'event',
      highlight: id,
      lat: null,
      lng: null,
      createdAt: at(20, 9),
      expiresIn: 60 * 24 * 30,
      ...over,
    }) as Tag;
  const run = (id: FeedFilterId, posts: Tag[], here: [number, number] | null = null) =>
    applyFeedFilter(posts, id, now, here).map((p) => p.id);

  it('live: only what is on at this moment, or urgent', () => {
    const posts = [
      post('on', { eventStart: at(25, 14), eventEnd: at(25, 18) }),
      post('later', { eventStart: at(25, 19) }),
      post('news', { tag: 'notice', createdAt: at(25, 14) }),
      post('urgent', { tag: 'hot-now' }),
    ];
    expect(run('live', posts).sort()).toEqual(['on', 'urgent']);
  });

  it('today and weekend: by event date; plain posts by the day they were posted', () => {
    const posts = [
      post('tonight', { eventStart: at(25, 19) }),
      post('over', { eventStart: at(25, 9), eventEnd: at(25, 10) }),
      post('sunday', { eventStart: at(27, 10) }),
      post('saturday', { eventStart: at(26, 10) }),
      post('monday', { eventStart: at(28, 10) }),
      post('posted-today', { tag: 'notice', createdAt: at(25, 8) }),
      post('old', { tag: 'notice' }),
    ];
    expect(run('today', posts).sort()).toEqual(['posted-today', 'tonight']);
    expect(run('weekend', posts)).toEqual(['saturday', 'sunday']);
  });

  it('nearby: nearest first, and nothing without a real position', () => {
    const posts = [
      post('10km', { lat: 13.06, lng: 77.59 }),
      post('1km', { lat: 12.98, lng: 77.59 }),
      post('mysuru', { lat: 12.3, lng: 76.65 }),
      post('no-pin'),
    ];
    expect(run('nearby', posts, [12.97, 77.59])).toEqual(['1km', '10km']);
    expect(run('nearby', posts)).toEqual([]);
  });

  it('free: says so in words that mean it', () => {
    const posts = [
      post('a', { highlight: 'Classical evening. Entry free' }),
      post('b', { highlight: 'Free workshop on pottery' }),
      post('c', { price: 0 }),
      post('d', { highlight: 'Call toll-free 1800 000 000' }),
      post('e', { highlight: 'A city free from plastic' }),
    ];
    expect(run('free', posts).sort()).toEqual(['a', 'b', 'c']);
  });

  it('offers, and ending soon without news', () => {
    const posts = [
      post('sale', { tag: 'shop', createdAt: at(24, 15), expiresIn: 60 * 30 }),
      post('job', { tag: 'job' }),
      post('news', { tag: 'notice', createdAt: at(24, 15), expiresIn: 60 * 30 }),
    ];
    expect(run('deals', posts)).toEqual(['sale']);
    expect(run('ending', posts)).toEqual(['sale']);
  });
});

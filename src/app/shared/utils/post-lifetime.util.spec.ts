import { isPostLive, postEndsAt } from './post-lifetime.util';

const NOW = Date.parse('2026-06-01T12:00:00Z');
const at = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();
const live = (over: Partial<Parameters<typeof isPostLive>[0]>) =>
  isPostLive({ createdAt: at(-1), expiresIn: 120, ...over }, NOW);

describe('isPostLive', () => {
  it('uses the time limit for ordinary posts', () => {
    expect(live({})).toBeTrue();
    expect(live({ createdAt: at(-3) })).toBeFalse();
    expect(live({ createdAt: at(-2) })).toBeFalse();
  });

  it('counts from publication, not from when the draft was created', () => {
    expect(live({ createdAt: at(-100), publishedAt: at(-1) })).toBeTrue();
    expect(live({ createdAt: at(-100), publishedAt: at(-3) })).toBeFalse();
  });

  it('follows the event time when there is one', () => {
    expect(live({ createdAt: at(-90), eventStart: at(5) })).toBeTrue();
    expect(live({ createdAt: at(-90), eventStart: at(-2), eventEnd: at(1) })).toBeTrue();
    expect(live({ expiresIn: 99999, eventStart: at(-3), eventEnd: at(-1) })).toBeFalse();
  });

  it('falls back to the time limit once an event without an end has started', () => {
    expect(live({ eventStart: at(-0.5) })).toBeTrue();
    expect(live({ createdAt: at(-9), eventStart: at(-2) })).toBeFalse();
  });

  it('ends exactly at the limit, not a moment later', () => {
    const post = { createdAt: '2026-06-01T10:00:00Z', expiresIn: 120 };
    expect(isPostLive(post, NOW - 1)).toBeTrue();
    expect(isPostLive(post, NOW)).toBeFalse();
    expect(isPostLive(post, NOW + 1)).toBeFalse();
  });

  it('reads offsets, so IST and UTC forms of one moment agree', () => {
    const utc = { createdAt: at(-9), expiresIn: 1, eventEnd: '2026-06-01T12:30:00Z' };
    const ist = { ...utc, eventEnd: '2026-06-01T18:00:00+05:30' };
    expect(postEndsAt(ist)).toBe(postEndsAt(utc));
    expect(isPostLive(ist, NOW)).toBeTrue();
  });

  it('reports no end when there is no usable date', () => {
    expect(postEndsAt({ createdAt: 'garbage', expiresIn: 60 })).toBeNull();
    expect(postEndsAt({ createdAt: at(-1), expiresIn: 0 })).toBeNull();
  });

  it('hides posts their owner has ended', () => {
    for (const currentStatus of ['resolved', 'cancelled', 'closed'] as const) {
      expect(live({ currentStatus })).withContext(currentStatus).toBeFalse();
    }
    expect(live({ currentStatus: 'active' })).toBeTrue();
  });

  it('never hides a post because its dates are missing or broken', () => {
    expect(live({ createdAt: 'garbage' })).toBeTrue();
    expect(live({ expiresIn: 0, createdAt: at(-500) })).toBeTrue();
    expect(live({ expiresIn: undefined as unknown as number, createdAt: at(-500) })).toBeTrue();
    expect(live({ eventEnd: 'garbage' })).toBeTrue();
  });
});

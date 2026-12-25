import { isVideoUrl } from './media.util';
import { hoodSlug, slugify } from './slug.util';
import { byNewest, byOldest } from './sort.util';

describe('shared utils', () => {
  it('recognises video links, with or without a query', () => {
    expect(isVideoUrl('https://x.test/a.MP4')).toBeTrue();
    expect(isVideoUrl('https://x.test/a.m4v?w=1')).toBeTrue();
    expect(isVideoUrl('https://x.test/mp4.jpg')).toBeFalse();
  });

  it('makes slugs', () => {
    expect(slugify(' HSR Layout, Sector 2 ')).toBe('hsr-layout-sector-2');
    expect(hoodSlug('')).toBe('nearby');
    expect(hoodSlug(undefined)).toBe('nearby');
  });

  it('sorts by creation time', () => {
    const old = { createdAt: '2026-01-01T00:00:00Z' };
    const recent = { createdAt: '2026-02-01T00:00:00Z' };
    expect([old, recent].sort(byNewest)).toEqual([recent, old]);
    expect([recent, old].sort(byOldest)).toEqual([old, recent]);
  });
});

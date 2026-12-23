import { Tag } from '../../core/models/tag.model';
import { POSTER_ASSET_INDEX } from './poster-asset-index.generated';
import { resolvePresentation } from './poster-presentation';

const post = (over: Partial<Tag> = {}): Tag =>
  ({
    tag: 'event',
    title: 'Weekend Book Swap',
    highlight: 'Weekend Book Swap\nBring one book.',
    images: [],
    createdAt: '2026-01-01T00:00:00Z',
    eventStart: '2026-02-01T10:00:00Z',
    expiresIn: 60,
    ...over,
  }) as unknown as Tag;
const ids = Array.from({ length: 1500 }, (_, i) => 'post-' + i);
const plain = { title: 'Annual Residents Evening', highlight: 'Annual Residents Evening' };

describe('resolvePresentation', () => {
  it('returns an identical plan for the same post', () => {
    for (const id of ids.slice(0, 50)) {
      expect(resolvePresentation(post(), id)).toEqual(resolvePresentation(post(), id));
    }
  });

  it('ignores likes, comments, votes and time', () => {
    for (const id of ids.slice(0, 50)) {
      const before = resolvePresentation(post(), id);
      const after = resolvePresentation(
        post({ likeCount: 99, commentCount: 12, rsvpCount: 4, updatedAt: '2027-01-01T00:00:00Z' }),
        id,
      );
      expect(after).toEqual(before);
    }
  });

  it('can reach all 30 layouts through normal selection', () => {
    const seen = new Set<string>();
    const yoga = { title: 'Free yoga in the park', highlight: 'Free yoga in the park' };
    for (const id of ids) {
      seen.add(resolvePresentation(post(yoga), id).layout);
      seen.add(resolvePresentation(post(plain), id).layout);
    }
    expect(seen.size).toBe(30);
  });

  it('only uses artwork tagged with the resolved subject', () => {
    const allowed = POSTER_ASSET_INDEX.subjects['books.exchange']!;
    for (const id of ids.slice(0, 300)) {
      const plan = resolvePresentation(post(), id);
      expect(plan.subject.primary).toBe('books.exchange');
      for (const art of plan.art.filter((a) => a.slot !== 'back')) {
        expect(allowed.some((path) => art.src.endsWith(path)))
          .withContext(plan.layout + ' ' + art.src)
          .toBeTrue();
      }
    }
  });

  it('draws nothing specific when the subject is unknown', () => {
    for (const id of ids.slice(0, 300))
      expect(resolvePresentation(post(plain), id).hasHero).toBeFalse();
  });

  it('keeps ticket layouts for posts with a real date', () => {
    for (const id of ids.slice(0, 300)) {
      expect(resolvePresentation(post({ eventStart: undefined }), id).family).not.toBe('d06');
    }
  });

  it('keeps sensitive categories typographic', () => {
    for (const tag of ['alert', 'health', 'notice', 'dating']) {
      for (const id of ids.slice(0, 60))
        expect(resolvePresentation(post({ tag }), id).hasHero)
          .withContext(tag)
          .toBeFalse();
    }
  });

  it('never shows a stock photo beside an offer', () => {
    const cups = {
      tag: 'shop',
      title: 'Handmade ceramic cups',
      highlight: 'Handmade ceramic cups',
      price: 650,
      eventStart: undefined,
    };
    for (const id of ids.slice(0, 200)) {
      expect(resolvePresentation(post(cups), id).art.some((a) => a.kind === 'photo')).toBeFalse();
    }
  });

  it('excludes artwork that is still awaiting approval', () => {
    const shipped = JSON.stringify(POSTER_ASSET_INDEX);
    for (const name of [
      'teapot',
      'vintage-car',
      'photos/wrench',
      'sewing-machine',
      'typewriter',
      'seashell',
      'scissors',
    ]) {
      expect(shipped).withContext(name).not.toContain(name);
    }
  });

  it('splits a paragraph without a title into headline and body, keeping every word', () => {
    const text =
      'Experience the debut of the Orchestral Qawwali Project, led by a young composer. The performance combines poetry, classical music and powerful vocals for one evening only.';
    const { view } = resolvePresentation(post({ title: undefined, highlight: text }), 'x');
    expect(view.title).toBe(
      'Experience the debut of the Orchestral Qawwali Project, led by a young composer.',
    );
    expect(view.title + ' ' + view.summary).toBe(text);
  });

  it('leaves short text and stored titles alone', () => {
    const short = resolvePresentation(
      post({ title: undefined, highlight: 'Need 2 more for football\nToday at 5' }),
      'x',
    ).view;
    expect([short.title, short.summary]).toEqual(['Need 2 more for football', 'Today at 5']);
    const long = 'A stored title '.repeat(9).trim();
    expect(resolvePresentation(post({ title: long, highlight: long }), 'x').view.title).toBe(long);
  });

  it('survives missing and invalid data', () => {
    const plan = resolvePresentation(
      post({ title: undefined, highlight: '', eventStart: 'not a date' }),
      'x',
    );
    expect(plan.view.title).toBe('Untitled post');
    expect(plan.view.facts.length).toBe(0);
  });
});

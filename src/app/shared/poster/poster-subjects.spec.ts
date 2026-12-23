import { SUBJECT_FIXTURES } from './poster-subjects.fixtures';
import { resolveSubject } from './poster-subjects';

describe('resolveSubject', () => {
  for (const post of SUBJECT_FIXTURES.filter((f) => f.group !== 'holdout')) {
    it(`${post.group}: "${post.title}" -> ${post.expected}`, () => {
      expect(resolveSubject(post).primary).toBe(post.expected);
    });
  }

  it('may miss a subject in unseen wording but never names a wrong one', () => {
    for (const post of SUBJECT_FIXTURES.filter((f) => f.group === 'holdout')) {
      expect([post.expected, 'unknown'])
        .withContext(post.title)
        .toContain(resolveSubject(post).primary);
    }
  });

  it('says why it declined', () => {
    const reason = (title: string) => resolveSubject({ category: 'around', title }).reason;
    expect(reason('Guitar stolen from my car')).toBe('sensitive');
    expect(reason('Football and cricket coaching')).toBe('conflict');
    expect(reason('Lift maintenance')).toBe('weak');
  });

  it('accepts a word with several meanings only when the category supports it', () => {
    expect(resolveSubject({ category: 'food', title: 'Coffee and snacks' }).primary).toBe(
      'food.coffee',
    );
    expect(resolveSubject({ category: 'around', title: 'Coffee and snacks' }).primary).toBe(
      'unknown',
    );
  });

  it('blocks a subject the post negates and records it', () => {
    const match = resolveSubject({
      category: 'event',
      title: 'Quiet dinner',
      summary: 'No live music.',
    });
    expect(match.exclude).toContain('music.live');
    expect(match.primary).not.toBe('music.live');
  });

  it('matches whole words only', () => {
    for (const title of [
      'Birthday party',
      'Booking is open',
      'He is jobless',
      'Careful on the stairs',
    ]) {
      expect(resolveSubject({ category: 'around', title }).primary)
        .withContext(title)
        .toBe('unknown');
    }
  });

  it('does not let repetition raise the score', () => {
    const once = resolveSubject({ category: 'around', title: 'Notes', summary: 'pottery' });
    const many = resolveSubject({
      category: 'around',
      title: 'Notes',
      summary: 'pottery '.repeat(20),
    });
    expect(many.confidence).toBe(once.confidence);
    expect(once.primary).toBe('unknown');
  });

  it('never decides from the category alone', () => {
    for (const category of ['event', 'job', 'food', 'shop', 'travel', 'fitness', 'auto']) {
      expect(resolveSubject({ category, title: 'Hello neighbours' }).confidence)
        .withContext(category)
        .toBe('low');
    }
  });

  it('handles empty text', () => {
    expect(resolveSubject({ category: '', title: '' }).primary).toBe('unknown');
  });
});

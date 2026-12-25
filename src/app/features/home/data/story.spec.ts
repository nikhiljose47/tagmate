import { NEWS_AUTHOR_ID, isStoryOnly, storyCategoryOf } from './story-categories';
import { postTopic } from '../../../shared/utils/post-source.util';
import { storyText } from './story-text';

describe('story categories', () => {
  const idOf = (tag: string, productLink?: string) => storyCategoryOf({ tag, productLink })?.id;

  it('tells commission notices from ordinary jobs and notices', () => {
    expect(idOf('job', 'https://www.keralapsc.gov.in/noti.pdf')).toBe('exams');
    expect(idOf('notice', 'https://websitenew.tgpsc.gov.in/')).toBe('exams');
    expect(idOf('job', 'https://pressrelease.kerala.gov.in/x')).toBe('jobs');
    expect(idOf('job', 'not a url')).toBe('jobs');
    expect(idOf('notice')).toBe('local');
    expect(idOf('hot-now')).toBe('hot-now');
    expect(idOf('dating')).toBeUndefined();
  });

  it('files a post under Technology by its topic, not its tag', () => {
    const topic = (over = {}) => ({
      templateData: {
        topic: { id: 'technology', name: 'Research', research: 'preprint', ...over },
      },
    });
    expect(storyCategoryOf({ tag: 'notice', ...topic() })?.id).toBe('technology');
    expect(storyCategoryOf({ tag: 'notice', ...topic({ id: 'other' }) })?.id).toBe('local');
    expect(isStoryOnly({ tag: 'notice', userId: NEWS_AUTHOR_ID, ...topic() })).toBeTrue();
    expect(postTopic(topic())?.label).toBe('Technology · Research (preprint)');
    expect(postTopic(topic({ research: undefined, name: 'Space' }))?.label).toBe(
      'Technology · Space',
    );
    expect(postTopic({})).toBeNull();
  });

  it('only moves Todbook news out of the feed', () => {
    expect(isStoryOnly({ tag: 'notice', userId: NEWS_AUTHOR_ID })).toBeTrue();
    expect(isStoryOnly({ tag: 'notice', userId: 'resident' })).toBeFalse();
    expect(isStoryOnly({ tag: 'event', userId: NEWS_AUTHOR_ID })).toBeFalse();
    expect(isStoryOnly({ tag: 'hot-now', userId: NEWS_AUTHOR_ID })).toBeFalse();
  });

  it('keeps local posts added by hand in the feed', () => {
    const post = (external_id: string) => ({
      tag: 'around',
      userId: NEWS_AUTHOR_ID,
      templateData: { ingest: { external_id } },
    });
    expect(isStoryOnly(post('local:1'))).toBeFalse();
    expect(isStoryOnly(post('kerala-1'))).toBeTrue();
  });
});

describe('story text', () => {
  it('drops emojis, the repeated title and a source line shown elsewhere', () => {
    const highlight = 'Conclave\n🗓 26 Dec 2026\n📍 Palace\nSource: techsnap.in/events (CC BY 4.0)';
    const templateData = { ingest: { attribution: 'Techsnap' } };
    expect(storyText({ title: 'Conclave', highlight, templateData })).toEqual({
      title: 'Conclave',
      body: '26 Dec 2026\nPalace',
    });
    expect(storyText({ title: 'T', highlight: 'Water is back. Source: a neighbour' }).body).toBe(
      'Water is back. Source: a neighbour',
    );
  });

  it('uses the first line when there is no title', () => {
    expect(storyText({ highlight: 'Road closed\nUse the bypass' })).toEqual({
      title: 'Road closed',
      body: 'Use the bypass',
    });
  });

  it('keeps the joiners Malayalam spelling depends on', () => {
    const word = 'കൗണ്‍സില്‍';
    expect(storyText({ title: word, highlight: '👨‍👩‍👧 family' })).toEqual({
      title: word,
      body: 'family',
    });
  });
});

import { TestBed } from '@angular/core/testing';
import { RouterStateSnapshot } from '@angular/router';
import { Tag } from '../models/tag.model';
import { SeoService } from './seo.service';

describe('SeoService', () => {
  let service: SeoService;
  const visit = (url: string, title?: string) =>
    service.updateTitle({ url, root: { title, children: [] } } as unknown as RouterStateSnapshot);
  const robots = () => document.querySelector('meta[name="robots"]')?.getAttribute('content');

  beforeEach(() => {
    service = TestBed.inject(SeoService);
    spyOn(service, 'buildTitle').and.callFake((snapshot) => snapshot.root.title);
  });

  it('indexes the home page under one address, ignoring query strings', () => {
    visit('/?utm=x');
    expect(document.title).toBe('Todbook — Local News, Events & Offers Near You');
    expect(robots()).toBe('index, follow');
    expect(document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href).toBe(
      'https://todbook.com/',
    );
  });

  it('keeps private and missing pages out of search', () => {
    visit('/messages', 'Messages');
    expect(document.title).toBe('Messages | Todbook');
    expect(robots()).toBe('noindex');
    visit('/not-found', 'Page not found');
    expect(robots()).toBe('noindex');
  });

  it('describes a post, and drops a missing one from search', () => {
    visit('/posts/1');
    service.setPost({
      highlight: 'Fresh  bread\ntoday',
      state: 'Kerala',
      images: [],
    } as unknown as Tag);
    expect(document.title).toBe('Fresh bread today – Kerala | Todbook');
    expect(robots()).toBe('index, follow');
    service.setPost({ highlight: 'Hi', tag: 'dating', images: [] } as unknown as Tag);
    expect(robots()).toBe('noindex');
    service.setPost(null);
    expect(robots()).toBe('noindex');
  });
});

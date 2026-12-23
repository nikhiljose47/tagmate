import { Injectable, signal } from '@angular/core';
import { Tag } from '../../core/models/tag.model';

export const FEED_MAIN_CATEGORIES = ['hot-now', 'dating', 'game', 'job', 'around'] as const;
export type FeedMainCategory = (typeof FEED_MAIN_CATEGORIES)[number];

export interface FeedArea {
  readonly id: string;
  readonly label: string;
  readonly country: string;
  readonly hood: string;
  readonly categories: readonly string[];
  readonly categoryCounts: Readonly<Record<FeedMainCategory, number>>;
  readonly postCount: number;
}

export interface FeedScope {
  readonly areaId: string;
  readonly location: string;
  readonly country: string;
  readonly hood: string;
  readonly category: string;
  /** True when the user picked a place from global search that has no posts yet. */
  readonly freeform?: boolean;
}

@Injectable({ providedIn: 'root' })
export class WorkspaceStateService {
  readonly selectedPost = signal<Tag | null>(null);
  readonly feedAreas = signal<readonly FeedArea[]>([]);
  readonly feedScope = signal<FeedScope | null>(null);
  /** Regular community posts by default; advertisements/services when enabled. */
  readonly availableMode = signal(false);
  readonly availableCategory = signal<string | null>(null);

  /** Set by a page to ask the top bar to open its area picker; the top bar clears it. */
  readonly areaPickerRequested = signal(false);

  selectPost(post: Tag | null): void {
    this.selectedPost.set(post);
  }
}

import { Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Tag } from '../../../core/models/tag.model';
import { SocialInteractionsService } from '../../../core/services/social-interactions.service';
import { MINUTE_MS } from '../../../core/constants/time.constants';

/** What the home feed needs to reappear exactly as the user left it. */
export interface HomeFeedSnapshot {
  readonly posts: Tag[];
  readonly offset: number;
  readonly wide: boolean;
  readonly localLoaded: number;
  readonly hasMore: boolean;
  readonly loadedAreaId: string | null;
  /** Slide that was centred, so the scroll position can be restored. */
  readonly activeKey: string;
  readonly scopeKey: string;
}

/** Older than this, the feed loads from scratch instead. */
const SNAPSHOT_TTL_MS = 10 * MINUTE_MS;

/** Keeps the home feed in memory while another page is open, so coming back does not reload it. */
@Injectable({ providedIn: 'root' })
export class HomeFeedCacheService {
  private readonly social = inject(SocialInteractionsService);
  private snapshot: HomeFeedSnapshot | null = null;
  private savedAt = 0;

  constructor() {
    this.social.postDeleted$.pipe(takeUntilDestroyed()).subscribe((key) => {
      if (!this.snapshot) return;
      this.snapshot = {
        ...this.snapshot,
        posts: this.snapshot.posts.filter((post) => this.social.postKey(post) !== key),
      };
    });
  }

  save(snapshot: HomeFeedSnapshot): void {
    this.snapshot = snapshot;
    this.savedAt = Date.now();
  }

  /** Returns the saved feed once, or null when there is none or it is too old. */
  take(): HomeFeedSnapshot | null {
    const snapshot = this.snapshot;
    this.snapshot = null;
    return snapshot?.posts.length && Date.now() - this.savedAt < SNAPSHOT_TTL_MS ? snapshot : null;
  }

  clear(): void {
    this.snapshot = null;
  }
}

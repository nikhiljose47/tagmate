import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  OnInit,
  computed,
  input,
  signal,
} from '@angular/core';
import { Tag } from '../../../core/models/tag.model';
import { isPostLive, postEndsAt } from '../../utils/post-lifetime.util';
import { MINUTE_MS } from '../../../core/constants/time.constants';

const REFRESH_MS = 15_000;

/** Time left on a post, by the same rule that decides whether it is shown in the feed. */
@Component({
  selector: 'app-lifespan-badge',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (status(); as s) {
      <span class="lifespan-badge" [class]="'severity-' + s.severity">
        <i class="bi bi-clock" aria-hidden="true"></i> {{ s.text }}
      </span>
    }
  `,
})
export class LifespanBadgeComponent implements OnInit, OnDestroy {
  readonly post = input.required<Tag>();

  private readonly now = signal(Date.now());
  private intervalId?: ReturnType<typeof setInterval>;

  /** Null when the post has no known time limit: nothing is claimed about it. */
  protected readonly status = computed<{ text: string; severity: string } | null>(() => {
    const post = this.post();
    const now = this.now();
    if (!isPostLive(post, now)) {
      return { text: post.eventStart || post.eventEnd ? 'Ended' : 'Expired', severity: 'high' };
    }
    const endsAt = postEndsAt(post);
    if (endsAt === null) return null;

    const minutes = Math.max(1, Math.floor((endsAt - now) / MINUTE_MS));
    const hours = Math.floor(minutes / 60);
    const text =
      hours >= 48
        ? `${Math.floor(hours / 24)} days left`
        : hours > 0
          ? `${hours}h ${minutes % 60}m left`
          : `${minutes}m left`;
    return { text, severity: minutes < 15 ? 'high' : minutes < 120 ? 'medium' : 'low' };
  });

  ngOnInit(): void {
    this.intervalId = setInterval(() => this.now.set(Date.now()), REFRESH_MS);
  }

  ngOnDestroy(): void {
    clearInterval(this.intervalId);
  }
}

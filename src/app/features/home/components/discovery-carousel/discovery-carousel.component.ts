import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { StoryCategoryId } from '../../data/story-categories';
import { StoryGroup } from '../../services/story.service';

/** Row of category circles above the feed. A coloured ring means there is something unread. */
@Component({
  selector: 'app-discovery-carousel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './discovery-carousel.component.html',
  styleUrl: './discovery-carousel.component.scss',
})
export class DiscoveryCarouselComponent {
  readonly groups = input.required<readonly StoryGroup[]>();
  readonly loading = input(false);
  /** Category the feed is currently narrowed to, if any. */
  readonly active = input<string | null>(null);
  readonly opened = output<StoryCategoryId>();

  protected readonly placeholders = [1, 2, 3, 4, 5];
}

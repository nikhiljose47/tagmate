import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterRenderEffect,
  computed,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { Tag } from '../../../../core/models/tag.model';
import {
  deviceStorageKey,
  readVersionedLocalStorage,
  writeVersionedLocalStorage,
} from '../../../../core/utils/local-storage.util';
import { TimeAgoPipe } from '../../../../shared/pipes/time-ago.pipe';
import { storyCategoryOf } from '../../data/story-categories';

const PAUSED_KEY = deviceStorageKey('ticker-paused');
const PAUSED_VERSION = 1;
/** Reading speed of the moving line. */
const PIXELS_PER_SECOND = 45;

/** One slim moving line with the newest real posts. Hidden when there are none. */
@Component({
  selector: 'app-live-ticker',
  standalone: true,
  imports: [RouterLink, TimeAgoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './live-ticker.component.html',
  styleUrl: './live-ticker.component.scss',
})
export class LiveTickerComponent {
  readonly posts = input.required<readonly Tag[]>();

  protected readonly paused = signal(
    readVersionedLocalStorage<boolean>(PAUSED_KEY, PAUSED_VERSION, false),
  );
  protected readonly items = computed(() =>
    this.posts().map((post) => {
      const category = storyCategoryOf(post);
      return {
        id: post.id,
        label: category?.label ?? post.tag,
        tone: category?.tone ?? 'var(--tm-muted)',
        title: (post.title || post.highlight).split('\n')[0]!.slice(0, 110),
        createdAt: post.createdAt,
      };
    }),
  );

  private readonly view = viewChild<ElementRef<HTMLElement>>('view');
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');
  /** Width of one copy of the line; 0 while it fits and has no reason to move. */
  private readonly width = signal(0);
  protected readonly canMove = computed(() => this.width() > 0);
  protected readonly moving = computed(() => this.canMove() && !this.paused());
  protected readonly seconds = computed(() => Math.round(this.width() / PIXELS_PER_SECOND));

  private readonly measure = afterRenderEffect((onCleanup) => {
    this.items();
    const view = this.view()?.nativeElement;
    const list = this.list()?.nativeElement;
    if (!view || !list || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() =>
      this.width.set(list.offsetWidth > view.clientWidth ? list.offsetWidth : 0),
    );
    observer.observe(view);
    observer.observe(list);
    onCleanup(() => observer.disconnect());
  });

  constructor() {
    void this.measure;
  }

  protected toggle(): void {
    this.paused.update((paused) => !paused);
    writeVersionedLocalStorage(PAUSED_KEY, PAUSED_VERSION, this.paused());
  }
}

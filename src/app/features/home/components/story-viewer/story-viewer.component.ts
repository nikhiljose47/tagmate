import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnInit,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { stateName } from '../../../../core/data/state-codes';
import { Tag, wideScopeLabel } from '../../../../core/models/tag.model';
import { SocialInteractionsService } from '../../../../core/services/social-interactions.service';
import { ToastService } from '../../../../core/services/toast.service';
import { postTopic } from '../../../../shared/utils/post-source.util';
import { StoryCategoryId } from '../../data/story-categories';
import { storyText } from '../../data/story-text';
import { postSource } from '../../../../shared/utils/post-source.util';
import { StoryGroup, StoryService } from '../../services/story.service';
import { isVideoUrl } from '../../../../shared/utils/media.util';

/** Up to this many characters, a story without a picture is set in larger type. */
const SHORT_TEXT = 280;
const SWIPE_PX = 50;
const TAP_PX = 10;
/** Share of the width, from the left, where a tap goes back. */
const BACK_ZONE = 0.3;

/**
 * Full-screen story reader (a centred panel on wide screens). Never advances on its own: most
 * stories are text, and reading speed is the reader's business.
 *
 * A native modal dialog gives the focus trap, Escape and top-layer stacking for free.
 */
@Component({
  selector: 'app-story-viewer',
  standalone: true,
  imports: [DatePipe, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './story-viewer.component.html',
  styleUrl: './story-viewer.component.scss',
})
export class StoryViewerComponent implements OnInit {
  protected readonly social = inject(SocialInteractionsService);
  protected readonly toast = inject(ToastService);
  private readonly stories = inject(StoryService);

  readonly groups = input.required<readonly StoryGroup[]>();
  readonly start = input.required<string>();

  readonly closed = output<void>();
  readonly explored = output<StoryCategoryId>();
  readonly shared = output<Tag>();
  readonly saved = output<Tag>();

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly page = viewChild<ElementRef<HTMLElement>>('page');

  /** Fixed on opening: reading a story re-sorts the live list, which must not move this one. */
  private readonly snapshot = signal<readonly StoryGroup[]>([]);
  private readonly groupIndex = signal(0);
  protected readonly storyIndex = signal(0);
  private readonly brokenMedia = signal<ReadonlySet<string>>(new Set());
  private press: { x: number; y: number } | null = null;

  protected readonly group = computed(() => this.snapshot()[this.groupIndex()]);
  protected readonly isFirst = computed(() => !this.groupIndex() && !this.storyIndex());

  protected readonly story = computed(() => {
    const post = this.group()?.posts[this.storyIndex()];
    if (!post) return null;
    const media = post.images?.find((url) => url && !this.brokenMedia().has(url)) ?? '';
    const link = URL.canParse(post.productLink ?? '') ? new URL(post.productLink!) : null;
    const source = postSource(post);
    const text = storyText(post);
    return {
      ...text,
      isShort: !media && text.title.length + text.body.length <= SHORT_TEXT,
      post,
      key: this.social.postKey(post),
      media,
      isVideo: isVideoUrl(media),
      // Without a stored publisher, the site a post links to is the only thing known for certain.
      link: source ? source.url : (link?.href ?? ''),
      label: postTopic(post)?.label ?? '',
      source: source?.name ?? link?.hostname.replace(/^www\./, '') ?? '',
      place: wideScopeLabel(post) || stateName(post.state ?? '', post.country ?? ''),
      date: post.publishedAt ?? post.createdAt,
    };
  });

  constructor() {
    afterNextRender(() => this.dialog().nativeElement.showModal());
  }

  ngOnInit(): void {
    const groups = this.groups();
    this.snapshot.set(groups);
    this.open(
      Math.max(
        0,
        groups.findIndex((g) => g.category.id === this.start()),
      ),
      0,
    );
  }

  protected next(): void {
    const group = this.group();
    if (group && this.storyIndex() < group.posts.length - 1) {
      this.open(this.groupIndex(), this.storyIndex() + 1);
    } else {
      this.nextCategory();
    }
  }

  protected previous(): void {
    if (this.storyIndex() > 0) this.open(this.groupIndex(), this.storyIndex() - 1);
    else this.previousCategory();
  }

  protected onKeydown(event: KeyboardEvent): void {
    // A focused video uses the arrow keys to seek.
    if (event.target instanceof HTMLVideoElement) return;
    if (event.key === 'ArrowRight') this.next();
    else if (event.key === 'ArrowLeft') this.previous();
    else return;
    event.preventDefault();
  }

  protected onPointerDown(event: PointerEvent): void {
    const control = (event.target as HTMLElement).closest('a, button, video');
    this.press = control || !event.isPrimary ? null : { x: event.clientX, y: event.clientY };
  }

  /** Tap the sides for the previous or next story; swipe for the previous or next category. */
  protected onPointerUp(event: PointerEvent): void {
    const press = this.press;
    this.press = null;
    if (!press || event.button !== 0) return;
    const dx = event.clientX - press.x;
    const dy = event.clientY - press.y;

    if (Math.abs(dx) < TAP_PX && Math.abs(dy) < TAP_PX) {
      const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
      if (event.clientX - box.left < box.width * BACK_ZONE) this.previous();
      else this.next();
      return;
    }
    // Dragging with a mouse selects text; only a finger or pen swipes.
    if (event.pointerType === 'mouse') return;
    if (Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(dy)) {
      if (dx < 0) this.nextCategory();
      else this.previousCategory();
    }
  }

  protected cancelPress(): void {
    this.press = null;
  }

  protected onBackdrop(event: MouseEvent): void {
    if (event.target === this.dialog().nativeElement) this.close();
  }

  /** Escape: the page owns closing, because it also has to update the address. */
  protected onCancel(event: Event): void {
    event.preventDefault();
    this.close();
  }

  /** Closing the dialog itself hands focus back to the circle that opened it. */
  protected close(): void {
    this.dialog().nativeElement.close();
    this.closed.emit();
  }

  protected explore(id: StoryCategoryId): void {
    this.dialog().nativeElement.close();
    this.explored.emit(id);
  }

  protected mediaFailed(url: string): void {
    this.brokenMedia.update((broken) => new Set(broken).add(url));
  }

  private nextCategory(): void {
    if (this.groupIndex() < this.snapshot().length - 1) this.open(this.groupIndex() + 1, 0);
    else this.close();
  }

  private previousCategory(): void {
    if (this.groupIndex() > 0) this.open(this.groupIndex() - 1, 0);
  }

  private open(group: number, story: number): void {
    this.groupIndex.set(group);
    this.storyIndex.set(story);
    this.page()?.nativeElement.scrollTo({ top: 0 });
    const post = this.group()?.posts[story];
    if (post) this.stories.markSeen(post);
  }
}

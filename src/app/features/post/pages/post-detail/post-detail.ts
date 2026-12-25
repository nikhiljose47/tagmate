import {
  postMedia,
  postTopic,
  postSource,
  withoutWrittenSource,
} from '../../../../shared/utils/post-source.util';
import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { DomSanitizer } from '@angular/platform-browser';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import {
  PostStatus,
  Tag,
  ThreadedComment,
  wideScopeLabel,
} from '../../../../core/models/tag.model';
import { AppRoute } from '../../../../core/enums/route.enum';
import { TAG_REPOSITORY } from '../../../../core/repositories/repository.tokens';
import { SeoService } from '../../../../core/services/seo.service';
import { LoggerService } from '../../../../core/services/logger.service';
import { SharedStateService } from '../../../../core/services/shared-state.service';
import { SocialInteractionsService } from '../../../../core/services/social-interactions.service';
import { ToastService } from '../../../../core/services/toast.service';
import { AvatarComponent } from '../../../../shared/components/avatar/avatar.component';
import { EmptyStateComponent } from '../../../../shared/components/empty-state/empty-state.component';
import { TagEmojiPipe } from '../../../../shared/pipes/tag-emoji.pipe';
import { TagGradientPipe } from '../../../../shared/pipes/tag-gradient.pipe';
import { ContrastTextPipe } from '../../../../shared/pipes/contrast-text.pipe';
import { TimeAgoPipe } from '../../../../shared/pipes/time-ago.pipe';
import { LifespanBadgeComponent } from '../../../../shared/components/lifespan-badge/lifespan-badge.component';
import { PostMenuComponent } from '../../../../shared/components/post-menu/post-menu.component';
import { SocialPlatformService } from '../../../../core/services/social-platform.service';
import {
  SocialProfile,
  allowedStatusesForTag,
  isEventLikePost,
} from '../../../../core/models/social.model';
import { ConfirmDialogService } from '../../../../core/services/confirm-dialog.service';
import {
  DropdownComponent,
  DropdownOption,
} from '../../../../shared/components/dropdown/dropdown.component';
import { PostPublicationService } from '../../../../core/services/post-publication.service';
import { PostPublication } from '../../../../core/models/post-publication.model';
import {
  BusinessPostContentComponent,
  formatEventRange,
} from '../../components/business-post-content/business-post-content.component';

@Component({
  selector: 'app-post-detail',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterLink,
    AvatarComponent,
    EmptyStateComponent,
    TagEmojiPipe,
    TagGradientPipe,
    ContrastTextPipe,
    TimeAgoPipe,
    LifespanBadgeComponent,
    PostMenuComponent,
    BusinessPostContentComponent,
    DropdownComponent,
  ],
  templateUrl: './post-detail.html',
  styleUrl: './post-detail.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PostDetailPage implements OnInit {
  protected readonly wideScopeLabel = wideScopeLabel;
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly tagRepo = inject(TAG_REPOSITORY);
  private readonly shared = inject(SharedStateService);
  private readonly toast = inject(ToastService);
  private readonly logger = inject(LoggerService);
  private readonly seo = inject(SeoService);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly social = inject(SocialInteractionsService);
  protected readonly platform = inject(SocialPlatformService);
  private readonly confirmDialog = inject(ConfirmDialogService);
  private readonly publicationsApi = inject(PostPublicationService);

  protected readonly post = signal<Tag | null>(null);
  /** Website/Instagram publish status — owner-only, business posts only. */
  protected readonly publications = signal<PostPublication[]>([]);
  protected readonly retryingPublicationId = signal<string | null>(null);
  private readonly sanitizer = inject(DomSanitizer);
  protected readonly media = computed(() => postMedia(this.post()));
  protected readonly topic = computed(() => postTopic(this.post()));
  /** YouTube is contacted only after the reader presses play. */
  protected readonly playing = signal(false);
  protected readonly videoUrl = computed(() => {
    const id = this.media().video;
    // The id is checked to be 11 plain characters, so nothing else can get into the address.
    return id
      ? this.sanitizer.bypassSecurityTrustResourceUrl(
          `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`,
        )
      : null;
  });
  protected readonly currentImage = computed(() => this.post()?.images[this.mediaIndex()] ?? null);
  protected readonly relatedPosts = signal<Tag[]>([]);
  protected readonly isLoading = signal(true);
  protected readonly commentText = signal('');
  protected readonly replyText = signal('');
  protected readonly replyTo = signal<string | null>(null);
  protected readonly messageText = signal('');
  protected readonly showMessageBox = signal(false);
  protected readonly mediaIndex = signal(0);
  protected readonly commentSort = signal<'helpful' | 'newest'>('helpful');
  protected readonly commentSortOptions: DropdownOption[] = [
    { label: 'Most helpful', value: 'helpful' },
    { label: 'Newest', value: 'newest' },
  ];

  protected onCommentSortChange(value: string): void {
    this.commentSort.set(value === 'newest' ? 'newest' : 'helpful');
  }
  protected readonly editingCommentId = signal<string | null>(null);
  protected readonly editCommentText = signal('');
  protected readonly expandedThreads = signal(new Set<string>());
  protected readonly mentionSuggestions = signal<SocialProfile[]>([]);
  protected readonly mentionContext = signal<'comment' | 'reply'>('comment');
  protected readonly mentionUserIds = signal<Record<string, string>>({});
  protected readonly statusNote = signal('');
  protected readonly statusSaving = signal(false);

  protected readonly visibleComments = computed(() => {
    const post = this.post();
    if (!post) return [];
    const items = this.social
      .topLevelCommentsFor(post)
      .filter((comment) => !this.platform.isBlocked(comment.authorUid));
    return [...items].sort((a, b) =>
      this.commentSort() === 'helpful'
        ? b.upvotes - a.upvotes || b.createdAt.localeCompare(a.createdAt)
        : b.createdAt.localeCompare(a.createdAt),
    );
  });

  protected readonly repliesByComment = computed<Record<string, ThreadedComment[]>>(() => {
    const post = this.post();
    if (!post) return {};
    const grouped: Record<string, ThreadedComment[]> = {};
    for (const reply of this.social.commentsFor(post)) {
      if (!reply.parentId || this.platform.isBlocked(reply.authorUid)) continue;
      grouped[reply.parentId] = [...(grouped[reply.parentId] ?? []), reply];
    }
    return grouped;
  });

  protected readonly postKey = computed(() => {
    const post = this.post();
    return post ? this.social.postKey(post) : '';
  });

  ngOnInit(): void {
    this.social.activateRealtime();

    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((params) => {
      const id = decodeURIComponent(params.get('id') ?? '');
      if (!id) {
        this.isLoading.set(false);
        return;
      }
      this.mediaIndex.set(0);
      this.showMessageBox.set(false);
      this.loadPost(id);
      if (typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });

    // If this post (or one shown in "related") gets deleted anywhere, react immediately.
    this.social.postDeleted$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((deletedKey) => {
      this.relatedPosts.update((posts) =>
        posts.filter((p) => this.social.postKey(p) !== deletedKey),
      );

      if (this.postKey() === deletedKey) {
        this.toast.show('This post was deleted.', 'info');
        void this.router.navigate([AppRoute.Home]);
      }
    });

    this.tagRepo
      .liveTagUpdates()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((updated) => {
        if (this.postKey() === this.social.postKey(updated)) this.post.set(updated);
        this.relatedPosts.update((posts) =>
          posts.map((post) =>
            this.social.postKey(post) === this.social.postKey(updated) ? updated : post,
          ),
        );
      });
  }

  // Removed ngOnDestroy since ticker interval is gone

  protected neighborhoodSlug(post: Tag): string {
    return this.slugFor(post.hoodId || 'nearby');
  }

  /** Friendly eventStart/eventEnd label for the event/RSVP box — shared with
   *  BusinessPostContentComponent's formatting instead of a second copy. */
  protected eventRangeLabel(post: Tag): string {
    return formatEventRange(post.eventStart, post.eventEnd);
  }

  /** True for the legacy personal 'event' category or any business post using
   *  an event-style subtype (e.g. tag=food, postSubtype=event) — Step 4.B. */
  protected isEventLike(post: Tag): boolean {
    return isEventLikePost(post);
  }

  protected toggleLike(): void {
    const post = this.post();
    if (post) this.social.toggleLike(post);
  }

  protected toggleSave(): void {
    const post = this.post();
    if (!post) return;
    const wasSaved = this.social.isSaved(post);
    const saved = this.social.toggleSave(post);
    // Unchanged for guests and offline; the service has already said why.
    if (saved === wasSaved) return;
    this.toast.show(saved ? 'Post saved.' : 'Post removed from saved.', 'success');
  }

  protected addComment(): void {
    const post = this.post();
    const text = this.commentText().trim();
    // Guard on the trimmed text itself (not just the button's [disabled],
    // which lags a tick behind) — clearing the signal synchronously below
    // means a genuine second click always sees it empty here and no-ops.
    if (!post || !text) return;
    this.commentText.set('');
    this.mentionSuggestions.set([]);
    this.social.addComment(post, text);
  }

  protected addReply(parentId: string): void {
    const post = this.post();
    const text = this.replyText().trim();
    if (!post || !text) return;
    this.replyText.set('');
    this.replyTo.set(null);
    this.mentionSuggestions.set([]);
    this.social.addComment(post, text, 'You', parentId);
  }

  protected upvoteComment(commentId: string): void {
    const post = this.post();
    if (post) this.social.upvoteComment(post, commentId);
  }

  protected toggleThread(commentId: string): void {
    this.expandedThreads.update((current) => {
      const next = new Set(current);
      if (next.has(commentId)) {
        next.delete(commentId);
      } else {
        next.add(commentId);
      }
      return next;
    });
  }

  protected beginEdit(comment: ThreadedComment): void {
    this.editingCommentId.set(comment.id);
    this.editCommentText.set(comment.text);
  }

  protected async saveCommentEdit(comment: ThreadedComment): Promise<void> {
    const post = this.post();
    if (post && (await this.social.editComment(post, comment, this.editCommentText())))
      this.editingCommentId.set(null);
  }

  private loadPost(id: string): void {
    this.isLoading.set(true);
    this.tagRepo
      .getById(id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (post) => {
          this.post.set(post);
          this.seo.setPost(post);
          this.isLoading.set(false);
          if (post) {
            this.loadRelated(post);
            void this.platform.hydratePostTrust(this.social.postKey(post));
            if (post.postType === 'business' && post.userId === this.platform.myUid() && post.id) {
              this.loadPublications(post.id);
            }
          }
        },
        error: (err) => {
          this.logger.error('Failed to load post detail', err);
          this.toast.show('Could not load this post.', 'danger');
          this.isLoading.set(false);
        },
      });
  }

  protected async deleteComment(comment: ThreadedComment): Promise<void> {
    const post = this.post();
    if (!post) return;
    const hasReplies = (this.repliesByComment()[comment.id] ?? []).length > 0;
    const confirmed = await this.confirmDialog.confirm({
      title: 'Delete comment?',
      message: hasReplies
        ? 'The comment text will be removed while replies remain visible.'
        : 'Are you sure you want to delete this comment? This action cannot be undone.',
      confirmText: 'Delete',
      danger: true,
    });
    if (confirmed) await this.social.deleteComment(post, comment);
  }

  protected async reportComment(comment: ThreadedComment): Promise<void> {
    await this.platform.reportComment(comment.id);
  }

  protected onMentionInput(value: string, context: 'comment' | 'reply'): void {
    if (context === 'comment') {
      this.commentText.set(value);
    } else {
      this.replyText.set(value);
    }
    this.mentionContext.set(context);
    const match = value.match(/(?:^|\s)@([a-z0-9_.-]{1,30})$/i);
    if (!match) {
      this.mentionSuggestions.set([]);
      return;
    }
    void this.platform
      .searchProfiles(match[1] ?? '', 5)
      .then((profiles) => this.mentionSuggestions.set(profiles));
  }

  protected chooseMention(profile: SocialProfile): void {
    const context = this.mentionContext();
    const source = context === 'comment' ? this.commentText() : this.replyText();
    const updated = source.replace(/@([a-z0-9_.-]*)$/i, `@${profile.name} `);
    if (context === 'comment') {
      this.commentText.set(updated);
    } else {
      this.replyText.set(updated);
    }
    this.mentionSuggestions.set([]);
  }

  protected mentionUid(name: string): string | null {
    const key = name.toLowerCase();
    const cached = this.mentionUserIds()[key];
    if (cached) return cached;
    void this.platform.searchProfiles(name, 3).then((profiles) => {
      const exact = profiles.find((profile) => profile.name.toLowerCase() === key);
      if (exact) this.mentionUserIds.update((state) => ({ ...state, [key]: exact.uid }));
    });
    return null;
  }

  protected allowedStatuses(post: Tag): readonly PostStatus[] {
    return allowedStatusesForTag(post.tag);
  }

  protected confirmationCount(post: Tag): number {
    return (
      this.platform.confirmationsFor(this.social.postKey(post)).length ||
      post.verificationCount ||
      0
    );
  }

  protected async toggleConfirmation(post: Tag): Promise<void> {
    const confirmed = await this.platform.toggleConfirmation(post);
    this.toast.show(confirmed ? 'Update confirmed.' : 'Confirmation removed.', 'success');
  }

  protected async updateStatus(post: Tag, status: PostStatus): Promise<void> {
    this.statusSaving.set(true);
    const saved = await this.platform.setPostStatus(post, status, this.statusNote());
    this.statusSaving.set(false);
    if (saved) {
      this.post.update((current) =>
        current
          ? { ...current, currentStatus: status, statusUpdatedAt: new Date().toISOString() }
          : current,
      );
      this.statusNote.set('');
      this.toast.show(`Post marked ${status}.`, 'success');
    }
  }

  protected toggleRsvp(): void {
    const post = this.post();
    if (!post) return;
    const attending = this.social.toggleRsvp(post);
    this.toast.show(attending ? 'RSVP saved.' : 'RSVP removed.', 'success');
  }

  // --- Polls ---

  votePoll(optionIndex: number): void {
    const p = this.post();
    if (!p) return;
    const key = this.postKey();
    this.social.votePoll(key, optionIndex);
    this.toast.show('Vote recorded!', 'success');
  }

  hasVotedPoll(optionIndex: number): boolean {
    const p = this.post();
    if (!p) return false;
    return this.social.hasVotedPoll(this.postKey(), optionIndex);
  }

  getPollPercentage(optionIndex: number): number {
    const p = this.post();
    if (!p) return 0;
    const key = this.postKey();
    const total = this.social.totalPollVotes(key);
    if (total === 0) return 0;
    const votes = this.social.getPollVotes(key);
    const optKey = optionIndex.toString();
    const count = votes[optKey] ? votes[optKey].length : 0;
    return Math.round((count / total) * 100);
  }

  protected sendMessage(): void {
    const post = this.post();
    const text = this.messageText().trim();
    if (!post || !text) return;
    this.messageText.set('');
    this.showMessageBox.set(false);
    this.social.sendMessage(post, text);
  }

  /** Attribution for imported (licensed/official) posts; null for ordinary user posts. Links are https-only. */
  protected readonly postSource = postSource;

  /** The post's text, without the source line that is shown as a link below it. */
  protected bodyText(post: Tag): string {
    const text = post.highlight ?? '';
    return postSource(post) ? withoutWrittenSource(text) : text;
  }

  protected openMap(): void {
    const post = this.post();
    if (!post || post.lat === null || post.lng === null) return;
    this.shared.updateCoordinates(post.lat, post.lng);
    this.shared.updateText(post.highlight || post.hoodId || 'Selected post');
    void this.router.navigate([AppRoute.Hood]);
  }

  protected openDirections(mode: 'driving' | 'walking'): void {
    const post = this.post();
    if (!post || post.lat === null || post.lng === null || typeof window === 'undefined') return;
    const profile = mode === 'walking' ? 'foot' : 'car';
    const url = `https://www.openstreetmap.org/directions?engine=fossgis_osrm_${profile}&route=;${post.lat},${post.lng}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  protected selectMedia(index: number): void {
    this.mediaIndex.set(index);
  }

  protected nextMedia(): void {
    const post = this.post();
    if (!post?.images?.length) return;
    this.mediaIndex.set((this.mediaIndex() + 1) % post.images.length);
  }

  protected prevMedia(): void {
    const post = this.post();
    if (!post?.images?.length) return;
    this.mediaIndex.set((this.mediaIndex() - 1 + post.images.length) % post.images.length);
  }

  protected isVideoUrl(url: string): boolean {
    return /\.(mp4|webm|mov|m4v)(\?|$)/i.test(url);
  }

  protected async sharePost(): Promise<void> {
    const post = this.post();
    if (!post) return;
    const text = post.highlight || 'Check out this Todbook post.';
    const url = typeof window !== 'undefined' ? window.location.href : '';

    try {
      if (navigator.share) {
        await navigator.share({ title: 'Todbook post', text, url });
        return;
      }

      await navigator.clipboard?.writeText(`${text} ${url}`.trim());
      this.toast.show('Share link copied.', 'success');
    } catch {
      this.toast.show('Share was cancelled.', 'info');
    }
  }

  protected reportPost(): void {
    const post = this.post();
    if (!post) return;
    this.social.reportPost(post);
    this.toast.show('Post hidden and flagged for review.', 'warning');
    void this.router.navigate([AppRoute.Home]);
  }

  protected async deletePost(): Promise<void> {
    const post = this.post();
    if (!post) return;
    const deleted = await this.social.confirmAndDeletePost(post);
    if (deleted) void this.router.navigate([AppRoute.Home]);
  }

  private loadRelated(post: Tag): void {
    this.tagRepo
      .getFiltered({ tags: [post.tag] })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (posts) => {
          this.relatedPosts.set(
            posts
              .filter((candidate) => this.social.postKey(candidate) !== this.social.postKey(post))
              .filter((candidate) => !this.platform.isBlocked(candidate.userId))
              .slice(0, 3),
          );
        },
        error: (err) => this.logger.error('Failed to load related posts', err),
      });
  }

  private loadPublications(postId: string): void {
    this.publicationsApi
      .getForPost(postId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (rows) => this.publications.set(rows),
        error: (err) => this.logger.error('Failed to load publish status', err),
      });
  }

  protected instagramPublication(): PostPublication | undefined {
    return this.publications().find((p) => p.provider === 'instagram');
  }

  protected websitePublication(): PostPublication | undefined {
    return this.publications().find((p) => p.provider === 'website');
  }

  async retryInstagramPublish(publication: PostPublication): Promise<void> {
    this.retryingPublicationId.set(publication.id);
    try {
      await this.publicationsApi.retryInstagram(publication.id);
      this.toast.show('Retrying Instagram publish…', 'info');
      const postId = this.post()?.id;
      if (postId) {
        // The actual Meta call runs server-side in the background — reload
        // once immediately and once shortly after so the result shows up
        // without requiring a manual page refresh.
        this.loadPublications(postId);
        setTimeout(() => this.loadPublications(postId), 4000);
      }
    } catch (err: unknown) {
      this.logger.error('Failed to retry Instagram publish', err);
      this.toast.show('Could not retry right now. Try again.', 'danger');
    } finally {
      this.retryingPublicationId.set(null);
    }
  }

  private slugFor(value: string): string {
    return (
      value
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'nearby'
    );
  }
}

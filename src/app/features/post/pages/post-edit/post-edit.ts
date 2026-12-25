import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  OnInit,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Tag } from '../../../../core/models/tag.model';
import { TAG_REPOSITORY } from '../../../../core/repositories/repository.tokens';
import { UserSessionService } from '../../../../core/services/user-session.service';
import { SharedStateService } from '../../../../core/services/shared-state.service';
import { ToastService } from '../../../../core/services/toast.service';
import { LoggerService } from '../../../../core/services/logger.service';
import { LocationPickerComponent } from '../../components/location-picker/location-picker.component';
import { formatDiameter, postArea } from '../../../../shared/utils/area.util';
import { TagEmojiPipe } from '../../../../shared/pipes/tag-emoji.pipe';
import { TagGradientPipe } from '../../../../shared/pipes/tag-gradient.pipe';

@Component({
  selector: 'app-post-edit',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CommonModule,
    FormsModule,
    RouterLink,
    LocationPickerComponent,
    TagEmojiPipe,
    TagGradientPipe,
  ],
  templateUrl: './post-edit.html',
  styleUrls: ['./post-edit.scss'],
})
export class PostEditComponent implements OnInit, OnDestroy {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly tagRepo = inject(TAG_REPOSITORY);
  private readonly userSession = inject(UserSessionService);
  private readonly toast = inject(ToastService);
  private readonly logger = inject(LoggerService);

  postId = '';
  post = signal<Tag | null>(null);
  headline = signal('');
  isSubmitting = signal(false);
  isLoading = signal(true);

  private readonly shared = inject(SharedStateService);
  private readonly locationPicker = viewChild(LocationPickerComponent);
  readonly editingLocation = signal(false);
  /** Null for state/national posts, which have no position to change. */
  readonly locationLabel = computed(() => {
    const p = this.post();
    if (!p || p.lat === null || p.lng === null || (!p.lat && !p.lng)) return null;
    const area = postArea(p);
    return (
      (p.hoodId || 'Pinned location') + (area ? ` · ${formatDiameter(area.radiusM)} area` : '')
    );
  });
  /** The picker writes to shared state, so what the composer had there is put back on leaving. */
  private restoreShared?: () => void;

  startLocationEdit(): void {
    const p = this.post();
    if (!p || p.lat === null || p.lng === null) return;
    const { shared } = this;
    const [text, coords, radiusM] = [shared.text(), shared.coordinates(), shared.radiusM()];
    const [state, country, type] = [shared.state(), shared.country(), shared.locationType()];
    this.restoreShared = () => {
      shared.clear();
      shared.updateText(text);
      shared.updateRegion(state, country);
      shared.locationType.set(type);
      if (coords) shared.updateCoordinates(coords[0], coords[1], radiusM);
    };
    shared.updateText(p.hoodId ?? '');
    shared.updateRegion(p.state ?? '', p.country ?? '');
    shared.locationType.set(p.locationType ?? 'pinpoint');
    shared.updateCoordinates(p.lat, p.lng, postArea(p)?.radiusM);
    this.editingLocation.set(true);
  }

  /** Only what changed; a post that stays a pin never touches `radiusM`. */
  private locationChanges(): Partial<Tag> {
    const p = this.post();
    const coords = this.shared.coordinates();
    if (!this.editingLocation() || !p || !coords) return {};
    const radiusM = this.shared.radiusM();
    const moved = coords[0] !== p.lat || coords[1] !== p.lng;
    return {
      ...(radiusM !== (p.radiusM ?? null) ? { radiusM } : {}),
      ...(moved
        ? {
            lat: coords[0],
            lng: coords[1],
            locationType: this.shared.locationType(),
            hoodId: this.shared.text() || undefined,
            state: this.shared.state() || undefined,
            country: this.shared.country() || undefined,
          }
        : {}),
    };
  }

  ngOnDestroy(): void {
    this.restoreShared?.();
  }

  ngOnInit(): void {
    const id = this.route.snapshot.paramMap.get('id');
    if (!id) {
      this.toast.show('Post not found.', 'danger');
      void this.router.navigate(['/profile']);
      return;
    }
    this.postId = id;

    this.tagRepo.getById(id).subscribe({
      next: (tag) => {
        if (!tag) {
          this.toast.show('Post not found.', 'danger');
          void this.router.navigate(['/profile']);
          return;
        }

        // Verify ownership
        const currentUser = this.userSession.user();
        if (!currentUser || tag.userId !== currentUser.uid) {
          this.toast.show('You do not have permission to edit this post.', 'danger');
          void this.router.navigate(['/profile']);
          return;
        }

        // Step 5.A: a draft/scheduled post needs its template fields editable,
        // not just the headline — route it back into the full composer instead
        // of this headline-only editor. Published-post editing stays as-is.
        if (tag.publishStatus === 'draft' || tag.publishStatus === 'scheduled') {
          void this.router.navigate(['/post'], { queryParams: { draftId: id } });
          return;
        }

        this.post.set(tag);
        this.headline.set(tag.highlight);
        this.isLoading.set(false);
      },
      error: (err) => {
        this.logger.error('Failed to load post for editing', err);
        this.toast.show('Could not load post details.', 'danger');
        void this.router.navigate(['/profile']);
      },
    });
  }

  async onSubmit(): Promise<void> {
    const trimmed = this.headline().trim();
    if (!trimmed) {
      this.toast.show('Please enter a headline.', 'warning');
      return;
    }

    if (this.locationPicker()?.areaEditing()) {
      this.toast.show('Tap OK to keep the area, or Cancel, before you save.', 'warning');
      return;
    }

    this.isSubmitting.set(true);
    try {
      await firstValueFrom(
        this.tagRepo.update(this.postId, { highlight: trimmed, ...this.locationChanges() }),
      );
      this.toast.show('Post updated successfully!', 'success');
      void this.router.navigate(['/profile']);
    } catch (err) {
      this.logger.error('Failed to update post', err);
      this.toast.show('Could not update post. Please try again.', 'danger');
    } finally {
      this.isSubmitting.set(false);
    }
  }
}

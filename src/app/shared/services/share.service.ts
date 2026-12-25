import { Injectable, inject } from '@angular/core';
import { ToastService } from '../../core/services/toast.service';
import { Tag } from '../../core/models/tag.model';

@Injectable({ providedIn: 'root' })
export class ShareService {
  private readonly toast = inject(ToastService);

  /** Opens the device's share sheet, or copies the link where there is none. */
  async sharePost(post: Pick<Tag, 'highlight'>, url: string): Promise<void> {
    const text = post.highlight || 'Check out this Todbook post.';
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
}

import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Tag } from '../../core/models/tag.model';
import { resolvePresentation } from './poster-presentation';

/**
 * Graphic-poster post body. Decorative art is a non-interactive, aria-hidden layer;
 * all meaningful text is DOM in a separate content plane. Header/footer/map stay in the host.
 */
@Component({
  selector: 'app-poster-body',
  standalone: true,
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './poster-body.component.html',
  styleUrls: ['./poster-body.component.scss', './poster-layouts-d.scss'],
  host: { '[attr.data-rhythm]': 'plan().rhythm' },
})
export class PosterBodyComponent {
  readonly post = input.required<Tag>();
  readonly postId = input.required<string>();

  readonly plan = computed(() => resolvePresentation(this.post(), this.postId()));

  readonly vars = computed(() => {
    const p = this.plan();
    return {
      '--pb-bg': p.palette.bg,
      '--pb-fg': p.palette.fg,
      '--pb-accent': p.palette.accent,
      '--pb-panel': p.palette.panel,
      '--pb-panel-fg': p.palette.panelFg,
      '--pb-ink': p.palette.ink,
      '--pb-texture': p.texture ? `url("${p.texture}")` : 'none',
    } as Record<string, string>;
  });
}

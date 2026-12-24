import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { INDIAN_STATES } from '../../core/data/state-codes';
import { WorkspaceStateService } from '../workspace/workspace-state.service';

/** Asks for the state when the connection looks foreign but the device is in India. */
@Component({
  selector: 'app-area-prompt',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './area-prompt.html',
  styleUrl: './area-prompt.scss',
})
export class AreaPromptComponent {
  protected readonly workspace = inject(WorkspaceStateService);
  /** Sits above the bottom navigation. */
  readonly raised = input(false);

  protected readonly states = INDIAN_STATES;
  protected readonly choice = signal('');
  protected readonly locating = signal(false);
  protected readonly problem = signal('');

  protected choose(): void {
    if (this.choice()) this.workspace.pickState(this.choice(), 'India');
  }

  protected async locate(): Promise<void> {
    if (this.locating()) return;
    this.problem.set('');
    this.locating.set(true);
    const result = await this.workspace.locate();
    this.locating.set(false);
    if (result === 'denied') this.problem.set('Location is blocked. Pick your state instead.');
    if (result === 'failed') this.problem.set('Could not find you. Pick your state instead.');
  }
}

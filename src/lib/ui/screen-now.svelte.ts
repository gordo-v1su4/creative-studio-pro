import type { ScreenState } from '$lib/domain/screen-context';
import type { StageId, WorkspaceTab } from '$lib/domain/stages';

/**
 * What's on screen (Live chat 3), written by the screens that hold it and sent with every Agent turn: the stage
 * (the project screen), the selected shot or scene (Shots grid, Canvas), the take in the viewer, and the open cut
 * with its playhead (Cut stage). Ids only: the server reads the codes from the project (domain/screen-context).
 */
class ScreenNow {
	stage = $state<StageId | null>(null);
	shotId = $state<string | null>(null);
	sceneId = $state<string | null>(null);
	takeId = $state<string | null>(null);
	cut = $state<{ cut_id: string; version: number | null; time_s: number } | null>(null);
	/** #159: the view on screen (which of Cut's steps), and whether Score takes and Details are open. */
	tab = $state<WorkspaceTab | null>(null);
	scoreOpen = $state(false);
	details = $state(false);

	/** What goes with an Agent turn: a selection only on Shots, the playhead only on Cut. */
	payload(): ScreenState {
		const shots = this.stage === 'shots';
		return {
			stage: this.stage,
			shot_id: shots ? this.shotId : null,
			scene_id: shots ? this.sceneId : null,
			take_id: shots ? this.takeId : null,
			cut: this.stage === 'cut' && this.cut ? { ...this.cut, time_s: Math.max(0, this.cut.time_s) } : null,
			step: this.stage === 'cut' ? stepOf(this.tab) : null,
			panels: [...(this.scoreOpen && this.stage === 'cut' ? ['score' as const] : []), ...(this.details ? ['details' as const] : [])]
		};
	}
}

/** Cut's step for a view: the Picture step is the `cuts` view. */
function stepOf(tab: WorkspaceTab | null): ScreenState['step'] {
	return tab === 'cuts' ? 'picture' : tab === 'editor' || tab === 'sound' || tab === 'deliver' ? tab : null;
}

export const screenNow = new ScreenNow();

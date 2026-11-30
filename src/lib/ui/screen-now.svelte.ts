import type { ScreenState } from '$lib/domain/screen-context';
import type { StageId } from '$lib/domain/stages';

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

	/** What goes with an Agent turn: a selection only on Shots, the playhead only on Cut. */
	payload(): ScreenState {
		const shots = this.stage === 'shots';
		return {
			stage: this.stage,
			shot_id: shots ? this.shotId : null,
			scene_id: shots ? this.sceneId : null,
			take_id: shots ? this.takeId : null,
			cut: this.stage === 'cut' && this.cut ? { ...this.cut, time_s: Math.max(0, this.cut.time_s) } : null
		};
	}
}

export const screenNow = new ScreenNow();

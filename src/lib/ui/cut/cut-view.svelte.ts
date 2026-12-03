import type { Cut } from '$lib/domain/schemas';
import { isEditorCopy } from '$lib/domain/editor-notes';
import { abFlip } from './ab-flip';

/**
 * What the Cut stage has open, shared by its outline (in the shell's outline panel), its work area and the dock:
 * the cut, the version chosen in the outline (null: the step's own choice, domain/cut-stage shownVersion), the
 * entry at the playhead, and the QC check whose items show in Details. `startAt` is where the next cut player to
 * open puts its playhead (program seconds; the A/B flip and an Editor's note set it, the player clears it).
 */
class CutView {
	cutId = $state<string | null>(null);
	version = $state<number | null>(null);
	entry = $state(0);
	qcCheck = $state<string | null>(null);
	startAt = $state<number | null>(null);
	/** The Editor's copy the A/B flip last left, so flipping back from the operator's cut returns to it. */
	abCopy = $state<string | null>(null);
	/** A heads-up's Hear them / Write a score (#145): the Sound step opens its Score panel for this cut, then clears it. */
	scoreAsked = $state(false);

	open(cutId: string, version: number | null = null) {
		if (cutId !== this.cutId || version !== this.version) this.entry = 0;
		this.cutId = cutId;
		this.version = version;
		this.qcCheck = null;
	}

	/**
	 * A/B (Editor 8): open the other side, the Editor's copy or the operator's cut (its working version), at the same
	 * program frame. `seconds` is the playhead; a start still waiting for a player wins over it. False: no other side.
	 */
	flip(cuts: readonly Cut[], open: Cut, seconds: number, fps: number): boolean {
		const to = abFlip(cuts, open, this.startAt ?? seconds, fps, this.abCopy);
		if (!to) return false;
		if (isEditorCopy(open)) this.abCopy = open.cut_id;
		this.open(to.cut.cut_id, null);
		this.startAt = to.seconds;
		return true;
	}
}

export const cutView = new CutView();

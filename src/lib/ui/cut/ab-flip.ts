import type { Cut } from '$lib/domain/schemas';
import { cutLength } from '$lib/domain/cuts';
import { isEditorCopy } from '$lib/domain/editor-notes';
import { frameAt } from '$lib/domain/markers';

/**
 * The A/B flip (Editor 8, #111): between an Editor's copy and the operator's cut it was made from, at the same program
 * frame. From the copy the other side is the operator's cut (its working version); from the operator's cut it is the
 * copy last flipped from, while that is still a copy of this cut, else its newest Editor's copy.
 */
export function abOther(cuts: readonly Cut[], open: Cut, lastCopyId: string | null = null): Cut | null {
	if (isEditorCopy(open)) return cuts.find((cut) => cut.cut_id === open.copied_from?.cut_id) ?? null;
	const copies = cuts.filter((cut) => isEditorCopy(cut) && cut.copied_from?.cut_id === open.cut_id);
	return copies.find((cut) => cut.cut_id === lastCopyId) ?? copies.toSorted((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null;
}

/** The frame to land on in the other cut: the same one, or its last frame when it is shorter. */
export function abFrame(frame: number, other: Pick<Cut, 'entries'>, fps: number): number {
	const last = Math.max(0, frameAt(cutLength(other), fps) - 1);
	return Math.max(0, Math.min(last, Math.floor(frame)));
}

/** Where a flip goes from the playhead (program seconds): the other cut and the program seconds to start it at. */
export function abFlip(cuts: readonly Cut[], open: Cut, seconds: number, fps: number, lastCopyId: string | null = null): { cut: Cut; seconds: number } | null {
	const other = abOther(cuts, open, lastCopyId);
	if (!other) return null;
	// The middle of the frame, so a seek that lands a hair early (media time is rounded) still reads the same frame.
	return { cut: other, seconds: (abFrame(frameAt(seconds, fps), other, fps) + 0.5) / fps };
}

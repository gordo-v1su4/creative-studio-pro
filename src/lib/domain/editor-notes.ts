import type { Cut, CutEntry, EntryPatch, Marker, ProductionState } from './schemas';
import type { TakeResult } from './takes';
import { applyUnlockCut, cutsOf } from './cuts';

/**
 * Keep, revert, deny (Editor 8, #111, ADR 0015). Each Editor's note on its copy gets three answers:
 * - **Keep** applies its change to the operator's cut, as that cut's next working version (a locked cut is unlocked
 *   into the next version first). A note with no change (a plain note, a technical or continuity flag) is just kept.
 * - **Revert** undoes its change in the Editor's copy only.
 * - **Deny** dismisses it, and the next pass on that cut is told not to suggest it again (`deniedNotes`).
 * Each can be undone (`undo`): the note goes back to open, and what Keep or Revert did to a cut is played backwards.
 *
 * A change is an entry patch (schemas `EntryPatch`): some entries (`from`) become others (`to`), each run sitting just
 * after the first entry of its `after` list the cut still has. Playing it forward or backwards needs only entry ids, so
 * it works on the copy and on the operator's cut alike (the copy keeps the version's entry ids).
 */

export type NoteAction = 'keep' | 'revert' | 'deny' | 'undo';
export const NOTE_ACTION_LABEL: Record<Exclude<NoteAction, 'undo'>, string> = { keep: 'Keep', revert: 'Revert', deny: 'Deny' };

/** Play a patch over a list of entries: drop `from`'s entries, put `to`'s after the first anchor still there. */
export function playPatch(entries: readonly CutEntry[], patch: EntryPatch, direction: 'forward' | 'back' = 'forward'): CutEntry[] {
	const from = direction === 'forward' ? patch.from : patch.to;
	const to = direction === 'forward' ? patch.to : patch.from;
	const gone = new Set([...from.entries, ...to.entries].map((entry) => entry.entry_id));
	const firstGone = entries.findIndex((entry) => gone.has(entry.entry_id));
	const rest = entries.filter((entry) => !gone.has(entry.entry_id));
	let index: number;
	if (!to.after.length) index = 0;
	else {
		const anchor = to.after.map((id) => rest.findIndex((entry) => entry.entry_id === id)).find((i) => i >= 0);
		if (anchor !== undefined) index = anchor + 1;
		// No anchor left: where the old entries were, else the end.
		else index = firstGone >= 0 ? entries.slice(0, firstGone).filter((entry) => !gone.has(entry.entry_id)).length : rest.length;
	}
	return [...rest.slice(0, index), ...to.entries.map((entry) => structuredClone(entry)), ...rest.slice(index)];
}

/** Whether a patch can be played on these entries: everything it takes away is there (or it only adds). */
function fits(entries: readonly CutEntry[], run: EntryPatch['from']): boolean {
	return run.entries.every((entry) => entries.some((have) => have.entry_id === entry.entry_id));
}

const withEntries = (cut: Cut, entries: CutEntry[], now: string): Cut => ({ ...cut, entries, updated_at: now });
const replaceCut = (production: ProductionState, cut: Cut): ProductionState => ({ ...production, cuts: cutsOf(production).map((entry) => (entry.cut_id === cut.cut_id ? cut : entry)) });
const setMarker = (cut: Cut, markerId: string, patch: Partial<Marker>, now: string): Cut => ({
	...cut,
	markers: (cut.markers ?? []).map((marker) => {
		if (marker.marker_id !== markerId) return marker;
		const next: Marker = { ...marker, ...patch, updated_at: now };
		if (patch.kept_in === undefined && 'kept_in' in patch) delete next.kept_in;
		return next;
	}),
	updated_at: now
});

/** Is this cut one the Editor made (E5)? */
export const isEditorCopy = (cut: Pick<Cut, 'copied_from'>) => cut.copied_from?.by === 'editor';

/** The Editor's notes on its copy, in timeline order: the markers it wrote (not the operator's, carried along). */
export function editorNotesOf(cut: Cut): Marker[] {
	return (cut.markers ?? []).filter((marker) => marker.author === 'editor' && marker.version === cut.version).toSorted((a, b) => a.frame - b.frame);
}

/** Answer one Editor's note on its copy: keep, revert, deny, or undo the last answer. */
export function applyEditorNote(production: ProductionState, copyId: string, markerId: string, action: NoteAction, newId: () => string, now: string): TakeResult {
	const copy = cutsOf(production).find((cut) => cut.cut_id === copyId);
	if (!copy) return { ok: false, message: `Cut ${copyId} not found` };
	if (!isEditorCopy(copy) || !copy.copied_from) return { ok: false, message: `${copy.name} is not the Editor’s copy` };
	const marker = copy.markers?.find((entry) => entry.marker_id === markerId);
	if (!marker) return { ok: false, message: `That note is not on ${copy.name}` };
	if (marker.author !== 'editor') return { ok: false, message: 'Only the Editor’s notes are kept, reverted or denied' };

	if (action === 'deny') {
		if (marker.state !== 'open') return { ok: false, message: `That note is already ${marker.state}; undo it first` };
		return { ok: true, production: replaceCut(production, setMarker(copy, markerId, { state: 'denied' }, now)) };
	}

	if (action === 'revert') {
		if (marker.state !== 'open') return { ok: false, message: `That note is already ${marker.state}; undo it first` };
		if (!marker.change) return { ok: false, message: 'That note changed nothing, so there is nothing to revert; keep or deny it' };
		if (copy.locked) return { ok: false, message: `${copy.name} is locked; unlock it to revert a change` };
		if (!fits(copy.entries, marker.change.to)) return { ok: false, message: 'That change is no longer in the copy as it was made' };
		const entries = playPatch(copy.entries, marker.change, 'back');
		if (!entries.length) return { ok: false, message: 'Reverting that would leave the copy empty' };
		return { ok: true, production: replaceCut(production, setMarker(withEntries(copy, entries, now), markerId, { state: 'reverted' }, now)) };
	}

	if (action === 'keep') {
		if (marker.state !== 'open') return { ok: false, message: `That note is already ${marker.state}; undo it first` };
		if (!marker.change) return { ok: true, production: replaceCut(production, setMarker(copy, markerId, { state: 'kept' }, now)) };
		const originalId = copy.copied_from.cut_id;
		let next = production;
		let original = cutsOf(next).find((cut) => cut.cut_id === originalId);
		if (!original) return { ok: false, message: 'Your cut is gone, so there is nothing to keep it in' };
		if (!fits(original.entries, marker.change.from)) return { ok: false, message: `${original.name} no longer has what that change was made on` };
		if (original.locked) {
			const opened = applyUnlockCut(next, originalId, now, newId);
			if (!opened.ok) return opened;
			next = opened.production;
			original = cutsOf(next).find((cut) => cut.cut_id === originalId)!;
		}
		const entries = playPatch(original.entries, marker.change, 'forward');
		next = replaceCut(next, withEntries(original, entries, now));
		const copyNow = cutsOf(next).find((cut) => cut.cut_id === copyId)!;
		return { ok: true, production: replaceCut(next, setMarker(copyNow, markerId, { state: 'kept', kept_in: { cut_id: originalId, version: original.version } }, now)) };
	}

	// undo
	if (marker.state === 'open') return { ok: false, message: 'That note has no answer to undo' };
	if (marker.state === 'denied' || !marker.change) return { ok: true, production: replaceCut(production, setMarker(copy, markerId, { state: 'open', kept_in: undefined }, now)) };
	if (marker.state === 'reverted') {
		if (copy.locked) return { ok: false, message: `${copy.name} is locked; unlock it first` };
		if (!fits(copy.entries, marker.change.from)) return { ok: false, message: 'The copy has changed since; that change can’t be put back' };
		return { ok: true, production: replaceCut(production, setMarker(withEntries(copy, playPatch(copy.entries, marker.change, 'forward'), now), markerId, { state: 'open' }, now)) };
	}
	// kept: take it back out of the operator's cut, if that version is still the working one.
	const keptIn = marker.kept_in;
	const original = keptIn ? cutsOf(production).find((cut) => cut.cut_id === keptIn.cut_id) : null;
	if (!keptIn || !original) return { ok: true, production: replaceCut(production, setMarker(copy, markerId, { state: 'open', kept_in: undefined }, now)) };
	if (original.version !== keptIn.version || original.locked) return { ok: false, message: `${original.name} v${keptIn.version} is locked or moved on; change it there by hand` };
	if (!fits(original.entries, marker.change.to)) return { ok: false, message: `${original.name} has changed since; take it out by hand` };
	const entries = playPatch(original.entries, marker.change, 'back');
	if (!entries.length) return { ok: false, message: `Undoing that would leave ${original.name} empty` };
	const next = replaceCut(production, withEntries(original, entries, now));
	const copyNow = cutsOf(next).find((cut) => cut.cut_id === copyId)!;
	return { ok: true, production: replaceCut(next, setMarker(copyNow, markerId, { state: 'open', kept_in: undefined }, now)) };
}

/**
 * The notes the operator denied on any Editor copy of this cut, for the next pass: "don't suggest these again".
 * Newest first, at most `max`.
 */
export function deniedNotes(production: ProductionState, cutId: string, max = 40): string[] {
	return cutsOf(production)
		.filter((cut) => cut.copied_from?.cut_id === cutId && isEditorCopy(cut))
		.flatMap((cut) => (cut.markers ?? []).filter((marker) => marker.author === 'editor' && marker.state === 'denied'))
		.toSorted((a, b) => b.updated_at.localeCompare(a.updated_at))
		.slice(0, max)
		.map((marker) => `${marker.kind}: ${marker.note}`);
}

/**
 * The Editor's note under the playhead (for "keep that" / "deny that"): the nearest one at or before the frame within
 * `reach` frames, else the nearest after it within reach. Open ones first, so a spoken answer goes to the next open note.
 */
export function noteAt(cut: Cut, frame: number, reach = 48, open = true): Marker | null {
	const notes = editorNotesOf(cut).filter((marker) => !open || marker.state === 'open');
	const near = notes.filter((marker) => Math.abs(marker.frame - frame) <= reach);
	const before = near.filter((marker) => marker.frame <= frame).at(-1);
	return before ?? near.find((marker) => marker.frame > frame) ?? null;
}

/**
 * Undo for the open cut (spec: Cut editing tools, #75). Pure: a capped stack of what the entries were before each
 * edit, each labelled with what the edit did. The player keeps one for the open cut and version; it is not saved, so a
 * reload or another cut starts empty. Each step holds a whole copy of the entries, which for a cut is small.
 */

/** About this many edits can be taken back. */
export const UNDO_STEPS = 100;

type Step<T> = { label: string; entries: T };
export type UndoHistory<T> = { past: Step<T>[]; future: Step<T>[] };

export function emptyHistory<T>(): UndoHistory<T> {
	return { past: [], future: [] };
}

/** An edit labelled `label` is about to change `before`: keep it, and forget anything that could be redone. */
export function record<T>(history: UndoHistory<T>, label: string, before: T): UndoHistory<T> {
	return { past: [...history.past, { label, entries: before }].slice(-UNDO_STEPS), future: [] };
}

/** Take back the last edit: the entries from before it, with `current` kept for redo. Null when there is none. */
export function undo<T>(history: UndoHistory<T>, current: T): { history: UndoHistory<T>; entries: T } | null {
	const last = history.past.at(-1);
	if (!last) return null;
	return { history: { past: history.past.slice(0, -1), future: [...history.future, { label: last.label, entries: current }] }, entries: last.entries };
}

/** Do again the last edit taken back. Null when there is none. */
export function redo<T>(history: UndoHistory<T>, current: T): { history: UndoHistory<T>; entries: T } | null {
	const next = history.future.at(-1);
	if (!next) return null;
	return { history: { past: [...history.past, { label: next.label, entries: current }], future: history.future.slice(0, -1) }, entries: next.entries };
}

export const canUndo = (history: UndoHistory<unknown>) => history.past.length > 0;
export const canRedo = (history: UndoHistory<unknown>) => history.future.length > 0;

/** The Undo button's words: the edit it takes back and how many steps there are ("Undo trim · 3"). */
export function undoLabel(history: UndoHistory<unknown>): string {
	const last = history.past.at(-1);
	return last ? `Undo ${last.label} · ${history.past.length}` : 'Undo';
}

export function redoLabel(history: UndoHistory<unknown>): string {
	const next = history.future.at(-1);
	return next ? `Redo ${next.label} · ${history.future.length}` : 'Redo';
}

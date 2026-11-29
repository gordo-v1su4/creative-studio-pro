import { expect, test } from 'bun:test';
import { canRedo, canUndo, emptyHistory, record, redo, redoLabel, undo, undoLabel, UNDO_STEPS } from '../../src/lib/domain/undo-history';

type Entries = Array<{ id: string; in: number; out: number }>;
const a: Entries = [{ id: 'a', in: 0, out: 2 }];
const b: Entries = [{ id: 'a', in: 0.5, out: 2 }];
const c: Entries = [{ id: 'a', in: 0.5, out: 1.5 }];

test('an empty history has nothing to undo or redo, and says so', () => {
	const history = emptyHistory<Entries>();
	expect(canUndo(history)).toBe(false);
	expect(canRedo(history)).toBe(false);
	expect(undoLabel(history)).toBe('Undo');
	expect(redoLabel(history)).toBe('Redo');
	expect(undo(history, a)).toBeNull();
	expect(redo(history, a)).toBeNull();
});

test('undo gives back the entries from before the edit, and the buttons name it with the steps left', () => {
	let history = record(emptyHistory<Entries>(), 'trim', a);
	history = record(history, 'trim', b);
	expect(undoLabel(history)).toBe('Undo trim · 2');
	const first = undo(history, c)!;
	expect(first.entries).toEqual(b);
	expect(undoLabel(first.history)).toBe('Undo trim · 1');
	expect(redoLabel(first.history)).toBe('Redo trim · 1');
	const second = undo(first.history, first.entries)!;
	expect(second.entries).toEqual(a);
	expect(canUndo(second.history)).toBe(false);
});

test('redo steps forward again to what was undone', () => {
	const history = record(record(emptyHistory<Entries>(), 'move', a), 'split', b);
	const back = undo(undo(history, c)!.history, b)!;
	expect(back.entries).toEqual(a);
	const forward = redo(back.history, back.entries)!;
	expect(forward.entries).toEqual(b);
	expect(redoLabel(forward.history)).toBe('Redo split · 1');
	expect(redo(forward.history, forward.entries)!.entries).toEqual(c);
});

test('a new edit clears what could be redone', () => {
	const history = record(record(emptyHistory<Entries>(), 'trim', a), 'trim', b);
	const back = undo(history, c)!;
	expect(canRedo(back.history)).toBe(true);
	const edited = record(back.history, 'drop', back.entries);
	expect(canRedo(edited)).toBe(false);
	expect(undoLabel(edited)).toBe('Undo drop · 2');
});

test('it keeps about 100 steps, dropping the oldest', () => {
	let history = emptyHistory<number>();
	for (let i = 0; i < UNDO_STEPS + 20; i++) history = record(history, 'trim', i);
	expect(UNDO_STEPS).toBe(100);
	expect(undoLabel(history)).toBe(`Undo trim · ${UNDO_STEPS}`);
	let state = -1;
	for (let i = 0; i < UNDO_STEPS; i++) { const step = undo(history, state)!; history = step.history; state = step.entries; }
	expect(state).toBe(20);
	expect(canUndo(history)).toBe(false);
});

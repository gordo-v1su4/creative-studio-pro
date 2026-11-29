import { expect, test } from 'bun:test';
import { cutKey, framesElapsed, frameTimecode, step, timecode, viewerAction } from '../../src/lib/domain/viewer-keys';

const key = (k: string, over: Record<string, unknown> = {}) => ({ key: k, metaKey: false, ctrlKey: false, altKey: false, ...over });

test('Space plays and pauses; Escape closes', () => {
	expect(viewerAction(key(' '))).toEqual({ type: 'toggle-play' });
	expect(viewerAction(key('Escape'))).toEqual({ type: 'close' });
});

test('left and right step shots; up and down step takes', () => {
	expect(viewerAction(key('ArrowRight'))).toEqual({ type: 'shot', by: 1 });
	expect(viewerAction(key('ArrowLeft'))).toEqual({ type: 'shot', by: -1 });
	expect(viewerAction(key('ArrowDown'))).toEqual({ type: 'take', by: 1 });
	expect(viewerAction(key('ArrowUp'))).toEqual({ type: 'take', by: -1 });
});

test('J K L shuttle: back a second, pause, play (and faster on a second L)', () => {
	expect(viewerAction(key('j'))).toEqual({ type: 'back' });
	expect(viewerAction(key('k'))).toEqual({ type: 'pause' });
	expect(viewerAction(key('L'))).toEqual({ type: 'forward' });
});

test('P picks, X excludes, 1 to 4 set the review status', () => {
	expect(viewerAction(key('p'))).toEqual({ type: 'pick' });
	expect(viewerAction(key('x'))).toEqual({ type: 'exclude' });
	expect(viewerAction(key('1'))).toEqual({ type: 'status', status: 'awaiting_review' });
	expect(viewerAction(key('2'))).toEqual({ type: 'status', status: 'in_progress' });
	expect(viewerAction(key('3'))).toEqual({ type: 'status', status: 'needs_changes' });
	expect(viewerAction(key('4'))).toEqual({ type: 'status', status: 'approved' });
});

test('keys held with Command, Control or Alt, and keys that mean nothing, are left alone', () => {
	expect(viewerAction(key('p', { metaKey: true }))).toBeNull();
	expect(viewerAction(key('k', { ctrlKey: true }))).toBeNull();
	expect(viewerAction(key('ArrowRight', { altKey: true }))).toBeNull();
	expect(viewerAction(key('q'))).toBeNull();
});

test('stepping stops at either end', () => {
	expect(step(5, 0, -1)).toBe(0);
	expect(step(5, 4, 1)).toBe(4);
	expect(step(5, 2, 1)).toBe(3);
	expect(step(0, 0, 1)).toBe(0);
});

test('timecode reads minutes, seconds and hundredths', () => {
	expect(timecode(0)).toBe('00:00.00');
	expect(timecode(2.1)).toBe('00:02.10');
	expect(timecode(65.432)).toBe('01:05.43');
	expect(timecode(Number.NaN)).toBe('00:00.00');
});

test('frame timecode reads minutes, seconds and frames', () => {
	expect(frameTimecode(0, 24)).toBe('00:00:00');
	expect(frameTimecode(296 / 24, 24)).toBe('00:12:08');
	expect(frameTimecode(65 + 23.5 / 24, 24)).toBe('01:05:23');
	expect(frameTimecode(Number.NaN, 24)).toBe('00:00:00');
});

test('frames elapsed counts whole frames played', () => {
	expect(framesElapsed(0, 24)).toBe(0);
	expect(framesElapsed(296 / 24, 24)).toBe(296);
	expect(framesElapsed(1.999, 24)).toBe(47);
	expect(framesElapsed(-1, 24)).toBe(0);
});

test('Cut’s player: Space plays and pauses, Delete and Backspace drop the picked entries', () => {
	expect(cutKey({ key: ' ' })).toEqual({ type: 'toggle-play' });
	expect(cutKey({ key: 'Delete' })).toEqual({ type: 'drop' });
	expect(cutKey({ key: 'Backspace' })).toEqual({ type: 'drop' });
	expect(cutKey({ key: 'Backspace', metaKey: true })).toBeNull();
	expect(cutKey({ key: 'q' })).toBeNull();
});

test("Cut's player: Cmd or Ctrl+Z undoes, with Shift redoes; Alt or a plain Z do nothing", () => {
	expect(cutKey({ key: 'z', metaKey: true })).toEqual({ type: 'undo' });
	expect(cutKey({ key: 'z', ctrlKey: true })).toEqual({ type: 'undo' });
	expect(cutKey({ key: 'Z', metaKey: true, shiftKey: true })).toEqual({ type: 'redo' });
	expect(cutKey({ key: 'z', ctrlKey: true, shiftKey: true })).toEqual({ type: 'redo' });
	expect(cutKey({ key: 'z', metaKey: true, altKey: true })).toBeNull();
	expect(cutKey({ key: 'z' })).toBeNull();
});

test("Cut's player: L turns the loop on and off; with Cmd, Ctrl or Alt it does nothing", () => {
	expect(cutKey({ key: 'l' })).toEqual({ type: 'loop' });
	expect(cutKey({ key: 'L' })).toEqual({ type: 'loop' });
	expect(cutKey({ key: 'l', metaKey: true })).toBeNull();
	expect(cutKey({ key: 'l', altKey: true })).toBeNull();
});

test("Cut's player: S splits at the playhead; with Cmd, Ctrl or Alt it does nothing", () => {
	expect(cutKey({ key: 's' })).toEqual({ type: 'split' });
	expect(cutKey({ key: 'S' })).toEqual({ type: 'split' });
	expect(cutKey({ key: 's', metaKey: true })).toBeNull();
	expect(cutKey({ key: 's', ctrlKey: true })).toBeNull();
});

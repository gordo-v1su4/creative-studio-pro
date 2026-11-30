import { describe, expect, test } from 'bun:test';
import { cutBar, cutNext, editorCopiesOf, openCutOf, shownVersion, stepBlocked, stepOfTab, versionLabel, versionRows } from '../../src/lib/domain/cut-stage';
import type { Cut, CutEntry, SoundPlan } from '../../src/lib/domain/schemas';
import { defaultSoundPlan } from '../../src/lib/domain/sound';

const entry = (id: string, out_s: number): CutEntry => ({ entry_id: id, card_id: `c${id}`, asset_id: `a${id}`, in_s: 0, out_s });
const mixed = (plan: Partial<SoundPlan> = {}): SoundPlan => ({ ...defaultSoundPlan(), mix: { url: '/mix.wav', built_at: '2026-11-23T21:14:00.000Z', report: [] }, ...plan });
const exported = (): SoundPlan => mixed({ export: { built_at: '2026-11-23T21:40:00.000Z', folder: 'exports/x', mp4: '/x.mp4', fcpxml: '/x.fcpxml', files: [], drafts: [] } as unknown as SoundPlan['export'] });

/** v1 locked, v2 locked mixed and exported, v3 being edited. */
const cut = (over: Partial<Cut> = {}): Cut => ({
	cut_id: 'k1', name: 'Teaser · rough', version: 3, locked: false,
	versions: [
		{ version: 1, entries: [entry('1', 4), entry('2', 3)], locked_at: '2026-11-20T10:00:00.000Z' },
		{ version: 2, entries: [entry('1', 4)], locked_at: '2026-11-22T10:00:00.000Z', sound: exported() }
	],
	entries: [entry('1', 4), entry('2', 2), entry('3', 1.5)],
	created_at: '2026-11-19T10:00:00.000Z', updated_at: '2026-11-24T10:00:00.000Z', ...over
});

describe('the steps of the Cut stage', () => {
	test('each Cut view is a step', () => {
		expect(stepOfTab('cuts')).toBe('picture');
		expect(stepOfTab('sound')).toBe('sound');
		expect(stepOfTab('deliver')).toBe('deliver');
		expect(stepOfTab('editor')).toBe('editor');
	});
});

describe("the Editor view's list", () => {
	test("lists the Editor's copies of this cut, newest first, with the version each came from; not the operator's duplicates", () => {
		const one = { entries: [entry('1', 4)], version: 1, locked: false };
		const copies = [
			cut({ ...one, cut_id: 'e1', name: 'Teaser v001 · Editor', versions: [], copied_from: { cut_id: 'k1', version: 1, by: 'editor' }, created_at: '2026-11-25T10:00:00.000Z' }),
			cut({ ...one, cut_id: 'e2', name: 'Teaser v002 · Editor', versions: [{ version: 1, entries: [entry('1', 4)], locked_at: '2026-11-27T10:00:00.000Z' }], locked: true, copied_from: { cut_id: 'k1', version: 2, by: 'editor' }, created_at: '2026-11-26T10:00:00.000Z' }),
			cut({ ...one, cut_id: 'd1', name: 'Teaser · rough · copy', versions: [], copied_from: { cut_id: 'k1', version: 3, by: 'operator' } }),
			cut({ ...one, cut_id: 'x1', name: 'Other · Editor', versions: [], copied_from: { cut_id: 'k9', version: 1, by: 'editor' } })
		];
		expect(editorCopiesOf([cut(), ...copies], cut())).toEqual([
			{ cutId: 'e2', name: 'Teaser v002 · Editor', from: 2, state: 'Locked', length: 4 },
			{ cutId: 'e1', name: 'Teaser v001 · Editor', from: 1, state: 'Editing', length: 4 }
		]);
		expect(editorCopiesOf([cut()], cut())).toEqual([]);
	});
});

describe('versions in the outline', () => {
	test('newest first: the version being edited, then each locked one with what was done to it', () => {
		const rows = versionRows(cut());
		expect(rows.map((row) => [row.version, versionLabel(row)])).toEqual([[3, 'Editing'], [2, 'Locked · mixed · delivered'], [1, 'Locked']]);
		expect(rows[0].entries).toBe(3);
		expect(rows[0].length).toBeCloseTo(7.5);
		expect(rows[2].length).toBeCloseTo(7);
	});

	test('a locked cut whose version has no record reads as locked, never as Editing, and stops Sound', () => {
		const odd = cut({ version: 3, locked: true });
		const rows = versionRows(odd);
		expect(rows[0]).toMatchObject({ version: 3, editing: false, locked: true, record: null });
		expect(versionLabel(rows[0])).toBe('Locked');
		expect(cutBar(odd, 3, 'picture')).toContain('picture locked · read-only');
		expect(stepBlocked(odd, 3, 'sound')).toContain('v3 is locked but not recorded');
	});

	test('a locked current version is listed once, as locked', () => {
		const locked = cut({ version: 2, locked: true, versions: cut().versions });
		expect(versionRows(locked).map((row) => [row.version, versionLabel(row)])).toEqual([[2, 'Locked · mixed · delivered'], [1, 'Locked']]);
	});

	test('mixed without an export', () => {
		const one = cut({ versions: [{ version: 1, entries: [entry('1', 4)], locked_at: '2026-11-20T10:00:00.000Z', sound: mixed() }] });
		expect(versionLabel(versionRows(one)[1])).toBe('Locked · mixed');
	});
});

describe('which cut and version a step shows', () => {
	const cuts = [cut(), cut({ cut_id: 'k2', name: 'Alt', updated_at: '2026-11-25T10:00:00.000Z' })];
	test('the chosen cut, else the one changed last', () => {
		expect(openCutOf(cuts, 'k1')?.cut_id).toBe('k1');
		expect(openCutOf(cuts, 'gone')?.cut_id).toBe('k2');
		expect(openCutOf(cuts, null)?.cut_id).toBe('k2');
		expect(openCutOf([], null)).toBeNull();
	});

	test('Picture shows the chosen version, else the current one', () => {
		expect(shownVersion(cut(), null, 'picture')).toBe(3);
		expect(shownVersion(cut(), 1, 'picture')).toBe(1);
		expect(shownVersion(cut(), 9, 'picture')).toBe(3);
	});

	test('Editor, Sound and Deliver need a locked version: the chosen one when locked, else the newest locked', () => {
		expect(shownVersion(cut(), 1, 'sound')).toBe(1);
		expect(shownVersion(cut(), 3, 'sound')).toBe(2);
		expect(shownVersion(cut(), null, 'deliver')).toBe(2);
		expect(shownVersion(cut(), null, 'editor')).toBe(2);
		expect(shownVersion(cut({ versions: [] }), null, 'sound')).toBeNull();
	});
});

describe('what stops a step', () => {
	test('Sound needs a locked version, Deliver a built mix', () => {
		expect(stepBlocked(cut({ versions: [] }), null, 'sound')).toBe('Nothing of Teaser · rough is locked yet. Lock v3 in Picture to lay sound against it.');
		expect(stepBlocked(cut(), 1, 'sound')).toBeNull();
		expect(stepBlocked(cut(), 1, 'deliver')).toBe('v1 has no mix yet. Build it in Sound first.');
		expect(stepBlocked(cut(), 2, 'deliver')).toBeNull();
		expect(stepBlocked(cut(), null, 'picture')).toBeNull();
		// The Editor view lists this cut's copies whatever is locked.
		expect(stepBlocked(cut({ versions: [] }), null, 'editor')).toBeNull();
	});
});

describe('the work area header', () => {
	test('one line of facts per step', () => {
		expect(cutBar(cut(), 3, 'picture')).toBe('3 entries · 7.5s · edits save to this cut');
		expect(cutBar(cut(), 2, 'picture')).toBe('1 entry · 4.0s · picture locked · read-only');
		expect(cutBar(cut(), 2, 'sound')).toBe('Picture locked 22 Nov · 4.0s');
		expect(cutBar(cut(), 2, 'deliver')).toBe('Picture locked 22 Nov · mix built 23 Nov · 4.0s');
		expect(cutBar(cut(), 1, 'deliver')).toBe('Picture locked 20 Nov · no mix · 7.0s');
	});
});

describe('the Next line on the Cut stage', () => {
	test('says what the shown version waits on', () => {
		expect(cutNext(null, null, 'picture')).toBe('No cuts yet · push a selection from Shots');
		expect(cutNext(cut(), 3, 'picture')).toBe('Lock v3 to lay sound against it');
		expect(cutNext(cut(), 1, 'sound')).toBe('Build the mix of v1');
		expect(cutNext(cut(), 1, 'deliver')).toBe('Build the mix of v1 in Sound');
		expect(cutNext(cut(), 2, 'deliver')).toBe('v2 is delivered');
		const mixedOnly = cut({ versions: [{ version: 1, entries: [entry('1', 4)], locked_at: '2026-11-20T10:00:00.000Z', sound: mixed() }] });
		expect(cutNext(mixedOnly, 1, 'sound')).toBe('Deliver v1');
	});
});

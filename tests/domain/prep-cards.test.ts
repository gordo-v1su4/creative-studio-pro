import { describe, expect, test } from 'bun:test';
import { cardCode, cardFacts, kindCount, listCode, listedReferences, openVersions, versionLine, type CardInput } from '../../src/lib/domain/prep-cards';

const item = (over: Partial<CardInput> & { name?: string } = {}): CardInput => ({
	entry: { key: 'k', kind: 'character', name: over.name ?? 'Kai "Hoodie" Santana' },
	state: { result: null },
	current: null,
	versions: [],
	...over
});

describe('a Prep card (Prep look 2)', () => {
	test('shows the Review Room code without the show and REF', () => {
		expect(cardCode('character', 'Kai "Hoodie" Santana')).toBe('CHR_KAI_HOODIE_SANTANA');
		expect(cardCode('location', 'Video Haven')).toBe('LOC_VIDEO_HAVEN');
		expect(cardCode('prop', 'Red vial')).toBe('PRP_RED_VIAL');
	});

	test('numbers versions oldest first, set-aside ones included', () => {
		const versions = [
			{ made_at: '2026-11-04', current: false },
			{ made_at: '2026-11-03', current: true },
			{ made_at: '2026-11-02', current: false },
			{ made_at: '2026-11-01', current: false }
		];
		expect(versionLine(versions)).toBe('v003 in use · 4 versions');
		expect(versionLine([{ made_at: '2026-11-01', current: true }])).toBe('v001 in use · 1 version');
		expect(versionLine([{ made_at: '2026-11-01', current: false }])).toBe('1 version');
		expect(versionLine([])).toBe('Existing sheet');
	});

	test('with no picture it needs a sheet; a sheet on its way is making', () => {
		expect(cardFacts(item())).toMatchObject({ url: null, status: 'needs', line: 'Needs a sheet' });
		expect(cardFacts(item({ state: { result: null, job: { job_id: 'j' } } }))).toMatchObject({ status: 'making' });
		expect(cardFacts(item({ current: { url: '/sheet.png' } }))).toMatchObject({ url: '/sheet.png', status: 'ready', line: 'Existing sheet' });
		expect(cardFacts(item({ state: { result: { url: '/made.png' } }, current: { url: '/old.png' } })).url).toBe('/made.png');
	});

	test('the work bar counts the ones that need a sheet', () => {
		expect(kindCount([item(), item({ current: { url: '/a' } }), item()])).toBe('3 · 2 need a sheet');
		expect(kindCount([item(), item({ current: { url: '/a' } })])).toBe('2 · 1 needs a sheet');
		expect(kindCount([item({ current: { url: '/a' } })])).toBe('1');
	});
});

describe('the reference list (Prep look 3)', () => {
	test('lists a reference by a short code: its first word, up to four letters, nickname dropped', () => {
		expect(listCode('Kai "Hoodie" Santana')).toBe('KAI');
		expect(listCode('Mara Voss')).toBe('MARA');
		expect(listCode('Video Haven')).toBe('VIDE');
		expect(listCode('  red vial ')).toBe('RED');
		expect(listCode('"Ghost"')).toBe('GHOS');
	});

	test('marks a reference with no picture yet', () => {
		const rows = listedReferences([item({ name: 'Mara Voss' }), item({ name: 'Kai', current: { url: '/a.png' } })]);
		expect(rows.map((row) => [row.code, row.needs])).toEqual([['MARA', true], ['KAI', false]]);
		expect(rows[0]).toMatchObject({ key: 'k', kind: 'character', name: 'Mara Voss' });
	});
});

describe('openVersions (Prep look 4)', () => {
	const v = (id: string, made_at: string, current = false, removed = false) => ({ id, url: `/u/${id}`, made_at, current, removed });
	test('oldest first, numbered as the card numbers them, set-aside ones kept', () => {
		const tiles = openVersions([v('c', '2026-03'), v('a', '2026-01', false, true), v('b', '2026-02', true)], '/u/b');
		expect(tiles.map((tile) => [tile.id, tile.label, tile.current, tile.removed])).toEqual([['a', 'v001', false, true], ['b', 'v002', true, false], ['c', 'v003', false, false]]);
		expect(tiles.every((tile) => tile.saved)).toBeTrue();
	});
	test('a sheet with no saved versions is one existing tile; no sheet, no tiles', () => {
		expect(openVersions([], '/series/x')).toEqual([{ id: 'existing', url: '/series/x', label: 'Existing sheet', current: true, removed: false, saved: false }]);
		expect(openVersions([], null)).toEqual([]);
	});
});

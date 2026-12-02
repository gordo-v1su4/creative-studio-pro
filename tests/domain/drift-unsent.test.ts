import { describe, expect, test } from 'bun:test';
import { driftItems, type DriftInput, type DriftPrepEntry } from '../../src/lib/domain/drift';
import { sheetsNotInReviewRoom, type SheetStanding } from '../../src/lib/domain/prep';

/**
 * #125 / V1S-602 (ADR 0012): a landed Prep sheet that never reached Review Room is shown, in Prep's bar and as a
 * drift item. Retro 2026-12-01: TR110 piled up 28 sheets with `uploaded: false` and nothing said so.
 */

const TR110 = { project_id: 'p-tr110', project_title: 'TR110' };
const picture = (width: number, height: number, entry_key: string) => ({ width, height, url: `/api/projects/p-tr110/files/prep/references/${entry_key}.png`, entry_key });
const prep = (kind: DriftPrepEntry['kind'], name: string, reference_page_id: string | null, pic: DriftPrepEntry['picture'] = null): DriftPrepEntry => ({ ...TR110, kind, name, reference_page_id, picture: pic });
const KAI = { page_id: 'r-kai', name: 'Kai', kind: 'Character' };
const input = (entries: DriftPrepEntry[], notion: DriftInput['notion'] = [KAI]): DriftInput => ({ show_code: 'BLR', notion, prep: entries, sheets: [] });

describe('the drift check', () => {
	test('a 2K sheet that failed to upload is an item offering send', () => {
		const items = driftItems(input([prep('character', 'Kai', 'r-kai', picture(2400, 1350, 'character:Kai'))]));
		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({
			type: 'not_in_review_room', kind: 'character', name: 'Kai', choices: ['send'], missing: ['review_room'],
			found: { prep: [TR110], review_room: null },
			picture: { width: 2400, height: 1350, entry_key: 'character:Kai', project_id: 'p-tr110', reference_page_id: 'r-kai' }
		});
	});

	test('under 2K it stays the remake item, never send', () => {
		expect(driftItems(input([prep('character', 'Kai', 'r-kai', picture(1678, 937, 'character:Kai'))])).map((item) => `${item.type} ${item.choices}`)).toEqual(['picture_too_small remake']);
	});

	test('with everything in Review Room there is nothing', () => {
		const sheets = [{ asset_id: 'a-kai', code: 'BLR_REF_CHR_KAI', folder_key: 'refs:characters', title: 'Kai' }];
		expect(driftItems({ ...input([prep('character', 'Kai', 'r-kai', picture(2400, 1350, 'character:Kai'))]), sheets })).toEqual([]);
		expect(driftItems(input([prep('character', 'Kai', 'r-kai', null)]))).toEqual([]);
	});

	test('a sheet with no Notion page is the add-to-Notion item only (sending needs the page)', () => {
		expect(driftItems(input([prep('character', 'Mara', null, picture(2400, 1350, 'character:Mara'))])).map((item) => item.type)).toEqual(['only_in_prep']);
	});
});

describe("Prep's count", () => {
	const at = '2026-12-01T05:00:00.000Z';
	const entry = (name: string, page: string | null, result: SheetStanding['result']): SheetStanding => ({ key: `character:${name}`, kind: 'character', name, reference_page_id: page, result });
	const files = { 'r-kai': { version_id: 'v1' } };

	test('lists a landed sheet that failed to upload, and one whose reference has no sheet in Review Room', () => {
		const list = sheetsNotInReviewRoom([
			entry('Kai', 'r-kai', { uploaded: false, made_at: at, url: '/k.png' }),
			entry('Mara', 'r-mara', { uploaded: true, made_at: at, url: '/m.png' }),
			entry('Bryson', null, null)
		], files, true);
		expect(list.map((sheet) => `${sheet.name} ${sheet.reason}`)).toEqual(['Kai not_sent', 'Mara not_current']);
	});

	test('with everything in Review Room, or outside a series, nothing shows', () => {
		expect(sheetsNotInReviewRoom([entry('Kai', 'r-kai', { uploaded: true, made_at: at, url: '/k.png' })], files, true)).toEqual([]);
		expect(sheetsNotInReviewRoom([entry('Kai', 'r-kai', { uploaded: false, made_at: at, url: '/k.png' })], files, false)).toEqual([]);
	});
});

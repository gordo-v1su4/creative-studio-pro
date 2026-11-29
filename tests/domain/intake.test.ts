import { describe, expect, test } from 'bun:test';
import type { PrepEntry } from '../../src/lib/domain/prep';
import {
	acceptStep, castOf, formFromName, foundInStory, houseFormat, intakeCounts, intakeImageSchema, placeByName, placeFromAgent, placeOn, referenceState, sheetsToMake,
	type IntakeImage
} from '../../src/lib/domain/intake';

const entry = (kind: PrepEntry['kind'], name: string, key = `${kind}:${name}`): PrepEntry => ({ key, kind, name, role: '', reference_page_id: null, scenes: [] });
const ENTRIES = [entry('character', 'Kai "Hoodie" Santana', 'r-kai'), entry('character', 'Mara'), entry('character', 'Malachi'), entry('location', 'Video Haven'), entry('prop', 'Red vial'), entry('prop', 'CRT')];
const image = (id: string, name: string, size: [number, number] | null = null, placement: Partial<IntakeImage['placement']> = {}): IntakeImage =>
	intakeImageSchema.parse({ id, name, file: `/p/${id}`, url: `/u/${id}`, width: size?.[0] ?? null, height: size?.[1] ?? null, added_at: '2026-11-24T00:00:00.000Z', placement: { kind: 'unplaced', ...placement } });

describe('what a file name says', () => {
	test('a name that carries a reference name goes to that reference', () => {
		expect(placeByName('Kai_Hoodie_Santana_sheet.png', ENTRIES)).toMatchObject({ kind: 'character', key: 'r-kai', name: 'Kai "Hoodie" Santana', form: 'sheet', by: 'name' });
		expect(placeByName('video haven - reverse.jpg', ENTRIES)).toMatchObject({ kind: 'location', key: 'location:Video Haven', form: 'still' });
		expect(placeByName('red-vial.webp', ENTRIES)).toMatchObject({ kind: 'prop', key: 'prop:Red vial' });
	});
	test("a character's first name is enough, as a whole word only", () => {
		expect(placeByName('mara headshot 02.jpg', ENTRIES)).toMatchObject({ key: 'character:Mara', form: 'headshot' });
		expect(placeByName('kai_face.png', ENTRIES)).toMatchObject({ key: 'r-kai', form: 'headshot' });
		expect(placeByName('maracas.png', ENTRIES).kind).toBe('unplaced');
		expect(placeByName('crt.png', ENTRIES)).toMatchObject({ key: 'prop:CRT' });
		expect(placeByName('concrete.png', ENTRIES).kind).toBe('unplaced');
	});
	test('a name that says nothing, or names two references, is left unplaced with the reason', () => {
		expect(placeByName('hf_20261101_abc123.png', ENTRIES)).toMatchObject({ kind: 'unplaced', key: null, by: null });
		const both = placeByName('kai and mara.png', ENTRIES);
		expect(both.kind).toBe('unplaced');
		expect(both.why).toContain('Mara');
	});
	test('the form is read from the name', () => {
		expect(formFromName('Mara_sheet.png')).toBe('sheet');
		expect(formFromName('mara-portrait.png')).toBe('headshot');
		expect(formFromName('IMG_2231.jpeg')).toBe('still');
		// Camel case and attached digits still say what the picture is.
		expect(formFromName('Mara_HeadShot.png')).toBe('headshot');
		expect(formFromName('Mara_CloseUp.png')).toBe('headshot');
		expect(formFromName('Mara_Sheet1.png')).toBe('sheet');
		expect(formFromName('Surface_wide.png')).toBe('still');
	});
});

describe('the house format', () => {
	test('a character or location sheet is 16:9, a prop sheet 4:3, within a little', () => {
		expect(houseFormat('character', 2048, 1152)).toBe(true);
		expect(houseFormat('character', 1920, 1088)).toBe(true);
		expect(houseFormat('location', 1600, 900)).toBe(true);
		expect(houseFormat('prop', 1600, 1200)).toBe(true);
		expect(houseFormat('prop', 1600, 900)).toBe(false);
		expect(houseFormat('character', 1024, 1024)).toBe(false);
		expect(houseFormat('character', null, null)).toBe(false);
	});
});

describe('what accepting an image does', () => {
	test('a sheet in the house format becomes the reference as it is', () => {
		expect(acceptStep(image('a', 'Malachi_sheet.png', [2048, 1152], { kind: 'character', key: 'character:Malachi', name: 'Malachi', form: 'sheet' }))).toEqual({ do: 'reference' });
	});
	test('a sheet in another shape is only a source image', () => {
		expect(acceptStep(image('a', 'Malachi_sheet.png', [1024, 1024], { kind: 'character', key: 'character:Malachi', name: 'Malachi', form: 'sheet' }))).toEqual({ do: 'source', sheet: true });
	});
	test('a headshot is a source image and its character goes to the sheet step', () => {
		expect(acceptStep(image('a', 'mara.png', [800, 1000], { kind: 'character', key: 'character:Mara', name: 'Mara', form: 'headshot' }))).toEqual({ do: 'source', sheet: true });
	});
	test('a picture of a place or a prop is a source image, with no sheet step', () => {
		expect(acceptStep(image('a', 'vh.png', [1600, 900], { kind: 'location', key: 'location:Video Haven', name: 'Video Haven', form: 'still' }))).toEqual({ do: 'source', sheet: false });
	});
	test('an unplaced image, or one with no name, is left for the operator', () => {
		expect(acceptStep(image('a', 'x.png')).do).toBe('leave');
		expect(acceptStep(image('a', 'x.png', null, { kind: 'character', name: '' })).do).toBe('leave');
	});
});

describe("the Agent's sorting", () => {
	const images = [
		image('1', 'hf_1.png', [800, 1000]), image('2', 'hf_2.png', [2048, 1152]), image('3', 'hf_3.png', [1600, 900]), image('4', 'hf_4.png'),
		image('5', 'mara.png', [2048, 1152], { kind: 'character', key: 'character:Mara', name: 'Mara', form: 'still', by: 'name' }),
		image('6', 'hf_6.png', null, { kind: 'prop', key: 'prop:CRT', name: 'CRT', by: 'operator' })
	];
	const answer = { images: [
		{ image: 1, kind: 'character', name: 'kai', form: 'headshot', why: 'Face of a young man in a hoodie' },
		{ image: 2, kind: 'prop', name: 'Malachi', form: 'sheet', why: 'Three panels of one man' },
		{ image: 3, kind: 'location', name: 'Campus quad', form: 'still', why: 'A lawn between brick buildings' },
		{ image: 4, kind: 'character', name: '', form: 'headshot', why: 'A woman, no name given' },
		{ image: 5, kind: 'location', name: 'Video Haven', form: 'sheet', why: 'Three panels' },
		{ image: 6, kind: 'location', name: 'Video Haven', form: 'still', why: 'A shop' },
		{ image: 9, kind: 'prop', name: 'Ghost', form: 'still', why: 'not an image that was sent' },
		{ image: 'x' }
	] };
	const sorted = placeFromAgent(answer, images, ENTRIES);
	const at = (id: string) => sorted.find((entry) => entry.id === id)!.placement;

	test('a listed name is spelt as the reference spells it', () => {
		expect(at('1')).toMatchObject({ kind: 'character', key: 'r-kai', name: 'Kai "Hoodie" Santana', form: 'headshot', by: 'agent' });
	});
	test('the reference decides the kind when the Agent gets it wrong', () => {
		expect(at('2')).toMatchObject({ kind: 'character', key: 'character:Malachi', form: 'sheet' });
	});
	test('a name on no list proposes a new reference', () => {
		expect(at('3')).toMatchObject({ kind: 'location', key: null, name: 'Campus quad', by: 'agent' });
	});
	test('a person with no name is unplaced, and says so', () => {
		expect(at('4')).toMatchObject({ kind: 'unplaced', key: null, form: 'headshot' });
		expect(at('4').why).toBe('A woman, no name given');
	});
	test('a file name that named a reference keeps it; the Agent only adds the form', () => {
		expect(at('5')).toMatchObject({ kind: 'character', key: 'character:Mara', form: 'sheet', by: 'name' });
	});
	test("the operator's own placement is never changed", () => {
		expect(at('6')).toMatchObject({ kind: 'prop', key: 'prop:CRT', by: 'operator' });
	});
	test('an answer that is not a list changes nothing', () => {
		expect(placeFromAgent({ nope: true }, images, ENTRIES)).toEqual(images);
		expect(placeFromAgent(null, images, ENTRIES)).toEqual(images);
	});
	test('the count line', () => {
		expect(intakeCounts(sorted)).toEqual({ total: 6, sorted: 5, unplaced: 1 });
	});
});

describe("the operator's correction", () => {
	const held = image('1', 'hf_1.png', [800, 1000], { kind: 'unplaced', form: 'headshot', why: 'A person' });
	test('dropped on a reference, it belongs to it', () => {
		expect(placeOn(held, { key: 'character:Mara' }, ENTRIES).placement).toMatchObject({ kind: 'character', key: 'character:Mara', name: 'Mara', form: 'headshot', by: 'operator' });
	});
	test('dropped on a column, it is a new reference named after the file', () => {
		expect(placeOn(held, { kind: 'prop' }, ENTRIES).placement).toMatchObject({ kind: 'prop', key: null, name: 'hf_1', by: 'operator' });
		expect(placeOn(held, { kind: 'location', name: ' Rooftop ' }, ENTRIES).placement).toMatchObject({ kind: 'location', key: null, name: 'Rooftop' });
	});
	test('a new name that is already a reference of that kind joins it', () => {
		expect(placeOn(held, { kind: 'location', name: 'video haven' }, ENTRIES).placement).toMatchObject({ key: 'location:Video Haven', name: 'Video Haven' });
	});
	test('dropped back on the tray, it is unplaced', () => {
		const placed = placeOn(held, { key: 'character:Mara' }, ENTRIES);
		expect(placeOn(placed, { kind: 'unplaced' }, ENTRIES).placement).toMatchObject({ kind: 'unplaced', key: null, name: '', by: 'operator' });
	});
	test('a reference that is not on the list changes nothing', () => {
		expect(placeOn(held, { key: 'character:Nobody' }, ENTRIES)).toEqual(held);
	});
});

describe('found in the story', () => {
	const scenes = [
		{ page_id: 's1', title: 'The late shift', number: 10, location: 'Video Haven — counter', characters: ['Kai', 'The customer', 'Mara'] },
		{ page_id: 's2', title: 'Morning quad', number: 20, location: 'campus quad', characters: ['Kai Santana', 'Students'] },
		{ page_id: 's3', title: 'Roof', number: 30, location: 'Rooftop / ledge', characters: ['the customer'] },
		{ page_id: 's4', title: 'Nowhere', number: 40, location: '', characters: [] }
	];
	const found = foundInStory(scenes, ENTRIES);
	test('names the scenes use that have no reference, once each, with the first scene', () => {
		expect(found).toEqual([
			{ kind: 'character', name: 'The customer', scene: 'The late shift' },
			{ kind: 'location', name: 'Campus quad', scene: 'Morning quad' },
			{ kind: 'character', name: 'Students', scene: 'Morning quad' },
			{ kind: 'location', name: 'Rooftop', scene: 'Roof' }
		]);
	});
	test('nothing already on the list is offered', () => {
		expect(found.some((entry) => /kai|mara|video haven/i.test(entry.name))).toBe(false);
		expect(foundInStory(scenes, [...ENTRIES, entry('location', 'Rooftop'), entry('character', 'The Customer')]).map((entry) => entry.name)).toEqual(['Campus quad', 'Students']);
	});
	test('one subject named two ways across scenes is offered once, as first named', () => {
		const variants = [
			{ page_id: 'v1', title: 'Opening', number: 1, location: 'Video Haven', characters: ['Kai Hoodie', 'The customer'] },
			{ page_id: 'v2', title: 'Later', number: 12, location: 'Video Haven Expansion', characters: ['Kai', 'The Pledge'] }
		];
		expect(foundInStory(variants, []).map((entry) => entry.name)).toEqual(['Video Haven', 'Kai Hoodie', 'The customer', 'The Pledge']);
		const reversed = variants.map((scene, i) => ({ ...scene, number: 20 - i }));
		expect(foundInStory(reversed, []).map((entry) => entry.name)).toEqual(['Video Haven Expansion', 'Kai', 'The Pledge', 'The customer']);
	});
	test("props the Agent read out of the story are added, unless they are listed", () => {
		const more = foundInStory(scenes, ENTRIES, [{ kind: 'prop', name: 'Landline phone', scene: 'The late shift' }, { kind: 'prop', name: 'red vial', scene: 'Roof' }, { kind: 'location', name: 'rooftop', scene: 'Roof' }]);
		expect(more.filter((entry) => entry.kind === 'prop')).toEqual([{ kind: 'prop', name: 'Landline phone', scene: 'The late shift' }]);
		expect(more.filter((entry) => entry.name.toLowerCase() === 'rooftop')).toHaveLength(1);
	});
});

describe('how a reference reads on the board', () => {
	const none = { kind: 'character' as const, sources: 0, made: false, outside: false, making: false, existing: false, spec: false, pending: 0 };
	test('one line and one status word each', () => {
		expect(referenceState(none)).toEqual({ line: 'No image yet', status: 'missing', note: 'made from its spec' });
		expect(referenceState({ ...none, spec: true })).toMatchObject({ note: 'spec written' });
		expect(referenceState({ ...none, sources: 1 })).toMatchObject({ line: 'Headshot · needs a sheet', status: 'awaiting' });
		expect(referenceState({ ...none, sources: 2, making: true })).toMatchObject({ line: 'Making the sheet', status: 'progress' });
		expect(referenceState({ ...none, sources: 1, made: true })).toMatchObject({ line: 'Sheet · house format', status: 'approved' });
		expect(referenceState({ ...none, existing: true })).toMatchObject({ line: 'Existing reference', status: 'approved' });
		expect(referenceState({ ...none, kind: 'location', sources: 3 })).toMatchObject({ line: '3 stills · no pack yet', status: 'awaiting' });
		expect(referenceState({ ...none, kind: 'location', sources: 3, made: true })).toMatchObject({ line: 'Location pack', status: 'approved' });
		expect(referenceState({ ...none, kind: 'prop', sources: 1 })).toMatchObject({ line: 'Still only', status: 'awaiting' });
	});
	test('images waiting to be accepted are counted on the line', () => {
		expect(referenceState({ ...none, pending: 2 })).toMatchObject({ line: '2 images to accept', status: 'awaiting' });
		expect(referenceState({ ...none, sources: 1, made: true, pending: 1 })).toMatchObject({ line: 'Sheet · house format · 1 image to accept' });
	});
});

describe('the cast and the sheets still to make', () => {
	const items = [
		{ entry: entry('character', 'Kai "Hoodie" Santana', 'r-kai'), state: { sources: [{ url: '/kai-head.png' }], result: null, job: null }, current: null },
		{ entry: entry('character', 'Malachi'), state: { sources: [{ url: '/mal-src.png' }], result: { url: '/mal-sheet.png' }, job: null }, current: null },
		{ entry: entry('character', 'Mara'), state: { sources: [], result: null, job: null }, current: { url: '/mara-old.png' } },
		{ entry: entry('character', 'The customer'), state: { sources: [], result: null, job: null }, current: null },
		{ entry: entry('location', 'Video Haven'), state: { sources: [{ url: '/vh.png' }], result: null, job: null }, current: null }
	];
	test('each character with a picture, by first name; waiting until its sheet is made', () => {
		expect(castOf(items)).toEqual([
			{ key: 'r-kai', name: 'Kai', url: '/kai-head.png', waiting: true },
			{ key: 'character:Malachi', name: 'Malachi', url: '/mal-src.png', waiting: false },
			{ key: 'character:Mara', name: 'Mara', url: '/mara-old.png', waiting: false }
		]);
	});
	test('a character with source images and no sheet needs one', () => {
		expect(sheetsToMake(items)).toEqual(['r-kai']);
	});
});

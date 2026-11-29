import { expect, test } from 'bun:test';
import { projectCrumb } from '../../src/lib/domain/crumb';

/** Shots look 2 (GitHub #48 / V1S-526): the top bar's crumb reads "Blood Rush / TR130". */
const series = [
	{ series_id: 's-blood', title: 'Blood Rush', show_code: 'BLR' },
	{ series_id: 's-blood-2', title: 'Blood Rush v2', show_code: 'BRV' },
	{ series_id: 's-park', title: 'Parking Lot', show_code: 'PRL' }
];
const roomOf = (extra: Record<string, unknown>) => ({ project_id: 'p', folder_id: 'f', code: 'TR130', show_code: 'BLR', shots: {}, ...extra }) as never;

test('a Review Room trailer reads its series by show code and its Review Room code', () => {
	expect(projectCrumb({ title: 'TR130 — Teaser Trailer', series: null, review_room: roomOf({}) } as never, series)).toEqual({ series: 'Blood Rush', name: 'TR130' });
});

test('the series Review Room names wins over the show code', () => {
	expect(projectCrumb({ title: 'TR130', series: null, review_room: roomOf({ reference_series_id: 's-park' }) } as never, series).series).toBe('Parking Lot');
});

test('an imported episode reads its own series and its episode code', () => {
	const episode = { series_id: 's-park', episode_page_id: 'e', episode_number: 3, season: 1, episode_title: 'Night' };
	expect(projectCrumb({ title: 'Parking Lot · Night', series: episode, review_room: undefined } as never, series)).toEqual({ series: 'Parking Lot', name: 'EP103' });
});

test('otherwise the longest series its title starts with, and the title as the name', () => {
	expect(projectCrumb({ title: 'Blood Rush v2 · EP01', series: null } as never, series)).toEqual({ series: 'Blood Rush v2', name: 'Blood Rush v2 · EP01' });
	expect(projectCrumb({ title: 'Throwaway test', series: null } as never, series)).toEqual({ series: null, name: 'Throwaway test' });
});

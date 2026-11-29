import { expect, test } from 'bun:test';
import { folderChain, folderPlan, placeTake } from '../../src/lib/domain/higgsfield-folders';

test('the plan lists each episode or trailer, its References and Shots, and a folder per scene code, named by code only', () => {
	const plan = folderPlan([{ code: 'TR130', scenes: ['RUN', 'PAR', 'PAR'] }, { code: 'EP101', scenes: [] }]);
	expect(plan).toEqual([
		{ key: 'ep:EP101', name: 'EP101', parent: null },
		{ key: 'ep:EP101:refs', name: 'References', parent: 'ep:EP101' },
		{ key: 'ep:EP101:shots', name: 'Shots', parent: 'ep:EP101' },
		{ key: 'ep:TR130', name: 'TR130', parent: null },
		{ key: 'ep:TR130:refs', name: 'References', parent: 'ep:TR130' },
		{ key: 'ep:TR130:shots', name: 'Shots', parent: 'ep:TR130' },
		{ key: 'ep:TR130:scene:PAR', name: 'PAR', parent: 'ep:TR130:shots' },
		{ key: 'ep:TR130:scene:RUN', name: 'RUN', parent: 'ep:TR130:shots' }
	]);
	expect(folderChain(plan, 'ep:TR130:scene:PAR').map((folder) => folder.name)).toEqual(['TR130', 'Shots', 'PAR']);
});

test('a sheet goes in References, a shot or grid in its scene, a montage or a take with no scene in the episode folder', () => {
	expect(placeTake({ kind: 'reference', episode: 'TR130', scene: 'PAR' })).toBe('ep:TR130:refs');
	expect(placeTake({ kind: 'shot', episode: 'TR130', scene: 'PAR' })).toBe('ep:TR130:scene:PAR');
	expect(placeTake({ kind: 'grid', episode: 'TR130', scene: 'PAR' })).toBe('ep:TR130:scene:PAR');
	expect(placeTake({ kind: 'montage', episode: 'TR130', scene: 'PAR' })).toBe('ep:TR130');
	expect(placeTake({ kind: 'shot', episode: 'EP101', scene: null })).toBe('ep:EP101');
});

test('with a clip bank, the plan has one Clip bank folder at the root, and a bank take goes there', () => {
	const plan = folderPlan([{ code: 'TR130', scenes: ['RUN'] }], { clipBank: true });
	expect(plan[0]).toEqual({ key: 'bank', name: 'Clip bank', parent: null });
	expect(plan.some((folder) => folder.name === 'TR100')).toBe(false);
	expect(placeTake({ kind: 'bank', episode: '', scene: null })).toBe('bank');
	expect(folderPlan([{ code: 'TR130', scenes: [] }]).some((folder) => folder.key === 'bank')).toBe(false);
});

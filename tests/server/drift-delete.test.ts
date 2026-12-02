import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SeriesStore, type SeriesRecord } from '../../src/lib/server/series';
import { ReviewRoomError, type ChangeFeed, type ReviewRoomClient } from '../../src/lib/server/review-room';
import type { Project } from '../../src/lib/domain/schemas';
import { deleteSheet } from '../../src/lib/server/drift';
import { sheetFiles } from '../../src/lib/server/caption-cast';
import { testMedia } from '../helpers/media-copy';

/**
 * #120 (ADR 0012 as amended 2026-12-01): "Delete" on a Review Room sheet no Notion reference uses. What is not in
 * CSP is not kept: the asset is deleted in Review Room through the app's own key, never flagged. The refusals of the
 * old "mark as old" stay: a sheet a Notion reference uses, or one still a reference's picture here, is never deleted.
 * Review Room is faked and logs every call; a refused delete leaves everything as it was.
 */

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

const check = { ok: true, missing: [], wrongType: [], optionalMissing: [] };
const asset = (assetId: string, folderId: string, assetCode: string | null): ChangeFeed['assets'][number] => ({ assetId, folderId, assetCode, title: assetCode ?? 'drop.png', currentVersionId: `v-${assetId}`, misfiled: false, copiedFromAssetId: null, updatedAt: 1 });

function fakeReviewRoom(options: { failDelete?: Error } = {}) {
	const calls: string[] = [];
	const feed: ChangeFeed = {
		cursor: '99',
		assets: [
			asset('a-mara', 'f-chr', 'BLR_REF_CHR_MARA_VOSS'), asset('a-vale', 'f-chr', 'BLR_REF_CHR_LUCIAN_VALE'),
			asset('a-gone', 'f-prp', 'BLR_REF_PRP_GONE'), asset('a-shot', 'f-scene', 'BLR_101_010_PAR_010')
		],
		versions: [], removedAssets: [{ assetId: 'a-gone', mergedIntoAssetId: null, reason: 'deleted' }]
	};
	const client = new Proxy({}, {
		get: (_, name: string) => {
			if (name === 'changes') return async (projectId: string, since: string) => { calls.push(`changes ${projectId} ${since}`); return feed; };
			if (name === 'deleteAsset') return async (assetId: string) => { calls.push(`deleteAsset ${assetId}`); if (options.failDelete) throw options.failDelete; };
			return async () => { calls.push(name); throw new Error(`${name} must not be called when deleting a sheet`); };
		}
	}) as ReviewRoomClient;
	return { client, calls };
}

async function setup(client: ReviewRoomClient | null, files: SeriesRecord['reference_files'] = undefined) {
	const root = await mkdtemp(join(tmpdir(), 'csp-drift-delete-')); roots.push(root);
	const series = new SeriesStore(join(root, 'series'));
	const ref = (page_id: string, name: string) => ({ page_id, name, kind: 'Character', role: '', handles: [], file_name: '', name_on_sheet: false, scene_ids: [] });
	const record: SeriesRecord = {
		schema_version: 1, series_id: 'ser1', title: 'Blood Rush', notion_root_id: 'ser1',
		sources: { episodes: 'src-ep', scenes: 'src-sc', shots: 'src-sh' }, checks: { episodes: check, scenes: check, shots: check }, story: null, episodes: [],
		references: { database: 'db-refs', source: 'src-refs', check, items: [ref('r-mara', 'Mara Voss'), ref('r-lucian', 'Lucian Blaise')] },
		...(files ? { reference_files: files } : {}),
		runtime_min: 10, episode_projects: {}, show_code: 'BLR',
		review_room: { project_id: 'rr1', folders: { 'refs:characters': 'f-chr', 'refs:locations': 'f-loc', 'refs:props': 'f-prp', 'scene:s-ep1': 'f-scene' }, synced_at: null },
		checked_at: '2026-11-25T00:00:00.000Z', created_at: '2026-11-25T00:00:00.000Z'
	};
	await series.write(record);
	const project = { project_id: 'p-tr110', title: 'TR110', series: { series_id: 'ser1' }, production: {} } as unknown as Project;
	return { deps: { projectRoot: join(root, 'projects'), media: testMedia(join(root, 'projects')), series, client }, project, series };
}

const lucianFile = { asset_id: 'a-vale', version_id: 'v-a-vale', version: 1, code: 'BLR_REF_CHR_LUCIAN_VALE', file_name: 'Lucian Vale.png', mime_type: 'image/png', width: 2048, height: 1152, uploaded_at: '2026-11-01T00:00:00.000Z' };

describe('deleting a stray sheet (#120)', () => {
	test('deletes the asset in Review Room and changes nothing else', async () => {
		const room = fakeReviewRoom();
		const { deps, project, series } = await setup(room.client);
		const before = await series.read('ser1');
		expect(await deleteSheet(deps, project, { asset_id: 'a-vale' })).toMatchObject({ ok: true, asset_id: 'a-vale', code: 'BLR_REF_CHR_LUCIAN_VALE' });
		expect(room.calls).toEqual(['changes rr1 0', 'deleteAsset a-vale']);
		expect(await series.read('ser1')).toEqual(before);
	});

	test("a sheet still a reference's picture here is refused, so Prep, the shot pickers and sends never lose their sheet", async () => {
		const room = fakeReviewRoom();
		const { deps, project, series } = await setup(room.client, { 'r-lucian': lucianFile });
		const before = await series.read('ser1');
		const deleted = await deleteSheet(deps, project, { asset_id: 'a-vale' });
		expect(deleted).toMatchObject({ ok: false, status: 409 });
		if (!deleted.ok) expect(deleted.message).toContain("Lucian Blaise's picture");
		expect(room.calls).toEqual(['changes rr1 0']);
		const record = (await series.read('ser1'))!;
		expect(record).toEqual(before!);
		expect(await sheetFiles(record, join(deps.projectRoot, 'cache'))(record.references!.items[1])).toBeNull();
	});

	test('a refused delete leaves everything as it was, and says why', async () => {
		const room = fakeReviewRoom({ failDelete: new ReviewRoomError(403, 'That asset is not in a folder this credential owns') });
		const { deps, project, series } = await setup(room.client);
		const before = await series.read('ser1');
		const deleted = await deleteSheet(deps, project, { asset_id: 'a-vale' });
		expect(deleted).toMatchObject({ ok: false, status: 502 });
		if (!deleted.ok) { expect(deleted.message).toContain('not in a folder this credential owns'); expect(deleted.message).toContain('Nothing was deleted'); }
		expect(await series.read('ser1')).toEqual(before);
	});

	test('refuses, with nothing deleted: a sheet a Notion reference uses, a shot, a removed or unknown asset', async () => {
		const room = fakeReviewRoom();
		const { deps, project } = await setup(room.client);
		const inUse = await deleteSheet(deps, project, { asset_id: 'a-mara' });
		expect(inUse).toMatchObject({ ok: false, status: 409 });
		if (!inUse.ok) expect(inUse.message).toContain('Mara Voss');
		for (const asset_id of ['a-shot', 'a-gone', 'a-none']) expect(await deleteSheet(deps, project, { asset_id })).toMatchObject({ ok: false, status: 404 });
		expect(room.calls.filter((call) => !call.startsWith('changes'))).toEqual([]);
	});

	test('without Review Room configured here, says so and deletes nothing', async () => {
		const { deps, project } = await setup(null);
		expect(await deleteSheet(deps, project, { asset_id: 'a-vale' })).toMatchObject({ ok: false, status: 503 });
	});
});

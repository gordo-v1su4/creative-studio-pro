import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import uploadReply from '../fixtures/studio-store/gateway-upload.json';
import deleteReply from '../fixtures/studio-store/gateway-delete.json';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import { createStudioStore } from '../../src/lib/server/studio-store';
import { createProjectMedia } from '../../src/lib/server/project-media';
import { receiveDrop, storeArrival, workingCopy } from '../../src/lib/server/take-intake';
import { pullTakes, pushCodedUnstored, type PushDeps } from '../../src/lib/server/review-room-takes';
import { pollGenerations, type AnimateDeps } from '../../src/lib/server/animate';
import { locateTake, serveProjectFile, storeKeyOfPath } from '../../src/lib/server/project-files';
import { ReviewRoomError, type ChangeFeed, type ReviewRoomClient } from '../../src/lib/server/review-room';
import type { VideoGenerator } from '../../src/lib/server/higgsfield';

/**
 * Every new file lands on the server, never on disk (#117, ADR 0016). The studio store is the real client against a
 * fake media gateway answering in the shape captured from the real one (tests/fixtures/studio-store); Review Room is
 * a fake client that keeps what it was sent and answers its changes feed.
 */

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

function fakeGateway() {
	const objects = new Map<string, Uint8Array>();
	const deleted: string[] = [];
	const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		if (url === 'https://media.test/upload') {
			const form = init!.body as FormData;
			const file = form.get('file') as File;
			const objectKey = `${form.get('folder')}/${file.name}`;
			objects.set(objectKey, new Uint8Array(await file.arrayBuffer()));
			// The captured reply, for this upload's key.
			return Response.json({ ...uploadReply, objectKey, path: objectKey, publicUrl: `https://s3.v1su4.dev/creative-studio-pro/${objectKey}`, mediaUrl: `https://media.v1su4.dev/files/creative-studio-pro/${objectKey}`, mime: file.type });
		}
		const objectPrefix = 'https://media.test/objects/creative-studio-pro/';
		if (url.startsWith(objectPrefix)) {
			const key = decodeURIComponent(url.slice(objectPrefix.length));
			objects.delete(key); deleted.push(key);
			return Response.json(deleteReply);
		}
		const filePrefix = 'https://media.test/files/creative-studio-pro/';
		if (url.startsWith(filePrefix)) {
			const bytes = objects.get(decodeURIComponent(url.slice(filePrefix.length)));
			return bytes ? new Response(bytes as BlobPart) : new Response('not found', { status: 404 });
		}
		return new Response('unexpected', { status: 500 });
	}) as typeof globalThis.fetch;
	return { objects, deleted, studio: createStudioStore({ gatewayUrl: 'https://media.test', token: 'secret', bucket: 'creative-studio-pro', fetch }) };
}

function fakeRoom() {
	const uploads: Array<{ assetCode: string; name: string; folderId: string; bytes?: Uint8Array; metadata?: Record<string, unknown> }> = [];
	const versions: ChangeFeed['versions'] = [];
	const assets: ChangeFeed['assets'] = [];
	const named: Array<{ versionId: string; originalFilename: string }> = [];
	const client = {
		changes: async () => ({ cursor: String(versions.length), assets: assets.map((entry) => ({ ...entry })), removedAssets: [], versions: versions.map((entry) => ({ ...entry })) }),
		setVersionOriginalFilename: async (versionId: string, originalFilename: string) => { named.push({ versionId, originalFilename }); return { versionId, assetId: 'asset-shot', originalFilename }; },
		beginUpload: async (input: { assetCode: string; name: string; folderId: string }) => { uploads.push({ assetCode: input.assetCode, name: input.name, folderId: input.folderId }); return { sessionId: `s${uploads.length}`, url: `https://put/${uploads.length}`, posterUrl: `https://poster/${uploads.length}` }; },
		putSigned: async (url: string, bytes: Uint8Array) => { if (url.startsWith('https://put/')) uploads.at(-1)!.bytes = bytes; },
		completeUpload: async () => {
			versions.push({ versionId: `ver${uploads.length}`, assetId: 'asset-shot', version: versions.length + 1, isCurrent: true, processingState: 'processing', mimeType: 'video/mp4', createdAt: 1 });
			return { assetId: 'asset-shot' };
		},
		putMetadata: async (_versionId: string, metadata: Record<string, unknown>) => { uploads.at(-1)!.metadata = metadata; },
		setCurrentVersion: async () => {}
	} as unknown as ReviewRoomClient;
	return { client, uploads, versions, assets, named };
}

const card = (id: string, order: number) => ({ card_id: id, order, title: id, beat: `${id} happens`, purpose: 'Story', duration_ms: 3000, image_prompt: 'still', video_prompt: 'clip', status: 'draft' as const });

async function setup() {
	const root = await mkdtemp(join(tmpdir(), 'csp-intake-')); roots.push(root);
	const store = new ProjectStore({ root });
	const gateway = new ProjectCommandGateway(store);
	const made = await gateway.createProject({ command: 'create_project', title: 'Trailer', brief: '', creative_focus: 'full room', created_by: 'test' });
	if (!made.ok) throw new Error(made.error.message);
	// A connected trailer: `coded` has a code and folder in Review Room, `uncoded` has none yet.
	const project = await store.updateProject(made.data.project_id, made.data.version, (p) => ({ ...p,
		review_room: { project_id: 'remote', folder_id: 'root', show_code: 'BLR', code: 'TR130', shots: { coded: { code: 'BLR_TR130_SHT_0010', folder_id: 'shot-folder' } } },
		production: { ...p.production, cards: [card('coded', 0), card('uncoded', 1)], assets: [] }
	}));
	const gatewayFake = fakeGateway();
	const room = fakeRoom();
	const probe = async () => ({ width: 1920, height: 1080, duration_s: 5 });
	const push: PushDeps = {
		store, gateway, projectRoot: root, client: room.client, probe, studio: gatewayFake.studio,
		media: createProjectMedia({ projectRoot: root, studio: gatewayFake.studio, test: true, projects: store }),
		series: { read: async () => null, update: async () => null } as unknown as PushDeps['series'],
		poster: async (_input, output) => { await writeFile(output, new Uint8Array([0xff, 0xd8])); }
	};
	const drops = { studio: gatewayFake.studio, test: true, probe, gateway, push, now: () => new Date('2026-12-01T05:00:00Z') };
	return { root, store, gateway, project, push, drops, room, objects: gatewayFake.objects, deleted: gatewayFake.deleted };
}

const filesFolder = (root: string, projectId: string) => stat(join(root, projectId, 'files')).then(() => true, () => false);
const BYTES = new Uint8Array(2048).map((_, index) => index % 199);

describe('a file dropped on the board', () => {
	test('on a coded shot of a connected project: into the studio store, then uploaded to Review Room under its own name', async () => {
		const t = await setup();
		const dropped = await receiveDrop(t.drops, { projectId: t.project.project_id, name: 'hf_9a1c take.mp4', kind: 'video', type: 'video/mp4', bytes: BYTES, expectedVersion: t.project.version, cardId: 'coded' });
		if (!dropped.ok) throw new Error(dropped.outcome.error.message);
		expect(dropped.stored).toEqual({ code: 'BLR_TR130_SHT_0010', version: 1 });
		expect(t.room.uploads).toHaveLength(1);
		expect(t.room.uploads[0]).toMatchObject({ assetCode: 'BLR_TR130_SHT_0010', name: 'hf_9a1c take.mp4', folderId: 'shot-folder' });
		expect(t.room.uploads[0].bytes).toEqual(BYTES);
		const take = dropped.outcome.data.production.assets[0];
		expect(take).toMatchObject({ name: 'hf_9a1c take.mp4', review_room: { version_id: 'ver1', code: 'BLR_TR130_SHT_0010' } });
		expect(take.store_key).toMatch(/^tests\/media-uploads\/2026\/12_01\/[0-9a-f]{64}\/original\.mp4$/);
		expect(t.objects.has(take.store_key!)).toBeTrue();
		expect(await filesFolder(t.root, t.project.project_id)).toBeFalse();
	});

	test('a still on a coded shot whose Review Room asset holds videos stays an unstored take, with the rule\'s note (#122)', async () => {
		const t = await setup();
		t.room.assets.push({ assetId: 'asset-shot', folderId: 'shot-folder', assetCode: 'BLR_TR130_SHT_0010', title: 'BLR_TR130_SHT_0010', currentVersionId: 'ver0', misfiled: false, copiedFromAssetId: null, updatedAt: 1 });
		t.room.versions.push({ versionId: 'ver0', assetId: 'asset-shot', version: 1, isCurrent: true, processingState: 'ready', mimeType: 'video/mp4', createdAt: 1 });
		const dropped = await receiveDrop(t.drops, { projectId: t.project.project_id, name: 'kai.webp', kind: 'image', type: 'image/webp', bytes: BYTES, expectedVersion: t.project.version, cardId: 'coded' });
		if (!dropped.ok) throw new Error(dropped.outcome.error.message);
		expect(dropped.stored).toBeNull();
		expect(dropped.storeMessage).toBe('BLR_TR130_SHT_0010 holds videos in Review Room, so this still stays in the studio');
		expect(t.room.uploads).toHaveLength(0);
		const take = dropped.outcome.data.production.assets[0];
		expect(take).toMatchObject({ card_id: 'coded', name: 'kai.webp' });
		expect(take.review_room).toBeUndefined();
		expect(t.objects.get(take.store_key!)).toEqual(BYTES);
	});

	test('a pushed take\'s new version is given its own original filename (#122)', async () => {
		const t = await setup();
		await receiveDrop(t.drops, { projectId: t.project.project_id, name: 'hf_20261201_101500_abc.mp4', kind: 'video', type: 'video/mp4', bytes: BYTES, expectedVersion: t.project.version, cardId: 'coded' });
		expect(t.room.named).toEqual([{ versionId: 'ver1', originalFilename: 'hf_20261201_101500_abc.mp4' }]);
	});

	test('on an uncoded shot: an unstored take in the studio store, played through the media route', async () => {
		const t = await setup();
		const dropped = await receiveDrop(t.drops, { projectId: t.project.project_id, name: 'door.png', kind: 'image', type: 'image/png', bytes: BYTES, expectedVersion: t.project.version, cardId: 'uncoded' });
		if (!dropped.ok) throw new Error(dropped.outcome.error.message);
		expect(dropped.stored).toBeNull();
		expect(t.room.uploads).toHaveLength(0);
		const take = dropped.outcome.data.production.assets[0];
		expect(take.review_room).toBeUndefined();
		expect(take.url).toMatch(new RegExp(`^/api/projects/${t.project.project_id}/files/stored/tests/2026/12_01/[0-9a-f]{64}/door\\.png$`));
		// The address alone names the store object, so the media route needs no ledger to find it.
		expect(storeKeyOfPath(take.url.split('/files/')[1])).toBe(take.store_key!);
		expect(t.objects.get(take.store_key!)).toEqual(BYTES);
		expect(locateTake(dropped.outcome.data.production.assets, take.url)).toEqual({ store_key: take.store_key! });
		expect(await filesFolder(t.root, t.project.project_id)).toBeFalse();
	});

	test('without a card: a new beat whose take is in the studio store; nothing is pushed', async () => {
		const t = await setup();
		const dropped = await receiveDrop(t.drops, { projectId: t.project.project_id, name: 'wide.mp4', kind: 'video', type: 'video/mp4', bytes: BYTES, expectedVersion: t.project.version });
		if (!dropped.ok) throw new Error(dropped.outcome.error.message);
		expect(dropped.outcome.data.production.cards.find((entry) => entry.card_id === dropped.beatId)?.title).toBe('wide');
		expect(dropped.take.store_key).toBeTruthy();
		expect(t.room.uploads).toHaveLength(0);
		expect(await filesFolder(t.root, t.project.project_id)).toBeFalse();
	});

	test('a copy with no studio store refuses the drop instead of writing to disk', async () => {
		const t = await setup();
		await expect(receiveDrop({ ...t.drops, studio: null }, { projectId: t.project.project_id, name: 'door.png', kind: 'image', type: 'image/png', bytes: BYTES, expectedVersion: t.project.version, cardId: 'uncoded' })).rejects.toThrow('studio store is not set up');
		expect(await filesFolder(t.root, t.project.project_id)).toBeFalse();
	});
});

describe('an unstored take whose shot gets a code', () => {
	test('a still whose shot holds videos in Review Room stays unstored after each pull, with the rule\'s note and no upload (#122)', async () => {
		const t = await setup();
		const dropped = await receiveDrop(t.drops, { projectId: t.project.project_id, name: 'kai.webp', kind: 'image', type: 'image/webp', bytes: BYTES, expectedVersion: t.project.version, cardId: 'uncoded' });
		if (!dropped.ok) throw new Error(dropped.outcome.error.message);
		t.room.assets.push({ assetId: 'asset-shot', folderId: 'shot-folder-2', assetCode: 'BLR_TR130_SHT_0020', title: 'BLR_TR130_SHT_0020', currentVersionId: 'ver0', misfiled: false, copiedFromAssetId: null, updatedAt: 1 });
		t.room.versions.push({ versionId: 'ver0', assetId: 'asset-shot', version: 1, isCurrent: true, processingState: 'ready', mimeType: 'video/mp4', createdAt: 1 });
		const current = (await t.store.readProject(t.project.project_id))!;
		await t.store.updateProject(current.project_id, current.version, (p) => ({ ...p, review_room: { ...p.review_room!, shots: { ...p.review_room!.shots, uncoded: { code: 'BLR_TR130_SHT_0020', folder_id: 'shot-folder-2' } } } }));
		let posters = 0;
		const pushed = await pushCodedUnstored({ ...t.push, poster: async () => { posters += 1; } }, t.project.project_id);
		expect(pushed.stored).toBe(0);
		expect(pushed.failed).toEqual([{ take_id: dropped.take.asset_id, message: 'BLR_TR130_SHT_0020 holds videos in Review Room, so this still stays in the studio' }]);
		expect(posters).toBe(0);
		expect(t.room.uploads).toHaveLength(0);
		expect(t.objects.has(dropped.take.store_key!)).toBeTrue();
	});

	test('an upload whose result is not known (a timeout) stops the run there; a refusal goes on to the next take', async () => {
		const t = await setup();
		for (const name of ['one.mp4', 'two.mp4']) {
			const current = (await t.store.readProject(t.project.project_id))!;
			const dropped = await receiveDrop(t.drops, { projectId: t.project.project_id, name, kind: 'video', type: 'video/mp4', bytes: BYTES.map((b) => b ^ name.length ^ name.charCodeAt(0)), expectedVersion: current.version, cardId: 'uncoded' });
			if (!dropped.ok) throw new Error(dropped.outcome.error.message);
		}
		const current = (await t.store.readProject(t.project.project_id))!;
		await t.store.updateProject(current.project_id, current.version, (p) => ({ ...p, review_room: { ...p.review_room!, shots: { ...p.review_room!.shots, uncoded: { code: 'BLR_TR130_SHT_0020', folder_id: 'shot-folder-2' } } } }));
		let begun = 0;
		const timingOut = { ...t.room.client, beginUpload: async () => { begun++; throw new DOMException('The operation timed out.', 'TimeoutError'); } } as unknown as ReviewRoomClient;
		const stopped = await pushCodedUnstored({ ...t.push, client: timingOut }, t.project.project_id);
		expect(begun).toBe(1);
		expect(stopped.stored).toBe(0);
		expect(stopped.failed).toHaveLength(1);
		expect(stopped.stopped).toContain('timed out');
		const refusing = { ...t.room.client, beginUpload: async () => { begun++; throw new ReviewRoomError(400, 'Upload refused'); } } as unknown as ReviewRoomClient;
		const refused = await pushCodedUnstored({ ...t.push, client: refusing }, t.project.project_id);
		expect(begun).toBe(3);
		expect(refused.failed).toHaveLength(2);
		expect(refused.stopped).toBeNull();
	});

	test('is pushed from the studio store, and its store object is deleted once the feed shows the version ready', async () => {
		const t = await setup();
		const dropped = await receiveDrop(t.drops, { projectId: t.project.project_id, name: 'door.mp4', kind: 'video', type: 'video/mp4', bytes: BYTES, expectedVersion: t.project.version, cardId: 'uncoded' });
		if (!dropped.ok) throw new Error(dropped.outcome.error.message);
		const key = dropped.take.store_key;

		// Nothing to push while the shot has no code.
		expect((await pushCodedUnstored(t.push, t.project.project_id)).stored).toBe(0);

		// The shot gets its code and folder (a trailer folder sync).
		const current = (await t.store.readProject(t.project.project_id))!;
		await t.store.updateProject(current.project_id, current.version, (p) => ({ ...p, review_room: { ...p.review_room!, shots: { ...p.review_room!.shots, uncoded: { code: 'BLR_TR130_SHT_0020', folder_id: 'shot-folder-2' } } } }));
		const pushed = await pushCodedUnstored(t.push, t.project.project_id);
		expect(pushed.stored).toBe(1);
		expect(t.room.uploads[0]).toMatchObject({ assetCode: 'BLR_TR130_SHT_0020', name: 'door.mp4', folderId: 'shot-folder-2' });
		expect(t.room.uploads[0].bytes).toEqual(BYTES);
		expect(pushed.project!.production.assets[0]).toMatchObject({ store_key: key, review_room: { version_id: 'ver1' } });

		// Still processing in Review Room: the object stays and the cursor is held.
		let pulled = await pullTakes(t.push, t.project.project_id);
		if (!pulled.ok) throw new Error(pulled.message);
		expect(t.deleted).toEqual([]);
		expect(pulled.project.review_room?.cursor).toBeUndefined();

		// Ready: the object goes and the take keeps only its Review Room version.
		t.room.versions[0].processingState = 'ready';
		pulled = await pullTakes(t.push, t.project.project_id);
		if (!pulled.ok) throw new Error(pulled.message);
		expect(t.deleted).toEqual([key]);
		expect(t.objects.has(key)).toBeFalse();
		const take = pulled.project.production.assets[0];
		expect(take.store_key).toBeUndefined();
		expect(locateTake(pulled.project.production.assets, take.url)).toEqual({ review_room: 'ver1' });
		expect(pulled.project.review_room?.cursor).toBe('1');
		expect(await filesFolder(t.root, t.project.project_id)).toBeFalse();
	});

	test('a version pulled from Review Room becomes a take without downloading anything', async () => {
		const t = await setup();
		let media = 0;
		(t.room.client as { versionMedia: unknown }).versionMedia = async () => { media++; throw new Error('should not download'); };
		t.room.client.changes = async () => ({ cursor: '7', removedAssets: [],
			assets: [{ assetId: 'asset-shot', folderId: 'shot-folder', assetCode: 'BLR_TR130_SHT_0010', title: 'Shot', currentVersionId: 'rr-v3', misfiled: false, copiedFromAssetId: null, updatedAt: 7 }],
			versions: [{ versionId: 'rr-v3', assetId: 'asset-shot', version: 3, isCurrent: true, processingState: 'ready', mimeType: 'video/mp4', createdAt: 7 }] });
		const pulled = await pullTakes(t.push, t.project.project_id);
		if (!pulled.ok) throw new Error(pulled.message);
		expect(pulled.added).toBe(1);
		expect(media).toBe(0);
		expect(pulled.project.production.assets[0]).toMatchObject({ name: 'BLR_TR130_SHT_0010_v003.mp4', review_room: { version_id: 'rr-v3' } });
		expect(await filesFolder(t.root, t.project.project_id)).toBeFalse();
	});
});

describe('a finished render', () => {
	test('settles as a take in the studio store, named by its job id, never under files/', async () => {
		const t = await setup();
		const current = (await t.store.readProject(t.project.project_id))!;
		const withGeneration = await t.store.updateProject(current.project_id, current.version, (p) => ({ ...p, production: { ...p.production,
			generations: [{ request_id: 'hf_job_1234', card_id: 'uncoded', provider: 'higgsfield', model: 'seedance', resolution: '480p', duration_s: 5, prompt: 'clip', status: 'queued', estimate_credits: 15, draft: false, submitted_at: '2026-12-01T05:00:00.000Z' }] } }));
		const generator = { status: async () => ({ status: 'completed', video_url: 'https://cdn.test/hf_20261201_050000_job1234.mp4' }) } as unknown as VideoGenerator;
		const deps: AnimateDeps = { gateway: t.gateway, store: t.store, projectRoot: t.root, media: t.push.media, generator, probe: t.push.probe, download: async () => BYTES, studio: t.push.studio, testCopy: true };
		const polled = await pollGenerations(deps, withGeneration.project_id);
		if (!polled.ok) throw new Error(polled.message);
		const take = polled.project.production.assets[0];
		expect(take).toMatchObject({ kind: 'video', job_id: 'hf_job_1234', width: 1920 });
		expect(take.url).toEndWith('/hf_20261201_050000_job1234.mp4');
		expect(t.objects.get(take.store_key!)).toEqual(BYTES);
		expect(await filesFolder(t.root, t.project.project_id)).toBeFalse();

		// Its shot gets a code: Review Room's Original filename is the hf_ file name, and the job id rides as hf_job_id.
		const now = (await t.store.readProject(t.project.project_id))!;
		await t.store.updateProject(now.project_id, now.version, (p) => ({ ...p, review_room: { ...p.review_room!, shots: { ...p.review_room!.shots, uncoded: { code: 'BLR_TR130_SHT_0020', folder_id: 'shot-folder-2' } } } }));
		expect((await pushCodedUnstored(t.push, t.project.project_id)).stored).toBe(1);
		expect(t.room.uploads[0].name).toBe('hf_20261201_050000_job1234.mp4');
		expect(t.room.uploads[0].metadata?.customFields).toContainEqual({ id: 'hf_job_id', label: 'hf job id', kind: 'text', value: 'hf_job_1234' });
	});

	test('a store-backed take is uploaded under its own name, never the store key\'s original.mp4, with its job id', async () => {
		const t = await setup();
		const name = 'hf_20261014_063259_6f1c2d3e-0000-4000-8000-000000000001.mp4';
		const arrived = await storeArrival(t.drops, { projectId: t.project.project_id, fileName: name, bytes: BYTES, type: 'video/mp4' });
		const now = (await t.store.readProject(t.project.project_id))!;
		const added = await t.gateway.addTake({ command: 'add_take', project_id: now.project_id, expected_version: now.version, card_id: 'coded',
			take: { asset_id: 'hf-take', kind: 'video', name, mime_type: 'video/mp4', url: arrived.url, store_key: arrived.store_key, job_id: '6f1c2d3e-0000-4000-8000-000000000001', created_at: '2026-12-01T05:00:00.000Z' } });
		if (!added.ok) throw new Error(added.error.message);
		expect((await pushCodedUnstored(t.push, t.project.project_id)).stored).toBe(1);
		expect(t.room.uploads[0].name).toBe(name);
		expect(t.room.uploads[0].name).not.toBe('original.mp4');
		expect(t.room.uploads[0].metadata?.customFields).toContainEqual({ id: 'hf_job_id', label: 'hf job id', kind: 'text', value: '6f1c2d3e-0000-4000-8000-000000000001' });
	});

	test('a copy with no studio store leaves the render pending rather than writing it to disk', async () => {
		const t = await setup();
		const current = (await t.store.readProject(t.project.project_id))!;
		await t.store.updateProject(current.project_id, current.version, (p) => ({ ...p, production: { ...p.production,
			generations: [{ request_id: 'hf_job_1234', card_id: 'uncoded', provider: 'higgsfield', model: 'seedance', resolution: '480p', duration_s: 5, prompt: 'clip', status: 'queued', estimate_credits: 15, draft: false, submitted_at: '2026-12-01T05:00:00.000Z' }] } }));
		const generator = { status: async () => ({ status: 'completed', video_url: 'https://cdn.test/hf_20261201_050000_job1234.mp4' }) } as unknown as VideoGenerator;
		const polled = await pollGenerations({ gateway: t.gateway, store: t.store, projectRoot: t.root, media: t.push.media, generator, probe: t.push.probe, download: async () => BYTES, studio: null }, t.project.project_id);
		if (!polled.ok) throw new Error(polled.message);
		expect(polled.project.production.assets).toHaveLength(0);
		expect(polled.project.production.generations?.[0].status).toBe('queued');
		expect(await filesFolder(t.root, t.project.project_id)).toBeFalse();
	});
});

describe('working copies', () => {
	test('an unstored take is read back from the studio store once, outside any project folder', async () => {
		const t = await setup();
		const arrived = await storeArrival(t.drops, { projectId: t.project.project_id, fileName: 'still.png', bytes: BYTES, type: 'image/png' });
		const dir = join(t.root, 'working');
		const file = await workingCopy({ studio: t.push.studio!, dir }, { store_key: arrived.store_key, name: 'still.png' });
		expect(file).toStartWith(dir);
		expect(new Uint8Array(await readFile(file!))).toEqual(BYTES);
		t.objects.clear();
		expect(await workingCopy({ studio: t.push.studio!, dir }, { store_key: arrived.store_key, name: 'still.png' })).toBe(file);
	});

	test('two requests for the same take at once share one copy and leave no part file', async () => {
		const t = await setup();
		const arrived = await storeArrival(t.drops, { projectId: t.project.project_id, fileName: 'still.png', bytes: BYTES, type: 'image/png' });
		const dir = join(t.root, 'working-race');
		const studio = t.push.studio!;
		let reads = 0;
		const counted = { ...studio, read: (...args: Parameters<typeof studio.read>) => { reads++; return studio.read(...args); } } as typeof studio;
		const [a, b] = await Promise.all([1, 2].map(() => workingCopy({ studio: counted, dir }, { store_key: arrived.store_key, name: 'still.png' })));
		expect(a).toBe(b);
		expect(reads).toBe(1);
		expect((await readdir(dir)).filter((name) => name.endsWith('.part'))).toEqual([]);
	});
});

describe('no route in #117 writes media under files/', () => {
	// Behaviour is checked above (each path leaves no files/ folder); this keeps the routes from growing a disk write back.
	const sources = ['src/routes/api/projects/[projectId]/media/+server.ts', 'src/routes/api/projects/[projectId]/higgsfield/+server.ts', 'src/lib/server/take-intake.ts'];
	for (const source of sources) {
		test(source, async () => {
			const text = await readFile(join(import.meta.dir, '../..', source), 'utf8');
			expect(text).not.toMatch(/'files'/);
			expect(text).not.toMatch(/createWriteStream|getProjectRoot\(\)/);
		});
	}
	test('a pulled Review Room version and a settled render write nothing to disk', async () => {
		const text = await readFile(join(import.meta.dir, '../../src/lib/server/review-room-takes.ts'), 'utf8');
		expect(text).not.toMatch(/'files', 'review-room'/);
		expect(await readFile(join(import.meta.dir, '../../src/lib/server/animate.ts'), 'utf8')).not.toMatch(/'files', 'board'/);
	});
});

describe('#118 on arrival, and addresses that are not takes', () => {
	test('a file put in the store asks for its poster, strip and playback copy', async () => {
		const t = await setup();
		const derived: Array<[string, number]> = [];
		const arrived = await storeArrival({ ...t.drops, derive: async (key, bytes) => { derived.push([key, bytes.byteLength]); } }, { projectId: t.project.project_id, fileName: 'clip.mp4', bytes: BYTES, type: 'video/mp4' });
		expect(derived).toEqual([[arrived.store_key, BYTES.byteLength]]);
	});

	test('a stored address plays from the store with no take behind it (a grid image, a Prep source)', async () => {
		const t = await setup();
		const arrived = await storeArrival(t.drops, { projectId: t.project.project_id, fileName: 'grid-abc.png', bytes: BYTES, type: 'image/png' });
		const path = decodeURIComponent(arrived.url.split('/files/')[1]);
		const response = await serveProjectFile({ projectRoot: t.root, locate: async () => { throw new Error('no ledger lookup'); }, media: null, store: t.push.studio!, fetch, variants: null } as never,
			{ projectId: t.project.project_id, path, request: new Request(`http://x${arrived.url}`), url: new URL(`http://x${arrived.url}`) });
		expect(response.status).toBe(200);
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(BYTES);
		expect(storeKeyOfPath('stored/2026/12_01/nothex/x.png')).toBeNull();
		expect(storeKeyOfPath('board/x.png')).toBeNull();
	});
});

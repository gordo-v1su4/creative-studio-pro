import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { mediaCopy } from '../helpers/media-copy';

/** #124: any tool reads a project file wherever its bytes are, and writes into the studio store, never `files/`. */

const copies: Array<{ cleanup: () => Promise<unknown> }> = [];
afterEach(async () => { await Promise.all(copies.splice(0).map((copy) => copy.cleanup())); });
const copy = async (options?: Parameters<typeof mediaCopy>[0]) => { const made = await mediaCopy(options); copies.push(made); return made; };
const BYTES = new Uint8Array(1024).map((_, i) => i % 251);

describe('reading a project file', () => {
	test('a file moved off the computer (#119) is read from the studio store under its own name', async () => {
		const t = await copy();
		await t.moved('prep/made/Kai_sheet-1a2b3c4d.png', BYTES);
		const file = await t.media.local(t.projectId, `/api/projects/${t.projectId}/files/prep/made/Kai_sheet-1a2b3c4d.png?v=1`);
		expect(file).not.toBeNull();
		expect(basename(file!)).toBe('Kai_sheet-1a2b3c4d.png');
		expect(new Uint8Array(await readFile(file!))).toEqual(BYTES);
		expect(file!.startsWith(t.dir)).toBeTrue();
		expect(await t.hasFilesFolder()).toBeFalse();
	});

	test('a file moved to Review Room (rr:) is fetched through its version link', async () => {
		const t = await copy({ versionMedia: async (id) => ({ original: { url: `https://rr.test/${id}` } }), fetch: (async (url: string) => url === 'https://rr.test/ver123456' ? new Response(BYTES as BlobPart) : new Response('', { status: 404 })) as typeof fetch });
		const project = await t.project();
		await t.store.updateProject(t.projectId, project.version, (p) => ({ ...p, stored_files: { 'review-room/BLR_SHT_0010.mp4': 'rr:ver123456' } }), 'project.files_stored.v1');
		const file = await t.media.local(t.projectId, 'review-room/BLR_SHT_0010.mp4');
		expect(new Uint8Array(await readFile(file!))).toEqual(BYTES);
	});

	test('a take that plays at the address is read from its store key', async () => {
		const t = await copy();
		const key = await t.moved('elsewhere/x.mp4', BYTES);
		await t.update((p) => ({ ...p, production: { ...p.production, cards: [{ card_id: 'a', order: 0, title: 'a', beat: 'a', purpose: 'Story', duration_ms: 3000, image_prompt: 'still', video_prompt: 'clip', status: 'draft' }], assets: [{ asset_id: 'take1', card_id: 'a', kind: 'video', name: 'hf_1.mp4', mime_type: 'video/mp4', url: `/api/projects/${t.projectId}/files/renders/hf_1.mp4`, store_key: key, created_at: new Date().toISOString() }] } }));
		expect(new Uint8Array(await readFile((await t.media.local(t.projectId, 'renders/hf_1.mp4'))!))).toEqual(BYTES);
	});

	test('a stored/ address carries its own key', async () => {
		const t = await copy();
		const key = await t.moved('ignored.png', BYTES);
		const sha = key.split('/').at(-2);
		expect(await t.media.bytes(t.projectId, `stored/tests/2026/11_30/${sha}/kai.png`)).toEqual(BYTES);
	});

	test('an old copy that still keeps the file on disk reads it in place', async () => {
		const t = await copy();
		const folder = join(t.root, t.projectId, 'files', 'slates');
		await mkdir(folder, { recursive: true });
		await writeFile(join(folder, 'a.mp4'), BYTES);
		expect(await t.media.local(t.projectId, 'slates/a.mp4')).toBe(join(folder, 'a.mp4'));
	});

	test('nothing anywhere, or a path that climbs out of the folder, is null', async () => {
		const t = await copy();
		expect(await t.media.local(t.projectId, 'prep/made/none.png')).toBeNull();
		expect(await t.media.local(t.projectId, '../ledger.jsonl')).toBeNull();
		expect(t.media.pathOf(t.projectId, '/api/projects/other/files/a.png')).toBeNull();
	});
});

describe('writing a project file', () => {
	test('lands in the studio store, is recorded in stored_files, and plays at its old address; no files/ folder', async () => {
		const t = await copy({ now: () => new Date('2026-12-02T04:00:00Z') });
		const put = await t.media.put(t.projectId, 'prep/checks/Kai_sheet-scale-source.png', BYTES);
		expect(put.url).toBe(`/api/projects/${t.projectId}/files/prep/checks/Kai_sheet-scale-source.png`);
		expect(put.store_key).toMatch(/^tests\/media-uploads\/2026\/12_02\/[0-9a-f]{64}\/original\.png$/);
		expect(t.objects.get(put.store_key)).toEqual(BYTES);
		expect((await t.project()).stored_files?.['prep/checks/Kai_sheet-scale-source.png']).toBe(put.store_key);
		expect(basename(put.file)).toBe('Kai_sheet-scale-source.png');
		expect(await t.media.bytes(t.projectId, put.url)).toEqual(BYTES);
		expect(await t.hasFilesFolder()).toBeFalse();
	});

	test('writing the same path again points it at the new bytes', async () => {
		const t = await copy();
		await t.media.put(t.projectId, 'PROMPT-RULES.md', new TextEncoder().encode('one'));
		await t.media.put(t.projectId, 'PROMPT-RULES.md', new TextEncoder().encode('two'));
		expect(new TextDecoder().decode((await t.media.bytes(t.projectId, 'PROMPT-RULES.md'))!)).toBe('two');
	});

	test('keep puts bytes at a stored/ address without moving the project on', async () => {
		const t = await copy();
		const before = (await t.project()).version;
		const kept = await t.media.keep(t.projectId, 'Song One.mp3', BYTES, 'audio/mpeg');
		expect(kept.url).toMatch(new RegExp(`^/api/projects/${t.projectId}/files/stored/tests/\\d{4}/\\d{2}_\\d{2}/[0-9a-f]{64}/Song`));
		expect((await t.project()).version).toBe(before);
		expect(await t.media.bytes(t.projectId, kept.url)).toEqual(BYTES);
		expect(await t.hasFilesFolder()).toBeFalse();
	});

	test('a folder lists what is on disk and what is stored, newest first; remove forgets a file', async () => {
		const t = await copy({ now: () => new Date('2026-12-02T04:00:00Z') });
		await t.moved('prep/made/Old_sheet-1.png', BYTES);
		await t.media.put(t.projectId, 'prep/made/New_sheet-2.png', BYTES.slice(1));
		await t.media.put(t.projectId, 'prep/made/deeper/skip.png', BYTES.slice(2));
		expect((await t.media.list(t.projectId, 'prep/made')).map((entry) => entry.name)).toEqual(['New_sheet-2.png', 'Old_sheet-1.png']);
		await t.media.remove(t.projectId, 'prep/made/Old_sheet-1.png');
		expect((await t.media.list(t.projectId, 'prep/made')).map((entry) => entry.name)).toEqual(['New_sheet-2.png']);
	});
});

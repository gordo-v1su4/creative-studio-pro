import { afterAll, expect, mock, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const root = await mkdtemp(join(tmpdir(), 'csp-public-files-'));
afterAll(() => rm(root, { recursive: true, force: true }));

class LocalPublishedStore {
	constructor(readonly root: string) {}
	filePath(slug: string, file: string) { return join(this.root, slug, 'files', file); }
}
const reader = new LocalPublishedStore(root);
mock.module('$lib/server/published-store', () => ({ LocalPublishedStore, getPublishedReader: () => reader }));
const { GET } = await import('../../src/routes/api/public/files/[slug]/[...path]/+server');

const BYTES = new Uint8Array(1000).map((_, index) => index % 251);
await mkdir(join(root, 'show', 'files'), { recursive: true });
await writeFile(join(root, 'show', 'files', 'clip.mp4'), BYTES);

const get = (path: string, headers: Record<string, string> = {}) =>
	(GET as unknown as (event: unknown) => Promise<Response>)({ params: { slug: 'show', path }, request: new Request(`http://local/api/public/files/show/${path}`, { headers }) });

test('a byte range streams just that range', async () => {
	const response = await get('clip.mp4', { range: 'bytes=10-19' });
	expect(response.status).toBe(206);
	expect(response.headers.get('content-range')).toBe('bytes 10-19/1000');
	expect(new Uint8Array(await response.arrayBuffer())).toEqual(BYTES.slice(10, 20));
});

test('a suffix range, the whole file, and a range past the end', async () => {
	expect(new Uint8Array(await (await get('clip.mp4', { range: 'bytes=-5' })).arrayBuffer())).toEqual(BYTES.slice(995));
	const whole = await get('clip.mp4');
	expect(whole.headers.get('content-length')).toBe('1000');
	expect(new Uint8Array(await whole.arrayBuffer())).toEqual(BYTES);
	expect((await get('clip.mp4', { range: 'bytes=2000-' })).status).toBe(416);
});

test('a missing file is 404', async () => {
	await expect(get('gone.mp4')).rejects.toMatchObject({ status: 404 });
});

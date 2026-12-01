import { describe, expect, test } from 'bun:test';
import uploadReply from '../fixtures/studio-store/gateway-upload.json';
import deleteReply from '../fixtures/studio-store/gateway-delete.json';
import { besideKey, createStudioStore, studioStoreKey } from '../../src/lib/server/studio-store';

/**
 * The studio store (ADR 0016) against a fake media gateway that answers with replies captured from the real one
 * (tests/fixtures/studio-store). Keys are content-addressed under media-uploads/YYYY/MM_DD/<sha256>/.
 */

const SHA = 'f1596f1a159d0750af349d5af86a668734b40ddb67b7b388bbed31c416de44e1';
const KEY = uploadReply.objectKey;
const BYTES = new Uint8Array(4096).map((_, index) => index % 251);

interface Call { method: string; url: string; headers: Headers; body: unknown }
function fakeGateway() {
	const calls: Call[] = [];
	const stored = new Map<string, Uint8Array<ArrayBuffer>>([[KEY, BYTES]]);
	const fetch: typeof globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		calls.push({ method: init?.method ?? 'GET', url, headers: new Headers(init?.headers), body: init?.body });
		if (url === 'https://media.test/upload') return Response.json(uploadReply);
		if (url.startsWith('https://media.test/objects/')) return Response.json(deleteReply);
		const prefix = 'https://media.test/files/creative-studio-pro/';
		if (url.startsWith(prefix)) {
			// What fetch hands back after following the gateway's 302 to s3.v1su4.dev.
			const bytes = stored.get(decodeURIComponent(url.slice(prefix.length)));
			if (!bytes) return new Response('not found', { status: 404 });
			const range = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('range') ?? '');
			if (!range) return new Response(bytes, { headers: { 'content-type': 'video/mp4', 'content-length': String(bytes.length), etag: '"f8a3"' } });
			const [start, end] = [Number(range[1]), Number(range[2])];
			return new Response(bytes.slice(start, end + 1), { status: 206, headers: { 'content-type': 'video/mp4', 'content-length': String(end - start + 1), 'content-range': `bytes ${start}-${end}/${bytes.length}`, etag: '"f8a3"' } });
		}
		return new Response('unexpected', { status: 500 });
	}) as typeof globalThis.fetch;
	return { calls, fetch };
}
const storeWith = (fetch: typeof globalThis.fetch) => createStudioStore({ gatewayUrl: 'https://media.test/', token: 'secret', bucket: 'creative-studio-pro', fetch });

describe('studio store keys', () => {
	test('dated, content-addressed, with a tests/ prefix for a test copy', () => {
		const at = new Date('2026-12-01T04:50:00Z');
		expect(studioStoreKey({ sha256: SHA, ext: 'mp4', at, test: true })).toBe(KEY);
		expect(studioStoreKey({ sha256: SHA, ext: '.MP4', at, test: false })).toBe(`media-uploads/2026/12_01/${SHA}/original.mp4`);
		expect(() => studioStoreKey({ sha256: 'nope', ext: 'mp4', at, test: false })).toThrow();
	});
	test('poster, strip and proxy sit beside the original', () => {
		expect(besideKey(KEY, 'poster.jpg')).toBe(KEY.replace('original.mp4', 'poster.jpg'));
		expect(besideKey(KEY, 'proxy.mp4')).toBe(KEY.replace('original.mp4', 'proxy.mp4'));
	});
});

describe('studio store through the media gateway', () => {
	test('put uploads to exactly the key: its folder, its file name kept', async () => {
		const gateway = fakeGateway();
		await storeWith(gateway.fetch).put(KEY, BYTES, 'video/mp4');
		const [call] = gateway.calls;
		expect(call.method).toBe('POST');
		expect(call.headers.get('authorization')).toBe('Bearer secret');
		const form = call.body as FormData;
		expect(form.get('bucket')).toBe('creative-studio-pro');
		expect(form.get('folder')).toBe(KEY.slice(0, KEY.lastIndexOf('/')));
		expect(form.get('preserveFilename')).toBe('true');
		expect((form.get('file') as File).name).toBe('original.mp4');
	});
	test('put refuses a reply that landed somewhere else', async () => {
		const gateway = fakeGateway();
		const other = KEY.replace('2026/12_01', '2026/12_02');
		await expect(storeWith(gateway.fetch).put(other, BYTES, 'video/mp4')).rejects.toThrow(/landed at/);
	});
	test('read passes a byte range through and answers 206', async () => {
		const response = await storeWith(fakeGateway().fetch).read(KEY, 'bytes=100-199');
		expect(response?.status).toBe(206);
		expect(response?.headers.get('content-range')).toBe('bytes 100-199/4096');
		expect(new Uint8Array(await response!.arrayBuffer())).toEqual(BYTES.slice(100, 200));
	});
	test('read of a missing key is null', async () => {
		expect(await storeWith(fakeGateway().fetch).read(KEY.replace('original.mp4', 'poster.jpg'))).toBeNull();
	});
	test('delete asks the gateway to remove that one object', async () => {
		const gateway = fakeGateway();
		await storeWith(gateway.fetch).delete(KEY);
		expect(gateway.calls[0].method).toBe('DELETE');
		expect(gateway.calls[0].url).toBe(`https://media.test/objects/creative-studio-pro/${KEY}`);
	});
});

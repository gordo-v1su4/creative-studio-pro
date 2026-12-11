import { expect, test } from 'bun:test';
import { fetchWithHeadersTimeout } from '../../src/lib/server/fetch-timeout';

test('a call whose headers never arrive is given up after the timeout', async () => {
	const hung = (_input: string | URL | Request, init?: RequestInit) => new Promise<Response>((_, fail) => init?.signal?.addEventListener('abort', () => fail(init.signal!.reason)));
	await expect(fetchWithHeadersTimeout(hung, 'https://storage.test/a.mp4', {}, 20)).rejects.toThrow('No answer within');
});

test('once the headers arrive, the body streams past the timeout', async () => {
	let seen: AbortSignal | undefined;
	const slowBody = async (_input: string | URL | Request, init?: RequestInit) => {
		seen = init?.signal ?? undefined;
		const body = new ReadableStream({ async start(controller) { await new Promise((r) => setTimeout(r, 60)); controller.enqueue(new TextEncoder().encode('frames')); controller.close(); } });
		return new Response(body);
	};
	const response = await fetchWithHeadersTimeout(slowBody, 'https://storage.test/a.mp4', {}, 20);
	expect(await response.text()).toBe('frames');
	expect(seen?.aborted).toBe(false);
});

test("a caller's own signal still stops the call", async () => {
	const hung = (_input: string | URL | Request, init?: RequestInit) => new Promise<Response>((_, fail) => init?.signal?.addEventListener('abort', () => fail(new Error('stopped by caller'))));
	const caller = new AbortController();
	const pending = fetchWithHeadersTimeout(hung, 'https://storage.test/a.mp4', { signal: caller.signal }, 5_000);
	caller.abort();
	await expect(pending).rejects.toThrow('stopped by caller');
});

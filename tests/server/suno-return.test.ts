import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { safeReturnPath, setSunoReturnPath, startSunoSignIn, SUNO_SCOPE, SunoAuthStore } from '$lib/server/suno';
import { sunoCallback } from '$lib/server/suno-callback';

/**
 * Sign in here: when the browser blocks the pop-up, the sign-in runs in the app's own tab and the callback sends the
 * browser back to the path kept with the sign-in. Same store and Suno stand-in as tests/server/suno.test.ts.
 */
const dirs: string[] = [];
async function store() {
	const dir = await mkdtemp(join(tmpdir(), 'suno-return-'));
	dirs.push(dir);
	return new SunoAuthStore(join(dir, 'suno'));
}
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

const ORIGIN = 'https://studio.v1su4.com';
const AS = 'https://studio-api-prod.suno.com/api/v2/external/oauth';

/** Suno's discovery, registration and token endpoints, as in suno.test.ts. */
const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
	const url = String(input instanceof Request ? input.url : input);
	const body = init?.body ? String(init.body) : '';
	const ok = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
	if (url.includes('oauth-protected-resource')) return ok({ resource: 'https://api.suno.com/mcp', authorization_servers: [AS] });
	if (url.includes('oauth-authorization-server') || url.includes('openid-configuration')) {
		return ok({ issuer: AS, authorization_endpoint: `${AS}/authorize/`, token_endpoint: `${AS}/token/`, registration_endpoint: `${AS}/register/`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'], grant_types_supported: ['authorization_code', 'refresh_token'], token_endpoint_auth_methods_supported: ['none'] });
	}
	if (url === `${AS}/register/`) return ok({ client_id: 'client-1', ...JSON.parse(body) });
	if (url === `${AS}/token/`) return ok({ access_token: 'access', token_type: 'Bearer', expires_in: 3600, scope: SUNO_SCOPE, refresh_token: 'refresh-1' });
	return new Response('not found', { status: 404 });
}) as typeof fetch;

async function started(s: SunoAuthStore): Promise<string> {
	const result = await startSunoSignIn(s, ORIGIN, fetchFn);
	if (!('url' in result)) throw new Error('expected a sign-in page');
	return new URL(result.url).searchParams.get('state')!;
}
const callback = (s: SunoAuthStore, query: string) => sunoCallback(s, new URL(`${ORIGIN}/api/suno/callback?${query}`), fetchFn);

describe('the way back from a sign-in in the app’s own tab', () => {
	test('a path on this origin is kept whole: path, project query and hash', () => {
		expect(safeReturnPath('/?project=01a1df26&x=1#sound', ORIGIN)).toBe('/?project=01a1df26&x=1#sound');
		expect(safeReturnPath('/series/abc', ORIGIN)).toBe('/series/abc');
	});

	test('anything that could leave the origin becomes /', () => {
		for (const outside of [
			'https://evil.example/', 'http://studio.v1su4.com/', '//evil.example/x', '/\\evil.example', '\\\\evil.example',
			'javascript:alert(1)', 'evil.example', '', ' /x', `/${'a'.repeat(2048)}`
		]) expect(safeReturnPath(outside, ORIGIN)).toBe('/');
		for (const notText of [undefined, null, 42, { path: '/' }]) expect(safeReturnPath(notText, ORIGIN)).toBe('/');
	});

	test('the path is kept with the sign-in in progress, made safe, and only for that sign-in', async () => {
		const s = await store();
		const state = await started(s);
		expect(await setSunoReturnPath(s, ORIGIN, state, 'https://evil.example/')).toBe('/');
		expect(await setSunoReturnPath(s, ORIGIN, state, '/?project=p1')).toBe('/?project=p1');
		expect((await s.read()).pending?.return_to).toBe('/?project=p1');
		await expect(setSunoReturnPath(s, ORIGIN, 'someone-elses-state', '/')).rejects.toThrow('No Suno sign-in is in progress');
		await expect(setSunoReturnPath(await store(), ORIGIN, state, '/')).rejects.toThrow('No Suno sign-in is in progress');
	});

	test('a sign-in done in this tab finishes and is sent back (303) to the path kept for it', async () => {
		const s = await store();
		const state = await started(s);
		await setSunoReturnPath(s, ORIGIN, state, '/?project=p1');
		const response = await callback(s, `code=the-code&state=${state}`);
		expect(response.status).toBe(303);
		expect(response.headers.get('location')).toBe('/?project=p1');
		const saved = await s.read();
		expect(saved.tokens?.refresh_token).toBe('refresh-1');
		expect(saved.pending).toBeUndefined();
	});

	test('a way back that was not safe sends the browser to /', async () => {
		const s = await store();
		const state = await started(s);
		await setSunoReturnPath(s, ORIGIN, state, '//evil.example/');
		const response = await callback(s, `code=the-code&state=${state}`);
		expect(response.status).toBe(303);
		expect(response.headers.get('location')).toBe('/');
	});

	test('a pop-up sign-in is unchanged: the page that tells the opener, no redirect', async () => {
		const s = await store();
		const state = await started(s);
		const response = await callback(s, `code=the-code&state=${state}`);
		expect(response.status).toBe(200);
		expect(response.headers.get('location')).toBeNull();
		const html = await response.text();
		expect(html).toContain('Suno is connected');
		expect(html).toContain("postMessage({suno:'connected'},location.origin)");
		expect(html).not.toContain('Back to Creative Studio');
	});

	test('a sign-in in this tab that Suno refused shows why, with a link back to the kept path', async () => {
		const s = await store();
		const state = await started(s);
		await setSunoReturnPath(s, ORIGIN, state, '/?project=p1&a="b"');
		const response = await callback(s, 'error=access_denied');
		expect(response.status).toBe(400);
		const html = await response.text();
		expect(html).toContain('access_denied');
		expect(html).toContain('href="/?project=p1&amp;a=%22b%22"');
		expect((await s.read()).tokens).toBeUndefined();
	});
});

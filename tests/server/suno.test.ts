import { toolPayload } from '$lib/server/suno';
import { clipIdsOf } from '$lib/server/score-takes';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tools from '../fixtures/suno/tools.json';
import accountMe from '../fixtures/suno/account-me.json';
import accountUsage from '../fixtures/suno/account-usage.json';
import {
	finishSunoSignIn, NEEDS_SIGN_IN, openSunoSession, readAccount, startSunoSignIn, SUNO_READ_TOOLS, SUNO_SCOPE,
	SIGN_IN_TTL_MS, SunoAuthStore, SunoOAuthProvider, sunoRedirect, sunoStatus, serially, withTimeout
} from '$lib/server/suno';

const dirs: string[] = [];
async function store() {
	const dir = await mkdtemp(join(tmpdir(), 'suno-'));
	dirs.push(dir);
	return new SunoAuthStore(join(dir, 'suno'));
}
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

const ORIGIN = 'http://localhost:5191';
const AS = 'https://studio-api-prod.suno.com/api/v2/external/oauth';

/** A stand-in for Suno's discovery, registration and token endpoints; records every request. */
function fakeSuno(options: { refresh?: 'ok' | 'invalid_grant' | 'network' | 'server_error'; code?: 'ok' | 'invalid_grant' } = {}) {
	const calls: Array<{ url: string; body: string }> = [];
	const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input instanceof Request ? input.url : input);
		const body = init?.body ? String(init.body) : '';
		calls.push({ url, body });
		const ok = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
		if (url.includes('oauth-protected-resource')) {
			// Suno advertises more scopes than the app asks for; it asks only for SUNO_SCOPE.
			return ok({ resource: 'https://api.suno.com/mcp', authorization_servers: [AS], scopes_supported: ['api:v0', 'profile:read', 'offline_access', 'library:read', 'credits:spend', 'download', 'visuals'] });
		}
		if (url.includes('oauth-authorization-server') || url.includes('openid-configuration')) {
			return ok({ issuer: AS, authorization_endpoint: `${AS}/authorize/`, token_endpoint: `${AS}/token/`, registration_endpoint: `${AS}/register/`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'], grant_types_supported: ['authorization_code', 'refresh_token'], token_endpoint_auth_methods_supported: ['none'] });
		}
		if (url === `${AS}/register/`) return ok({ client_id: 'client-1', ...JSON.parse(body) });
		if (url === `${AS}/token/`) {
			const form = new URLSearchParams(body);
			const refused = new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400, headers: { 'content-type': 'application/json' } });
			if (form.get('grant_type') === 'refresh_token') {
				if (options.refresh === 'invalid_grant') return refused;
				if (options.refresh === 'network') throw new TypeError('fetch failed');
				if (options.refresh === 'server_error') return new Response('upstream down', { status: 503 });
			}
			if (form.get('grant_type') === 'authorization_code' && options.code === 'invalid_grant') return refused;
			return ok({ access_token: `access-${calls.length}`, token_type: 'Bearer', expires_in: 3600, scope: SUNO_SCOPE, ...(form.get('grant_type') === 'authorization_code' ? { refresh_token: 'refresh-1' } : {}) });
		}
		if (url.startsWith('https://api.suno.com/mcp')) return new Response('', { status: 401 });
		return new Response('not found', { status: 404 });
	}) as typeof fetch;
	return { fetchFn, calls };
}

describe('Suno sign-in', () => {
	test('Connect registers a public client and asks for the read scopes and the two score scopes (no more), with PKCE S256 and the MCP resource', async () => {
		const s = await store();
		const { fetchFn, calls } = fakeSuno();
		const started = await startSunoSignIn(s, ORIGIN, fetchFn);
		if (!('url' in started)) throw new Error('expected a sign-in page');
		const url = new URL(started.url);
		expect(url.origin + url.pathname).toBe(`${AS}/authorize/`);
		expect(url.searchParams.get('scope')).toBe(SUNO_SCOPE);
		expect(url.searchParams.get('code_challenge_method')).toBe('S256');
		expect(url.searchParams.get('resource')).toBe('https://api.suno.com/mcp');
		expect(url.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/api/suno/callback`);
		const registration = JSON.parse(calls.find((call) => call.url === `${AS}/register/`)!.body);
		expect(registration.token_endpoint_auth_method).toBe('none');
		expect(registration.redirect_uris).toEqual([`${ORIGIN}/api/suno/callback`]);
		expect(registration.scope).toBe(SUNO_SCOPE);
		const saved = await s.read();
		expect(saved.pending?.state).toBe(url.searchParams.get('state')!);
		expect(saved.client?.client_id).toBe('client-1');
	});

	test('the callback trades the code for tokens and keeps them in a file only the server user can read', async () => {
		const s = await store();
		const { fetchFn, calls } = fakeSuno();
		const started = await startSunoSignIn(s, ORIGIN, fetchFn);
		const state = new URL((started as { url: string }).url).searchParams.get('state')!;
		await finishSunoSignIn(s, ORIGIN, 'the-code', state, fetchFn);
		const saved = await s.read();
		expect(saved.tokens?.refresh_token).toBe('refresh-1');
		expect(saved.pending).toBeUndefined();
		const exchange = new URLSearchParams(calls.findLast((call) => call.url === `${AS}/token/`)!.body);
		expect(exchange.get('code')).toBe('the-code');
		expect(exchange.get('code_verifier')).toBeTruthy();
		expect((await stat(s.file)).mode & 0o777).toBe(0o600);
		expect((await stat(s.dir)).mode & 0o777).toBe(0o700);
	});

	test('a callback whose state does not match the started sign-in is refused', async () => {
		const s = await store();
		const { fetchFn } = fakeSuno();
		await startSunoSignIn(s, ORIGIN, fetchFn);
		await expect(finishSunoSignIn(s, ORIGIN, 'code', 'someone-elses-state', fetchFn)).rejects.toThrow('does not match');
		await expect(finishSunoSignIn(await store(), ORIGIN, 'code', 'x', fetchFn)).rejects.toThrow('No Suno sign-in is in progress');
	});

	test('a client registered for another origin is registered again', async () => {
		const s = await store();
		await s.update(() => ({ client: { client_id: 'old' }, redirect_url: sunoRedirect('http://localhost:5175') }));
		expect(await new SunoOAuthProvider(s, sunoRedirect(ORIGIN), 'use').clientInformation()).toBeUndefined();
		expect((await new SunoOAuthProvider(s, sunoRedirect('http://localhost:5175'), 'use').clientInformation())?.client_id).toBe('old');
	});

	test('a refresh without a new refresh token keeps the old one (refresh-token reuse)', async () => {
		const s = await store();
		await s.update(() => ({ tokens: { access_token: 'a', token_type: 'Bearer', refresh_token: 'keep-me' } }));
		await new SunoOAuthProvider(s, sunoRedirect(ORIGIN), 'use').saveTokens({ access_token: 'b', token_type: 'Bearer' });
		expect((await s.read()).tokens).toMatchObject({ access_token: 'b', refresh_token: 'keep-me' });
	});
});

describe('Suno status', () => {
	test('not connected until a sign-in is kept', async () => {
		expect(await sunoStatus(await store(), ORIGIN)).toEqual({ state: 'disconnected' });
	});

	test('when Suno refuses the refresh, the step says it needs signing in again, and keeps saying it', async () => {
		const s = await store();
		const { fetchFn } = fakeSuno({ refresh: 'invalid_grant' });
		await s.update(() => ({ redirect_url: sunoRedirect(ORIGIN), client: { client_id: 'client-1' }, tokens: { access_token: 'expired', token_type: 'Bearer', refresh_token: 'revoked' } }));
		expect(await sunoStatus(s, ORIGIN, fetchFn)).toEqual({ state: 'signed_out', message: NEEDS_SIGN_IN });
		const saved = await s.read();
		expect(saved.tokens).toBeUndefined();
		expect(saved.signed_out).toBeDefined();
		expect(saved.pending).toBeUndefined();
		expect(await sunoStatus(s, ORIGIN)).toEqual({ state: 'signed_out', message: NEEDS_SIGN_IN });
	});

	for (const failure of ['network', 'server_error'] as const) {
		test(`a refresh that fails on ${failure === 'network' ? 'the network' : 'a 5xx'} is an error to retry, and the sign-in is kept`, async () => {
			const s = await store();
			const { fetchFn } = fakeSuno({ refresh: failure });
			const tokens = { access_token: 'expired', token_type: 'Bearer', refresh_token: 'still-good' };
			await s.update(() => ({ redirect_url: sunoRedirect(ORIGIN), client: { client_id: 'client-1' }, tokens }));
			const status = await sunoStatus(s, ORIGIN, fetchFn);
			expect(status.state).toBe('error');
			const saved = await s.read();
			expect(saved.tokens).toEqual(tokens);
			expect(saved.signed_out).toBeUndefined();
			expect(saved.pending).toBeUndefined();
		});
	}

	test('opening a session without a sign-in fails before anything is sent', async () => {
		await expect(openSunoSession(await store(), ORIGIN)).rejects.toThrow('Suno is not connected');
	});
});

describe('Suno sign-in safety', () => {
	test('a new Connect keeps the working sign-in until the new one lands', async () => {
		const s = await store();
		const { fetchFn } = fakeSuno();
		await s.update(() => ({ tokens: { access_token: 'working', token_type: 'Bearer', refresh_token: 'working-refresh' } }));
		const started = await startSunoSignIn(s, ORIGIN, fetchFn);
		expect('url' in started).toBe(true);
		expect((await s.read()).tokens?.refresh_token).toBe('working-refresh');
	});

	test('a code Suno refuses keeps the working sign-in', async () => {
		const s = await store();
		const { fetchFn } = fakeSuno({ code: 'invalid_grant' });
		await s.update(() => ({ tokens: { access_token: 'working', token_type: 'Bearer', refresh_token: 'working-refresh' } }));
		const started = await startSunoSignIn(s, ORIGIN, fetchFn);
		const state = new URL((started as { url: string }).url).searchParams.get('state')!;
		await expect(finishSunoSignIn(s, ORIGIN, 'bad-code', state, fetchFn)).rejects.toThrow();
		const saved = await s.read();
		expect(saved.tokens?.refresh_token).toBe('working-refresh');
		expect(saved.signed_out).toBeUndefined();
	});

	test('a request Suno never answers is given up, so the next step is not blocked', async () => {
		// Holds a timer open as a real request's socket would: an abort timer alone can leave Bun on Windows waiting forever.
		const hang = ((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
			const busy = setInterval(() => {}, 10);
			const give = () => { clearInterval(busy); reject(init!.signal!.reason); };
			if (init?.signal?.aborted) give(); else init?.signal?.addEventListener('abort', give);
		})) as typeof fetch;
		await expect(serially(() => withTimeout(hang, 30)('https://api.suno.com/mcp'))).rejects.toThrow();
		expect(await serially(async () => 'next')).toBe('next');
		// A signal the caller passed still aborts it.
		const caller = new AbortController();
		const pending = withTimeout(hang, 60_000)('https://api.suno.com/mcp', { signal: caller.signal });
		caller.abort(new Error('closed'));
		await expect(pending).rejects.toThrow('closed');
	});

	test('a sign-in left unfinished too long is refused and dropped', async () => {
		const s = await store();
		await s.update(() => ({ pending: { state: 'st', verifier: 'v', started_at: new Date(Date.now() - SIGN_IN_TTL_MS - 1000).toISOString() } }));
		await expect(finishSunoSignIn(s, ORIGIN, 'code', 'st')).rejects.toThrow('took too long');
		expect((await s.read()).pending).toBeUndefined();
	});

	test('sign-in steps run one at a time, so writes started together are never lost', async () => {
		const s = await store();
		const order: number[] = [];
		await Promise.all([1, 2, 3, 4, 5].map((n) => serially(async () => {
			await s.update((current) => ({ ...current, signed_out: { at: String(n), reason: `${current.signed_out?.reason ?? ''}${n}` } }));
			order.push(n);
		})));
		expect(order).toEqual([1, 2, 3, 4, 5]);
		expect((await s.read()).signed_out?.reason).toBe('12345');
	});

	test('a failed step does not block the next one', async () => {
		await expect(serially(async () => { throw new Error('boom'); })).rejects.toThrow('boom');
		expect(await serially(async () => 'next')).toBe('next');
	});
});

describe('Suno tools, as captured live (tests/fixtures/suno)', () => {
	const byName = new Map(tools.tools.map((tool) => [tool.name, tool]));

	test('every tool has a name and an object input schema', () => {
		expect(tools.tools.length).toBeGreaterThan(0);
		for (const tool of tools.tools) {
			expect(tool.name).toMatch(/^[a-z0-9-]+$/);
			expect((tool.inputSchema as { type?: string }).type).toBe('object');
		}
	});

	test('the app reads with the account reads, audio-retrieve, audio-stems-retrieve and library-list only, and all of them exist', () => {
		expect([...SUNO_READ_TOOLS].sort()).toEqual(['account-me', 'account-usage', 'audio-retrieve', 'audio-stems-retrieve', 'library-list']);
		for (const name of SUNO_READ_TOOLS) expect(byName.has(name)).toBe(true);
		for (const name of ['account-me', 'account-usage']) expect(Object.keys((byName.get(name)!.inputSchema as { properties?: object }).properties ?? {})).toEqual([]);
	});

	test('no spending tool is a read: audio-create and audio-download have their own methods, the rest none', () => {
		for (const name of ['audio-create', 'audio-extensions-create', 'audio-download', 'audio-covers-create', 'audio-stems-create', 'sounds-create']) {
			expect(byName.has(name)).toBe(true);
			expect(SUNO_READ_TOOLS.has(name)).toBe(false);
		}
		expect((byName.get('audio-download')!.inputSchema as { properties: Record<string, unknown> }).properties).toHaveProperty('confirm');
		const create = byName.get('audio-create')!.inputSchema as { properties: Record<string, unknown> };
		for (const field of ['style', 'lyrics', 'negative_style', 'instrumental', 'title', 'model']) expect(create.properties).toHaveProperty(field);
	});

	test('billing-credits, named by another client, is not a Suno tool', () => {
		expect(byName.has('billing-credits')).toBe(false);
	});

	test('the account line reads handle, plan and credits from the captured answers', () => {
		expect(readAccount(accountMe, accountUsage)).toEqual({ account: '@example-handle', plan: 'Example Plan', credits: 1000, monthly_limit: 2000, download_credits: 50, advanced_controls: true });
	});

	test('an answer without those fields gives an empty line, not a guess', () => {
		expect(readAccount({}, 'text')).toEqual({ account: null, plan: null, credits: null, monthly_limit: null, download_credits: null, advanced_controls: null });
	});
});

test('audio-create answered as JSON with a note after it still gives its clip ids (2026-12-03: a paid request read as "no song")', () => {
	const reply = '{"clip_ids":["3ed2c25d-d9e1-4568-9a54-0288eb17518e","f5d3e57d-92f2-4dc2-b8f9-eac5ee9de580"],"created_at":"2026-12-03T06:56:36Z","id":"3ed2c25d-d9e1-4568-9a54-0288eb17518e","status":"submitted"}';
	const ids = ['3ed2c25d-d9e1-4568-9a54-0288eb17518e', 'f5d3e57d-92f2-4dc2-b8f9-eac5ee9de580'];
	// Two text parts: the JSON, then a note.
	expect(clipIdsOf(toolPayload({ content: [{ type: 'text', text: reply }, { type: 'text', text: 'Use audio-wait to follow these clips.' }] }))).toEqual(ids);
	// One text part with the note after the JSON.
	expect(clipIdsOf(toolPayload({ content: [{ type: 'text', text: `${reply}\n\nNext: call audio-wait.` }] }))).toEqual(ids);
	expect(toolPayload({ content: [{ type: 'text', text: 'not json at all' }] })).toBe('not json at all');
});

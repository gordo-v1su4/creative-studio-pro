import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	finishSunoSignIn, NEEDS_SIGN_IN, openSunoSession, readBilling, startSunoSignIn, SUNO_READ_TOOLS, SUNO_SCOPE,
	SunoAuthStore, SunoOAuthProvider, sunoRedirect, sunoStatus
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
function fakeSuno(options: { refresh?: 'ok' | 'invalid_grant' } = {}) {
	const calls: Array<{ url: string; body: string }> = [];
	const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input instanceof Request ? input.url : input);
		const body = init?.body ? String(init.body) : '';
		calls.push({ url, body });
		const ok = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
		if (url.includes('oauth-protected-resource')) {
			// Suno advertises spending scopes too; the app must not ask for them.
			return ok({ resource: 'https://api.suno.com/mcp', authorization_servers: [AS], scopes_supported: ['api:v0', 'profile:read', 'offline_access', 'library:read', 'credits:spend', 'download'] });
		}
		if (url.includes('oauth-authorization-server') || url.includes('openid-configuration')) {
			return ok({ issuer: AS, authorization_endpoint: `${AS}/authorize/`, token_endpoint: `${AS}/token/`, registration_endpoint: `${AS}/register/`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'], grant_types_supported: ['authorization_code', 'refresh_token'], token_endpoint_auth_methods_supported: ['none'] });
		}
		if (url === `${AS}/register/`) return ok({ client_id: 'client-1', ...JSON.parse(body) });
		if (url === `${AS}/token/`) {
			const form = new URLSearchParams(body);
			if (form.get('grant_type') === 'refresh_token' && options.refresh === 'invalid_grant') {
				return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400, headers: { 'content-type': 'application/json' } });
			}
			return ok({ access_token: `access-${calls.length}`, token_type: 'Bearer', expires_in: 3600, scope: SUNO_SCOPE, ...(form.get('grant_type') === 'authorization_code' ? { refresh_token: 'refresh-1' } : {}) });
		}
		if (url.startsWith('https://api.suno.com/mcp')) return new Response('', { status: 401 });
		return new Response('not found', { status: 404 });
	}) as typeof fetch;
	return { fetchFn, calls };
}

describe('Suno sign-in', () => {
	test('Connect registers a public client and asks only for the read scopes, with PKCE S256 and the MCP resource', async () => {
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

	test('opening a session without a sign-in fails before anything is sent', async () => {
		await expect(openSunoSession(await store(), ORIGIN)).rejects.toThrow('Suno is not connected');
	});
});

describe('Suno billing answer', () => {
	test('reads credits, plan and account from the usual field names', () => {
		expect(readBilling({ credits: 2500, plan: 'Premier', email: 'a@b.c' })).toEqual({ account: 'a@b.c', plan: 'Premier', credits: 2500 });
		expect(readBilling({ total_credits_left: '120', subscription: { plan: 'Pro' } })).toEqual({ account: null, plan: 'Pro', credits: 120 });
	});
	test('keeps Suno’s own words when it finds no number', () => {
		expect(readBilling('You have plenty')).toEqual({ account: null, plan: null, credits: null, raw: 'You have plenty' });
	});
	test('only billing-credits may be called', () => {
		expect([...SUNO_READ_TOOLS]).toEqual(['billing-credits']);
	});
});

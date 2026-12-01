import { beforeEach, expect, test } from 'bun:test';
import { guardHostedStudio, hostedCacheControl, resetSignInThrottle, safeNext, SESSION_COOKIE, type HostedStudioConfig } from '../../src/lib/server/studio-sign-in';

const signIn: HostedStudioConfig = {
	required: true,
	gatewayToken: 'gateway-proof',
	email: 'op@example.com',
	password: 'correct horse',
	sessionSecret: 'a-long-session-secret-for-tests'
};
const at = (path: string, init?: RequestInit) => new Request(`https://studio.example${path}`, init);
const post = (body: unknown, headers: Record<string, string> = {}) =>
	at('/sign-in', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

/** Signs in and returns the cookie pair to send back (`name=value`). */
async function session(config = signIn, now?: number): Promise<string> {
	const response = await guardHostedStudio(post({ email: config.email, password: config.password }), { ...config, now: now === undefined ? undefined : () => now });
	expect(response?.status).toBe(204);
	const cookie = response!.headers.get('set-cookie') ?? '';
	expect(cookie).toContain('HttpOnly');
	expect(cookie).toContain('Secure');
	expect(cookie).toContain('SameSite=Lax');
	return cookie.split(';')[0];
}

beforeEach(() => resetSignInThrottle());

test('a local copy (not hosted) is never gated', async () => {
	expect(await guardHostedStudio(at('/api/projects'), { required: false })).toBeNull();
	expect(await guardHostedStudio(at('/'), { required: false })).toBeNull();
});

test('hosted with nothing configured fails closed', async () => {
	expect((await guardHostedStudio(at('/api/projects'), { required: true }))?.status).toBe(503);
	expect((await guardHostedStudio(at('/'), { required: true }))?.status).toBe(503);
});

test('anonymous API calls and writes get 401; anonymous pages go to the sign-in page', async () => {
	for (const method of ['GET', 'POST', 'DELETE']) expect((await guardHostedStudio(at('/api/projects', { method }), signIn))?.status).toBe(401);
	expect((await guardHostedStudio(at('/series', { method: 'POST' }), signIn))?.status).toBe(401);
	const page = await guardHostedStudio(at('/library?project=p1'), signIn);
	expect(page?.status).toBe(302);
	expect(page?.headers.get('location')).toBe('/sign-in?next=%2Flibrary%3Fproject%3Dp1');
	expect(page?.headers.get('cache-control')).toBe('no-store');
});

test('with only the gateway proof configured (today\'s origin), anonymous pages still get 401, not a sign-in page', async () => {
	const gatewayOnly = { required: true, gatewayToken: 'gateway-proof' };
	expect((await guardHostedStudio(at('/'), gatewayOnly))?.status).toBe(401);
	expect((await guardHostedStudio(at('/sign-in'), gatewayOnly))?.status).toBe(503);
	expect(await guardHostedStudio(at('/', { headers: { 'x-csp-gateway': 'gateway-proof' } }), gatewayOnly)).toBeNull();
});

test('the gateway proof still lets a request through, and must match exactly', async () => {
	expect(await guardHostedStudio(at('/api/projects', { headers: { 'x-csp-gateway': 'gateway-proof' } }), signIn)).toBeNull();
	for (const value of ['wrong', 'gateway-proox', 'gateway-proof extra']) {
		expect((await guardHostedStudio(at('/api/projects', { headers: { 'x-csp-gateway': value } }), signIn))?.status).toBe(401);
	}
});

test('the sign-in page is served by the origin itself, with no app assets', async () => {
	const page = await guardHostedStudio(at('/sign-in?next=/series'), signIn);
	expect(page?.status).toBe(200);
	expect(page?.headers.get('content-type')).toContain('text/html');
	expect(page?.headers.get('cache-control')).toBe('no-store');
	const html = await page!.text();
	expect(html).toContain('type="password"');
	expect(html).not.toContain('/_app/');
});

test('the right email and password open a session; the session lets pages and the API through', async () => {
	const cookie = await session();
	expect(cookie.startsWith(`${SESSION_COOKIE}=`)).toBe(true);
	expect(await guardHostedStudio(at('/api/projects', { headers: { cookie } }), signIn)).toBeNull();
	expect(await guardHostedStudio(at('/', { headers: { cookie: `other=1; ${cookie}` } }), signIn)).toBeNull();
	// Already signed in: the sign-in page sends you on.
	const again = await guardHostedStudio(at('/sign-in?next=/series', { headers: { cookie } }), signIn);
	expect(again?.status).toBe(303);
	expect(again?.headers.get('location')).toBe('/series');
});

test('email matches without regard to case or spaces; the password matches exactly', async () => {
	expect((await guardHostedStudio(post({ email: ' OP@Example.com ', password: 'correct horse' }), signIn))?.status).toBe(204);
	for (const body of [{ email: 'op@example.com', password: 'correct horsE' }, { email: 'other@example.com', password: 'correct horse' }, { email: 'op@example.com' }, {}, 'nonsense']) {
		expect((await guardHostedStudio(post(body), signIn))?.status).toBe(401);
	}
	const notJson = at('/sign-in', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' });
	expect((await guardHostedStudio(notJson, signIn))?.status).toBe(400);
});

test('a forged, altered or expired session is refused', async () => {
	const cookie = await session();
	const [name, value] = cookie.split('=');
	const tampered = `${name}=${value.slice(0, -2)}${value.endsWith('AA') ? 'BB' : 'AA'}`;
	for (const bad of [tampered, `${name}=v1.99999999999999.abc`, `${name}=`, `${name}=garbage`]) {
		expect((await guardHostedStudio(at('/api/projects', { headers: { cookie: bad } }), signIn))?.status).toBe(401);
	}
	// A session signed with another secret is no session.
	const foreign = await session({ ...signIn, sessionSecret: 'some-other-secret-entirely' });
	expect((await guardHostedStudio(at('/api/projects', { headers: { cookie: foreign } }), signIn))?.status).toBe(401);
	// Thirty days on, it has run out.
	const old = await session(signIn, Date.now() - 31 * 24 * 3600 * 1000);
	expect((await guardHostedStudio(at('/api/projects', { headers: { cookie: old } }), signIn))?.status).toBe(401);
});

test('signing out clears the session cookie', async () => {
	const out = await guardHostedStudio(at('/sign-out', { method: 'POST' }), signIn);
	expect(out?.status).toBe(303);
	expect(out?.headers.get('location')).toBe('/sign-in');
	expect(out?.headers.get('set-cookie')).toContain('Max-Age=0');
});

test('after ten wrong passwords from one address, that address waits; another address does not', async () => {
	const from = (ip: string) => ({ 'x-forwarded-for': ip });
	for (let i = 0; i < 10; i++) expect((await guardHostedStudio(post({ email: 'op@example.com', password: 'nope' }, from('203.0.113.9')), signIn))?.status).toBe(401);
	expect((await guardHostedStudio(post({ email: 'op@example.com', password: 'correct horse' }, from('203.0.113.9')), signIn))?.status).toBe(429);
	expect((await guardHostedStudio(post({ email: 'op@example.com', password: 'correct horse' }, from('198.51.100.4')), signIn))?.status).toBe(204);
});

test('next only ever points inside the studio', async () => {
	const cookie = await session();
	for (const next of ['https://evil.example/', '//evil.example', '/\\evil.example', '/\t/evil.example', '/\n/evil.example', 'javascript:alert(1)', '']) {
		const page = await guardHostedStudio(at(`/sign-in?next=${encodeURIComponent(next)}`, { headers: { cookie } }), signIn);
		expect(page?.headers.get('location')).toBe('/');
	}
});

test('hosted responses stay private and unkept, except derived media the browser may keep', () => {
	const kept = new Response('x', { headers: { 'cache-control': 'private, max-age=86400' } });
	for (const query of ['proxy=1', 'poster=1&t=1.5', 'strip=1', 'variant=small']) {
		const url = new URL(`https://studio.example/api/projects/p1/files/board/take.mp4?${query}`);
		expect(hostedCacheControl(url, kept.clone()).headers.get('cache-control')).toBe('private, max-age=86400');
	}
	for (const path of ['/', '/api/projects', '/api/projects/p1/files/board/take.mp4', '/api/projects/p1/board?proxy=1']) {
		const response = hostedCacheControl(new URL(`https://studio.example${path}`), kept.clone());
		expect(response.headers.get('cache-control')).toBe('private, no-store');
	}
});

test('safeNext keeps a studio path, its query and hash, and nothing that leaves the studio', () => {
	expect(safeNext('/library?project=p1#shot')).toBe('/library?project=p1#shot');
	expect(safeNext('/a/../series')).toBe('/series');
	for (const next of ['/\t/evil.example', '/\r\n/evil.example', '/\u007f', '\\\\evil.example', '/x\\y', null]) expect(safeNext(next)).toBe('/');
	// An encoded tab stays encoded, so it is a path on this host, not a way to another one.
	expect(new URL(safeNext('/%09/evil.example'), 'https://studio.example').host).toBe('studio.example');
});

test('the sign-in page sends you only to the checked next path', async () => {
	const html = await (await guardHostedStudio(at(`/sign-in?next=${encodeURIComponent('/\t/evil.example')}`), signIn))!.text();
	expect(html).toContain('location.replace("/")');
	const ok = await (await guardHostedStudio(at(`/sign-in?next=${encodeURIComponent('/series</script>')}`), signIn))!.text();
	expect(ok).toContain('location.replace("/series%3C/script%3E")');
});

test('changing the password signs every session out', async () => {
	const cookie = await session();
	expect((await guardHostedStudio(at('/api/projects', { headers: { cookie } }), { ...signIn, password: 'a new password' }))?.status).toBe(401);
});

test('the throttle forgets old failures and never tracks more than a thousand addresses', async () => {
	for (let i = 0; i < 1200; i++) await guardHostedStudio(post({ email: 'x', password: 'y' }, { 'x-forwarded-for': `10.0.${i >> 8}.${i & 255}` }), signIn);
	// The first addresses were dropped to make room, so they are not locked out.
	for (let i = 0; i < 9; i++) await guardHostedStudio(post({ email: 'x', password: 'y' }, { 'x-forwarded-for': '10.0.0.0' }), signIn);
	expect((await guardHostedStudio(post({ email: 'op@example.com', password: 'correct horse' }, { 'x-forwarded-for': '10.0.0.0' }), signIn))?.status).toBe(204);
});

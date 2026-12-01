import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Hosted Studio's own sign-in (ADR 0017): one operator, email and password, a signed session cookie.
 * The origin serves the sign-in page itself, with no app code, so an anonymous visitor gets nothing of the app
 * but the built client assets adapter-node serves before this hook runs (code, never data or keys). The Vercel gateway's proof header is still accepted until that gateway is removed.
 */
export type HostedStudioConfig = {
	/** Hosted (CSP_REQUIRE_GATEWAY=1): every request needs a session or the gateway proof. */
	required: boolean;
	gatewayToken?: string;
	email?: string;
	password?: string;
	sessionSecret?: string;
	now?: () => number;
};

export const SESSION_COOKIE = 'csp_session';
const SESSION_DAYS = 30;
const SESSION_MS = SESSION_DAYS * 24 * 3600 * 1000;
const FAILURE_LIMIT = 10;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;

/** Derived media the browser may keep (a take's proxy, poster and strip, a picture's thumbnail), by query key. */
export const KEPT_MEDIA_QUERIES = ['proxy', 'poster', 'strip', 'variant'] as const;
const KEPT_MEDIA_PATH = /^\/api\/projects\/[^/]+\/files\/.+$/;

const failures = new Map<string, { count: number; since: number }>();
/** Tests start each case with no failed attempts on record. */
export function resetSignInThrottle(): void {
	failures.clear();
}

const sameBytes = (a: string, b: string) => {
	// Compare digests, so the length of the secret is not what decides how long the check takes.
	const left = createHash('sha256').update(a).digest();
	const right = createHash('sha256').update(b).digest();
	return timingSafeEqual(left, right);
};

function sign(secret: string, payload: string): string {
	return createHmac('sha256', secret).update(payload).digest('base64url');
}

function sessionValue(config: Required<Pick<HostedStudioConfig, 'email' | 'sessionSecret'>>, now: number): string {
	const expires = now + SESSION_MS;
	return `v1.${expires}.${sign(config.sessionSecret, `v1.${expires}.${config.email.trim().toLowerCase()}`)}`;
}

function validSession(value: string | undefined, config: HostedStudioConfig, now: number): boolean {
	if (!value || !config.sessionSecret || !config.email) return false;
	const match = /^v1\.(\d{1,15})\.([A-Za-z0-9_-]{43})$/.exec(value);
	if (!match || Number(match[1]) <= now) return false;
	return sameBytes(match[2], sign(config.sessionSecret, `v1.${match[1]}.${config.email.trim().toLowerCase()}`));
}

function cookieFrom(request: Request, name: string): string | undefined {
	for (const part of (request.headers.get('cookie') ?? '').split(';')) {
		const at = part.indexOf('=');
		if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
	}
	return undefined;
}

/** The address Caddy saw: it replaces any X-Forwarded-For an untrusted client sends, so the last entry is its own. */
function clientAddress(request: Request): string {
	const forwarded = request.headers.get('x-forwarded-for');
	return forwarded?.split(',').at(-1)?.trim() || 'unknown';
}

/** Only a path inside the studio: never another host, never a protocol. */
function safeNext(next: string | null): string {
	if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return '/';
	return next;
}

const noStore = { 'cache-control': 'no-store' };
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...noStore, ...headers } });
const denied = () => new Response('Sign in through the studio domain', { status: 401, headers: noStore });

/**
 * Answers the request itself (sign-in page, sign-in, sign-out, a refusal), or returns null to let it through.
 */
export async function guardHostedStudio(request: Request, config: HostedStudioConfig): Promise<Response | null> {
	if (!config.required) return null;
	const now = config.now?.() ?? Date.now();
	const gatewayToken = config.gatewayToken?.trim();
	const signInReady = Boolean(config.email?.trim() && config.password && config.sessionSecret && config.sessionSecret.length >= 16);
	if (!gatewayToken && !signInReady) return new Response('Studio sign-in is not configured', { status: 503, headers: noStore });

	const url = new URL(request.url);
	const signedIn = signInReady && validSession(cookieFrom(request, SESSION_COOKIE), config, now);

	if (url.pathname === '/sign-in' || url.pathname === '/sign-out') {
		if (!signInReady) return new Response('Studio sign-in is not configured', { status: 503, headers: noStore });
		if (url.pathname === '/sign-out' && request.method === 'POST') {
			return new Response(null, { status: 303, headers: { location: '/sign-in', 'set-cookie': `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`, ...noStore } });
		}
		if (url.pathname === '/sign-in' && request.method === 'POST') return signInAttempt(request, config, now);
		if (url.pathname === '/sign-in' && (request.method === 'GET' || request.method === 'HEAD')) {
			const next = safeNext(url.searchParams.get('next'));
			if (signedIn) return new Response(null, { status: 303, headers: { location: next, ...noStore } });
			return new Response(signInPage(), { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', ...noStore } });
		}
		return new Response('Method not allowed', { status: 405, headers: noStore });
	}

	if (signedIn) return null;
	if (gatewayToken) {
		const supplied = request.headers.get('x-csp-gateway');
		if (supplied !== null && sameBytes(supplied, gatewayToken)) return null;
	}
	const page = (request.method === 'GET' || request.method === 'HEAD') && !url.pathname.startsWith('/api/');
	if (page && signInReady) {
		const location = `/sign-in?next=${encodeURIComponent(url.pathname + url.search)}`;
		return new Response(null, { status: 302, headers: { location, ...noStore } });
	}
	return denied();
}

async function signInAttempt(request: Request, config: HostedStudioConfig, now: number): Promise<Response> {
	const address = clientAddress(request);
	const record = failures.get(address);
	if (record && now - record.since > FAILURE_WINDOW_MS) failures.delete(address);
	const current = failures.get(address);
	if (current && current.count >= FAILURE_LIMIT) {
		const wait = Math.ceil((current.since + FAILURE_WINDOW_MS - now) / 1000);
		return json(429, { ok: false, message: 'Too many tries; wait a while' }, { 'retry-after': String(Math.max(wait, 1)) });
	}
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return json(400, { ok: false, message: 'Send an email and a password' });
	}
	const fields = (body && typeof body === 'object' ? body : {}) as { email?: unknown; password?: unknown };
	const email = typeof fields.email === 'string' ? fields.email.trim().toLowerCase() : '';
	const password = typeof fields.password === 'string' ? fields.password : '';
	const emailOk = sameBytes(email, config.email!.trim().toLowerCase());
	const passwordOk = sameBytes(password, config.password!);
	if (!emailOk || !passwordOk) {
		const seen = failures.get(address);
		failures.set(address, seen ? { count: seen.count + 1, since: seen.since } : { count: 1, since: now });
		return json(401, { ok: false, message: 'Wrong email or password' });
	}
	failures.delete(address);
	const value = sessionValue({ email: config.email!, sessionSecret: config.sessionSecret! }, now);
	const cookie = `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 24 * 3600}`;
	return new Response(null, { status: 204, headers: { 'set-cookie': cookie, ...noStore } });
}

/**
 * What the Vercel gateway used to add: nothing hosted is kept anywhere except the derived media a signed-in
 * browser may keep, which carries the app's own Cache-Control (private, a day at most).
 */
export function hostedCacheControl(url: URL, response: Response): Response {
	const keptMedia = KEPT_MEDIA_PATH.test(url.pathname) && KEPT_MEDIA_QUERIES.some((key) => url.searchParams.has(key));
	if (keptMedia) return response;
	try {
		response.headers.set('cache-control', 'private, no-store');
		return response;
	} catch {
		// A response passed through from fetch() has read-only headers.
		const headers = new Headers(response.headers);
		headers.set('cache-control', 'private, no-store');
		return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
	}
}

function signInPage(): string {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Sign in · Creative Studio</title>
<style>
:root { color-scheme: dark; }
* { box-sizing: border-box; }
html, body { margin: 0; min-height: 100%; }
body {
	display: grid; place-items: center; min-height: 100vh; padding: 16px;
	background: radial-gradient(120% 80% at 50% 0%, oklch(.19 .0035 70), oklch(.11 .003 70) 60%, #000);
	color: oklch(.9 .004 70);
	font: 13px/1.4 'Geist Variable', 'Geist', ui-sans-serif, system-ui, 'Segoe UI', sans-serif;
}
form {
	width: 100%; max-width: 320px; display: grid; gap: 10px; padding: 20px;
	border-radius: 8px;
	background: linear-gradient(oklch(.193 .0035 70), oklch(.155 .0032 70));
	box-shadow: inset 0 1px 0 oklch(1 0 0 / .06), 0 20px 60px #000a;
}
h1 { margin: 0 0 6px; font-size: 11px; font-weight: 400; letter-spacing: .14em; text-transform: uppercase; color: oklch(.59 .0057 70); }
label { display: grid; gap: 4px; font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: oklch(.59 .0057 70); }
input {
	height: 28px; padding: 0 8px; border: 0; border-radius: 4px; outline: none;
	background: oklch(.237 .0038 70); color: inherit; font: inherit; font-size: 13px; letter-spacing: 0; text-transform: none;
}
input:focus { background: oklch(.27 .02 180); }
.row { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 26px; margin-top: 4px; }
button {
	height: 26px; padding: 0 12px; border: 0; border-radius: 4px; cursor: pointer; white-space: nowrap;
	background: #1b4741; color: #cdf3ea; font: inherit;
}
button:disabled { opacity: .6; cursor: default; }
output { color: #f5b84a; font-size: 12px; min-width: 0; }
</style>
</head>
<body>
<form id="sign-in">
	<h1>Creative Studio</h1>
	<label>Email <input name="email" type="email" autocomplete="username" required autofocus></label>
	<label>Password <input name="password" type="password" autocomplete="current-password" required></label>
	<div class="row"><output id="message" aria-live="polite"></output><button type="submit">Sign in</button></div>
</form>
<script>
const form = document.getElementById('sign-in');
const message = document.getElementById('message');
form.addEventListener('submit', async (event) => {
	event.preventDefault();
	const button = form.querySelector('button');
	button.disabled = true;
	message.textContent = '';
	try {
		const response = await fetch('/sign-in', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ email: form.email.value, password: form.password.value })
		});
		if (response.status === 204) {
			const next = new URLSearchParams(location.search).get('next') || '/';
			location.replace(next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\\\') ? next : '/');
			return;
		}
		const body = await response.json().catch(() => ({}));
		message.textContent = body.message || 'Sign-in failed';
	} catch {
		message.textContent = 'Cannot reach the studio';
	}
	button.disabled = false;
});
</script>
</body>
</html>`;
}

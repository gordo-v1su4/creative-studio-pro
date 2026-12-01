import type { Handle } from '@sveltejs/kit';
import { isPublicSite } from '$lib/server/public-site';
import { env } from '$env/dynamic/private';
import { guardHostedStudio, hostedCacheControl } from '$lib/server/studio-sign-in';

/**
 * Public mode: the same app, deployed for visitors (on Vercel, or with CSP_PUBLIC_SITE=1), is read-only.
 * Only the watch pages, their read API and the built assets are served; every studio page and every
 * studio API (projects, Agent, renders, Notion, settings) answers 404, and nothing but GET/HEAD is accepted.
 * The studio itself keeps running on the operator's machine, where none of this applies.
 */
const PUBLIC_PATHS = [/^\/watch(?:\/|$)/, /^\/api\/public(?:\/|$)/, /^\/_app\//, /^\/favicon\.[a-z]+$/, /^\/robots\.txt$/];

export const handle: Handle = async ({ event, resolve }) => {
	const hosted = env.CSP_REQUIRE_GATEWAY === '1';
	const answered = await guardHostedStudio(event.request, {
		required: hosted,
		gatewayToken: env.CSP_OPERATOR_TOKEN,
		email: env.CSP_OPERATOR_EMAIL,
		password: env.CSP_OPERATOR_PASSWORD,
		sessionSecret: env.CSP_SESSION_SECRET
	});
	if (answered) return answered;
	if (hosted) return hostedCacheControl(event.url, await resolve(event));
	if (!isPublicSite()) return resolve(event);
	const { pathname } = event.url;
	if (pathname === '/') return new Response(null, { status: 302, headers: { location: '/watch' } });
	const readOnly = event.request.method === 'GET' || event.request.method === 'HEAD';
	if (!readOnly || !PUBLIC_PATHS.some((pattern) => pattern.test(pathname))) {
		return pathname.startsWith('/api/')
			? new Response(JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: 'Not available on the public site' } }), { status: 404, headers: { 'content-type': 'application/json' } })
			: new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
	}
	return resolve(event);
};

import type { RequestHandler } from './$types';
import { finishSunoSignIn, SunoAuthStore } from '$lib/server/suno';

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);
/** A small page for the sign-in tab; the title and line are escaped here, so callers pass plain text. */
const page = (title: string, line: string, status = 400) => new Response(
	`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(title)}</title>` +
	`<body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#0b0b0a;color:#e8e6e3;font:14px/1.5 Geist,system-ui,sans-serif">` +
	`<div><p style="margin:0 0 6px">${escape(title)}</p><p style="margin:0;color:#8f8b86">${escape(line)}</p></div>` +
	(status === 200 ? `<script>try{window.opener&&window.opener.postMessage({suno:'connected'},location.origin)}catch(e){}</script>` : '') + '</body>',
	{ status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } }
);

/** Suno sends the browser back here after the sign-in; this finishes it and keeps the tokens on the server (#130). */
export const GET: RequestHandler = async ({ url }) => {
	const error = url.searchParams.get('error');
	if (error) return page('Suno did not connect', `${error}${url.searchParams.get('error_description') ? `: ${url.searchParams.get('error_description')}` : ''}`);
	const code = url.searchParams.get('code');
	const state = url.searchParams.get('state');
	if (!code || !state) return page('Suno did not connect', 'The sign-in came back without a code. Start it again from Connect Suno.');
	try {
		await finishSunoSignIn(new SunoAuthStore(), url.origin, code, state);
		return page('Suno is connected', 'You can close this tab and go back to the Score step.', 200);
	} catch (cause) {
		return page('Suno did not connect', cause instanceof Error ? cause.message : String(cause));
	}
};

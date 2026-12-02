import { finishSunoSignIn, sunoPendingReturnPath, type SunoAuthStore } from './suno';

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);

/**
 * A small page for the sign-in tab; the title and line are escaped here, so callers pass plain text. `back` (a path
 * already made safe) adds a link back into the app, for a sign-in done in the app's own tab.
 */
function page(title: string, line: string, status = 400, back: string | null = null): Response {
	return new Response(
		`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(title)}</title>` +
		`<body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#0b0b0a;color:#e8e6e3;font:14px/1.5 Geist,system-ui,sans-serif">` +
		`<div><p style="margin:0 0 6px">${escape(title)}</p><p style="margin:0;color:#8f8b86">${escape(line)}</p>` +
		(back ? `<p style="margin:12px 0 0"><a href="${escape(back)}" style="color:#e8e6e3">Back to Creative Studio</a></p>` : '') + '</div>' +
		(status === 200 ? `<script>try{window.opener&&window.opener.postMessage({suno:'connected'},location.origin)}catch(e){}</script>` : '') + '</body>',
		{ status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } }
	);
}

/**
 * Suno sends the browser back to `/api/suno/callback` after the sign-in (#130). This finishes it and keeps the tokens
 * on the server. A sign-in done in a pop-up gets the page that tells the opener; one done in the app's own tab
 * (`setSunoReturnPath`, when the pop-up was blocked) is sent back into the app with a 303 to the path kept for it.
 */
export async function sunoCallback(store: SunoAuthStore, url: URL, fetchFn?: typeof fetch): Promise<Response> {
	// Read before finishing: a refused or expired sign-in is dropped, and its tab still needs a way back.
	const back = await sunoPendingReturnPath(store, url.origin).catch(() => null);
	const error = url.searchParams.get('error');
	if (error) return page('Suno did not connect', `${error}${url.searchParams.get('error_description') ? `: ${url.searchParams.get('error_description')}` : ''}`, 400, back);
	const code = url.searchParams.get('code');
	const state = url.searchParams.get('state');
	if (!code || !state) return page('Suno did not connect', 'The sign-in came back without a code. Start it again from Connect Suno.', 400, back);
	try {
		const returnTo = await finishSunoSignIn(store, url.origin, code, state, fetchFn);
		if (returnTo !== null) return new Response(null, { status: 303, headers: { location: returnTo, 'cache-control': 'no-store' } });
		return page('Suno is connected', 'You can close this tab and go back to the Score step.', 200);
	} catch (cause) {
		return page('Suno did not connect', cause instanceof Error ? cause.message : String(cause), 400, back);
	}
}

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { setSunoReturnPath, SunoAuthStore } from '$lib/server/suno';

/**
 * Sign in here (pop-up blocked): before the app's own tab goes to Suno, it says which sign-in that is (`state`, from
 * the URL Connect returned) and where to come back to. Only a path on this origin is kept; anything else is `/`.
 */
export const POST: RequestHandler = async ({ request, url }) => {
	let body: { state?: unknown; return_to?: unknown } = {};
	try { body = await request.json(); } catch { /* said below */ }
	if (typeof body.state !== 'string' || !body.state) {
		return json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Which Suno sign-in this is was not sent', retryable: false, source: 'suno' } }, { status: 400 });
	}
	try {
		return json({ ok: true, data: { return_to: await setSunoReturnPath(new SunoAuthStore(), url.origin, body.state, body.return_to) } });
	} catch (cause) {
		return json({ ok: false, error: { code: 'SUNO', message: cause instanceof Error ? cause.message : 'Could not keep the way back', retryable: true, source: 'suno' } }, { status: 409 });
	}
};

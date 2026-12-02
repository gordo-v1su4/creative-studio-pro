import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { startSunoSignIn, SunoAuthStore } from '$lib/server/suno';

/** Connect Suno: registers the app with Suno if needed and returns Suno's sign-in page to open (#130). */
export const POST: RequestHandler = async ({ url }) => {
	try {
		return json({ ok: true, data: await startSunoSignIn(new SunoAuthStore(), url.origin) });
	} catch (cause) {
		return json({ ok: false, error: { code: 'SUNO', message: cause instanceof Error ? cause.message : 'Could not start the Suno sign-in', retryable: true, source: 'suno' } }, { status: 502 });
	}
};

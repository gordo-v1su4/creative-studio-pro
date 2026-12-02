import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { SunoAuthStore, sunoStatus } from '$lib/server/suno';

/** The Score step's Suno line: not connected, needs signing in again, or the account and its credits (read only). */
export const GET: RequestHandler = async ({ url }) => {
	try {
		return json({ ok: true, data: await sunoStatus(new SunoAuthStore(), url.origin) });
	} catch (cause) {
		return json({ ok: false, error: { code: 'SUNO', message: cause instanceof Error ? cause.message : 'Could not read the Suno sign-in', retryable: true, source: 'suno' } }, { status: 500 });
	}
};

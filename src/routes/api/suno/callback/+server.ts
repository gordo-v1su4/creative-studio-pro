import type { RequestHandler } from './$types';
import { SunoAuthStore } from '$lib/server/suno';
import { sunoCallback } from '$lib/server/suno-callback';

/** Suno sends the browser back here after the sign-in; see `sunoCallback` (#130). */
export const GET: RequestHandler = ({ url }) => sunoCallback(new SunoAuthStore(), url);

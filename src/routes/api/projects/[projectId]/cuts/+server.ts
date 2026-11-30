import type { RequestHandler } from './$types';
import { getGateway } from '$lib/server/config';
import { handleCutCommand } from '$lib/server/cut-commands';

/** Thin same-origin command route (AD-1, AD-3): pushing a selection into a cut, and edits to a cut. */
export const POST: RequestHandler = ({ params, request }) => handleCutCommand(request, params.projectId, getGateway());

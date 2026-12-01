import { json } from '@sveltejs/kit';
import type { ProjectCommandGateway } from '$lib/application/gateway';
import { commandStatus } from './http';

const CUT_COMMANDS = new Set(['push_cut', 'edit_cut', 'rename_cut', 'duplicate_cut', 'lock_cut', 'unlock_cut', 'set_cut_music', 'set_score', 'add_marker', 'edit_marker', 'remove_marker', 'answer_editor_note']);

/**
 * The cuts route's body (AD-1, AD-3): pushing a selection into a cut, and edits to a cut, Duplicate cut among them,
 * markers (E2) and answers to the Editor's notes (Keep, Revert, Deny, Undo; E8).
 * The route passes its gateway in, so a test runs the same request through a gateway on a temp store.
 */
export async function handleCutCommand(request: Request, projectId: string, gateway: ProjectCommandGateway): Promise<Response> {
	let body: Record<string, unknown>;
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return json({ ok: false, error: { code: 'INVALID_COMMAND', message: 'Request body is not JSON', retryable: false, source: 'application' } }, { status: 400 });
	}
	if (!CUT_COMMANDS.has(String(body.command))) {
		return json({ ok: false, error: { code: 'INVALID_COMMAND', message: `Not a cut command: ${String(body.command)}`, retryable: false, source: 'application' } }, { status: 400 });
	}
	const outcome = await gateway.handle({ ...body, project_id: projectId });
	if (!outcome.ok) return json(outcome, { status: commandStatus(outcome.error) });
	return json(outcome);
}

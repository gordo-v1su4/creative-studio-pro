import type { Project } from '$lib/domain/schemas';

/** The marker commands as the cuts route takes them (Editor 2, Editor 8). */
export type MarkerCommand =
	| { command: 'add_marker'; cut_id: string; marker_id?: string; version: number; frame: number; fps: number; kind?: string; author?: 'operator' | 'editor'; note?: string }
	| { command: 'edit_marker'; cut_id: string; marker_id: string; frame?: number; kind?: string; note?: string; state?: string }
	| { command: 'remove_marker'; cut_id: string; marker_id: string }
	/** Keep, Revert or Deny one Editor's note on its copy, or Undo that (Editor 8); `cut_id` is the copy. */
	| { command: 'answer_editor_note'; cut_id: string; marker_id: string; action: 'keep' | 'revert' | 'deny' | 'undo' };

/** Sends one marker command; the project as saved, or throws with why. */
export async function sendMarker(project: Pick<Project, 'project_id' | 'version'>, body: MarkerCommand): Promise<Project> {
	const response = await fetch(`/api/projects/${project.project_id}/cuts`, {
		method: 'POST', headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ ...body, expected_version: project.version })
	});
	const result = (await response.json()) as { ok: true; data: Project } | { ok: false; error: { message: string } };
	if (!result.ok) throw new Error(result.error.message);
	return result.data;
}

/** Each kind's colour (one accent per kind, tonal, never the playhead's amber). */
export const MARKER_COLOUR: Record<string, string> = {
	note: 'oklch(.82 .012 80)',
	change: 'var(--color-teal)',
	technical: 'oklch(.7 .16 25)',
	continuity: 'oklch(.72 .12 285)'
};

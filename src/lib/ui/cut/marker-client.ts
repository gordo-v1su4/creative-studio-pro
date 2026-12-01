import type { Marker, Project } from '$lib/domain/schemas';
import { isSlateId } from '$lib/domain/slate';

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

/**
 * Each kind's colour (tonal, never the playhead's amber): a change the Editor made is green, a missing shot it put in
 * is red (the shot doesn't exist yet), a technical problem pink, a continuity break violet, a plain note grey.
 */
export const MARKER_COLOUR: Record<string, string> = {
	note: 'oklch(.82 .012 80)',
	change: 'oklch(.76 .15 150)',
	missing: 'oklch(.64 .21 27)',
	technical: 'oklch(.72 .16 350)',
	continuity: 'oklch(.72 .12 285)'
};

/** The colour key, in the order it is shown. */
export const MARKER_KEY: Array<{ key: keyof typeof MARKER_COLOUR; label: string }> = [
	{ key: 'change', label: 'Change' }, { key: 'missing', label: 'Missing shot' }, { key: 'technical', label: 'Technical' },
	{ key: 'continuity', label: 'Continuity' }, { key: 'note', label: 'Note' }
];

/** A missing shot the Editor put in (E6): a change that only adds a text card. */
export const isMissingShotMarker = (marker: Pick<Marker, 'kind' | 'change'>) =>
	marker.kind === 'change' && !!marker.change && !marker.change.from.entries.length && marker.change.to.entries.some((entry) => isSlateId(entry.asset_id));

/** A marker's colour: its kind's, or red for a missing shot. */
export const markerColour = (marker: Pick<Marker, 'kind' | 'change'>) => MARKER_COLOUR[isMissingShotMarker(marker) ? 'missing' : marker.kind];

import type { Project } from '$lib/domain/schemas';
import { fileShowTakes, higgsfieldJobOf, type FilingDeps } from './higgsfield-filing';
import type { SeriesRecord, SeriesStore } from './series';

/**
 * Filing as takes land (ADR 0013, GitHub #70 / V1S-548). After a take is saved, the show it belongs to is filed in
 * the background through the one filing step. Nothing here is awaited by a landing, and nothing it does can fail
 * one: a show with no linked project is skipped quietly, and a failure is logged and leaves takes not filed for the
 * next run.
 */

/** The show a project belongs to: the series it was imported from, or the show whose code a standalone trailer carries. */
export async function showOf(store: SeriesStore, project: Project): Promise<SeriesRecord | null> {
	if (project.series?.series_id) return store.read(project.series.series_id);
	const room = project.review_room;
	if (!room) return null;
	if (room.reference_series_id) { const linked = await store.read(room.reference_series_id); if (linked) return linked; }
	const same = (await store.list()).filter((record) => record.show_code === room.show_code);
	return same.length === 1 ? same[0] : null;
}

export interface AutoFileDeps extends FilingDeps {
	log?: (message: string) => void;
}

/**
 * File the project's show if it is linked and the project has a Higgsfield take, or a Prep sheet, that isn't filed.
 * Resolves when that run is over (tests wait on it); never rejects.
 */
export async function fileAfterLanding(deps: AutoFileDeps, project: Project): Promise<void> {
	const log = deps.log ?? ((message: string) => console.warn(message));
	try {
		const record = await showOf(deps.store, project);
		if (!record?.higgsfield) return;
		const filed = record.higgsfield.filed;
		const jobs = [...project.production.assets.map(higgsfieldJobOf), ...((await deps.readPrepJobs?.(project.project_id).catch(() => [])) ?? [])];
		if (!jobs.some((job) => job && !filed[job])) return;
		const outcome = await fileShowTakes(deps, record.series_id);
		if (!outcome.ok) log(`Higgsfield filing for ${record.title}: ${outcome.message}`);
		else if (outcome.failed.length) log(`Higgsfield filing for ${record.title}: ${outcome.failed.length} not filed (${outcome.failed[0].error}); the next run tries again`);
	} catch (cause) {
		log(`Higgsfield filing stopped: ${cause instanceof Error ? cause.message : String(cause)}; the next run tries again`);
	}
}

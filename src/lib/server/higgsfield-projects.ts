import type { Project } from '$lib/domain/schemas';
import type { CliRunner } from './higgsfield';
import type { SeriesRecord, SeriesStore } from './series';

/**
 * Linking a show to its Higgsfield project (ADR 0013, GitHub #68 / V1S-546). The operator makes the project in
 * the web app; this app only lists the operator's projects through the CLI and remembers the one chosen. This
 * client has one call, `project list`: nothing here creates, renames, moves, deletes, publishes or shares.
 */
export interface HiggsfieldProject { id: string; name: string }

export interface HiggsfieldProjects {
	/** Every project on the operator's account, read page by page. */
	list(): Promise<HiggsfieldProject[]>;
}

const PAGE = 50;
const MAX_PAGES = 20;

export function createHiggsfieldProjects(run: CliRunner): HiggsfieldProjects {
	return {
		async list() {
			const found: HiggsfieldProject[] = [];
			let cursor: string | null = null;
			for (let page = 0; page < MAX_PAGES; page++) {
				const raw = (await run(['project', 'list', '--limit', String(PAGE), ...(cursor ? ['--cursor', cursor] : [])])) as { items?: unknown; has_more?: unknown; cursor?: unknown } | null;
				for (const item of Array.isArray(raw?.items) ? raw.items : []) {
					const { id, name } = (item ?? {}) as { id?: unknown; name?: unknown };
					if (typeof id === 'string' && id) found.push({ id, name: typeof name === 'string' ? name : '' });
				}
				cursor = raw?.has_more === true && typeof raw.cursor === 'string' && raw.cursor ? raw.cursor : null;
				if (!cursor) break;
			}
			return found;
		}
	};
}

/** Names compared without case, spaces or punctuation, so the show "Blood Rush" finds the project "Bloodrush". */
const squash = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The project whose name matches the show's, or null. Several with the same name: none is guessed. */
export function matchProject(projects: HiggsfieldProject[], showTitle: string): HiggsfieldProject | null {
	const wanted = squash(showTitle);
	if (!wanted) return null;
	const same = projects.filter((project) => squash(project.name) === wanted);
	return same.length === 1 ? same[0] : null;
}

/** A take this app got from Higgsfield, which can be filed by its job id. Takes from fal.ai, SwarmUI or uploads are not. */
export const isHiggsfieldTake = (asset: Project['production']['assets'][number]) => !!asset.job_id && asset.generation?.provider === 'higgsfield';

/** How many of the show's Higgsfield takes are not filed: a job id not in the filed map. */
export async function notFiledCount(record: SeriesRecord, readProject: (id: string) => Promise<Project | null>): Promise<number> {
	const filed = record.higgsfield?.filed ?? {};
	const jobs = new Set<string>();
	for (const projectId of new Set(Object.values(record.episode_projects))) {
		const project = await readProject(projectId);
		for (const asset of project?.production.assets ?? []) if (isHiggsfieldTake(asset) && !filed[asset.job_id!]) jobs.add(asset.job_id!);
	}
	return jobs.size;
}

export interface HiggsfieldLinkDeps {
	projects: HiggsfieldProjects;
	store: SeriesStore;
	readProject: (id: string) => Promise<Project | null>;
}

export interface HiggsfieldLookup {
	/** The name to give the project in the web app: the show's title. */
	name: string;
	projects: HiggsfieldProject[];
	/** The project to ask about ("Is Bloodrush the right one?"), or null when none matches. */
	suggested: HiggsfieldProject | null;
	/** The linked project, when it is still on the account. */
	linked: HiggsfieldProject | null;
	not_filed: number;
}

/** List the operator's projects and suggest the show's. Reads only. */
export async function lookUpHiggsfieldProject(deps: HiggsfieldLinkDeps, record: SeriesRecord): Promise<HiggsfieldLookup> {
	const projects = await deps.projects.list();
	const linkedId = record.higgsfield?.project_id;
	return {
		name: record.title,
		projects,
		suggested: matchProject(projects, record.title),
		linked: linkedId ? projects.find((project) => project.id === linkedId) ?? null : null,
		not_filed: await notFiledCount(record, deps.readProject)
	};
}

export type LinkOutcome = { ok: true; record: SeriesRecord; not_filed: number } | { ok: false; message: string };

/**
 * Save the chosen project on the show's record. Only a project on the operator's account can be linked. Linking
 * the same project again keeps its folder and filed maps; another project starts them empty. Nothing is filed
 * here: the back-fill waits for the operator's word.
 */
export async function linkHiggsfieldProject(deps: HiggsfieldLinkDeps, seriesId: string, projectId: string): Promise<LinkOutcome> {
	const chosen = (await deps.projects.list()).find((project) => project.id === projectId);
	if (!chosen) return { ok: false, message: 'That Higgsfield project is not on your account' };
	const record = await deps.store.update(seriesId, (current) => {
		const same = current.higgsfield?.project_id === chosen.id ? current.higgsfield : null;
		return { ...current, higgsfield: { project_id: chosen.id, project_name: chosen.name, folders: same?.folders ?? {}, filed: same?.filed ?? {}, linked_at: new Date().toISOString() } };
	});
	return { ok: true, record, not_filed: await notFiledCount(record, deps.readProject) };
}

export const CLI_MISSING = 'The Higgsfield CLI is not installed on this machine. Install it, or set HIGGSFIELD_CLI in .env.local, then look again.';

/** A CLI failure in words the settings can show; a missing CLI says how to fix it. */
export function higgsfieldCliProblem(cause: unknown): string {
	const message = cause instanceof Error ? cause.message : String(cause);
	if (/ENOENT|not found|no such file/i.test(message)) return CLI_MISSING;
	return message || 'The Higgsfield CLI failed';
}

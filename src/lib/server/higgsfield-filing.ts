import { folderChain, folderPlan, placeTake, type FolderEpisode, type HiggsfieldFolder, type TakeKind } from '$lib/domain/higgsfield-folders';
import type { Project } from '$lib/domain/schemas';
import { episodeCode } from '$lib/domain/shot-codes';
import type { HiggsfieldFolderItem, HiggsfieldProjects } from './higgsfield-projects';
import type { SeriesRecord, SeriesStore } from './series';

/**
 * Filing (ADR 0013, GitHub #69 / V1S-547): the one step, "file this show's takes that aren't filed yet". It finds
 * the show's Higgsfield takes whose job id is not in the filed map, makes the folders they need, attaches each by
 * its job id, and records each success. Idempotent: a second run files nothing new; a take whose attach failed
 * stays not filed and is tried again next time. New takes, retries and the back-fill are all this same step.
 */
export interface FilingDeps {
	projects: HiggsfieldProjects;
	store: SeriesStore;
	readProject: (id: string) => Promise<Project | null>;
	/** Every project id in the store, for finding the show's standalone trailers (TR110, TR130). */
	listProjectIds: () => Promise<string[]>;
	/** The job ids of a project's reference sheets made in Prep (filed in its References); none when left out. */
	readPrepJobs?: (projectId: string) => Promise<string[]>;
}

const HF_NAME = /hf_\d{8}_\d{6}_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

/**
 * The Higgsfield job id a take can be filed by, or null. A take rendered by this app carries it (provider
 * `higgsfield`) or, for a grid still, the grid's job id; a take brought in as a file carries it in its Higgsfield name (`hf_20261122_190222_<job id>.mp4`,
 * CONTEXT.md). Takes from fal.ai, SwarmUI or plain uploads, and Higgsfield files renamed down to a time, have none.
 */
export function higgsfieldJobOf(asset: Project['production']['assets'][number]): string | null {
	if (asset.job_id && asset.generation?.provider === 'higgsfield') return asset.job_id;
	// A grid still keeps its grid's job id and no generation record; grids are only made on Higgsfield.
	if (asset.job_id && asset.grid && !asset.generation) return asset.job_id;
	if (asset.generation && asset.generation.provider !== 'higgsfield') return null;
	return (HF_NAME.exec(asset.name) ?? HF_NAME.exec(asset.url))?.[1]?.toLowerCase() ?? null;
}

export interface FilableTake { job_id: string; kind: TakeKind; episode: string; scene: string | null; project_id: string; name: string }

/** The episode or trailer code a project files under (EP101, TR130), or null when it has none. */
function projectCode(project: Project): string | null {
	if (project.review_room?.code) return project.review_room.code;
	if (project.series) { try { return episodeCode(project.series.season ?? null, project.series.episode_number); } catch { return null; } }
	return null;
}

/** Board group id → scene code, from an imported episode's scenes or a trailer's scene folders. */
function sceneCodes(project: Project): Map<string, string> {
	const codes = new Map<string, string>();
	for (const scene of project.series?.scenes ?? []) if (scene.code) codes.set(scene.group_id, scene.code);
	for (const [groupId, scene] of Object.entries(project.review_room?.scenes ?? {})) codes.set(groupId, scene.code);
	return codes;
}

/** The show's projects: its imported episodes, and standalone trailers carrying its show code or series id. */
export async function showProjects(record: SeriesRecord, deps: Pick<FilingDeps, 'readProject' | 'listProjectIds'>): Promise<Project[]> {
	const ids = new Set([...Object.values(record.episode_projects), ...(record.clip_bank_project_id ? [record.clip_bank_project_id] : [])]);
	const found: Project[] = [];
	for (const id of new Set([...ids, ...(await deps.listProjectIds())])) {
		const project = await deps.readProject(id);
		if (!project || project.archived_at) continue;
		const room = project.review_room;
		const ours = ids.has(id) || (!!room && ((!!record.show_code && room.show_code === record.show_code) || room.reference_series_id === record.series_id));
		if (ours) found.push(project);
	}
	return found;
}

/** Every Higgsfield take of the show, once per job id, with where it belongs; and the show's episodes for the folder plan. */
/**
 * Every Higgsfield take of the show, once per job id, with where it belongs; and the show's episodes for the folder
 * plan. The clip bank (#87) is read last and has no episode of its own: a bank take another project's shot uses is
 * placed with that shot (it was seen there first), and the rest go to Clip bank.
 */
export async function showTakes(record: SeriesRecord, deps: Pick<FilingDeps, 'readProject' | 'listProjectIds' | 'readPrepJobs'>): Promise<{ takes: FilableTake[]; episodes: FolderEpisode[]; clipBank: boolean }> {
	const takes: FilableTake[] = [];
	const episodes: FolderEpisode[] = [];
	const seen = new Set<string>();
	const bankId = record.clip_bank_project_id ?? null;
	const projects = (await showProjects(record, deps)).toSorted((a, b) => Number(a.project_id === bankId) - Number(b.project_id === bankId));
	const clipBank = projects.some((project) => project.project_id === bankId);
	for (const project of projects) {
		if (project.project_id === bankId) {
			const bankJobs = [...project.production.assets.map(higgsfieldJobOf), ...((await deps.readPrepJobs?.(project.project_id).catch(() => [])) ?? [])];
			for (const job of bankJobs) {
				if (!job || seen.has(job)) continue;
				seen.add(job);
				takes.push({ job_id: job, kind: 'bank', episode: '', scene: null, project_id: project.project_id, name: project.production.assets.find((asset) => higgsfieldJobOf(asset) === job)?.name ?? 'reference sheet' });
			}
			continue;
		}
		const code = projectCode(project);
		if (!code) continue;
		const scenes = sceneCodes(project);
		episodes.push({ code, scenes: [...scenes.values()] });
		for (const asset of project.production.assets) {
			const job = higgsfieldJobOf(asset);
			if (!job || seen.has(job)) continue;
			seen.add(job);
			const groupId = project.production.cards.find((card) => card.card_id === asset.card_id)?.group_id;
			const scene = groupId ? scenes.get(groupId) ?? null : null;
			takes.push({ job_id: job, kind: asset.grid ? 'grid' : scene ? 'shot' : 'montage', episode: code, scene, project_id: project.project_id, name: asset.name });
		}
		for (const job of (await deps.readPrepJobs?.(project.project_id).catch(() => [])) ?? []) {
			if (seen.has(job)) continue;
			seen.add(job);
			takes.push({ job_id: job, kind: 'reference', episode: code, scene: null, project_id: project.project_id, name: 'reference sheet' });
		}
	}
	return { takes, episodes, clipBank };
}

export interface FilingPreview {
	/** How many takes would be filed, and where (folder path → count), before anything is written. */
	not_filed: number;
	folders: Array<{ path: string; takes: number }>;
	/** Folders this app has not made yet that the run would make. */
	new_folders: number;
}

const pathOf = (plan: HiggsfieldFolder[], key: string) => folderChain(plan, key).map((folder) => folder.name).join('/');

/** What a filing run would do. Reads the app's own files only; nothing reaches Higgsfield. */
export async function previewFiling(record: SeriesRecord, deps: Pick<FilingDeps, 'readProject' | 'listProjectIds' | 'readPrepJobs'>): Promise<FilingPreview> {
	const filed = record.higgsfield?.filed ?? {};
	const known = record.higgsfield?.folders ?? {};
	const { takes, episodes, clipBank } = await showTakes(record, deps);
	const plan = folderPlan(episodes, { clipBank });
	const pending = takes.filter((take) => !filed[take.job_id]);
	const counts = new Map<string, number>();
	const needed = new Set<string>();
	for (const take of pending) {
		const key = placeTake(take);
		counts.set(key, (counts.get(key) ?? 0) + 1);
		for (const folder of folderChain(plan, key)) if (!known[folder.key]) needed.add(folder.key);
	}
	return {
		not_filed: pending.length,
		folders: [...counts].map(([key, n]) => ({ path: pathOf(plan, key), takes: n })).sort((a, b) => a.path.localeCompare(b.path)),
		new_folders: needed.size
	};
}

/**
 * A folder problem, or a write whose result is not known (a folder create or an attach that failed or timed out),
 * stops the whole run: retrying it take by take could make a folder per take (CODING_STANDARDS.md).
 */
class FolderStop extends Error {}

const reason = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export type FilingOutcome =
	| { ok: true; record: SeriesRecord; filed: number; folders_made: number; failed: Array<{ job_id: string; error: string }>; not_filed: number;
		/** Why the run stopped early (a folder it could not make or find again, or a write that failed), or null when it went through. */
		stopped: string | null }
	| { ok: false; message: string };

const tails = new Map<string, Promise<unknown>>();
const queued = new Map<string, Promise<FilingOutcome>>();

/**
 * File the show's takes that aren't filed yet. Runs for one show never overlap: a call while a run is going
 * queues one more run after it (a take that landed meanwhile is filed then), and calls while that one waits
 * share it.
 */
export function fileShowTakes(deps: FilingDeps, seriesId: string): Promise<FilingOutcome> {
	const waiting = queued.get(seriesId);
	if (waiting) return waiting;
	const run = (tails.get(seriesId) ?? Promise.resolve()).then(() => { queued.delete(seriesId); return fileOnce(deps, seriesId); });
	queued.set(seriesId, run);
	const settled = run.catch(() => undefined);
	tails.set(seriesId, settled);
	void settled.then(() => { if (tails.get(seriesId) === settled) tails.delete(seriesId); });
	return run;
}

async function fileOnce(deps: FilingDeps, seriesId: string): Promise<FilingOutcome> {
	const record = await deps.store.read(seriesId);
	if (!record) return { ok: false, message: 'Series not found' };
	const link = record.higgsfield;
	if (!link) return { ok: false, message: 'No Higgsfield project linked' };
	const projectId = link.project_id;
	const { takes, episodes, clipBank } = await showTakes(record, deps);
	const plan = folderPlan(episodes, { clipBank });
	const byKey = new Map(plan.map((folder) => [folder.key, folder]));
	const folders: Record<string, string> = { ...link.folders };
	const filed: Record<string, string> = {};
	const failed: Array<{ job_id: string; error: string }> = [];
	const checked = new Set<string>();
	const listed = new Map<string, HiggsfieldFolderItem[]>();
	let made = 0;
	let stopped: string | null = null;

	/** The folders directly inside a folder (null = the project root), read once per run unless asked again. */
	const childrenOf = async (parentId: string | null, fresh = false) => {
		const cacheKey = parentId ?? '';
		if (fresh || !listed.has(cacheKey)) listed.set(cacheKey, await deps.projects.listFolders(projectId, parentId));
		return listed.get(cacheKey)!;
	};
	/**
	 * A folder for this key: one of that name already under its parent is reused; otherwise it is made, and its id is
	 * read back from the parent's listing (the reply's id is trusted only when the listing shows it). A folder that
	 * cannot be found again stops the run, so a bad reply can never make a folder per take.
	 */
	const make = async (folder: HiggsfieldFolder) => {
		const parentId = folder.parent ? folders[folder.parent] : null;
		const existing = (await childrenOf(parentId)).find((item) => item.name === folder.name);
		if (existing) { folders[folder.key] = existing.id; checked.add(folder.key); return existing.id; }
		const before = new Set((await childrenOf(parentId)).map((item) => item.id));
		let replied: string | null;
		try { replied = await deps.projects.createFolder(projectId, folder.name, parentId); }
		catch (cause) { throw new FolderStop(`Making the folder ${folder.name} on Higgsfield failed (${reason(cause)}), so filing stopped`); }
		// The folder may exist now: a listing that fails here must stop the run too, or the next take would make it again.
		let listing: Awaited<ReturnType<typeof childrenOf>>;
		try { listing = await childrenOf(parentId, true); }
		catch (cause) { throw new FolderStop(`Made the folder ${folder.name} on Higgsfield but could not read it back (${reason(cause)}), so filing stopped`); }
		const fresh = listing.filter((item) => item.name === folder.name && !before.has(item.id));
		const id = replied && fresh.some((item) => item.id === replied) ? replied : fresh.length === 1 ? fresh[0].id : null;
		if (!id) throw new FolderStop(`Made the folder ${folder.name} on Higgsfield but could not find it again, so filing stopped`);
		folders[folder.key] = id; checked.add(folder.key); made++;
		return id;
	};
	/** The folder's id, making it and any missing folder above it. Known ids are trusted until an attach fails. */
	const ensure = async (key: string) => {
		for (const folder of folderChain(plan, key)) if (!folders[folder.key]) await make(folder);
		return folders[key];
	};
	/** After a failed attach: look each folder up under its parent, top down, and make again (or reuse by name) the ones that are gone. */
	const heal = async (key: string) => {
		let gone = false;
		for (const folder of folderChain(plan, key)) {
			const id = folders[folder.key];
			if (id && !gone && checked.has(folder.key)) continue;
			if (id && !gone) {
				const parentId = folder.parent ? folders[folder.parent] : null;
				if ((await childrenOf(parentId)).some((item) => item.id === id)) { checked.add(folder.key); continue; }
			}
			delete folders[folder.key];
			await make(folder);
			gone = true;
		}
		return folders[key];
	};

	try {
		for (const take of takes) {
			if (link.filed[take.job_id]) continue;
			const key = placeTake(take);
			if (!byKey.has(key)) continue;
			try {
				const folderId = await ensure(key);
				try { await deps.projects.attachJob(projectId, take.job_id, folderId); }
				catch (first) {
					// The folder may be gone: look it up (and make it again) once; any attach that still fails stops the run.
					// The attach's result is unknown: a lookup that fails now stops the run rather than go on blind.
					let healed: string;
					try { healed = await heal(key); }
					catch (cause) { throw cause instanceof FolderStop ? cause : new FolderStop(`Filing ${take.job_id} on Higgsfield failed and its folder could not be checked (${reason(cause)}), so filing stopped there`); }
					if (healed === folderId) throw new FolderStop(`Filing ${take.job_id} on Higgsfield failed (${reason(first)}), so filing stopped there`);
					try { await deps.projects.attachJob(projectId, take.job_id, healed); }
					catch (cause) { throw new FolderStop(`Filing ${take.job_id} on Higgsfield failed (${reason(cause)}), so filing stopped there`); }
				}
				filed[take.job_id] = key;
			} catch (cause) {
				const message = reason(cause);
				failed.push({ job_id: take.job_id, error: message });
				if (cause instanceof FolderStop) { stopped = message; break; }
			}
		}
	} finally {
		// Saved even when a run stops part-way, so made folders and filed takes are never lost. A link changed meanwhile is left alone.
		await deps.store.update(seriesId, (current) => current.higgsfield?.project_id === projectId
			? { ...current, higgsfield: { ...current.higgsfield, folders: { ...current.higgsfield.folders, ...folders }, filed: { ...current.higgsfield.filed, ...filed } } }
			: current);
	}
	const saved = (await deps.store.read(seriesId))!;
	const left = takes.filter((take) => !saved.higgsfield?.filed[take.job_id]).length;
	return { ok: true, record: saved, filed: Object.keys(filed).length, folders_made: made, failed, not_filed: left, stopped };
}

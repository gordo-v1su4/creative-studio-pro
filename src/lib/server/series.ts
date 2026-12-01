import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { uuid7ish } from '$lib/domain/ids';
import { actRank, episodeToBoard, type EpisodeLayout } from '$lib/domain/notion-series';
import type { TreeEpisode } from '$lib/domain/series-tree';
import { suggestCode } from '$lib/domain/shot-codes';
import type { Project } from '$lib/domain/schemas';
import type { ProjectCommandGateway } from '$lib/application/gateway';
import { readEpisode, readSeries, type NotionApi } from '$lib/server/notion';

/**
 * A series connected from Notion: its root page, the databases found under it, the template check, the
 * season story and the episode list (a cache of Notion, refreshed on demand), the episode length to plan
 * for, and which project each imported episode became. Stored beside the projects, never inside one.
 */
const checkSchema = z.object({ ok: z.boolean(), missing: z.array(z.string()), wrongType: z.array(z.string()), optionalMissing: z.array(z.string()) });
/** Loose (V1S-518): a field this build does not know (written by a newer one) is kept, never stripped on read or write. */
export const seriesRecordSchema = z.looseObject({
	schema_version: z.literal(1),
	series_id: z.string().min(1).max(64),
	title: z.string().min(1).max(300),
	notion_root_id: z.string().min(1).max(64),
	sources: z.object({ episodes: z.string().nullable(), scenes: z.string().nullable(), shots: z.string().nullable() }),
	/** The databases behind the sources (page ids, for links into Notion); absent on records read before 2026-10-05. */
	databases: z.object({ episodes: z.string().nullable(), scenes: z.string().nullable(), shots: z.string().nullable() }).optional(),
	checks: z.object({ episodes: checkSchema, scenes: checkSchema, shots: checkSchema }),
	story: z.object({ page_id: z.string(), title: z.string(), text: z.string() }).nullable(),
	episodes: z.array(z.object({
		page_id: z.string(), number: z.number(), title: z.string(), status: z.string(), act: z.string(), season: z.number().nullable(),
		summary: z.string(), twist: z.string(), cliffhanger: z.string(), scene_ids: z.array(z.string()), scene_count: z.number(),
		/** Template v3: the episode outline. */
		outline: z.string().optional()
	})),
	/** Template v3 (V1S-325): the series' reference images (characters, locations, props), when it has a References database. */
	references: z.object({
		database: z.string().nullable(), source: z.string().nullable(), check: checkSchema.nullable(),
		items: z.array(z.object({ page_id: z.string(), name: z.string(), kind: z.string(), role: z.string(), handles: z.array(z.string()), file_name: z.string(), name_on_sheet: z.boolean(), scene_ids: z.array(z.string()) }))
	}).optional(),
	/** V1S-326: reference page id → its vetted image in the series' Review Room `_References` (uploaded by the operator). */
	reference_files: z.record(z.string(), z.object({
		asset_id: z.string(), version_id: z.string(), version: z.number().int().positive(), code: z.string(), file_name: z.string(),
		mime_type: z.string(), width: z.number().int().positive(), height: z.number().int().positive(), uploaded_at: z.string(),
		/** Drift 07 (V1S-509): the full-size file this 2K was scaled from, kept beside the series (`referenceSourcePath`); never sent or attached. */
		source_image: z.object({ folder: z.string(), file_name: z.string(), mime_type: z.string(), width: z.number().int().positive(), height: z.number().int().positive(),
			/** ADR 0016: where the full-size file sits in the studio store (absent on ones kept on disk before #117). */
			store_key: z.string().max(300).optional() }).optional(),
		/** #120: the reference's other sheets kept in Prep (Prep version id → its Review Room version), sent as non-current versions. */
		others: z.record(z.string(), z.object({ version_id: z.string(), version: z.number().int().positive() })).optional()
	})).optional(),
	/** The episode length to plan for: 10, 15 or 30 minutes. */
	runtime_min: z.number().int().positive().max(120),
	/** Notion episode page id → the project it was imported as. */
	episode_projects: z.record(z.string(), z.string()),
	/** Template v2 (V1S-272): the season's story beats (Save the Cat sections), when the series has a Story Beats database. */
	story_beats: z.object({
		database: z.string().nullable(),
		check: checkSchema.nullable(),
		beats: z.array(z.object({ page_id: z.string(), title: z.string(), section: z.string(), order: z.number().nullable(), summary: z.string(), episode_ids: z.array(z.string()), scene_ids: z.array(z.string()) }))
	}).optional(),
	/** The series' Review Room project (V1S-275) and its locked folders: tree key (deliverables, ep:<id>, scene:<id>…) → folder id. */
	review_room: z.object({ project_id: z.string().min(1).max(64), folders: z.record(z.string(), z.string()), synced_at: z.string().nullable(), cursor: z.string().max(40).optional() }).optional(),
	/**
	 * ADR 0013 (GitHub #68 / V1S-546): the show's Higgsfield project, which the operator made in the web app, its
	 * folders (folder key → Higgsfield folder id) and the takes already filed (job id → folder key). Absent until linked.
	 */
	higgsfield: z.object({
		project_id: z.string().min(1).max(64), project_name: z.string().max(300).optional(),
		folders: z.record(z.string(), z.string()), filed: z.record(z.string(), z.string()), linked_at: z.string()
	}).optional(),
	/**
	 * #87 (ADR 0013): the show's clip bank, a project kept for shots that might be used (Blood Rush's TR100), not an
	 * episode. Its takes are filed into one Clip bank folder on Higgsfield, not a folder of its own code. Absent = none.
	 */
	clip_bank_project_id: z.string().min(1).max(64).nullable().optional(),
	/** The series' three-letter show code in shot codes (BLR); suggested at connect (V1S-274). */
	show_code: z.string().regex(/^[A-Z]{3}$/).optional(),
	/** When the show and scene codes were locked (on the first take sent to Review Room, or by hand); null = still editable. */
	codes_locked_at: z.string().nullable().optional(),
	/** V1S-371: Notion shot pages whose shots were taken off the board, still to move to Notion's Trash (drained by take-out and Sync). */
	notion_trash: z.array(z.string().min(1).max(64)).optional(),
	checked_at: z.string(),
	created_at: z.string()
});
export type SeriesRecord = z.infer<typeof seriesRecordSchema>;

/** One writer at a time per series file (V1S-518), across every SeriesStore on the same folder, in this process. */
const writeQueues = new Map<string, Promise<unknown>>();
function oneAtATime<T>(key: string, task: () => Promise<T>): Promise<T> {
	const run = (writeQueues.get(key) ?? Promise.resolve()).then(task, task);
	const tail = run.catch(() => undefined);
	writeQueues.set(key, tail);
	void tail.then(() => { if (writeQueues.get(key) === tail) writeQueues.delete(key); });
	return run;
}

export class SeriesStore {
	constructor(private readonly folder: string) {}
	static beside(projectRoot: string) { return new SeriesStore(join(dirname(projectRoot), 'series')); }
	private path(id: string) { return join(this.folder, `${id.replace(/[^a-z0-9-]/gi, '')}.json`); }
	async list(): Promise<SeriesRecord[]> {
		let names: string[] = [];
		try { names = await readdir(this.folder); } catch { return []; }
		const records = await Promise.all(names.filter((name) => name.endsWith('.json')).map((name) => this.read(name.slice(0, -5))));
		return records.filter((record): record is SeriesRecord => record !== null).sort((a, b) => a.title.localeCompare(b.title));
	}
	async read(id: string): Promise<SeriesRecord | null> {
		try { return seriesRecordSchema.parse(JSON.parse(await readFile(this.path(id), 'utf8'))); } catch { return null; }
	}
	/** Replaces the whole record. Prefer `update` when the new record is built from one read earlier. */
	async write(record: SeriesRecord): Promise<SeriesRecord> {
		const valid = seriesRecordSchema.parse(record);
		return oneAtATime(this.path(valid.series_id), () => this.save(valid));
	}
	/**
	 * Reads the record as it is now, changes it and saves it, with no other write in between (V1S-518).
	 * `change` must not call the store itself (it would wait on its own turn). Throws when there is no record.
	 */
	async update(id: string, change: (current: SeriesRecord) => SeriesRecord | Promise<SeriesRecord>): Promise<SeriesRecord> {
		return this.upsert(id, (current) => {
			if (!current) throw new Error('Series not found');
			return change(current);
		});
	}
	/** As `update`, but `change` also runs when there is no record yet (null), to make the first one. */
	async upsert(id: string, change: (current: SeriesRecord | null) => SeriesRecord | Promise<SeriesRecord>): Promise<SeriesRecord> {
		return oneAtATime(this.path(id), async () => {
			const next = seriesRecordSchema.parse(await change(await this.read(id)));
			if (this.path(next.series_id) !== this.path(id)) throw new Error('A series update cannot change the series id');
			return this.save(next);
		});
	}
	private async save(valid: SeriesRecord): Promise<SeriesRecord> {
		await mkdir(this.folder, { recursive: true });
		const target = this.path(valid.series_id);
		await writeFile(`${target}.tmp`, JSON.stringify(valid, null, '\t'));
		await rename(`${target}.tmp`, target);
		return valid;
	}
}

/** The series title: the root page's title, else the story page's, else a plain fallback. */
const titleFrom = (rootTitle: string | null, story: SeriesRecord['story']) => rootTitle?.trim() || story?.title.replace(/\s*[—-].*$/, '').trim() || 'Notion series';

/**
 * Connect (or re-check) a series from its Notion root page. Only the parts read from Notion are replaced; every
 * other field of the stored record is kept as it is at save time, so a write made during the Notion read survives (V1S-518).
 */
export async function connectSeries(api: NotionApi, store: SeriesStore, rootId: string, rootTitle: string | null): Promise<SeriesRecord> {
	const read = await readSeries(api, rootId);
	const title = titleFrom(rootTitle, read.story);
	return store.upsert(read.root_id, (existing) => {
		const now = new Date().toISOString();
		const fromNotion = {
			title, notion_root_id: read.root_id, sources: read.sources, databases: read.databases, checks: read.checks, story: read.story,
			episodes: read.episodes.map(({ scene_count, ...episode }) => ({ ...episode, scene_count })),
			story_beats: read.story_beats, references: read.references, checked_at: now
		};
		if (existing) return { ...existing, ...fromNotion, show_code: existing.show_code ?? suggestCode(title), codes_locked_at: existing.codes_locked_at ?? null };
		return { schema_version: 1, series_id: read.root_id, ...fromNotion, runtime_min: 10, episode_projects: {}, show_code: suggestCode(title), codes_locked_at: null, created_at: now };
	});
}

/** The series tree's episodes from the imported projects: scenes in story order with their codes. */
export async function treeEpisodes(record: SeriesRecord, readProject: (id: string) => Promise<Project | null>): Promise<TreeEpisode[]> {
	const episodes: TreeEpisode[] = [];
	for (const episode of record.episodes) {
		const projectId = record.episode_projects[episode.page_id];
		const project = projectId ? await readProject(projectId) : null;
		if (!project?.series) continue;
		const scenes = project.series.scenes.toSorted((a, b) => actRank(a.act) - actRank(b.act) || a.number - b.number);
		episodes.push({ episode_page_id: episode.page_id, number: episode.number, season: project.series.season ?? episode.season, title: episode.title, scenes: scenes.map((scene) => ({ page_id: scene.page_id, title: scene.title, code: scene.code })) });
	}
	return episodes;
}

export interface ImportResult { project: Project; layout: EpisodeLayout; record: SeriesRecord }

/** Import one episode as a new project: a board group per scene, a beat per shot, and the scene outline. */
export async function importEpisode(api: NotionApi, store: SeriesStore, gateway: ProjectCommandGateway, record: SeriesRecord, episodePageId: string): Promise<ImportResult> {
	if (!record.checks.episodes.ok || !record.checks.scenes.ok || !record.checks.shots.ok) throw new Error('The series does not match the template yet; fix what the check lists, then re-check');
	const layout = await readEpisode(api, record.sources, episodePageId);
	const { episode } = layout;
	const created = await gateway.createProject({ command: 'create_project', title: `${record.title} · ${episode.title}`.slice(0, 200), brief: episode.summary.slice(0, 5000), creative_focus: 'full room', created_by: 'notion-import' });
	if (!created.ok) throw new Error(created.error.message);
	return importEpisodeInto(store, gateway, record, layout, created.data);
}

/** Import one episode onto an existing project with an empty board (Live chat 5: "Use it" on the front door's No path). */
export async function importEpisodeInto(store: SeriesStore, gateway: ProjectCommandGateway, record: SeriesRecord, layout: EpisodeLayout, target: { project_id: string; version: number }): Promise<ImportResult> {
	const { episode } = layout;
	const now = new Date().toISOString();
	const board = episodeToBoard(layout, uuid7ish, now);
	const imported = await gateway.importEpisode(target.project_id, target.version, {
		series: {
			series_id: record.series_id, episode_page_id: episode.page_id, episode_number: episode.number, season: episode.season ?? null, episode_title: episode.title.slice(0, 300),
			summary: episode.summary.slice(0, 8000), twist: episode.twist.slice(0, 4000), cliffhanger: episode.cliffhanger.slice(0, 4000), imported_at: now,
			scenes: board.outline.map((scene) => ({ ...scene, story_beat_ids: (record.story_beats?.beats ?? []).filter((beat) => beat.scene_ids.includes(scene.page_id)).map((beat) => beat.page_id), title: scene.title.slice(0, 300), summary: scene.summary.slice(0, 8000), story_beats: scene.story_beats.slice(0, 8000), dialogue: scene.dialogue.slice(0, 8000), reference_ids: scene.reference_ids.slice(0, 40), timecode: scene.timecode.slice(0, 200), location: scene.location.slice(0, 400) })),
			outline: episode.outline.slice(0, 8000)
		},
		groups: board.groups, cards: board.cards, title: episode.title.slice(0, 200), logline: episode.summary.slice(0, 2000)
	});
	if (!imported.ok) throw new Error(imported.error.message);
	const saved = await store.update(record.series_id, (current) => ({ ...current, episode_projects: { ...current.episode_projects, [episode.page_id]: imported.data.project_id } }));
	return { project: imported.data, layout, record: saved };
}

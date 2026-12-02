import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, readFile, stat, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import type { Project } from '$lib/domain/schemas';
import {
	emptyPrep, emptyState, factsGaps, sameName, handOffLine, identityGaps, notesOf, prepAspect, prepEntries, prepFileSchema, referenceSpecSchema, sheetFileName, sheetsNotInReviewRoom, templateFor,
	type UnsentSheet,
	type PrepEntry, type PrepFile, type PrepState, type ReferenceSpec, type ScaleCheck, type PrepKind, type PrepScene
} from '$lib/domain/prep';
import type { StillApproval } from '$lib/domain/stills';
import { IMAGE_MODELS, WORDING_26, highFrequencyWords, needsCleanWording, saidOutsideAvoid, soften26, type ImageModelId } from '$lib/domain/image-models';
import { generateStructured, type AgentModelClient, type ModelImage } from './model-provider';
import { readAgentSkill, readPromptingGuide } from './agent-skills';
import { quoteStill, sendStill, settleStill, type StillDeps } from './stills';
import { cachedReference, mirrorReferenceVersions, uploadReference, type ReferenceFileDeps } from './reference-files';
import type { NotionApi } from './notion';
import type { SeriesRecord, SeriesStore } from './series';
import type { StudioStore } from './studio-store';
import { NoStudioStoreError, storeArrival, workingCopy } from './take-intake';
import { projectPathOfFile, type ProjectMedia } from './project-media';
import { joeyPrerequisites, joeyPromptIssues } from '$lib/domain/joey-prep';
import { characterSheetInputsSchema, fillCharacterSheet, type CharacterSheetInputs } from '$lib/domain/character-sheet';

/**
 * Prep (V1S-374): list what an episode needs, take source images, let the Agent draft each reference spec with
 * the app's ONE SHOT skill, write the prompt from the approved spec, make the sheet through the approval card
 * (ChatGPT Image 2.6 Sunburst, 2K), stamp the exact name on it and land it in the series' `_References` (the References
 * drawer). A sheet made outside the app with the skill can be attached instead. State lives in
 * `<project>/prep.json`. Source images and sheets are project files under `prep/` (#124): prep.json names each by its
 * old place under `<project>/files/`, and its bytes are in the studio store (or still on disk on an old copy).
 */

export interface PrepDeps extends StillDeps {
	/** Stores image renditions through the shared RustFS image service after an import or generation. */
	prepareReference?: (file: string) => Promise<void>;
	/** Produces a PNG working copy capped at 2048px, retaining the source separately. */
	normalizeSheet?: (file: string, output: string) => Promise<string>;
	series: SeriesStore;
	/** The Agent's model for this project; null when none is configured. */
	agent: (project: Project) => Promise<AgentModelClient | null>;
	references: ReferenceFileDeps | null;
	notion: NotionApi | null;
	/** Prints the exact name along the bottom of a sheet; returns the stamped copy's path. */
	stamp: (file: string, name: string, out: string) => Promise<string>;
	/** Builds a visual comparison of original pixels and the generated front, using uniform scaling only. */
	scaleCheck?: (sheet: string, out: string, reference?: string) => Promise<{ ok: boolean; stretch?: number; zoom?: number; fit?: number; width_ratio: number; feet_offset: number; verdict: string }>;
	/** ADR 0016 (#117): where a dropped source image goes; absent = the old folder under files/prep/sources. */
	studio?: StudioStore | null;
	testCopy?: boolean;
}
type Failure = { ok: false; status: number; message: string; reasons?: string[] };
const fail = (status: number, message: string, reasons?: string[]): Failure => ({ ok: false, status, message, ...(reasons ? { reasons } : {}) });

// ---- store ----
const prepPath = (root: string, projectId: string) => join(root, projectId, 'prep.json');
/** `Mara_Voss_sheet-1a2b3c4d.png` → `Mara_Voss_sheet` (sheet names never contain a dash). */
const sheetNameOf = (file: string) => basename(file).split('-')[0];

// prep.json keeps file paths relative to the project folder, so a project copied to
// another machine still finds its images. Older files hold the absolute path of the
// machine that made them; anything inside the project folder is rebased on read.
function localPath(root: string, projectId: string, file: string): string {
	const parts = file.split(/[\\/]+/);
	const at = parts.lastIndexOf(projectId);
	if (at >= 0) return join(root, projectId, ...parts.slice(at + 1));
	return isAbsolute(file) || /^[A-Za-z]:[\\/]/.test(file) ? file : join(root, projectId, ...parts);
}
function storedPath(root: string, projectId: string, file: string): string {
	const rel = relative(join(root, projectId), file);
	return rel.startsWith('..') || isAbsolute(rel) ? file : rel.split(sep).join('/');
}
function mapPaths(prep: PrepFile, to: (file: string) => string): PrepFile {
	const entries = Object.fromEntries(Object.entries(prep.entries).map(([key, state]) => [key, {
		...state,
		sources: state.sources.map((source) => ({ ...source, file: to(source.file) })),
		result: state.result && { ...state.result, file: to(state.result.file), ...(state.result.source_file ? { source_file: to(state.result.source_file) } : {}) }
	}]));
	return { ...prep, entries, ...(prep.intake ? { intake: prep.intake.map((image) => ({ ...image, file: to(image.file) })) } : {}) };
}

export async function readPrep(root: string, projectId: string): Promise<PrepFile> {
	try {
		const prep = prepFileSchema.parse(JSON.parse(await readFile(prepPath(root, projectId), 'utf8')));
		return mapPaths(prep, (file) => localPath(root, projectId, file));
	} catch { return emptyPrep(); }
}
export async function writePrep(root: string, projectId: string, prep: PrepFile): Promise<PrepFile> {
	const valid = prepFileSchema.parse(prep);
	await writeFile(prepPath(root, projectId), JSON.stringify(mapPaths(valid, (file) => storedPath(root, projectId, file)), null, '\t'), 'utf8');
	return valid;
}
export async function update(root: string, projectId: string, key: string, change: (state: PrepState) => PrepState): Promise<PrepFile> {
	const prep = await readPrep(root, projectId);
	const previous = prep.entries[key] ?? emptyState();
	const next = change(previous);
	if (next.workflow && (JSON.stringify(previous.sources) !== JSON.stringify(next.sources) || JSON.stringify(previous.spec) !== JSON.stringify(next.spec) || previous.body_source_url !== next.body_source_url)) next.workflow = { ...next.workflow, confirmed: false };
	return writePrep(root, projectId, { ...prep, entries: { ...prep.entries, [key]: next } });
}

// ---- the list ----
export interface PrepVersion { id: string; name?: string; url: string; made_at: string; outside: boolean; current: boolean; removed?: boolean }
export interface PrepView { entry: PrepEntry; state: PrepState; template: string; current: { url: string } | null; versions: PrepVersion[] }

type PrepContextDeps = Pick<PrepDeps, 'projectRoot' | 'series' | 'media'> & Partial<Pick<PrepDeps, 'store' | 'studio'>>;

/** The name prep.json keeps for a project file: its old place under `files/` (`prep/made/x.png` → `<root>/<id>/files/prep/made/x.png`). */
const projectFile = (root: string, projectId: string, path: string) => join(root, projectId, 'files', ...path.split('/'));

/** A file prep.json names, as one a tool can read: a project file wherever its bytes are (#124); anything else where it is. */
async function readable(deps: Pick<PrepDeps, 'projectRoot' | 'media'>, projectId: string, file: string, project?: Project | null): Promise<string | null> {
	const path = projectPathOfFile(deps.projectRoot, projectId, file);
	if (path) return deps.media.local(projectId, path, project);
	return stat(file).then((info) => (info.isFile() ? file : null), () => null);
}
export async function prepContext(deps: PrepContextDeps, project: Project) {
	const sourceId = project.production.story_plan?.prep_source_project_id;
	const source = sourceId && sourceId !== project.project_id ? await deps.store?.readProject(sourceId) : null;
	if (sourceId && !source) throw new Error('The reference project is unavailable; choose another reference project');
	const seriesId = project.series?.series_id ?? project.production.story_plan?.source?.series_id ?? source?.series?.series_id;
	const record = seriesId ? await deps.series.read(seriesId) : null;
	const inherited = source ? await readPrep(deps.projectRoot, source.project_id) : null;
	const scenes: PrepScene[] = project.series?.scenes ?? (project.production.story_plan?.sections.flatMap((section, number) => section.moments.map(moment => ({ page_id: moment.id, title: moment.title, number: number * 100, location: moment.location, characters: moment.characters }))) ?? []);
	return { source, record, inherited, scenes };
}

/** What a project's own Prep lists: the references its scenes or story beats name, its props and the entries added by hand. */
function ownEntries(scenes: PrepScene[], record: SeriesRecord | null, prep: PrepFile): PrepEntry[] {
	const entries = prepEntries(scenes, record?.references?.items ?? [], prep.props);
	for (const custom of prep.custom_entries ?? []) {
		if (entries.some(entry => (custom.reference_page_id && entry.key === custom.reference_page_id) || (entry.kind === custom.kind && sameName(entry.name, custom.name)))) continue;
		const page = custom.reference_page_id ?? null;
		entries.push({ key: page ?? `${custom.kind}:${custom.name}`, kind: custom.kind, name: custom.name, role: '', reference_page_id: page, scenes: [] });
	}
	return entries;
}

/**
 * The reference project's own list (TR110's characters, locations and props), read in place: a project that
 * reuses another's references lists all of them even before it has story beats of its own. Nothing is copied.
 */
async function referenceProjectEntries(deps: PrepContextDeps, source: Project, inherited: PrepFile | null): Promise<PrepEntry[]> {
	const seriesId = source.series?.series_id ?? source.production.story_plan?.source?.series_id;
	const record = seriesId ? await deps.series.read(seriesId) : null;
	const scenes: PrepScene[] = source.series?.scenes ?? (source.production.story_plan?.sections.flatMap((section, number) => section.moments.map(moment => ({ page_id: moment.id, title: moment.title, number: number * 100, location: moment.location, characters: moment.characters }))) ?? []);
	return ownEntries(scenes, record, inherited ?? await readPrep(deps.projectRoot, source.project_id)).map(entry => ({ ...entry, scenes: [] }));
}

/** Adds the entries `more` has that `entries` lacks (same key, or the same kind and name). */
function mergeEntries(entries: PrepEntry[], more: PrepEntry[]): PrepEntry[] {
	const same = (a: PrepEntry, b: PrepEntry) => a.key === b.key || (a.kind === b.kind && a.name.trim().toLowerCase() === b.name.trim().toLowerCase());
	const order = { character: 0, location: 1, prop: 2 } as const;
	return [...entries, ...more.filter(entry => !entries.some(have => same(have, entry)))].map((entry, i) => ({ entry, i })).sort((a, b) => order[a.entry.kind] - order[b.entry.kind] || a.i - b.i).map(({ entry }) => entry);
}

export async function prepView(deps: PrepContextDeps, project: Project): Promise<{ ok: true; items: PrepView[]; props: string[]; scenes: PrepScene[]; prep: PrepFile; reference_project: { project_id: string; title: string } | null } | Failure> {
	const { source, record, inherited, scenes } = await prepContext(deps, project);
	const prep = await withSourceCopies(deps, project, await readPrep(deps.projectRoot, project.project_id));
	const entries = source ? mergeEntries(ownEntries(scenes, record, prep), await referenceProjectEntries(deps, source, inherited)) : ownEntries(scenes, record, prep);
	const saved = (await deps.media.list(project.project_id, 'prep/made')).filter((file) => IMAGE_EXT.has(extname(file.name).toLowerCase())).map((file) => ({ id: file.name, made_at: file.at }));
	const items = entries.map((entry) => {
		const local = prep.entries[entry.key] ?? emptyState();
		// Reusing a show's reference includes its reviewed facts, not just its image.
		// A replacement image does not clear facts; local edits always take priority.
		const inheritedSpec = inherited?.entries[entry.key]?.spec;
		const stored = { ...local, spec: local.spec ?? (inheritedSpec ? { ...inheritedSpec, name: entry.name } : null) };
		const state = { ...stored, ...(project.production.story_plan && entry.kind !== 'prop' && !stored.workflow ? { workflow: { builder: entry.kind === 'character' ? 'castkit-v1' as const : 'scenecraft-v1' as const, stage: entry.kind === 'character' ? 'face_lock' as const : 'environment' as const, approved_source_url: null, confirmed: false } } : {}) };
		const file = entry.reference_page_id ? record?.reference_files?.[entry.reference_page_id] : undefined;
		// A reference renamed in Notion keeps the versions saved under its earlier names.
		const sheetNames = new Set([sheetFileName(entry.name), ...state.sheet_names, ...(state.result?.source_file ? [sheetNameOf(state.result.source_file)] : [])]);
		const versions = saved.filter(({ id }) => sheetNames.has(sheetNameOf(id))).map((version) => ({ ...version, made_at: state.made_times?.[version.id] ?? version.made_at })).sort((a, b) => b.made_at.localeCompare(a.made_at)).map((version) => ({ ...version, name: state.output_names?.[version.id], removed: state.removed_versions?.includes(version.id) ?? false, url: `/api/projects/${project.project_id}/files/prep/made/${encodeURIComponent(version.id)}`, outside: version.id.includes('-outside-'), current: state.result?.source_file ? basename(state.result.source_file) === version.id : false }));
		// Before version selection existed, landing always used the newest output.
		// Identify those legacy current files only when their save time is close
		// to (and before) the recorded landing time; otherwise leave it unknown.
		if (state.result && !state.result.source_file) {
			const landed = Date.parse(state.result.made_at);
			const legacy = versions.find((version) => { const delta = landed - Date.parse(version.made_at); return delta >= 0 && delta < 60_000; });
			if (legacy) legacy.current = true;
		}
		// The stamped filename stays stable for downstream references; the browser
		// must request fresh pixels whenever a different result lands there.
		const visible = state.result ? { ...state, result: { ...state.result, url: `${state.result.url.split('?')[0]}?v=${encodeURIComponent(state.result.made_at)}` } } : state;
		const inheritedResult = inherited?.entries[entry.key]?.result;
		return { entry, state: visible, versions, template: templateFor(entry.kind, state.sources.length > 0), current: inheritedResult ? { url: `${inheritedResult.url.split('?')[0]}?v=${encodeURIComponent(inheritedResult.made_at)}` } : file && record ? { url: `/api/series/${record.series_id}/references?page_id=${entry.reference_page_id}` } : null };
	});
	return { ok: true, items, props: prep.props, scenes, prep, reference_project: source ? { project_id: source.project_id, title: source.title } : null };
}

export async function findEntry(deps: PrepContextDeps, project: Project, key: string): Promise<{ ok: true; view: PrepView; record: SeriesRecord | null } | Failure> {
	const listed = await prepView(deps, project);
	if (!listed.ok) return listed;
	const view = listed.items.find((item) => item.entry.key === key);
	if (!view) return fail(404, 'That entry is not on the Prep list');
	return { ok: true, view, record: (await prepContext(deps, project)).record };
}

/**
 * Lists an entry in this project's Prep. The app adds one only through `addReference` (drift.ts), after its Notion
 * References page exists, and passes that page id: the entry is keyed by it, and any Prep work kept under the
 * entry's old `<kind>:<name>` key (an entry found in the story) moves with it.
 */
export async function addPrepEntry(deps: Pick<PrepDeps, 'projectRoot'>, projectId: string, kind: PrepKind, name: string, referencePageId?: string, formerNames: string[] = []): Promise<PrepFile> {
	const prep = await readPrep(deps.projectRoot, projectId);
	const clean = name.trim();
	// `formerNames`: the spellings it had in Prep before the operator settled its name (Drift 03), so its work moves with it.
	const names = [clean, ...formerNames];
	const same = (entry: { kind: PrepKind; name: string }) => entry.kind === kind && names.some((one) => sameName(entry.name, one));
	const custom = prep.custom_entries ?? [];
	if (!referencePageId) return custom.some(same) ? prep : writePrep(deps.projectRoot, projectId, { ...prep, custom_entries: [...custom, { kind, name: clean }] });
	const entries = { ...prep.entries };
	const oldKey = Object.keys(entries).find(key => key.startsWith(`${kind}:`) && same({ kind, name: key.slice(kind.length + 1) }));
	if (oldKey && !entries[referencePageId]) { entries[referencePageId] = entries[oldKey]; delete entries[oldKey]; }
	return writePrep(deps.projectRoot, projectId, { ...prep, entries, custom_entries: [...custom.filter(entry => !same(entry)), { kind, name: clean, reference_page_id: referencePageId }] });
}

export async function setPrepWorkflow(deps: PrepContextDeps, project: Project, key: string, input: { stage?: NonNullable<PrepState['workflow']>['stage']; approved_source_url?: string | null; confirm?: boolean }): Promise<{ ok: true; prep: PrepFile } | Failure> {
	const found = await findEntry(deps, project, key);
	if (!found.ok) return found;
	if (found.view.state.job) return fail(409, 'Wait for this reference generation to finish');
	const character = found.view.entry.kind === 'character';
	if (found.view.entry.kind === 'prop') return fail(400, 'Props use the existing prop workflow');
	const stage = input.stage ?? found.view.state.workflow?.stage ?? (character ? 'face_lock' : 'environment');
	if (character ? !['face_lock', 'outfit', 'sheet'].includes(stage) : !['environment', 'coverage'].includes(stage)) return fail(400, 'Choose a workflow for this kind of reference');
	const workflow: NonNullable<PrepState['workflow']> = { builder: character ? 'castkit-v1' : 'scenecraft-v1', stage, approved_source_url: input.approved_source_url === undefined ? found.view.state.workflow?.approved_source_url ?? null : input.approved_source_url, confirmed: false };
	const state = { ...found.view.state, workflow };
	if (input.confirm) { const issues = joeyPrerequisites(state); if (issues.length) return fail(400, issues.join('; ')); workflow.confirmed = true; }
	return { ok: true, prep: await update(deps.projectRoot, project.project_id, key, current => ({ ...current, workflow, prompt: null, prompt_edited: false })) };
}

export async function setSheetInputs(deps: PrepContextDeps, project: Project, key: string, input: CharacterSheetInputs): Promise<{ ok: true; prep: PrepFile } | Failure> {
	const found = await findEntry(deps, project, key);
	if (!found.ok) return found;
	if (found.view.state.job) return fail(409, 'Wait for this reference generation to finish');
	if (found.view.entry.kind !== 'character' || found.view.state.workflow?.stage !== 'sheet') return fail(400, 'Choose the character sheet step first');
	const sheet_inputs = characterSheetInputsSchema.parse(input);
	return { ok: true, prep: await update(deps.projectRoot, project.project_id, key, state => ({ ...state, sheet_inputs, workflow: { ...found.view.state.workflow!, confirmed: false }, prompt: null, prompt_edited: false })) };
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const safe = (text: string) => text.replace(/[^\w.-]+/g, '_').slice(0, 80);

/** Keep the prompt and references while choosing a different renderer. */
export async function setImageModel(deps: PrepDeps, project: Project, key: string, model: ImageModelId): Promise<{ ok: true; prep: PrepFile } | Failure> {
	const found = await findEntry(deps, project, key);
	if (!found.ok) return found;
	if (found.view.state.job) return fail(409, 'Wait for the current generation before changing its model');
	return { ok: true, prep: await update(deps.projectRoot, project.project_id, key, (state) => ({ ...state, image_model: model })) };
}

/** Choose an existing source as the body baseline, or explicitly design a body from facts. */
export async function setBodySource(deps: Pick<PrepDeps, 'projectRoot'>, projectId: string, key: string, url: string | null): Promise<{ ok: true; prep: PrepFile } | Failure> {
	const prep = await readPrep(deps.projectRoot, projectId);
	const state = prep.entries[key];
	if (!state) return fail(404, 'That Prep entry has no facts or sources yet');
	if (url && !state.sources.some((source) => source.url === url)) return fail(404, 'Choose a source image attached to this character');
	if (state.job) return fail(409, 'Wait for the current generation before changing its body reference');
	return { ok: true, prep: await update(deps.projectRoot, projectId, key, (current) => ({ ...current, body_source_url: url, prompt: null, prompt_edited: false })) };
}

/**
 * A source's `file` is a working copy of its studio-store object (#117): kept in the system temp folder, so it is
 * re-made from the store whenever this computer has none (another machine, a reboot).
 */
async function withSourceCopies(deps: Pick<PrepDeps, 'projectRoot' | 'media'> & Partial<Pick<PrepDeps, 'studio'>>, project: Project, prep: PrepFile): Promise<PrepFile> {
	// A source in the studio store (#117) or moved off this computer (#119) is read through a working copy.
	const copy = async (source: PrepState['sources'][number]) => {
		if (source.store_key) return { ...source, file: (await workingCopy({ studio: deps.studio ?? null }, { store_key: source.store_key, name: source.name }).catch(() => null)) ?? source.file };
		if (await stat(source.file).then((info) => info.isFile(), () => false)) return source;
		return { ...source, file: (await readable(deps, project.project_id, source.file, project).catch(() => null)) ?? source.file };
	};
	const entries = Object.fromEntries(await Promise.all(Object.entries(prep.entries).map(async ([key, state]) => [key, state.sources.length ? { ...state, sources: await Promise.all(state.sources.map(copy)) } : state] as const)));
	return { ...prep, entries };
}

const SOURCE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

/** A source image dropped onto an entry; it goes to the studio store (ADR 0016), never attached to shots. */
export async function addSource(deps: Pick<PrepDeps, 'projectRoot'> & Partial<Pick<PrepDeps, 'prepareReference' | 'studio' | 'testCopy'>>, projectId: string, key: string, input: { file_name: string; bytes: Uint8Array }): Promise<{ ok: true; prep: PrepFile } | Failure> {
	const ext = extname(input.file_name).toLowerCase();
	if (!IMAGE_EXT.has(ext)) return fail(400, 'A source image is a PNG, JPEG or WebP');
	// Into the studio store, never `files/` (ADR 0016, #124).
	if (!deps.studio) return fail(503, new NoStudioStoreError().message);
	const arrived = await storeArrival({ studio: deps.studio, test: deps.testCopy ?? true, probe: async () => ({}) }, { projectId, fileName: input.file_name, bytes: input.bytes, type: SOURCE_TYPES[ext] ?? 'image/png' });
	const file = (await workingCopy({ studio: deps.studio }, { store_key: arrived.store_key, name: input.file_name })) ?? '';
	if (file) await deps.prepareReference?.(file);
	return { ok: true, prep: await update(deps.projectRoot, projectId, key, (state) => withSource(state, { name: input.file_name.slice(0, 300), file: file || arrived.url, url: arrived.url, store_key: arrived.store_key, added_at: new Date().toISOString() })) };
}

const withSource = (state: PrepState, source: PrepState['sources'][number]): PrepState => ({
	...state, sources: [...state.sources, source].slice(-12),
	body_source_url: state.sources.slice(-11).some((entry) => entry.url === state.body_source_url) ? state.body_source_url : null,
	// The spec stays (Redraft is there for a fresh one); only the prompt goes, since it numbers the images.
	prompt: null, prompt_edited: false, ...(state.workflow ? { workflow: { ...state.workflow, confirmed: false } } : {})
});

/** Take one source image off an entry (an old copy under files/prep/sources is forgotten too); the spec stays, the prompt is rewritten. */
export async function removeSource(deps: Pick<PrepDeps, 'projectRoot' | 'media'>, projectId: string, key: string, url: string): Promise<{ ok: true; prep: PrepFile } | Failure> {
	const prep = await readPrep(deps.projectRoot, projectId);
	const source = prep.entries[key]?.sources.find((entry) => entry.url === url);
	if (!source) return fail(404, 'That source image is not on this entry');
	// A studio-store source's bytes stay (keys are content-addressed): its working copy goes, an old project file is forgotten.
	const path = source.store_key ? null : projectPathOfFile(deps.projectRoot, projectId, source.file);
	if (path) await deps.media.remove(projectId, path);
	else await rm(source.file, { force: true });
	return { ok: true, prep: await update(deps.projectRoot, projectId, key, (state) => ({ ...state, sources: state.sources.filter((entry) => entry.url !== url), body_source_url: state.body_source_url === url ? null : state.body_source_url, prompt: null, prompt_edited: false })) };
}

/** The current reference image (an old sheet) as a source image, so ONE SHOT remakes it to the standard. */
export async function useCurrentAsSource(deps: PrepContextDeps & Pick<PrepDeps, 'references'>, project: Project, key: string): Promise<{ ok: true; prep: PrepFile } | Failure> {
	const found = await findEntry(deps, project, key);
	if (!found.ok) return found;
	const context = await prepContext(deps, project);
	const inherited = context.inherited?.entries[key]?.result;
	if (inherited) {
		const file = await readable(deps, context.source?.project_id ?? project.project_id, inherited.file);
		if (!file) return fail(404, `${basename(inherited.file)} is not in the studio store or Review Room`);
		return addSource(deps, project.project_id, key, { file_name: basename(inherited.file), bytes: new Uint8Array(await readFile(file)) });
	}
	const pageId = found.view.entry.reference_page_id;
	const file = pageId ? found.record?.reference_files?.[pageId] : undefined;
	if (!file || !deps.references) return fail(404, 'There is no current reference image to use');
	const path = await cachedReference(deps.references, file);
	return addSource(deps, project.project_id, key, { file_name: file.file_name, bytes: new Uint8Array(await readFile(path)) });
}

// ---- the Agent: reference spec, then the prompt ----
async function skillSystem(builder?: PrepState['workflow']): Promise<string> {
	if (builder) return `You prepare reference images using Joey's ${builder.builder}. Follow the full skill. This app presents the pre-prompt check and obtains confirmation before writing; generation still requires its separate price approval. Use source images as identity/geometry authority. Do not invent missing facts. Character names are app metadata; image prompts follow the skill's visual-handle rules. The confirmed Bible and explicit owner notes override house defaults.\n\n${await readAgentSkill(builder.builder)}`;
	const [skill, templates, look, guide] = await Promise.all([
		readAgentSkill('oneshot-image-prompts'),
		readAgentSkill('oneshot-image-prompts', 'references/templates.md'),
		readAgentSkill('oneshot-image-prompts', 'references/house-look.md'),
		readPromptingGuide()
	]);
	return `You are the reference maker inside Creative Studio Pro. Follow this skill exactly; it is the one standard for every reference.\n\n${skill}\n\n# Templates\n\n${templates}\n\n# House look\n\n${look}\n\n${guide}`;
}

function entryContext(view: PrepView, project: Project, record: SeriesRecord | null): string {
	const scenes = (project.series?.scenes ?? []).filter((scene) => view.entry.scenes.some((s) => s.page_id === scene.page_id));
	const attached = renderSources(view.state);
	const mentions = scenes.map((scene) => {
		const text = [scene.summary, scene.story_beats].join('\n');
		const first = view.entry.name.split(/\s+/)[0];
		const lines = text.split('\n').filter((line) => line.includes(first)).slice(0, 4).join(' ');
		return `- ${scene.title} (${scene.location}): ${lines || scene.summary.slice(0, 300)}`;
	}).join('\n');
	const story = (project.production.story_plan?.source?.text ?? record?.story?.text ?? '').slice(0, 2500);
	return [
		`Reference: ${view.entry.name} (${view.entry.kind})${view.entry.role ? ` — ${view.entry.role}` : ''}`,
		`Template: ${view.template}`,
		`Source images attached to the render: ${attached.length ? attached.map((s, i) => `image ${i + 1} = ${s.name}`).join(', ') : 'none'}`,
		`The season (setting and look):\n${story}`,
		`Scenes in this episode that use it:\n${mentions || '(none listed)'}`
		, `This production's story and direction:\n${project.production.premise}`
	].join('\n\n');
}

function zPrompt(value: unknown): string {
	const prompt = typeof value === 'object' && value !== null && 'prompt' in value ? String(value.prompt).replace(/^\s*```[\w-]*\s*$/gm, '').trim() : '';
	if (prompt.length < 80 || prompt.length > 20_000) throw new Error('The reference writer returned an incomplete or oversized prompt');
	return prompt;
}

async function sourceImages(state: PrepState, sources = state.sources): Promise<ModelImage[]> {
	const out: ModelImage[] = [];
	for (const source of sources.slice(0, 6)) {
		const ext = extname(source.file).toLowerCase();
		try { out.push({ data: new Uint8Array(await readFile(source.file)), mediaType: ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg' }); } catch { /* a missing file is skipped */ }
	}
	return out;
}

/**
 * The Agent drafts the facts: for a character the identity and hand-off fields, for a place or prop a short note
 * on what it is. Never a description of the pictures; the operator's own notes are kept.
 */
export async function draftSpec(deps: PrepDeps, project: Project, key: string): Promise<{ ok: true; spec: ReferenceSpec; prep: PrepFile } | Failure> {
	const found = await findEntry(deps, project, key);
	if (!found.ok) return found;
	const client = await deps.agent(project);
	if (!client) return fail(503, 'No Agent model is set up for this project (Settings)');
	const { view } = found;
	const character = view.entry.kind === 'character';
	const ask = view.state.workflow ? `${entryContext(view, project, found.record)}\n\nExtract proposed design facts for the selected Joey workflow. Owner canon and supplied images take priority over skill defaults. Do not invent ages, heights, powers or visual identities. Leave unsupported identity fields empty or null; list unresolved design choices in notes for the owner to decide. Return JSON {name,kind,template,notes,identity:{sex,age,height_cm,build,face,eyes,hair,marks}}. Use the exact metadata name ${JSON.stringify(view.entry.name)}, kind ${view.entry.kind}, template ${view.template}. The name belongs to metadata, not the final image prompt.` : `${entryContext(view, project, found.record)}\n\nDraft the FACTS this reference is made from: only what the pictures cannot say. Do not describe the pictures; the prompt writer looks at them itself. Return only JSON:\n{"name": "${view.entry.name}", "kind": "${view.entry.kind}", "template": "${view.template}"${character ? IDENTITY_FIELDS : ', "notes": "two or three plain sentences: what this place or thing is in the story, its era and where it stands; sizes in metres"'}}\nUse the exact name as given. Never use the word "neon".${character ? IDENTITY_RULES : ''}`;
	const parse = (value: unknown) => {
		const spec = referenceSpecSchema.parse(value);
		if (!character && !spec.notes.trim()) throw new Error('Return non-empty location or prop facts in notes; an empty answer is not a completed draft');
		const notes = character && !view.state.workflow ? (view.state.spec?.notes ?? '') : spec.notes;
		return { ...spec, notes, description: '', must_hold: [], from_sources: '', name: view.entry.name, kind: view.entry.kind, template: view.template as ReferenceSpec['template'] };
	};
	const system = await skillSystem(view.state.workflow);
	const images = await sourceImages(view.state);
	let spec: ReferenceSpec;
	try { spec = await generateStructured(client, { system, prompt: ask, images, maxOutputTokens: 1600, timeoutMs: 120_000 }, parse); }
	catch (cause) {
		// A text-only model refuses images: draft from the names and Notion alone.
		if (!images.length) throw cause;
		spec = await generateStructured(client, { system, prompt: ask, maxOutputTokens: 1600, timeoutMs: 120_000 }, parse);
	}
	const prep = await update(deps.projectRoot, project.project_id, key, (state) => ({ ...state, spec, spec_approved_at: null, prompt: null, prompt_edited: false }));
	return { ok: true, spec, prep };
}

/** For a character spec drafted before identity fields existed: the Agent fills age, height and the hand-off parts, the rest stays. */
export async function fillIdentity(deps: PrepDeps, project: Project, key: string): Promise<{ ok: true; spec: ReferenceSpec; prep: PrepFile } | Failure> {
	const found = await findEntry(deps, project, key);
	if (!found.ok) return found;
	const { view } = found;
	if (view.entry.kind !== 'character' || !view.state.spec) return fail(400, 'Fill identity is for a character with a spec');
	const client = await deps.agent(project);
	if (!client) return fail(503, 'No Agent model is set up for this project (Settings)');
	const ask = `${entryContext(view, project, found.record)}\n\nTHE CURRENT REFERENCE SPEC (keep it; only add what is missing):\n${JSON.stringify(view.state.spec, null, 2)}\n\nFill in this character's identity and hand-off fields. Return only JSON: {${IDENTITY_FIELDS.slice(2)}}${IDENTITY_RULES}`;
	const filled = await generateStructured(client, { system: await skillSystem(), prompt: ask, images: await sourceImages(view.state), maxOutputTokens: 1200, timeoutMs: 120_000 }, (value) =>
		referenceSpecSchema.pick({ identity: true, owned_element: true, owned_colour: true, powers: true, ownership_lock: true }).parse(value));
	const spec = referenceSpecSchema.parse({ ...view.state.spec, ...filled });
	const prep = await update(deps.projectRoot, project.project_id, key, (state) => ({ ...state, spec, spec_approved_at: null, prompt: null, prompt_edited: false }));
	return { ok: true, spec, prep };
}

/** The operator's edits to the spec, and their approval (approving clears an old prompt). */
export async function saveSpec(deps: Pick<PrepDeps, 'projectRoot' | 'series' | 'media'>, project: Project, key: string, input: { spec: ReferenceSpec; approve: boolean }): Promise<{ ok: true; prep: PrepFile } | Failure> {
	const found = await findEntry(deps, project, key);
	if (!found.ok) return found;
	const spec = referenceSpecSchema.parse({ ...input.spec, name: found.view.entry.name, kind: found.view.entry.kind, template: found.view.template });
	const prep = await update(deps.projectRoot, project.project_id, key, (state) => ({ ...state, spec, spec_approved_at: input.approve ? new Date().toISOString() : null, prompt: null, prompt_edited: false, ...(state.workflow ? { workflow: { ...state.workflow, confirmed: false } } : {}) }));
	return { ok: true, prep };
}

/** The identity and hand-off fields a character spec carries (ONE SHOT settings-and-qc.md, File 11). */
const IDENTITY_FIELDS = ', "identity": {"sex": "male|female|…", "age": 19, "height_cm": 178, "build": "lean wiry free-runner", "face": "the face in one clause", "eyes": "amber eyes", "hair": "bleached platinum curls", "marks": "two silver lower-lip rings"}, "owned_element": "what supernatural element is theirs, or empty", "owned_colour": {"name": "amber", "hex": "#D98A2B"}, "powers": ["named powers, stable names"], "ownership_lock": "one sentence: how the element shows physically and what it is never mistaken for"';
/** How the writer splits the attached images (ONE SHOT settings-and-qc: every reference image gets exactly one job, named). */
const IMAGE_JOBS = 'Image 1 is the one reference attached (one reference beats several): name its job in the prompt as "Image 1 controls …", and say plainly what to keep from it and what to fix or change. Take no background, weather or light from it.';
const IDENTITY_RULES = '\nEvery character has an age and a height in centimetres: take them from the story, a data card on a source image, or the build you can see; never leave them out. Write face, eyes, hair and marks as short clauses, the way the CHARACTER hand-off line reads.';

/** The look sections every character sheet prompt carries (oneshot-image-prompts output format). */
export const SHEET_SECTIONS = ['GRADE', 'CAMERA', 'REALISM', 'LOCKS', 'AVOID'] as const;

/** QC on a reference prompt before the approval card (V1S-374). */
export function prepQc(prompt: string, view: PrepView): string[] {
	const words = needsCleanWording(view.state.image_model) ? highFrequencyWords(prompt) : [];
	const wording = words.length ? [`${IMAGE_MODELS[view.state.image_model].label} comes back splotchy with high-frequency wording: take out ${words.map((word) => `"${word}"`).join(', ')} (they may only appear under AVOID)`] : [];
	if (view.state.workflow) return [...joeyPromptIssues(prompt, view.state), ...wording];
	const out: string[] = [...wording];
	const attached = renderSources(view.state);
	const preserveBody = !!view.state.body_source_url;
	if (!prompt.includes(view.entry.name)) out.push(`The prompt must call it by its exact name, "${view.entry.name}"`);
	if (/\bneon\b/i.test(prompt)) out.push('The prompt uses the word "neon"; describe the light another way');
	if (view.entry.kind === 'character' && !/straight-on|face square to the camera/i.test(prompt)) out.push('The first panel must be a straight-on, forward-facing face close-up (the T1 wording)');
	if (view.entry.kind === 'character' && /three-quarter[^.]*first panel|first panel[^.]*three-quarter/i.test(prompt)) out.push('The first panel is three-quarter; it must face the camera');
	if (view.entry.kind === 'character' && !/(near-)?white seamless|white cyclorama|white studio backdrop/i.test(prompt)) out.push('A character sheet sits on the near-white seamless studio backdrop, the same for the whole cast');
	if (view.entry.kind === 'character' && view.state.spec) {
		const gaps = identityGaps(view.state.spec, preserveBody);
		if (gaps.length) out.push(`Fill in the character's ${gaps.join(', ')} in the spec first (Fill identity, or type them in)`);
		const line = handOffLine(view.state.spec, preserveBody);
		if (!gaps.length && !prompt.includes(line)) out.push('The prompt must end with the CHARACTER hand-off line exactly as the spec builds it');
	}
	if (view.entry.kind === 'character') {
		// Everything but the AVOID line: those words may appear there as things to avoid.
		const said = saidOutsideAvoid(prompt);
		if (/black[- ]and[- ]white|monochrome|greyscale|grayscale|desaturat|faded|washed[- ]out/i.test(said)) out.push('The sheet must be in full natural colour like the rest of the cast; take out "monochrome", "desaturated", "faded" or "black and white" (they may only appear under AVOID)');
		if (!/^\s*\**AVOID\**\s*:.*\bfangs?\b/im.test(prompt)) out.push('Fangs must be listed under AVOID: no vampire teeth on any sheet');
		if (preserveBody) {
			if (/\b\d+(?:\.\d+)?\s*(?:cm|m|metres?|meters?)\b|\b(?:tall|skinny|slim|slender|petite|lean|athletic|muscular|curvy|voluptuous|long-legged)\b/i.test(said)) out.push('A body reference is selected: remove height, build and figure descriptions; match its body shape and proportions exactly');
			if (!/match[^.\n]*body[^.\n]*proportions[^.\n]*exactly|body shape and proportions exactly as reference/i.test(prompt)) out.push('Tell the model to match the original body shape and proportions exactly');
		} else if (!/\b\d{2,3}\s?cm\b/i.test(prompt)) out.push('State the character\'s true height in cm so the full-body panels keep natural proportions');
		if (/\b\d['’]\s?\d{1,2}(["”]|''|\s?in\b)|\b\d+\s?(feet|foot|ft|inch(es)?)\b|\b\d+(?:\.\d+)?\s*(?:m|metres?|meters?)\b/i.test(prompt)) out.push('Height must be in cm only: take out metres, feet and inches');
		if (!/collarbones?/i.test(prompt)) out.push('The frontal full-body panel is cropped at the collarbones (House Rule #1)');
	}
	// The skill's look blocks, each as its own labelled section, so every sheet says how it should look.
	if (view.entry.kind === 'character') for (const section of SHEET_SECTIONS) if (!new RegExp(`^\\s*\\**${section}\\**\\s*:`, 'mi').test(prompt)) out.push(`The ${section} section is missing ("${section}: …" on its own line)`);
	for (const [i, source] of attached.entries()) if (!new RegExp(`\\bimage ${i + 1}\\b`, 'i').test(prompt)) { out.push(`Source image ${i + 1} (${source.name}) is attached but the prompt never names "image ${i + 1}"`); break; }
	if (attached.length > 1 && !/\bimage \d+ controls\b/i.test(prompt)) out.push('Give each attached image its one job in the prompt ("Image N controls …")');
	return out;
}

/** The facts the writer gets: identity and hand-off fields for a character, notes for a place or prop. */
function factsText(spec: ReferenceSpec, preserveBody = false): string {
	if (spec.kind !== 'character') return `NOTES: ${notesOf(spec)}`;
	const id = spec.identity;
	return [
		`IDENTITY: ${[id?.sex, id?.age ? `${id.age}` : '', !preserveBody && id?.height_cm ? `${id.height_cm} cm` : '', preserveBody ? '' : id?.build].filter(Boolean).join(', ')}`,
		id?.face || id?.eyes || id?.hair || id?.marks ? `FACE, EYES, HAIR, MARKS (as the story has them; the pictures win on looks): ${[id?.face, id?.eyes, id?.hair, id?.marks].filter(Boolean).join('; ')}` : '',
		spec.owned_element ? `OWNED ELEMENT: ${spec.owned_element}` : '',
		spec.owned_colour?.hex ? `OWNED COLOUR: ${spec.owned_colour.name} ${spec.owned_colour.hex}` : '',
		spec.powers.length ? `POWERS: ${spec.powers.join(', ')}` : '',
		spec.ownership_lock ? `LOCK: ${spec.ownership_lock}` : '',
		spec.notes ? `THE OPERATOR'S NOTES (these override the pictures): ${spec.notes}` : ''
	].filter(Boolean).join('\n');
}

/**
 * The prompt in one pass, as the skill would write it: the skill, the source images themselves (in order) and the
 * facts. The writer gives each image its job; the QC repairs it; then the price card is the approval.
 */
export async function writePrompt(deps: PrepDeps, project: Project, key: string): Promise<{ ok: true; prep: PrepFile } | Failure> {
	const found = await findEntry(deps, project, key);
	if (!found.ok) return found;
	const { view } = found;
	if (view.state.workflow) {
		const gaps = joeyPrerequisites(view.state);
		if (!view.state.workflow.confirmed) gaps.push('Confirm the pre-prompt check first');
		if (gaps.length) return fail(400, gaps.join('; '));
		if (view.state.workflow.builder === 'castkit-v1' && view.state.workflow.stage === 'sheet') {
			const prompt = fillCharacterSheet(await readAgentSkill('castkit-v1', 'references/character-sheet.txt'), view.state.sheet_inputs!);
			return { ok: true, prep: await update(deps.projectRoot, project.project_id, key, state => ({ ...state, workflow: view.state.workflow, prompt, prompt_edited: false })) };
		}
		const client = await deps.agent(project);
		if (!client) return fail(503, 'No Agent model is configured');
		const { workflow, spec, sources } = view.state;
		const attached = renderSources(view.state);
		const cleanWording = needsCleanWording(view.state.image_model);
		const references = attached.length
			? `Attached to the render, in order:\n${attached.map((source, i) => `${i + 1}: ${source.name}${source.url === workflow.approved_source_url ? ' (approved predecessor)' : ''}`).join('\n')}`
			: `Nothing is attached to the render: it is text only (a location prompt works best with no reference), so describe the place fully in words.${sources.length ? ` The sources are shown to you only to look at:\n${sources.map((source, i) => `${i + 1}: ${source.name}`).join('\n')}` : ''}`;
		const finish = cleanWording ? `\nThe render is ${IMAGE_MODELS[view.state.image_model].label}. ${WORDING_26} This overrides the skill's finish lines and contrast doctrine: keep their lens, film rendition, lifted blacks and low contrast, but write no grain and no micro contrast or razor texture.` : '';
		const ask = `Write the full image prompt for the confirmed ${workflow.stage} task. Return JSON only {"prompt":"the whole prompt"}. Follow the skill's complete structure and verbatim closes. Do not put names, image tags, aspect ratios or ages in the image prompt. Metadata names remain outside it. Do not append the older ONE SHOT hand-off line. Render photoreal unless the owner explicitly requests animation.${finish}\nFacts:\n${JSON.stringify(spec)}\nApproved predecessor reference: ${workflow.approved_source_url ?? 'none required at this station'}\n${references}\nProduction context:\n${entryContext(view, project, found.record)}`;
		const system = await skillSystem(workflow);
		const images = await sourceImages(view.state);
		const write = async (text: string) => { const prompt = await generateStructured(client, { system, prompt: text, images, maxOutputTokens: 6000, timeoutMs: 180_000 }, value => zPrompt(value)); return cleanWording ? soften26(prompt) : prompt; };
		let prompt = await write(ask);
		let issues = prepQc(prompt, view);
		for (let round = 0; issues.length && round < 2; round++, issues = prepQc(prompt, view)) prompt = await write(`${ask}\n\nYOUR PROMPT:\n${prompt}\n\nTHE QC FOUND (fix every one, change nothing else):\n${issues.map((issue) => `- ${issue}`).join('\n')}\n\nReturn JSON only {"prompt":"the whole corrected prompt"}`);
		if (issues.length) return fail(422, 'The reference prompt needs correction', issues);
		return { ok: true, prep: await update(deps.projectRoot, project.project_id, key, state => ({ ...state, workflow, prompt, prompt_edited: false })) };
	}
	const preserveBody = view.entry.kind === 'character' && !!view.state.body_source_url;
	const attached = renderSources(view.state);
	const bodyIndex = attached.findIndex((source) => source.url === view.state.body_source_url) + 1;
	if (preserveBody && !bodyIndex) return fail(400, 'The selected body reference is no longer attached');
	const gaps = factsGaps(view.state.spec, view.entry.kind, preserveBody);
	if (!view.state.spec || gaps.length) return fail(400, `Fill in ${gaps.join(', ')} first`);
	const bodyInstructions = preserveBody
		? `BODY REFERENCE: image ${bodyIndex} is the sole body baseline. Match the body shape and proportions exactly like image ${bodyIndex}. Do not describe height, weight, build, figure, muscle, limb lengths or body ratios anywhere in the prompt, including SUBJECT and the CHARACTER hand-off. Do not read or repeat physique labels from text printed on the reference. Keep the front figure at full-person scale and its original vertical placement; omit the head above the collarbones without enlarging the body or moving it upward to fill the panel. Leave empty background above the shoulders. Use a shared full-person scale and foot baseline for front and rear as layout only; the original source controls anatomy. The generated rear is never the baseline. This rule overrides any body descriptions or zoom-to-fill instructions in the skill, story, notes or other images.`
		: 'NO BODY REFERENCE: the attached images, if any, control the face or wardrobe only. Create a detailed coherent body from the facts: height in centimetres, build and natural proportions. Use the same full-person scale and foot baseline for front and rear; omit the front head above the collarbones without enlarging or moving the body upward, leaving empty background above the shoulders. Do not pretend an unseen body is being preserved.';
	const client = await deps.agent(project);
	if (!client) return fail(503, 'No Agent model is set up for this project (Settings)');
	const ask = `${entryContext(view, project, found.record)}\n\nTHE FACTS (what the pictures cannot say):\n${factsText(view.state.spec, preserveBody)}\n\nWrite the finished image prompt with template ${view.template}, exactly as the skill's output format says, for ${IMAGE_MODELS[view.state.image_model].label} at 2K${'quality' in IMAGE_MODELS[view.state.image_model] ? ', high quality' : ''}. Call it by its exact name. ${attached.length ? `${attached.length} source image${attached.length > 1 ? 's are' : ' is'} attached, in this order: ${attached.map((s, i) => `image ${i + 1}`).join(', ')}; refer to ${attached.length > 1 ? 'them as "image 1", "image 2"…' : 'it as "image 1"'} exactly. ${IMAGE_JOBS}` : 'No images are attached.'}${view.entry.kind === 'character' ? ` The first (left) panel is the straight-on face close-up: face square to the camera, looking into the lens, never three-quarter. Every character sheet sits on the house near-white seamless studio backdrop, the same for the whole cast: never a location, a night exterior or a dark studio (the season look is for shots, not sheets). Give the look as its own labelled sections, each on its own line: GRADE:, CAMERA:, REALISM:, LOCKS: and AVOID:. GRADE is muted natural colour like the rest of the cast: true skin tones and real clothing colours, gently muted. ${bodyInstructions} Mouth closed. Keep AVOID short; it lists fangs and leg lengthening. The SUBJECT takes age from the facts and its looks from the images. When a body reference is selected, omit all body descriptions and measurements. End the prompt with this CHARACTER hand-off line, word for word, on its own line: ${handOffLine(view.state.spec, preserveBody)}` : ''} Never use the word "neon", not even in the AVOID line.${needsCleanWording(view.state.image_model) ? ` ${WORDING_26} This overrides any grain or micro-detail line in the skill or the house look.` : ''} Return only JSON: {"prompt": "the whole prompt"}`;
	const system = await skillSystem();
	const parse = (value: unknown) => {
		// The skill's output format puts the prompt in a "copy box"; the fences are not part of the prompt.
		const text = String((value as { prompt?: unknown })?.prompt ?? '').replace(/^\s*```[\w-]*\s*$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
		if (text.length < 80) throw new Error('prompt: too short');
		return { prompt: needsCleanWording(view.state.image_model) ? soften26(text) : text };
	};
	// The writer sees the images themselves: that is how it gives each one its job.
	const images = await sourceImages(view.state, attached);
	let { prompt } = await generateStructured(client, { system, prompt: ask, images, maxOutputTokens: 3000, timeoutMs: 180_000 }, parse);
	// The QC runs before the operator sees the card; the Agent fixes what it finds itself (up to two rounds).
	for (let round = 0, issues = prepQc(prompt, view); issues.length && round < 2; round++, issues = prepQc(prompt, view)) {
		const repair = `${ask}\n\nYOUR PROMPT:\n${prompt}\n\nTHE QC FOUND (fix every one, change nothing else):\n${issues.map((issue) => `- ${issue}`).join('\n')}\n\nReturn only JSON: {"prompt": "the whole corrected prompt"}`;
		({ prompt } = await generateStructured(client, { system, prompt: repair, images, maxOutputTokens: 3000, timeoutMs: 180_000 }, parse));
	}
	const prep = await update(deps.projectRoot, project.project_id, key, (state) => ({ ...state, prompt, prompt_edited: false }));
	return { ok: true, prep };
}

/** A hand edit of the prompt; kept and marked. */
export async function editPrompt(deps: Pick<PrepDeps, 'projectRoot'>, projectId: string, key: string, prompt: string): Promise<PrepFile> {
	return update(deps.projectRoot, projectId, key, (state) => ({ ...state, prompt: prompt.trim().slice(0, 20_000), prompt_edited: true }));
}

// ---- make it: approval card, send, settle ----
const ASPECTS = new Set(['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16', '21:9', '4:5', '5:4']);
/** The skill's output ends with a SETTINGS line naming the aspect ("ChatGPT Image 2.6, 3:2 landscape"); else the kind's default. */
export function aspectOf(prompt: string | null, kind: PrepView['entry']['kind']): string {
	// Every character sheet is 16:9, so the drawer's headshot (the left third) is the same frame for everyone.
	if (kind === 'character') return '16:9';
	const named = prompt?.match(/^SETTINGS:[^\n]*?\b(\d{1,2}:\d{1,2})\b/m)?.[1];
	return named && ASPECTS.has(named) ? named : prepAspect(kind);
}
/**
 * What a render attaches (V1S-522). One reference, even a poor one, plus a prompt saying what to fix beats several:
 * the approved predecessor or the chosen body reference, else the first source. A Scenecraft environment master is
 * text only (the sources stay in Prep to look at). The Castkit sheet keeps its fixed identity + wardrobe pair.
 */
export function renderSources(state: PrepState): PrepState['sources'] {
	const flow = state.workflow;
	const find = (url: string | null | undefined) => state.sources.filter((source) => source.url === url);
	if (flow?.builder === 'castkit-v1' && flow.stage === 'sheet') return [flow.approved_source_url, state.sheet_inputs?.wardrobe_source_url].flatMap(url => find(url));
	if (flow?.builder === 'scenecraft-v1' && flow.stage === 'environment') return [];
	const chosen = flow ? find(flow.approved_source_url) : find(state.body_source_url);
	return (chosen.length ? chosen : state.sources).slice(0, 1);
}
const stillInput = (view: PrepView) => ({
	model: view.state.image_model,
	prompt: view.state.prompt ?? '',
	attached: renderSources(view.state).map((source, i) => ({ name: `${view.entry.name} — source image ${i + 1} (${source.name})`, file: source.file, url: source.url })),
	aspect_ratio: view.state.workflow?.builder === 'castkit-v1' && view.state.workflow.stage !== 'sheet' ? '3:4' : aspectOf(view.state.prompt, view.entry.kind),
	blocked: view.state.prompt ? prepQc(view.state.prompt, view) : ['Write the prompt first']
});

async function fixedSheetProblems(view: PrepView): Promise<string[]> {
	if (view.state.workflow?.builder !== 'castkit-v1' || view.state.workflow.stage !== 'sheet') return [];
	try {
		const expected = fillCharacterSheet(await readAgentSkill('castkit-v1', 'references/character-sheet.txt'), view.state.sheet_inputs!);
		return view.state.prompt === expected ? [] : ['Rebuild the sheet prompt from the fixed template before pricing or sending'];
	} catch (cause) { return [cause instanceof Error ? cause.message : 'Complete the fixed template fields']; }
}

export async function quotePrep(deps: PrepDeps, project: Project, key: string): Promise<{ ok: true; approval: StillApproval } | Failure> {
	const found = await findEntry(deps, project, key);
	if (!found.ok) return found;
	const input = stillInput(found.view);
	return { ok: true, approval: await quoteStill(deps, project, { ...input, blocked: [...input.blocked, ...await fixedSheetProblems(found.view)] }) };
}

export async function sendPrep(deps: PrepDeps, project: Project, key: string, approved: { approval_key: string; confirmed_credits: number }): Promise<{ ok: true; job_id: string; prep: PrepFile } | Failure> {
	const found = await findEntry(deps, project, key);
	if (!found.ok) return found;
	const input = stillInput(found.view);
	const sent = await sendStill(deps, { ...input, blocked: [...input.blocked, ...await fixedSheetProblems(found.view)], project_id: project.project_id, purpose: 'reference', ...approved });
	if (!sent.ok) return sent;
	const prep = await update(deps.projectRoot, project.project_id, key, (state) => ({ ...state, job: { job_id: sent.job_id, sent_at: new Date().toISOString() } }));
	return { ok: true, job_id: sent.job_id, prep };
}

/** The app printed the exact name on the sheet itself, so it ticks Name on sheet (ADR 0005); answers a note when Notion refused. */
async function tickNameOnSheet(deps: PrepDeps, seriesId: string, pageId: string, name: string): Promise<string> {
	if (!deps.notion) return '';
	try {
		await deps.notion.updatePage(pageId, { 'Name on sheet': { checkbox: true }, 'File name': { rich_text: [{ type: 'text', text: { content: `${name}.png` } }] } });
		await deps.series.update(seriesId, (record) => (record.references ? { ...record, references: { ...record.references, items: record.references.items.map((item) => (item.page_id === pageId ? { ...item, name_on_sheet: true, file_name: `${name}.png` } : item)) } } : record));
		return '';
	} catch (cause) { return `In the drawer; Notion's Name on sheet could not be ticked: ${cause instanceof Error ? cause.message : 'Notion refused'}`; }
}

/** #125: the project's landed sheets that are not in Review Room, for Prep's bar. */
export async function prepUnsent(deps: PrepContextDeps, project: Project, items: PrepView[]): Promise<UnsentSheet[]> {
	const { record } = await prepContext(deps, project);
	const entries = items.map((item) => ({ key: item.entry.key, kind: item.entry.kind, name: item.entry.name, reference_page_id: item.entry.reference_page_id, result: item.state.result }));
	return sheetsNotInReviewRoom(entries, record?.reference_files, !!record);
}

/**
 * #125: send a landed sheet that never reached Review Room (its upload failed, or its sheet there is gone) as its
 * reference's current sheet, the way landing does; nothing is rendered or spent. The stamped sheet goes as it is.
 */
export async function sendLandedSheet(deps: PrepDeps, project: Project, key: string): Promise<{ ok: true; prep: PrepFile } | Failure> {
	const found = await findEntry(deps, project, key);
	if (!found.ok) return found;
	const { entry, state } = found.view;
	const result = state.result;
	if (!result) return fail(400, `${entry.name} has no sheet in Prep to send`);
	const { record } = await prepContext(deps, project);
	if (!record) return fail(409, 'This project is not part of a series, so its sheets stay in Prep');
	if (!entry.reference_page_id) return fail(409, `${entry.name} has no Notion reference yet; add it to Notion first`);
	if (!deps.references) return fail(503, 'Review Room is not configured here');
	const local = await readable(deps, project.project_id, result.file, project);
	if (!local) return fail(404, `${entry.name}'s sheet is not in the studio store or Review Room`);
	const full = result.source_file ? await readable(deps, project.project_id, result.source_file, project) : null;
	const name = sheetFileName(entry.name);
	const sent = await uploadReference(deps.references, record.series_id, { page_id: entry.reference_page_id, file_name: `${name}.png`, bytes: new Uint8Array(await readFile(local)), full_size: full ?? local });
	if (!sent.ok) {
		await update(deps.projectRoot, project.project_id, key, (now) => (now.result ? { ...now, result: { ...now.result, note: sent.message } } : now));
		return fail(sent.status, sent.message);
	}
	const note = await tickNameOnSheet(deps, record.series_id, entry.reference_page_id, name);
	const prep = await update(deps.projectRoot, project.project_id, key, (now) => (now.result ? { ...now, result: { ...now.result, uploaded: true, note } } : now));
	await mirrorPrepEntry(deps, project, key).then((done) => { if (!done.ok || done.failed.length) console.warn(`[prep] ${entry.name}: ${done.ok ? done.failed.map((f) => `${f.name}: ${f.message}`).join('; ') : done.message}`); }, (cause) => console.warn(`[prep] ${entry.name}: ${cause instanceof Error ? cause.message : cause}`));
	return { ok: true, prep };
}

/**
 * Land a finished sheet: stamp its exact name, upload it to `_References`, tick Name on sheet in Notion. `file` is the
 * saved version as prep.json names it (`<project>/files/prep/made/…`); the stamped sheet becomes the project file
 * `prep/references/<name>.png` in the studio store (#124), made in a temporary folder that is removed after.
 */
async function land(deps: PrepDeps, project: Project, view: PrepView, file: string, outside: boolean): Promise<PrepFile> {
	const local = await readable(deps, project.project_id, file);
	if (!local) throw new Error(`${basename(file)} is not in the studio store or Review Room`);
	const work = await mkdtemp(join(tmpdir(), 'csp-prep-land-'));
	try { return await landFrom(deps, project, view, file, local, work, outside); }
	finally { await rm(work, { recursive: true, force: true }); }
}

async function landFrom(deps: PrepDeps, project: Project, view: PrepView, file: string, local: string, work: string, outside: boolean): Promise<PrepFile> {
	const name = sheetFileName(view.entry.name);
	// #120: the series this project reaches, found the way Prep lists it (an episode's own, or a trailer's story
	// source or reference project), so a trailer's sheet takes the same path as an episode's.
	const { record } = await prepContext(deps, project);
	const seriesId = record?.series_id ?? null;
	const normalize = view.entry.kind !== 'prop' ? deps.normalizeSheet : undefined;
	const output = join(work, `${name}${seriesId || normalize ? '.png' : extname(file)}`);
	let stamped: string;
	if (seriesId) stamped = await deps.stamp(local, view.entry.name, output);
	else if (normalize) stamped = await normalize(local, output);
	else { await copyFile(local, output); stamped = output; }
	if (seriesId && normalize) stamped = await normalize(stamped, stamped);
	const put = await deps.media.put(project.project_id, `prep/references/${basename(stamped)}`, new Uint8Array(await readFile(stamped)));
	await deps.prepareReference?.(put.file);
	await deps.prepareReference?.(local);
	const url = put.url;
	let uploaded = false;
	let note = '';
	const pageId = view.entry.reference_page_id;
	if (!seriesId) note = 'Saved to this project’s Prep. The source project’s reference remains unchanged.';
	else if (!pageId) note = `Add a "${view.entry.name}" row to the series' References in Notion (Kind ${view.entry.kind}) and re-sync; then attach this sheet to put it in the drawer.`;
	else if (!deps.references) note = 'Review Room is not configured, so the sheet stays here.';
	else {
		const result = await uploadReference(deps.references, seriesId, { page_id: pageId, file_name: `${name}.png`, bytes: new Uint8Array(await readFile(stamped)), full_size: local });
		if (!result.ok) note = result.message;
		else {
			uploaded = true;
			note = await tickNameOnSheet(deps, seriesId, pageId, name);
		}
	}
	const bodySource = view.state.sources.find((source) => source.url === view.state.body_source_url);
	const scale = view.entry.kind === 'character' && bodySource && !view.state.workflow ? await checkScale(deps, project, view, stamped, bodySource.file) : undefined;
	const landed = await update(deps.projectRoot, project.project_id, view.entry.key, (state) => ({ ...state, job: null, sheet_names: [...new Set([...state.sheet_names, sheetNameOf(file)])].slice(-20), result: { file: projectFile(deps.projectRoot, project.project_id, `prep/references/${basename(stamped)}`), source_file: file, url, made_at: new Date().toISOString(), outside, uploaded, note, ...(scale ? { scale } : {}), ...(!outside && state.job ? { job_id: state.job.job_id } : {}) } }));
	// #120: the entry's other kept sheets follow as versions; a failure here never undoes the landing.
	if (uploaded) await mirrorPrepEntry(deps, project, view.entry.key).then((done) => { if (!done.ok || done.failed.length) console.warn(`[prep] ${view.entry.name}: ${done.ok ? done.failed.map((f) => `${f.name}: ${f.message}`).join('; ') : done.message}`); }, (cause) => console.warn(`[prep] ${view.entry.name}: ${cause instanceof Error ? cause.message : cause}`));
	return landed;
}

/**
 * #120: Review Room mirrors this entry's sheets: every sheet kept here (not removed) is a version of its reference,
 * the current one current, and a removed one deleted there. Needs the series' Notion page and its current sheet sent.
 */
export async function mirrorPrepEntry(deps: PrepDeps, project: Project, key: string): Promise<Awaited<ReturnType<typeof mirrorReferenceVersions>>> {
	if (!deps.references) return fail(503, 'Review Room is not configured here');
	const found = await findEntry(deps, project, key);
	if (!found.ok) return found;
	const { record } = await prepContext(deps, project);
	const pageId = found.view.entry.reference_page_id;
	if (!record || !pageId) return fail(409, `${found.view.entry.name} has no Notion reference in a series`);
	const kept = await Promise.all(found.view.versions.filter((version) => !version.removed && !version.current).map(async (version) => ({ id: version.id, file: (await deps.media.local(project.project_id, `prep/made/${version.id}`)) ?? projectFile(deps.projectRoot, project.project_id, `prep/made/${version.id}`), name: version.name ?? version.id })));
	return mirrorReferenceVersions(deps.references, record.series_id, pageId, kept);
}

/** #120: the same for every entry of the project that has a sheet in Review Room. */
export async function mirrorPrep(deps: PrepDeps, project: Project): Promise<{ ok: true; results: Array<{ name: string; code?: string; sent: string[]; deleted: number[]; failed: Array<{ name: string; message: string }>; message?: string }> } | Failure> {
	const listed = await prepView(deps, project);
	if (!listed.ok) return listed;
	const { record } = await prepContext(deps, project);
	const results = [];
	for (const item of listed.items) {
		const page = item.entry.reference_page_id;
		if (!page || !record?.reference_files?.[page]) continue;
		const done = await mirrorPrepEntry(deps, project, item.entry.key);
		results.push(done.ok ? { name: item.entry.name, code: done.code, sent: done.sent, deleted: done.deleted, failed: done.failed } : { name: item.entry.name, sent: [], deleted: [], failed: [], message: done.message });
	}
	return { ok: true, results };
}

/** Reuse an existing saved output without generating or deleting anything. */
export async function usePrepVersion(deps: PrepDeps, project: Project, key: string, versionId: string): Promise<{ ok: true; prep: PrepFile } | Failure> {
	const found = await findEntry(deps, project, key);
	if (!found.ok) return found;
	if (found.view.state.job) return fail(409, 'Wait for the current generation before choosing a saved version');
	const version = found.view.versions.find((entry) => entry.id === versionId);
	if (!version) return fail(404, 'That saved version does not belong to this Prep entry');
	if (version.removed) return fail(400, 'Restore this version before using it');
	return { ok: true, prep: await land(deps, project, found.view, projectFile(deps.projectRoot, project.project_id, `prep/made/${version.id}`), version.outside) };
}

/** Remove only this entry's association; files used by existing shots stay intact. */
export async function setPrepVersionRemoved(deps: PrepContextDeps, project: Project, key: string, versionId: string, removed: boolean): Promise<{ ok: true; prep: PrepFile } | Failure> {
	const found = await findEntry(deps, project, key);
	if (!found.ok) return found;
	if (found.view.state.job) return fail(409, 'Wait for the current generation to finish');
	const version = found.view.versions.find(entry => entry.id === versionId);
	if (!version) return fail(404, 'That saved version does not belong to this Prep entry');
	const prep = await update(deps.projectRoot, project.project_id, key, state => ({
		...state,
		removed_versions: removed ? [...new Set([...(state.removed_versions ?? []), versionId])] : (state.removed_versions ?? []).filter(id => id !== versionId),
		...(removed && version.current ? { result: null } : {})
	}));
	// #120: a sheet removed here is deleted in Review Room, a restored one sent back (best effort; never undoes this).
	const full = deps as Partial<PrepDeps>;
	if (full.references && !version.current) await mirrorPrepEntry(full as PrepDeps, project, key).catch((cause) => console.warn(`[prep] ${found.view.entry.name}: ${cause instanceof Error ? cause.message : cause}`));
	return { ok: true, prep };
}

/** The scale check on a character sheet; a failure to run it never stops a sheet from landing. */
async function checkScale(deps: PrepDeps, project: Project, view: PrepView, sheet: string, reference?: string): Promise<ScaleCheck | undefined> {
	if (!deps.scaleCheck || !reference) return undefined;
	const name = `${sheetFileName(view.entry.name)}-scale${reference ? '-source' : ''}.png`;
	// The overlay is made in a temporary folder, then kept as the project file `prep/checks/<name>` (#124).
	const work = await mkdtemp(join(tmpdir(), 'csp-prep-check-'));
	try {
		const out = join(work, name);
		const result = await deps.scaleCheck(sheet, out, reference);
		const put = await deps.media.put(project.project_id, `prep/checks/${name}`, new Uint8Array(await readFile(out)), 'image/png');
		return { ...result, method: 'original-front-v1', overlay_url: `${put.url}?t=${Date.now().toString(36)}`, against: 'source', checked_at: new Date().toISOString() };
	} catch { return undefined; }
	finally { await rm(work, { recursive: true, force: true }); }
}

/** Compare the landed front with an explicitly selected original source; never a generated rear panel. */
export async function rerunScaleCheck(deps: PrepDeps, project: Project, key: string, sourceUrl?: string): Promise<{ ok: true; prep: PrepFile } | Failure> {
	const found = await findEntry(deps, project, key);
	if (!found.ok) return found;
	const result = found.view.state.result;
	if (!result) return fail(400, 'No sheet has landed for this entry yet');
	if (found.view.entry.kind !== 'character') return fail(400, 'The scale check is for character sheets');
	if (!sourceUrl) return fail(400, 'Choose the original full-body source image to compare');
	const source = found.view.state.sources.find((s) => s.url === sourceUrl);
	if (sourceUrl && !source) return fail(404, 'That source image is not on this entry');
	const sheet = await readable(deps, project.project_id, result.file);
	if (!sheet) return fail(404, 'The landed sheet is not in the studio store or Review Room');
	const scale = await checkScale(deps, project, found.view, sheet, source?.file);
	if (!scale) return fail(422, 'Could not isolate a full body from this source. Choose a front full-body reference on a plain background, or upload a crop of that panel.');
	return { ok: true, prep: await update(deps.projectRoot, project.project_id, key, (state) => ({ ...state, result: state.result ? { ...state.result, scale } : null })) };
}

export async function settlePrep(deps: PrepDeps, project: Project, key: string): Promise<{ ok: true; pending: true } | { ok: true; pending: false; prep: PrepFile } | Failure> {
	const found = await findEntry(deps, project, key);
	if (!found.ok) return found;
	const job = found.view.state.job;
	if (!job) return fail(400, 'Nothing is being made for this entry');
	const settled = await settleStill(deps, { project_id: project.project_id, job_id: job.job_id, folder: 'prep/made', name: `${sheetFileName(found.view.entry.name)}-${job.job_id.slice(0, 8)}` });
	if (!settled.ok) { await update(deps.projectRoot, project.project_id, key, (state) => ({ ...state, job: null })); return settled; }
	if (settled.pending) return settled;
	const id = basename(settled.path);
	await update(deps.projectRoot, project.project_id, key, (state) => ({ ...state, made_times: { ...state.made_times, [id]: new Date().toISOString() } }));
	return { ok: true, pending: false, prep: await land(deps, project, found.view, projectFile(deps.projectRoot, project.project_id, settled.path), false) };
}

/** A sheet made outside the app with the ONE SHOT skill, attached instead of run. */
/** A sheet made outside, saved as a version of the entry and used at once; `use: false` keeps it beside the others until "Use this" (Prep look 4). */
export async function attachOutside(deps: PrepDeps, project: Project, key: string, input: { file_name: string; bytes: Uint8Array; use?: boolean }): Promise<{ ok: true; prep: PrepFile } | Failure> {
	const found = await findEntry(deps, project, key);
	if (!found.ok) return found;
	const ext = extname(input.file_name).toLowerCase();
	if (!IMAGE_EXT.has(ext)) return fail(400, 'A sheet is a PNG, JPEG or WebP');
	const path = `prep/made/${sheetFileName(found.view.entry.name)}-outside-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}${ext}`;
	await deps.media.put(project.project_id, path, input.bytes);
	const file = projectFile(deps.projectRoot, project.project_id, path);
	const named = await update(deps.projectRoot, project.project_id, key, state => ({ ...state, output_names: { ...state.output_names, [basename(file)]: input.file_name.slice(0, 300) }, made_times: { ...state.made_times, [basename(file)]: new Date().toISOString() } }));
	if (input.use === false) return { ok: true, prep: named };
	try { return { ok: true, prep: await land(deps, project, found.view, file, true) }; }
	catch (cause) { return fail(400, cause instanceof Error ? cause.message : 'Could not use that sheet'); }
}

/** `uv run scripts/panel_scale_check.py`: prints comparison metadata and writes the original/front/overlay image. */
export function uvScaleCheck(repoRoot: string): NonNullable<PrepDeps['scaleCheck']> {
	return (sheet, out, reference) => new Promise((resolve, reject) => {
		execFile('uv', ['run', '-q', join(repoRoot, 'scripts', 'panel_scale_check.py'), sheet, out, ...(reference ? ['--reference', reference] : [])], { timeout: 180_000, windowsHide: true }, (error, stdout, stderr) => {
			if (error) return reject(new Error((stderr || stdout || error.message).trim().split('\n').slice(-2).join(' ')));
			try { resolve(JSON.parse(stdout.trim().split('\n').at(-1) ?? '')); } catch { reject(new Error('The scale check printed no verdict')); }
		});
	});
}

/** `uv run scripts/stamp_reference_name.py` (the existing stamper): a dark band with the exact name. */
export function uvStamper(repoRoot: string): PrepDeps['stamp'] {
	return (file, name, out) => new Promise((resolve, reject) => {
		execFile('uv', ['run', join(repoRoot, 'scripts', 'stamp_reference_name.py'), file, name, '--out', out], { timeout: 120_000, windowsHide: true }, (error, stdout, stderr) => {
			if (error) return reject(new Error((stderr || stdout || error.message).trim().split('\n').slice(-2).join(' ')));
			resolve(stdout.trim().split('\n').at(-1) || out);
		});
	});
}

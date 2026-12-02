import { extname, join } from 'node:path';
import type { Project } from '$lib/domain/schemas';
import { acceptStep, foundInStory, foundSchema, intakeCounts, placeByName, placeFromAgent, placeOn, type AcceptStep, type Found, type IntakeImage, type PlaceTarget } from '$lib/domain/intake';
import { sameName, type PrepEntry, type PrepFile, type PrepKind } from '$lib/domain/prep';
import { imageSize } from '$lib/media/image-size';
import { generateStructured, type ModelImage } from './model-provider';
import { addReference } from './drift';
import { projectPathOfFile } from './project-media';
import { addSource, attachOutside, prepView, readPrep, setPrepWorkflow, writePrep, type PrepDeps, type PrepView } from './prep';

/**
 * Prep intake (slice 6): every reference image dropped at once. Each lands as the project file `prep/intake/…` (in the studio store, #124)
 * with a proposed place (from its file name, then from the Agent); nothing touches a reference until the
 * operator accepts. Accepting files a house-format sheet as the reference as it is and anything else as a
 * source image, and sends a character with only source images to the CastKit sheet step, which still ends at
 * the price card. Nothing here prices or sends anything.
 */

type Failure = { ok: false; status: number; message: string; reasons?: string[] };
const fail = (status: number, message: string): Failure => ({ ok: false, status, message });
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const MEDIA: Record<string, ModelImage['mediaType']> = { '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };
const safe = (text: string) => text.replace(/[^\w.-]+/g, '_').slice(0, 80);
const MAX_WAITING = 200;
/** Images shown to the Agent in one question. */
const BATCH = 6;

type IntakeDeps = Pick<PrepDeps, 'projectRoot' | 'series' | 'media'> & Partial<Pick<PrepDeps, 'store' | 'prepareReference'>>;

async function listed(deps: IntakeDeps, project: Project): Promise<{ ok: true; items: PrepView[]; entries: PrepEntry[]; prep: PrepFile; found: Found[] } | Failure> {
	const view = await prepView(deps, project);
	if (!view.ok) return view;
	const entries = view.items.map((item) => item.entry);
	return { ok: true, items: view.items, entries, prep: view.prep, found: foundInStory(view.scenes, entries, view.prep.found ?? []) };
}

export interface IntakeView { images: Array<IntakeImage & { step: AcceptStep }>; counts: ReturnType<typeof intakeCounts>; found: Found[] }

/** What the board shows beside the references: the images waiting, what accepting each would do, and what the story names. */
export async function intakeView(deps: IntakeDeps, project: Project): Promise<IntakeView> {
	const all = await listed(deps, project);
	if (!all.ok) return { images: [], counts: { total: 0, sorted: 0, unplaced: 0 }, found: [] };
	const images = all.prep.intake ?? [];
	return { images: images.map((image) => ({ ...image, step: acceptStep(image) })), counts: intakeCounts(images), found: all.found };
}

/** One dropped image: kept under its own name, measured, and placed by its file name when that names a reference. */
export async function addIntake(deps: IntakeDeps, project: Project, input: { file_name: string; bytes: Uint8Array }): Promise<{ ok: true; image: IntakeImage } | Failure> {
	const ext = extname(input.file_name).toLowerCase();
	if (!IMAGE_EXT.has(ext)) return fail(400, 'A reference image is a PNG, JPEG or WebP');
	const all = await listed(deps, project);
	if (!all.ok) return all;
	if ((all.prep.intake ?? []).length >= MAX_WAITING) return fail(409, `${MAX_WAITING} images are already waiting; accept or remove some first`);
	const id = `${Date.now().toString(36)}${crypto.randomUUID().slice(0, 6)}`;
	const stored = `${id}-${safe(input.file_name.replace(/\.[^.]+$/, ''))}${ext}`;
	const put = await deps.media.put(project.project_id, `prep/intake/${stored}`, input.bytes);
	await deps.prepareReference?.(put.file);
	const folder = join(deps.projectRoot, project.project_id, 'files', 'prep', 'intake');
	const size = imageSize(input.bytes);
	// A proposed new name that the story also names is spelt the story's way once the Agent has looked.
	const image: IntakeImage = { id, name: input.file_name.slice(0, 300), file: join(folder, stored), url: put.url, width: size?.width ?? null, height: size?.height ?? null, added_at: new Date().toISOString(), placement: placeByName(input.file_name, all.entries) };
	// Read again: several uploads may be in flight.
	const prep = await readPrep(deps.projectRoot, project.project_id);
	await writePrep(deps.projectRoot, project.project_id, { ...prep, intake: [...(prep.intake ?? []), image] });
	return { ok: true, image };
}

/**
 * The Agent looks at the images their file names did not place (and at named ones whose form is unknown) and
 * says what each is. It is told every listed name and every name the story uses, and never to guess who a
 * person is. Its answer is laid over the images by `placeFromAgent`; the operator's placements are untouched.
 */
export async function sortIntake(deps: IntakeDeps & Pick<PrepDeps, 'agent'>, project: Project): Promise<{ ok: true; asked: number } | Failure> {
	const all = await listed(deps, project);
	if (!all.ok) return all;
	const waiting = (all.prep.intake ?? []).filter((image) => image.placement.by === null || image.placement.by === 'agent' && image.placement.kind === 'unplaced' || image.placement.by === 'name' && image.placement.form === 'still');
	if (!waiting.length) return { ok: true, asked: 0 };
	const client = await deps.agent(project);
	if (!client) return fail(503, 'No Agent model is set up for this project (Settings)');
	const names = (kind: PrepKind) => [...all.entries.filter((entry) => entry.kind === kind).map((entry) => entry.name), ...all.found.filter((entry) => entry.kind === kind).map((entry) => entry.name)];
	const lists = (['character', 'location', 'prop'] as const).map((kind) => `${kind.toUpperCase()}S: ${names(kind).map((name) => JSON.stringify(name)).join(', ') || 'none listed'}`).join('\n');
	const system = 'You sort reference images for a film project into characters, locations and props. You answer with JSON only.';
	const placed = new Map<string, IntakeImage>();
	for (let at = 0; at < waiting.length; at += BATCH) {
		const batch = waiting.slice(at, at + BATCH);
		const images: ModelImage[] = [];
		const shown: IntakeImage[] = [];
		for (const image of batch) {
			const bytes = await intakeBytes(deps, project.project_id, image).catch(() => null);
			if (bytes) { images.push({ data: bytes, mediaType: MEDIA[extname(image.file).toLowerCase()] ?? 'image/jpeg' }); shown.push(image); } // a missing file is skipped
		}
		if (!shown.length) continue;
		const prompt = `Project: ${project.title}\n\nThe references this project uses, by their exact names:\n${lists}\n\nThe attached images, in order:\n${shown.map((image, i) => `Image ${i + 1}: file name ${JSON.stringify(image.name)}${image.width && image.height ? `, ${image.width}x${image.height}` : ''}`).join('\n')}\n\nSay what each image is. Return only JSON:\n{"images":[{"image":1,"kind":"character|location|prop|unplaced","name":"","form":"headshot|sheet|still","why":""}]}\n\nRules:\n- kind: a person is a character, a place is a location, an object is a prop. Use "unplaced" when you cannot tell.\n- name: one of the exact names above when the image clearly is that one (a file name, visible lettering, or a place or object that matches its name). For a place or object on no list, a short plain name of your own. For a person you cannot tie to a listed name, leave name empty: never guess who a face is.\n- form: "headshot" is one person's face or head and shoulders; "sheet" is a finished multi-panel reference sheet (several views of one subject laid out together); "still" is anything else.\n- why: under twelve plain words on what you saw.\n- One entry per image, every image answered.`;
		const sorted = await generateStructured(client, { system, prompt, images, maxOutputTokens: 1200, timeoutMs: 120_000 }, (value) => {
			if (typeof value !== 'object' || value === null || !('images' in value) || !Array.isArray(value.images)) throw new Error('Return {"images":[…]} with one entry per image');
			return placeFromAgent(value, shown, all.entries);
		});
		for (const image of sorted) placed.set(image.id, spelt(image, all.found));
	}
	const prep = await readPrep(deps.projectRoot, project.project_id);
	await writePrep(deps.projectRoot, project.project_id, { ...prep, intake: (prep.intake ?? []).map((image) => (image.placement.by === 'operator' ? image : placed.get(image.id) ?? image)) });
	return { ok: true, asked: placed.size };
}

/** A proposed new reference the story already names takes the story's spelling. */
function spelt(image: IntakeImage, found: Found[]): IntakeImage {
	if (image.placement.key || image.placement.kind === 'unplaced') return image;
	const same = found.find((entry) => entry.kind === image.placement.kind && entry.name.toLowerCase() === image.placement.name.toLowerCase());
	return same ? { ...image, placement: { ...image.placement, name: same.name } } : image;
}

/** The operator's correction of where images go. */
export async function placeIntake(deps: IntakeDeps, project: Project, ids: string[], target: PlaceTarget): Promise<{ ok: true } | Failure> {
	const all = await listed(deps, project);
	if (!all.ok) return all;
	if (!(all.prep.intake ?? []).some((image) => ids.includes(image.id))) return fail(404, 'That image is no longer waiting');
	if ('key' in target && !all.entries.some((entry) => entry.key === target.key)) return fail(404, 'That reference is not on the Prep list');
	await writePrep(deps.projectRoot, project.project_id, { ...all.prep, intake: (all.prep.intake ?? []).map((image) => (ids.includes(image.id) ? placeOn(image, target, all.entries) : image)) });
	return { ok: true };
}

/** A waiting image's bytes, wherever they are (#124). */
const intakeBytes = (deps: IntakeDeps, projectId: string, image: IntakeImage) => deps.media.bytes(projectId, projectPathOfFile(deps.projectRoot, projectId, image.file) ?? image.url);

async function drop(deps: IntakeDeps, projectId: string, images: IntakeImage[]) {
	const prep = await readPrep(deps.projectRoot, projectId);
	const gone = new Set(images.map((image) => image.id));
	await writePrep(deps.projectRoot, projectId, { ...prep, intake: (prep.intake ?? []).filter((image) => !gone.has(image.id)) });
	for (const image of images) { const path = projectPathOfFile(deps.projectRoot, projectId, image.file); if (path) await deps.media.remove(projectId, path); }
}

/** Take waiting images away (their project files under prep/intake are forgotten too). */
export async function removeIntake(deps: IntakeDeps, projectId: string, ids: string[]): Promise<{ ok: true } | Failure> {
	const prep = await readPrep(deps.projectRoot, projectId);
	await drop(deps, projectId, (prep.intake ?? []).filter((image) => ids.includes(image.id)));
	return { ok: true };
}

/**
 * Accept the proposed sorting (all of it, or the named images): new references are added by name, each image is
 * filed, and it leaves the tray. Unplaced images stay. A character left with source images and no sheet is set
 * to the CastKit sheet step with its first new image as the subject, when nothing was written for it yet.
 */
export async function acceptIntake(deps: PrepDeps, project: Project, ids?: string[]): Promise<{ ok: true; accepted: number; left: number; failed: string[] } | Failure> {
	const prep = await readPrep(deps.projectRoot, project.project_id);
	const chosen = (prep.intake ?? []).filter((image) => (!ids || ids.includes(image.id)) && acceptStep(image).do !== 'leave');
	const before = await listed(deps, project);
	if (!before.ok) return before;
	// New references go to Notion first (Drift 02, ADR 0012), once per name; a refusal keeps those images waiting.
	const failed: string[] = [];
	const refused = new Map<string, string>();
	const added: Array<{ kind: string; name: string }> = [];
	for (const image of chosen) {
		const { kind, name, key } = image.placement;
		if (key || before.entries.some((entry) => entry.kind === kind && sameName(entry.name, name)) || added.some((one) => one.kind === kind && sameName(one.name, name))) continue;
		const made = await addReference(deps, project, { kind: kind as PrepKind, name });
		if (made.ok) added.push({ kind, name }); else refused.set(`${kind}:${name}`, made.message);
	}
	const all = await listed(deps, project);
	if (!all.ok) return all;
	const entryFor = (image: IntakeImage) => all.entries.find((entry) => entry.key === image.placement.key) ?? all.entries.find((entry) => entry.kind === image.placement.kind && sameName(entry.name, image.placement.name));
	const done: IntakeImage[] = [];
	const subjects = new Map<string, string>();
	for (const image of chosen) {
		const step = acceptStep(image);
		const entry = entryFor(image);
		const why = refused.get(`${image.placement.kind}:${image.placement.name}`);
		if (!entry) { failed.push(`${image.name}: ${why ?? 'its reference is no longer on the list'}`); continue; }
		const bytes = await intakeBytes(deps, project.project_id, image).catch(() => null);
		if (!bytes) { failed.push(`${image.name}: the file is gone`); continue; }
		const file = { file_name: image.name, bytes };
		const result = step.do === 'reference' ? await attachOutside(deps, project, entry.key, file) : await addSource(deps, project.project_id, entry.key, file);
		if (!result.ok) { failed.push(`${image.name}: ${result.message}`); continue; }
		done.push(image);
		if (step.do === 'source' && step.sheet && !subjects.has(entry.key)) { const url = result.prep.entries[entry.key]?.sources.at(-1)?.url; if (url) subjects.set(entry.key, url); }
	}
	if (done.length) await drop(deps, project.project_id, done);
	// Plain headshots go to CastKit: the sheet step, with the headshot as its subject. The price card is still ahead.
	if (subjects.size) {
		const after = await prepView(deps, project);
		if (after.ok) for (const [key, url] of subjects) {
			const state = after.items.find((item) => item.entry.key === key)?.state;
			if (state?.workflow && state.workflow.stage !== 'sheet' && !state.workflow.confirmed && !state.prompt && !state.result && !state.job) await setPrepWorkflow(deps, project, key, { stage: 'sheet', approved_source_url: url });
		}
	}
	const left = (await readPrep(deps.projectRoot, project.project_id)).intake?.length ?? 0;
	return { ok: true, accepted: done.length, left, failed };
}

/** The story as the Agent reads it for props: each scene or story beat with its text. */
function storyText(project: Project): Array<{ title: string; text: string }> {
	if (project.series?.scenes.length) return project.series.scenes.map((scene) => ({ title: scene.title, text: [scene.summary, scene.story_beats, scene.dialogue].filter(Boolean).join('\n') }));
	return project.production.story_plan?.sections.flatMap((section) => section.moments.map((moment) => ({ title: moment.title, text: moment.beat }))) ?? [];
}

/** The Agent reads the story for props it names (no scene lists its props); the board offers those with no reference. */
export async function findProps(deps: IntakeDeps & Pick<PrepDeps, 'agent'>, project: Project): Promise<{ ok: true; found: number } | Failure> {
	const story = storyText(project).filter((scene) => scene.text.trim());
	if (!story.length) return fail(400, 'The story plan has no scenes or story beats to read yet');
	const client = await deps.agent(project);
	if (!client) return fail(503, 'No Agent model is set up for this project (Settings)');
	const titles = new Map(story.map((scene) => [scene.title.toLowerCase(), scene.title]));
	const prompt = `Project: ${project.title}\n\n${story.map((scene) => `SCENE ${JSON.stringify(scene.title)}\n${scene.text.slice(0, 3000)}`).join('\n\n').slice(0, 60_000)}\n\nList the props this story names: physical objects a character handles or the story turns on, which would need a reference image to look the same in every shot. Not people, not places, not clothing, not furniture that is only set dressing. At most twelve, the most important first. Return only JSON:\n{"props":[{"name":"short plain name, two or three words","scene":"the exact title of the first scene that names it"}]}`;
	const props = await generateStructured(client, { system: 'You read a film story and list its props. You answer with JSON only.', prompt, maxOutputTokens: 800, timeoutMs: 120_000 }, (value) => {
		if (typeof value !== 'object' || value === null || !('props' in value) || !Array.isArray(value.props)) throw new Error('Return {"props":[…]}');
		return value.props.slice(0, 12).flatMap((row: unknown) => { const parsed = foundSchema.safeParse({ ...(typeof row === 'object' && row ? row : {}), kind: 'prop' }); return parsed.success ? [{ ...parsed.data, scene: titles.get(parsed.data.scene.toLowerCase()) ?? '' }] : []; });
	});
	const prep = await readPrep(deps.projectRoot, project.project_id);
	await writePrep(deps.projectRoot, project.project_id, { ...prep, found: props });
	return { ok: true, found: props.length };
}

/**
 * Add several named things at once ("Add all" under Found in the story), each to Notion first (Drift 02, ADR 0012).
 * The first refusal stops it, saying how many were added before it.
 */
export async function addFound(deps: Parameters<typeof addReference>[0], project: Project, items: Array<{ kind: PrepKind; name: string }>): Promise<{ ok: true; added: number } | Failure> {
	let added = 0;
	for (const item of items) {
		const made = await addReference(deps, project, item);
		if (!made.ok) return { ...made, message: added ? `${made.message} (${added} added before it)` : made.message };
		added++;
	}
	return { ok: true, added };
}

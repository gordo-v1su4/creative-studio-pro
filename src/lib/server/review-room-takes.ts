import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { uuid7ish } from '$lib/domain/ids';
import { extname, join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import type { ProjectCommandGateway } from '$lib/application/gateway';
import type { ProjectStore } from '$lib/adapters/project-store';
import type { Project, ProductionAsset, StoryCard } from '$lib/domain/schemas';
import { safeFileName } from '$lib/domain/media';
import { DELIVERABLE_KINDS, episodeCode, formatDeliverableCode, formatShotCode, parseShotCode, type DeliverableKind } from '$lib/domain/shot-codes';
import { applyRejectTake, applyRestoreTake, pickFor } from '$lib/domain/takes';
import type { SeriesRecord, SeriesStore } from './series';
import { idempotencyKey, kindMismatch, ReviewRoomError, uploadTake, type ChangeFeed, type ReviewRoomClient } from './review-room';
import type { MediaProbe } from './media-probe';
import type { StudioStore } from './studio-store';
import type { ProjectMedia } from './project-media';
import { qcHeadline, qcNotes, type QcReport } from '$lib/domain/qc';

/** The QC report (V1S-505) under the deliverable's notes, and its verdict as fields, so Review Room shows whether the cut passed. */
const withQc = (notes: string, qc?: QcReport) => (qc ? `${notes}\n\n${qcNotes(qc)}` : notes);
const qcFields = (qc?: QcReport): Record<string, string> => (qc ? { qc: qcHeadline(qc), qc_checked_at: qc.at } : {});

/**
 * Store a series take in Review Room (V1S-276, ADR 0001): its shot code names the asset, the scene's locked
 * folder holds it, it lands as the shot's next version with its model and prompt, and it becomes the current
 * version when it is the pick. The first take sent locks the series' codes for good.
 */
export interface PushDeps {
	store: ProjectStore; gateway: ProjectCommandGateway; series: SeriesStore; projectRoot: string; client: ReviewRoomClient;
	probe: (file: string) => Promise<MediaProbe>;
	/** Writes a JPEG poster of `input` to `output` (a frame of a video, or the still itself). */
	poster: (input: string, output: string) => Promise<void>;
	/** The studio store (ADR 0016): where an unstored take's bytes are read from, and deleted once Review Room confirms them. */
	studio?: StudioStore | null;
	/** The project's files (#124): an old take's bytes wherever they are now. */
	media: ProjectMedia;
}

/**
 * Store an exported cut as a deliverable (V1S-280): `BLR_EP101_EPC` in the episode's `_Deliverables`, or
 * `BLR_S1_TRL01` in the series-level one. Each export of the same deliverable becomes its next version.
 */
export async function pushDeliverable(deps: PushDeps, projectId: string, input: { file: string; name: string; kind: DeliverableKind; index?: number; scope: 'episode' | 'series'; cut?: string; qc?: QcReport }): Promise<{ ok: true; code: string; version: number } | { ok: false; status: number; message: string }> {
	const project = await deps.store.readProject(projectId);
	if (project?.review_room && !project.series) {
		// Review Room refusals (a bad code, a locked folder) come back as a message, not a server error.
		try { return await pushTrailerDeliverable(deps, project, input); }
		catch (cause) { return { ok: false, status: 502, message: cause instanceof Error ? cause.message : "Review Room did not store the cut" }; }
	}
	if (!project?.series) return { ok: false, status: 400, message: 'Only a series episode or a connected trailer has deliverables' };
	const record = await deps.series.read(project.series.series_id);
	if (!record?.review_room || !record.show_code) return { ok: false, status: 400, message: 'Link the series to Review Room and set its show code first (Series page)' };
	const folderKey = input.scope === 'series' ? 'deliverables' : `ep:${project.series.episode_page_id}:deliverables`;
	const folderId = record.review_room.folders[folderKey];
	if (!folderId) return { ok: false, status: 400, message: 'No _Deliverables folder yet; sync folders on the Series page' };
	const season = project.series.season ?? 1;
	const code = formatDeliverableCode({ show: record.show_code, scope: input.scope === 'series' ? `S${season}` : episodeCode(season, project.series.episode_number), kind: input.kind, index: input.index });
	const work = await mkdtemp(join(tmpdir(), 'csp-poster-'));
	try {
		const posterPath = join(work, 'poster.jpg');
		await deps.poster(input.file, posterPath);
		const probed = await deps.probe(input.file);
		const stored = await uploadTake(deps.client, {
			projectId: record.review_room.project_id, folderId, assetCode: code, name: input.name, type: 'video/mp4',
			bytes: new Uint8Array(await readFile(input.file)), poster: new Uint8Array(await readFile(posterPath)),
			durationSec: probed.duration_s ?? 0, width: probed.width ?? 0, height: probed.height ?? 0,
			metadata: { sourceLabel: 'Creative Studio Pro', notes: withQc(`${DELIVERABLE_KINDS[input.kind]} · ${project.series.episode_title}`, input.qc), ...qcFields(input.qc) }, makeCurrent: true
		});
		return { ok: true, code, version: stored.version };
	} finally {
		await rm(work, { recursive: true, force: true });
	}
}

/**
 * A connected trailer's deliverable: `BLR_TR110_TRL01` in the trailer's own `_Deliverables` folder (made on the
 * first send), so every exported cut of the trailer lands as that asset's next version.
 */
async function pushTrailerDeliverable(deps: PushDeps, project: Project, input: { file: string; name: string; kind: DeliverableKind; index?: number; cut?: string; qc?: QcReport }): Promise<{ ok: true; code: string; version: number } | { ok: false; status: number; message: string }> {
	const room = project.review_room!;
	const kind: DeliverableKind = input.kind === 'EPC' ? 'TRL' : input.kind;
	let folderId = room.deliverables_folder_id;
	if (!folderId) {
		const existing = (await deps.client.folders(room.project_id)).find((f) => f.parentFolderId === room.folder_id && f.ownedByCaller && f.title === '_Deliverables');
		folderId = existing?.id ?? (await deps.client.createFolder(room.project_id, '_Deliverables', room.folder_id, idempotencyKey('trailer-deliverables', project.project_id))).id;
		const id = folderId;
		await deps.store.updateProject(project.project_id, project.version, (current) => ({ ...current, review_room: current.review_room && { ...current.review_room, deliverables_folder_id: id } }));
	}
	const code = formatDeliverableCode({ show: room.show_code, scope: room.code, kind, index: input.index });
	const work = await mkdtemp(join(tmpdir(), 'csp-poster-'));
	try {
		const posterPath = join(work, 'poster.jpg');
		await deps.poster(input.file, posterPath);
		const probed = await deps.probe(input.file);
		const stored = await uploadTake(deps.client, {
			projectId: room.project_id, folderId, assetCode: code, name: input.name, type: 'video/mp4',
			bytes: new Uint8Array(await readFile(input.file)), poster: new Uint8Array(await readFile(posterPath)),
			durationSec: probed.duration_s ?? 0, width: probed.width ?? 0, height: probed.height ?? 0,
			metadata: { sourceLabel: 'Creative Studio Pro', notes: withQc([input.cut, DELIVERABLE_KINDS[kind], project.title, probed.duration_s ? `${probed.duration_s.toFixed(1)} s` : null].filter(Boolean).join(' · '), input.qc), ...qcFields(input.qc), ...(input.cut ? { cut: input.cut } : {}), project: project.title, ...(probed.duration_s ? { length: `${probed.duration_s.toFixed(1)} s` } : {}) }, makeCurrent: true
		});
		return { ok: true, code, version: stored.version };
	} finally {
		await rm(work, { recursive: true, force: true });
	}
}

type Pushed ={ ok: true; project: Project; code: string; version: number } | { ok: false; status: number; message: string };

/**
 * Pull from Review Room (V1S-276): versions added there (dropped files, other tools) become takes on their
 * shot, the asset's current version becomes the pick here, and misfiled drops in this episode's scene folders
 * are reported. Reads the changes feed from the series' stored cursor.
 */
export async function pullTakes(deps: PushDeps, projectId: string): Promise<{ ok: true; project: Project; added: number; picked: number; misfiled: Array<{ scene: string; title: string }>; changed: string[] } | { ok: false; status: number; message: string }> {
	let project = await deps.store.readProject(projectId);
	if (!project || (!project.series && !project.review_room)) return { ok: false, status: 400, message: 'Connect this project to Review Room first' };
	const series = project.series;
	const record = series ? await deps.series.read(series.series_id) : null;
	const room = project.review_room ?? record?.review_room;
	if (!room) return { ok: false, status: 400, message: 'Link this project to Review Room first' };
	const feed = await deps.client.changes(room.project_id, room.cursor ?? '0');
	const episode = series ? episodeCode(series.season ?? null, series.episode_number) : null;
	const sceneByFolder = new Map((series?.scenes ?? []).flatMap((scene) => {
		const folder = record?.review_room?.folders[`scene:${scene.page_id}`];
		return folder ? [[folder, scene] as const] : [];
	}));
	const misfiled = feed.assets.filter((asset) => asset.misfiled && asset.folderId && sceneByFolder.has(asset.folderId)).map((asset) => ({ scene: sceneByFolder.get(asset.folderId!)!.title, title: asset.title }));
	const known = new Set(project.production.assets.flatMap((asset) => (asset.review_room ? [asset.review_room.version_id] : [])));
	let added = 0, picked = 0, processing = false;
	/** The shots this pull changed here (a new take, a status, an exclusion, a pick), so the screen can mark them. */
	const touched = new Set<string>();
	for (const asset of feed.assets) {
		const code = asset.assetCode ? parseShotCode(asset.assetCode) : null;
		const trailerShot = project.review_room && Object.entries(project.review_room.shots).find(([, shot]) => shot.code === asset.assetCode);
		const scene = code && series?.scenes.find((entry) => entry.code === code.scene);
		const card = trailerShot
			? project.production.cards.find((entry) => entry.card_id === trailerShot[0])
			: code && code.show === record?.show_code && code.episode === episode && scene
				? project.production.cards.find((entry) => entry.group_id === scene.group_id && entry.shot_number === code.shot) : undefined;
		if (!card) continue;
		// A version still processing has no media yet: skip it and keep the cursor so the next pull takes it.
		if (feed.versions.some((entry) => entry.assetId === asset.assetId && !known.has(entry.versionId) && entry.processingState !== 'ready' && entry.processingState !== 'failed')) processing = true;
		for (const version of feed.versions.filter((entry) => entry.assetId === asset.assetId && !known.has(entry.versionId) && entry.processingState === 'ready').toSorted((a, b) => a.version - b.version)) {
			// The take plays from Review Room by its version (ADR 0016): nothing is downloaded here.
			const ext = (version.mimeType.split('/')[1] ?? 'bin').replace('jpeg', 'jpg').replace('quicktime', 'mov');
			const name = `${asset.assetCode}_v${String(version.version).padStart(3, '0')}.${ext}`;
			const kind = version.mimeType.startsWith('image/') ? 'image' as const : 'video' as const;
			const outcome = await deps.gateway.addTake({ command: 'add_take', project_id: projectId, expected_version: project.version, card_id: card.card_id,
				take: { asset_id: uuid7ish(), kind, name, mime_type: version.mimeType, url: `/api/projects/${projectId}/files/review-room/${encodeURIComponent(name)}`, created_at: new Date(version.createdAt).toISOString(), review_room: { asset_id: asset.assetId, version_id: version.versionId, version: version.version, code: asset.assetCode! } } });
			if (!outcome.ok) return { ok: false, status: 409, message: outcome.error.message };
			project = outcome.data; known.add(version.versionId); added += 1; touched.add(card.card_id);
		}
	}
	// A take pushed from the studio store keeps its object there until Review Room's feed shows the version ready;
	// then the object is deleted (ADR 0016). Until then the cursor is held so the next pull sees the version again.
	const freed = new Set<string>();
	for (const take of project.production.assets) {
		if (!take.store_key || !take.review_room) continue;
		const version = feed.versions.find((entry) => entry.versionId === take.review_room!.version_id);
		if (!version) continue;
		if (version.processingState !== 'ready') { if (version.processingState !== 'failed') processing = true; continue; }
		if (!deps.studio) continue;
		try { await deps.studio.delete(take.store_key); freed.add(take.asset_id); }
		catch (cause) { processing = true; console.warn(`Could not delete ${take.store_key} from the studio store: ${cause instanceof Error ? cause.message : cause}`); }
	}
	// Apply a feed's review decisions in one save. Project snapshots are ledger entries, so
	// saving each shot separately makes a large review refresh needlessly expensive.
	let reviewed = freed.size ? { ...project.production, assets: project.production.assets.map((entry) => (freed.has(entry.asset_id) ? withoutStoreKey(entry) : entry)) } : project.production;
	for (const version of feed.versions.filter((entry) => entry.excluded !== undefined)) {
		const take = reviewed.assets.find((entry) => entry.review_room?.version_id === version.versionId);
		if (!take || !!take.rejected === version.excluded) continue;
		const changed = (version.excluded ? applyRejectTake : applyRestoreTake)(reviewed, take.asset_id);
		if (!changed.ok) return { ok: false, status: 400, message: changed.message };
		reviewed = changed.production;
		touched.add(take.card_id);
	}
	for (const asset of feed.assets) {
		if (asset.status && reviewed.assets.some((entry) => entry.review_room?.asset_id === asset.assetId && entry.review_status !== asset.status)) {
			for (const entry of reviewed.assets) if (entry.review_room?.asset_id === asset.assetId && entry.card_id) touched.add(entry.card_id);
			reviewed = { ...reviewed, assets: reviewed.assets.map((entry) => entry.review_room?.asset_id === asset.assetId ? { ...entry, review_status: asset.status } : entry) };
		}
	}
	if (reviewed !== project.production) project = await deps.store.updateProject(projectId, project.version, (current) => ({ ...current, production: reviewed }));
	for (const asset of feed.assets) {
		// An excluded current version never becomes the pick here. Do not persist a pick
		// already selected by the normal fallback (for example a shot's only take).
		const current = project.production.assets.find((entry) => entry.review_room?.version_id === asset.currentVersionId);
		const now = current && project.production.cards.find((entry) => entry.card_id === current.card_id);
		if (current && !current.rejected && now && pickFor(project.production, now)?.asset_id !== current.asset_id) {
			const set = await deps.gateway.handle({ command: 'set_pick', project_id: projectId, expected_version: project.version, card_id: now.card_id, take_id: current.asset_id });
			if (set.ok) { project = set.data as Project; picked += 1; touched.add(now.card_id); }
		}
	}
	// The check runs every few seconds: a feed with nothing in it, or the cursor already stored, saves nothing
	// (each save is a new project version in the ledger).
	const quiet = feed.assets.length === 0 && feed.versions.length === 0 && (feed.removedAssets ?? []).length === 0;
	if (processing || quiet || String(feed.cursor) === String(room.cursor ?? '')) { /* keep the stored cursor */ }
	else if (project.review_room) project = await deps.store.updateProject(projectId, project.version, (current) => ({ ...current, review_room: { ...current.review_room!, cursor: feed.cursor } }));
	else if (record?.review_room) await deps.series.update(record.series_id, (current) => (current.review_room ? { ...current, review_room: { ...current.review_room, cursor: feed.cursor } } : current));
	return { ok: true, project, added, picked, misfiled, changed: [...touched] };
}

const withoutStoreKey = <T extends { store_key?: string }>(take: T): T => { const { store_key: _gone, ...rest } = take; return rest as T; };

type Target = { ok: true; remoteProject: string; folderId: string; code: string; sceneTitle: string; record: SeriesRecord | null } | { ok: false; status: number; message: string };

/** Where a shot's takes go in Review Room: its code and folder, or why it has none yet (no code, no folder). */
export async function shotTarget(deps: Pick<PushDeps, 'series'>, project: Project, card: StoryCard): Promise<Target> {
	const record = project.series ? await deps.series.read(project.series.series_id) : null;
	if (project.review_room) {
		const shot = project.review_room.shots[card.card_id];
		if (!shot) return { ok: false, status: 400, message: 'Sync trailer folders to register this shot first' };
		return { ok: true, remoteProject: project.review_room.project_id, folderId: shot.folder_id, code: shot.code, sceneTitle: project.production.groups?.find((group) => group.group_id === card.group_id)?.name ?? project.title, record };
	}
	if (!record?.review_room || !record.show_code || !project.series) return { ok: false, status: 400, message: 'Link this series to Review Room and set its show code first' };
	const scene = project.series.scenes.find((entry) => entry.group_id === card.group_id);
	if (!scene?.code || !card.shot_number) return { ok: false, status: 400, message: `${card.title} has no shot code yet` };
	const folderId = record.review_room.folders[`scene:${scene.page_id}`];
	if (!folderId) return { ok: false, status: 400, message: `${scene.title} has no Review Room folder yet` };
	const code = formatShotCode({ show: record.show_code, episode: episodeCode(project.series.season ?? null, project.series.episode_number), scene: scene.code, shot: card.shot_number });
	return { ok: true, remoteProject: record.review_room.project_id, folderId, code, sceneTitle: scene.title, record };
}

/** The take's own file name; a take labelled without one (an Animate render) goes by the file name in its address. */
function uploadName(take: ProductionAsset): string {
	if (extname(take.name)) return take.name;
	const last = take.url.split(/[?#]/)[0].split('/').pop() ?? '';
	try { return decodeURIComponent(last) || take.name; } catch { return last || take.name; }
}

/** The take's bytes as a file: from the studio store for an unstored take (into `work`), else wherever the old file is now. */
async function takeFile(deps: PushDeps, projectId: string, take: ProductionAsset, work: string): Promise<{ ok: true; path: string } | { ok: false; status: number; message: string }> {
	if (take.store_key) {
		if (!deps.studio) return { ok: false, status: 503, message: 'The studio store is not set up on this copy' };
		const object = await deps.studio.read(take.store_key);
		if (!object) return { ok: false, status: 404, message: `${take.name} is not in the studio store` };
		const path = join(work, safeFileName(take.name) + (extname(take.name) ? '' : extname(take.store_key)));
		await writeFile(path, new Uint8Array(await object.arrayBuffer()));
		return { ok: true, path };
	}
	// An older take: moved off the computer (#119, stored_files) or still on disk on an old copy (#124).
	if (!deps.media.pathOf(projectId, take.url)) return { ok: false, status: 400, message: 'The take is not a file of this project' };
	const path = await deps.media.local(projectId, take.url);
	return path ? { ok: true, path } : { ok: false, status: 404, message: `${take.name} is not in the studio store or Review Room` };
}

export async function pushTake(deps: PushDeps, projectId: string, takeId: string): Promise<Pushed> {
	const project = await deps.store.readProject(projectId);
	if (!project) return { ok: false, status: 404, message: 'Project not found' };
	if (!project.series && !project.review_room) return { ok: false, status: 400, message: 'Connect this project to Review Room first' };
	const take = project.production.assets.find((asset) => asset.asset_id === takeId);
	const card = take && project.production.cards.find((entry) => entry.card_id === take.card_id);
	if (!take || !card) return { ok: false, status: 404, message: 'Take not found' };
	if (take.review_room) return { ok: true, project, code: take.review_room.code, version: take.review_room.version };
	if (take.kind === 'audio') return { ok: false, status: 400, message: 'Audio takes stay with the sound stage' };
	const target = await shotTarget(deps, project, card);
	if (!target.ok) return target;
	const { remoteProject, folderId, code, sceneTitle, record } = target;

	const work = await mkdtemp(join(tmpdir(), 'csp-poster-'));
	try {
		const source = await takeFile(deps, projectId, take, work);
		if (!source.ok) return source;
		const path = source.path;
		const posterPath = join(work, 'poster.jpg');
		await deps.poster(path, posterPath);
		const probed = await deps.probe(path);
		const stored = await uploadTake(deps.client, {
			// Review Room's Original filename: the name the file arrived with (an hf_ render keeps its job id in it).
			projectId: remoteProject, folderId, assetCode: code, name: uploadName(take), type: take.mime_type,
			bytes: new Uint8Array(await readFile(path)), poster: new Uint8Array(await readFile(posterPath)),
			durationSec: take.kind === 'image' ? 0 : probed.duration_s ?? take.duration_s ?? 0, width: probed.width ?? take.width ?? 0, height: probed.height ?? take.height ?? 0,
			metadata: { model: take.generation?.model ?? '', prompt: take.generation?.prompt ?? (take.kind === 'image' ? card.image_prompt : card.video_prompt), sourceLabel: 'Creative Studio Pro', notes: `${card.title} · ${sceneTitle}\n${card.beat}\n${card.purpose}`, ...(take.job_id ? { hf_job_id: take.job_id } : {}) },
			makeCurrent: pickFor(project.production, card)?.asset_id === takeId
		});
		const marked = await deps.gateway.markTakeStored(projectId, project.version, takeId, { asset_id: stored.assetId, version_id: stored.versionId, version: stored.version, code });
		if (!marked.ok) return { ok: false, status: 409, message: `Stored as ${code} v${stored.version}, but noting it failed: ${marked.error.message}` };
		if (record && !record.codes_locked_at) await deps.series.update(record.series_id, (current) => (current.codes_locked_at ? current : { ...current, codes_locked_at: new Date().toISOString() }));
		return { ok: true, project: marked.data, code, version: stored.version };
	} finally {
		await rm(work, { recursive: true, force: true });
	}
}

/**
 * A definite refusal from Review Room (a 4xx before the upload was completed, a take of the other kind among them):
 * nothing of that take was stored, so a run can go on to the next take. Anything else thrown (a network error, a
 * timeout, a 5xx, any error from completing the upload on, a step on this side) leaves the upload's result unknown,
 * and a run stops there (CODING_STANDARDS.md).
 */
export function isRefusal(cause: unknown): boolean {
	return cause instanceof ReviewRoomError && !cause.afterStore && cause.status >= 400 && cause.status < 500;
}

/** What a run that pushes takes one after another did: how many were stored, which failed, and where it stopped (null when it went through). */
export interface PushRun { stored: number; failed: Array<{ take_id: string; message: string }>; stopped: string | null }

/** The note for a run that stopped at a take whose upload it could not confirm. */
export const stoppedAt = (name: string, message: string) => `Stopped at ${name}: ${message}. Its upload could not be confirmed, so no further takes were sent; run it again to go on.`;

/**
 * An unstored take whose shot now has a code and a folder in the series tree is pushed to Review Room (ADR 0016);
 * its studio-store object goes once the changes feed confirms the version (pullTakes). Shots still without a code
 * are left as they are, so this is cheap to run after every sync or pull.
 */
export async function pushCodedUnstored(deps: PushDeps, projectId: string): Promise<{ project: Project | null } & PushRun> {
	let project = await deps.store.readProject(projectId);
	if (!project || (!project.series && !project.review_room)) return { project, stored: 0, failed: [], stopped: null };
	let stored = 0;
	let stopped: string | null = null;
	const failed: Array<{ take_id: string; message: string }> = [];
	const feeds = new Map<string, Promise<ChangeFeed | null>>();
	for (const take of project.production.assets.filter((asset) => asset.store_key && !asset.review_room && asset.kind !== 'audio' && !asset.rejected)) {
		const card = project.production.cards.find((entry) => entry.card_id === take.card_id);
		const target = card && (await shotTarget(deps, project, card));
		if (!target?.ok) continue;
		// A still on a video shot (or the reverse) stays in the studio by #122's rule: say why, without reading its
		// bytes or making a poster on every pull.
		if (!feeds.has(target.remoteProject)) feeds.set(target.remoteProject, deps.client.changes(target.remoteProject, 0).catch(() => null));
		const mismatch = kindMismatch(await feeds.get(target.remoteProject)!, target.code, take.mime_type);
		if (mismatch) { failed.push({ take_id: take.asset_id, message: mismatch.message }); continue; }
		try {
			const pushed = await pushTake(deps, projectId, take.asset_id);
			if (pushed.ok) { project = pushed.project; stored += 1; } else failed.push({ take_id: take.asset_id, message: pushed.message });
		} catch (cause) {
			const message = cause instanceof Error ? cause.message : 'Review Room did not take the file';
			failed.push({ take_id: take.asset_id, message });
			if (!isRefusal(cause)) { stopped = stoppedAt(take.name, message); break; }
		}
	}
	return { project, stored, failed, stopped };
}

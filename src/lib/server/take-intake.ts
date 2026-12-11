import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import type { ProjectCommandGateway } from '$lib/application/gateway';
import type { Project } from '$lib/domain/schemas';
import { safeFileName } from '$lib/domain/media';
import { uuid7ish } from '$lib/domain/ids';
import type { MediaProbe } from './media-probe';
import { studioStoreKey, type StudioStore } from './studio-store';
import { pushTake, type PushDeps } from './review-room-takes';
import { fetchWithHeadersTimeout, MEDIA_HEADERS_TIMEOUT_MS } from './fetch-timeout';

/**
 * Every file that arrives goes to the server, never to `files/` (ADR 0016, #117). It lands in the studio store as an
 * unstored take; a take on a coded shot of a connected project is then pushed on to Review Room. The take plays at
 * `/api/projects/<id>/files/stored/[tests/]YYYY/MM_DD/<sha256>/<file name>`, an address the media route maps straight
 * to the store key, so nothing is written under the project folder. The file name is the one it arrived with.
 */
export interface ArrivalDeps {
	studio: StudioStore | null;
	/** A copy that is not Hosted Studio writes under the store's `tests/`. */
	test: boolean;
	probe: (file: string) => Promise<MediaProbe>;
	now?: () => Date;
	/** Makes a video's poster, strip and playback copy beside it in the store (#118, `makeDerived`); runs in the background. */
	derive?: (key: string, bytes: Uint8Array) => Promise<void>;
}

export class NoStudioStoreError extends Error {
	constructor() { super('The studio store is not set up on this copy (CSP_MEDIA_GATEWAY_URL, _TOKEN, _BUCKET)'); }
}

const EXT_BY_TYPE: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm' };

export interface Arrived { store_key: string; url: string; probe: MediaProbe }

/** Put one arrived file into the studio store and probe it (in a temporary folder, removed after). */
export async function storeArrival(deps: ArrivalDeps, input: { projectId: string; fileName: string; bytes: Uint8Array; type: string }): Promise<Arrived> {
	if (!deps.studio) throw new NoStudioStoreError();
	const fileName = safeFileName(input.fileName);
	const ext = extname(fileName).slice(1).toLowerCase() || EXT_BY_TYPE[input.type] || 'bin';
	const sha256 = createHash('sha256').update(input.bytes).digest('hex');
	const store_key = studioStoreKey({ sha256, ext, at: deps.now?.() ?? new Date(), test: deps.test });
	await deps.studio.put(store_key, input.bytes, input.type);
	void deps.derive?.(store_key, input.bytes);
	const work = await mkdtemp(join(tmpdir(), 'csp-arrival-'));
	let probe: MediaProbe;
	try {
		const file = join(work, extname(fileName) ? fileName : `${fileName}.${ext}`);
		await writeFile(file, input.bytes);
		probe = await deps.probe(file);
	} finally {
		await rm(work, { recursive: true, force: true });
	}
	return { store_key, url: storedUrl(input.projectId, store_key, extname(fileName) ? fileName : `${fileName}.${ext}`), probe };
}

/** The address a studio-store object plays at: the key's day and digest, then the file's own name (`storeKeyOfPath`). */
export function storedUrl(projectId: string, key: string, fileName: string): string {
	const match = /^(tests\/)?media-uploads\/(\d{4}\/\d{2}_\d{2}\/[0-9a-f]{64})\/original\.[a-z0-9]+$/.exec(key);
	if (!match) throw new Error(`Not a studio store key: ${key}`);
	return `/api/projects/${projectId}/files/stored/${match[1] ?? ''}${match[2]}/${encodeURIComponent(safeFileName(fileName))}`;
}

export interface DropDeps extends ArrivalDeps {
	gateway: ProjectCommandGateway;
	/** Review Room, when this copy is linked to it; a drop on a coded shot of a connected project is pushed there. */
	push: PushDeps | null;
}

export type DropInput = {
	projectId: string; name: string; kind: 'image' | 'video'; type: string; bytes: Uint8Array; expectedVersion: number;
	cardId?: string | null; groupId?: string | null; benched?: boolean;
};

export type DroppedTake = { asset_id: string; kind: 'image' | 'video'; name: string; mime_type: string; url: string; store_key: string; created_at: string } & MediaProbe;

type Outcome = Awaited<ReturnType<ProjectCommandGateway['addTake']>>;
export type DropResult =
	| { ok: true; outcome: Extract<Outcome, { ok: true }>; take: DroppedTake; beatId: string; stored: { code: string; version: number } | null; storeMessage: string | null }
	| { ok: false; outcome: Extract<Outcome, { ok: false }> };

/**
 * A file dropped on the board (AD-1, AD-3): into the studio store, then a take on `cardId` (add_take) or a new beat
 * (add_beat). On a connected project, a drop on a coded shot is pushed to Review Room like a render (the 2026-11-23
 * gap); a shot with no code yet keeps it unstored until it gets one.
 */
export async function receiveDrop(deps: DropDeps, input: DropInput): Promise<DropResult> {
	const takeId = uuid7ish();
	const arrived = await storeArrival(deps, { projectId: input.projectId, fileName: input.name, bytes: input.bytes, type: input.type });
	const take: DroppedTake = { asset_id: takeId, kind: input.kind, name: input.name, mime_type: input.type, url: arrived.url, store_key: arrived.store_key, ...arrived.probe, created_at: (deps.now?.() ?? new Date()).toISOString() };
	const beatId = input.cardId ?? uuid7ish();
	const outcome = input.cardId
		? await deps.gateway.addTake({ command: 'add_take', project_id: input.projectId, expected_version: input.expectedVersion, card_id: input.cardId, take })
		: await deps.gateway.addBeat({
			command: 'add_beat', project_id: input.projectId, expected_version: input.expectedVersion, card_id: beatId,
			title: input.name.replace(/\.[^.]+$/, '').slice(0, 200) || 'Dropped file', take, ...(input.groupId ? { group_id: input.groupId } : {}),
			...(input.benched === false ? { benched: false } : {})
		});
	// The stored object stays: keys are content-addressed, and the same bytes may already back another take.
	if (!outcome.ok) return { ok: false, outcome };
	let stored: { code: string; version: number } | null = null, storeMessage: string | null = null;
	if (input.cardId && deps.push && isConnected(outcome.data)) {
		try {
			const pushed = await pushTake(deps.push, input.projectId, takeId);
			if (pushed.ok) { stored = { code: pushed.code, version: pushed.version }; outcome.data = pushed.project; }
			else storeMessage = pushed.message;
		} catch (cause) { storeMessage = cause instanceof Error ? cause.message : 'Review Room did not take the file'; }
	}
	return { ok: true, outcome, take, beatId, stored, storeMessage };
}

const isConnected = (project: Project) => Boolean(project.series || project.review_room);

export interface WorkingCopyDeps {
	studio: StudioStore | null;
	/** Review Room's signed links for a stored take's version, when this copy is linked to it. */
	versionMedia?: ((versionId: string) => Promise<{ original: { url: string } }>) | null;
	fetch?: typeof fetch;
	/** Where working copies are kept; the system temp folder by default, never a project folder. */
	dir?: string;
}

/**
 * A take's bytes as a file a tool can read (ffmpeg, the Higgsfield CLI): an unstored take from the studio store, a
 * stored one from Review Room. Copies are named by content key or version, so one never goes stale; null when the
 * take is in neither (an old local file is read where it is). Any project file goes through `ProjectMedia.local`.
 */
export async function workingCopy(deps: WorkingCopyDeps, take: { store_key?: string; review_room?: { version_id: string }; name: string }, as?: string): Promise<string | null> {
	const dir = deps.dir ?? join(tmpdir(), 'csp-working-copies');
	const ext = extname(take.store_key ?? take.name).toLowerCase();
	// `as` keeps the file's own name (a tool that reads a name off the file): `<dir>/<content key>/<as>`.
	const named = as ? safeFileName(as) : null;
	if (take.store_key && deps.studio) {
		const file = named ? join(dir, take.store_key.split('/').at(-2)!, named) : join(dir, `${take.store_key.split('/').at(-2)}${ext}`);
		const studio = deps.studio, key = take.store_key;
		return copyOnce(file, async () => {
			const object = await studio.read(key);
			return object && save(file, new Uint8Array(await object.arrayBuffer()));
		});
	}
	if (take.review_room && deps.versionMedia) {
		const file = named ? join(dir, `rr-${safeFileName(take.review_room.version_id)}`, named) : join(dir, `rr-${safeFileName(take.review_room.version_id)}${ext}`);
		const versionMedia = deps.versionMedia, versionId = take.review_room.version_id;
		return copyOnce(file, async () => {
			const media = await versionMedia(versionId);
			const response = await fetchWithHeadersTimeout(deps.fetch ?? fetch, media.original.url, {}, MEDIA_HEADERS_TIMEOUT_MS);
			if (!response.ok) { await response.body?.cancel(); throw new Error(`Review Room media answered ${response.status}`); }
			return save(file, new Uint8Array(await response.arrayBuffer()));
		});
	}
	return null;
}

const exists = (file: string) => stat(file).then((info) => info.isFile(), () => false);
/** Copies under way, by file: requests for the same take while one is being copied share it. */
const copying = new Map<string, Promise<string | null>>();
async function copyOnce(file: string, copy: () => Promise<string | null>): Promise<string | null> {
	if (await exists(file)) return file;
	const pending = copying.get(file);
	if (pending) return pending;
	const started = copy().finally(() => copying.delete(file));
	copying.set(file, started);
	return started;
}
async function save(file: string, bytes: Uint8Array): Promise<string> {
	await mkdir(dirname(file), { recursive: true });
	// A name of its own per copy, so two copies of one take (two processes, or a copy racing a cleanup) never share a part file.
	const partial = `${file}.${randomUUID()}.part`;
	await writeFile(partial, bytes);
	await rename(partial, file);
	return file;
}

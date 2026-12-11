import { error } from '@sveltejs/kit';
import { readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { dirname, extname, join, resolve, sep } from 'node:path';
import type { ProductionAsset } from '$lib/domain/schemas';
import { videoPoster } from '$lib/server/video-posters';
import { proxyCacheDir, videoProxy } from '$lib/server/video-proxies';
import { videoStrip } from '$lib/server/video-strips';
import { referenceImageSize, type ReferenceVariantCache } from '$lib/server/reference-variants';
import { besideKey, type StudioStore } from '$lib/server/studio-store';
import { DERIVED, derivedFolderOf, storedDerivedFolder, storedTakeSha, type DerivedMaker, type DerivedName } from '$lib/server/studio-derived';
import { fetchWithHeadersTimeout, MEDIA_HEADERS_TIMEOUT_MS } from '$lib/server/fetch-timeout';

/**
 * The media route `GET /api/projects/[projectId]/files/[...path]` (ADR 0016, #116). The address a take is played at
 * stays the same; where its bytes come from is decided per request:
 *   1. a stored take (Review Room version) plays from Review Room's presigned original, poster from the same reply;
 *   2. an unstored take (studio-store key) streams from the studio store;
 *   3. a local file under `<root>/<projectId>/files/`, while it still exists, is the fallback.
 * Byte ranges pass through every path so the players and the GPU decoder can seek. Posters, strips and playback
 * copies of a take on the server are read from the studio store, or made there on first ask (`studio-derived.ts`,
 * #118); nothing here writes media to disk except the old local derivatives, made only from a local file.
 */

export const MIME: Record<string, string> = {
	'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
	'.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
	'.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4'
};

export type FileLocation = ({ review_room: string } | { store_key: string }) & { fallback?: FileLocation };

/** Review Room's short-lived signed links for one version (GET /api/v1/versions/{id}/media). */
export interface VersionMedia {
	original: { url: string; mimeType: string; sizeBytes: number; expiresAt: number };
	poster: { url: string; expiresAt: number } | null;
}

export interface ProjectFileDeps {
	projectRoot: string;
	/** Where the take at this file address lives, or null for a file known only by its path. */
	locate(projectId: string, fileUrl: string): Promise<FileLocation | null>;
	media: { get(versionId: string): Promise<VersionMedia> } | null;
	store: StudioStore | null;
	fetch: typeof fetch;
	variants: ReferenceVariantCache | null;
	/** Makes posters, strips and playback copies into the studio store; without it a missing one is a 404. */
	derived?: DerivedMaker | null;
	/** A copy that is not Hosted Studio writes its stored takes' derived files under the store's `tests/`. */
	testCopy?: boolean;
}

const pathOf = (url: string) => {
	const bare = url.split(/[?#]/)[0];
	try { return decodeURIComponent(bare); } catch { return bare; }
};

/**
 * A studio-store address carries its own key (#117): `stored/[tests/]YYYY/MM_DD/<sha256>/<file name>` is the object
 * `[tests/]media-uploads/YYYY/MM_DD/<sha256>/original.<ext>`, so files that are not takes (a grid, a Prep source)
 * play without a ledger entry. Null for any other path.
 */
export function storeKeyOfPath(path: string): string | null {
	const match = /^stored\/(tests\/)?(\d{4})\/(\d{2}_\d{2})\/([0-9a-f]{64})\/[^/]+\.([A-Za-z0-9]{1,8})$/.exec(path);
	return match ? `${match[1] ?? ''}media-uploads/${match[2]}/${match[3]}/${match[4]}/original.${match[5].toLowerCase()}` : null;
}

/** The take (production asset) whose address is this file, and where its bytes are. */
export function locateTake(assets: readonly ProductionAsset[], fileUrl: string): FileLocation | null {
	const wanted = pathOf(fileUrl);
	const asset = assets.find((entry) => pathOf(entry.url) === wanted && (entry.review_room || entry.store_key));
	if (asset?.review_room) return { review_room: asset.review_room.version_id };
	if (asset?.store_key) return { store_key: asset.store_key };
	return null;
}

/**
 * Folding a ledger is costly and a seeking player asks many times a second, so each project's address → location
 * index is kept until its ledger changes (`stamp` is the ledger's mtime, or null when there is no project).
 */
export function createFileLocator(read: (projectId: string) => Promise<{ production: { assets: ProductionAsset[] }; stored_files?: Record<string, string> } | null>, stamp: (projectId: string) => Promise<number | null>) {
	const cache = new Map<string, { stamp: number; index: Map<string, FileLocation> }>();
	return async (projectId: string, fileUrl: string): Promise<FileLocation | null> => {
		const current = await stamp(projectId);
		if (current === null) return null;
		let entry = cache.get(projectId);
		if (entry?.stamp !== current) {
			const project = await read(projectId);
			const index = new Map<string, FileLocation>();
			// Files moved off this computer (#119): `rr:<version id>` or a studio-store key, by path under files/.
			for (const [path, where] of Object.entries(project?.stored_files ?? {})) {
				index.set(`/api/projects/${projectId}/files/${path}`, where.startsWith('rr:') ? { review_room: where.slice(3) } : { store_key: where });
			}
			for (const asset of project?.production.assets ?? []) {
				const location = locateTake([asset], asset.url);
				// The take's own link wins; its moved bytes stand in when that link cannot be read.
				const moved = index.get(pathOf(asset.url));
				if (location) index.set(pathOf(asset.url), moved && 'store_key' in moved && 'review_room' in location ? { ...location, fallback: moved } : location);
			}
			entry = { stamp: current, index };
			cache.set(projectId, entry);
		}
		return entry.index.get(pathOf(fileUrl)) ?? null;
	};
}

/** Links live 10 minutes; one is handed out only while it has more than 3 left, and asked for again after 5. */
export function createVersionMediaCache(fetchMedia: (versionId: string) => Promise<VersionMedia>, now: () => number = Date.now) {
	const cache = new Map<string, { at: number; media: VersionMedia }>();
	return {
		async get(versionId: string): Promise<VersionMedia> {
			const hit = cache.get(versionId), time = now();
			if (hit && time - hit.at < 300_000 && hit.media.original.expiresAt - time > 180_000) return hit.media;
			const media = await fetchMedia(versionId);
			cache.set(versionId, { at: time, media });
			if (cache.size > 500) cache.delete(cache.keys().next().value!);
			return media;
		}
	};
}

type Want = 'original' | 'proxy' | 'poster' | 'strip';

/** A media element follows a cross-origin redirect without CORS; fetch() (the GPU decoder, UrlSource) cannot. */
const isMediaElement = (request: Request) => ['video', 'audio', 'image', 'document'].includes(request.headers.get('sec-fetch-dest') ?? '');

const redirect = (location: string) => new Response(null, { status: 302, headers: { location, 'cache-control': 'private, no-store' } });

/** Hand an upstream reply on with the headers a seeking player needs. */
function relay(upstream: Response, type: string, cache: string): Response {
	const headers = new Headers({ 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': cache });
	for (const name of ['content-length', 'content-range', 'etag', 'last-modified']) {
		const value = upstream.headers.get(name);
		if (value) headers.set(name, value);
	}
	return new Response(upstream.body, { status: upstream.status, headers });
}

/** What a stored take gets in the studio store: Review Room makes its poster, not these. */
const STORED_DERIVED: readonly DerivedName[] = ['proxy.mp4', 'strip.jpg'];

const still = (bytes: Uint8Array) => new Response(bytes as BodyInit, { headers: { 'content-type': 'image/jpeg', 'content-length': String(bytes.byteLength), 'cache-control': 'private, max-age=86400' } });

/** A derived still from the store, or made now (once) and handed back; `later` are then made in the background. */
async function derivedStill(deps: ProjectFileDeps, folder: string, at: number, source: () => Promise<Uint8Array>, names?: readonly DerivedName[], name: 'poster.jpg' | 'strip.jpg' = 'poster.jpg', later?: readonly DerivedName[]): Promise<Response | null> {
	if (!deps.store) return null;
	if (at > 0) return deps.derived ? still(await deps.derived.posterAt(folder, at, source)) : null;
	const kept = await deps.store.read(folder + name);
	if (kept) return relay(kept, 'image/jpeg', 'private, max-age=86400');
	if (!deps.derived) return null;
	const made = (await deps.derived.derive(folder, source, names))[name];
	if (made && later) void deps.derived.derive(folder, source, later).catch((cause) => console.warn(`Derived files pending for ${folder}: ${cause instanceof Error ? cause.message : cause}`));
	if (made) return still(made);
	const raced = await deps.store.read(folder + name); // made by a request that was already under way
	return raced && relay(raced, 'image/jpeg', 'private, max-age=86400');
}

/** The playback copy from the store; when there is none yet it is started in the background and null is returned. */
async function derivedProxy(deps: ProjectFileDeps, folder: string, range: string | null, source: () => Promise<Uint8Array>, names?: readonly DerivedName[]): Promise<Response | null> {
	const proxy = deps.store && (await deps.store.read(folder + 'proxy.mp4', range));
	if (proxy) return relay(proxy, 'video/mp4', 'private, max-age=86400');
	void deps.derived?.derive(folder, source, names).catch((cause) => console.warn(`Playback copy pending for ${folder}: ${cause instanceof Error ? cause.message : cause}`));
	return null;
}

async function fromReviewRoom(deps: ProjectFileDeps, versionId: string, want: Want, request: Request, type: string, at: number): Promise<Response | null> {
	if (!deps.media) return null;
	const media = await deps.media.get(versionId);
	if (want === 'poster' && at === 0 && media.poster) return isMediaElement(request) ? redirect(media.poster.url) : relayLink(deps, media.poster.url, request, 'image/jpeg');
	// The strip, the playback copy and a trimmed poster are ours, kept in the studio store under the file's sha256.
	const sha = storedTakeSha(media.original.url);
	const folder = sha && deps.store ? storedDerivedFolder(sha, deps.testCopy ?? true) : null;
	const source = async () => {
		// Asked for again when the work starts: a queued job may outlive the link it was queued with.
		const upstream = await fetchWithHeadersTimeout(deps.fetch, (await deps.media!.get(versionId)).original.url, {}, MEDIA_HEADERS_TIMEOUT_MS);
		if (!upstream.ok) throw new Error(`Review Room media answered ${upstream.status}`);
		return new Uint8Array(await upstream.arrayBuffer());
	};
	if (want === 'poster') return folder ? derivedStill(deps, folder, at, source, ['poster.jpg']) : null;
	if (want === 'strip') return folder ? derivedStill(deps, folder, 0, source, STORED_DERIVED, 'strip.jpg') : null;
	if (want === 'proxy' && folder) {
		const proxy = await derivedProxy(deps, folder, request.headers.get('range'), source, STORED_DERIVED);
		if (proxy) return proxy;
	}
	// The original (and, until its playback copy is made, the proxy request too).
	if (isMediaElement(request)) return redirect(media.original.url);
	return relayLink(deps, media.original.url, request, media.original.mimeType || type);
}

async function relayLink(deps: ProjectFileDeps, link: string, request: Request, type: string): Promise<Response> {
	const range = request.headers.get('range');
	// A headers timeout only: the body is a video streamed to the player, which a whole-request timeout would cut off.
	const upstream = await fetchWithHeadersTimeout(deps.fetch, link, { headers: range ? { range } : {} }, MEDIA_HEADERS_TIMEOUT_MS);
	if (!upstream.ok && upstream.status !== 416) { await upstream.body?.cancel(); throw new Error(`Review Room media answered ${upstream.status}`); }
	return relay(upstream, type, 'private, max-age=300');
}

async function fromStudioStore(deps: ProjectFileDeps, key: string, want: Want, request: Request, type: string, at: number): Promise<Response | null> {
	if (!deps.store) return null;
	const store = deps.store;
	const range = request.headers.get('range');
	const folder = derivedFolderOf(key);
	const source = async () => {
		const original = await store.read(key);
		if (!original) throw new Error(`No original at ${key}`);
		return new Uint8Array(await original.arrayBuffer());
	};
	// A poster waits on the poster alone, as for a stored take; the playback copy and strip follow in the background,
	// under the same job a proxy or strip request for this take joins (the full set), so the proxy is encoded once.
	if (want === 'poster') return derivedStill(deps, folder, at, source, ['poster.jpg'], 'poster.jpg', DERIVED);
	if (want === 'strip') return derivedStill(deps, folder, 0, source, undefined, 'strip.jpg');
	// Until a playback copy sits beside the original, the original plays in its place.
	const proxy = want === 'proxy' ? await derivedProxy(deps, folder, range, source) : null;
	if (proxy) return proxy;
	const original = await store.read(key, range);
	// Keys are content-addressed: the bytes behind one never change.
	return original && relay(original, type, 'private, max-age=86400, immutable');
}

export async function serveProjectFile(deps: ProjectFileDeps, input: { projectId: string; path: string; request: Request; url: URL }): Promise<Response> {
	const { projectId, path, request, url } = input;
	const type = MIME[extname(path).toLowerCase()];
	if (!type) error(415, 'Unsupported media type');
	const base = resolve(join(deps.projectRoot, projectId, 'files'));
	const target = resolve(join(base, path));
	if (!target.startsWith(base + sep)) error(403, 'Path escapes project files');
	const isVideo = type.startsWith('video/');
	const want: Want = isVideo && url.searchParams.get('poster') === '1' ? 'poster' : isVideo && url.searchParams.get('strip') === '1' ? 'strip' : isVideo && url.searchParams.get('proxy') === '1' ? 'proxy' : 'original';
	// The still is the frame playback starts on: the first frame, or the in-point a trimmed clip passes as t=.
	const at = Math.min(3600, Math.max(0, Math.round(Number(url.searchParams.get('t') ?? 0) * 100) / 100 || 0));
	const hasLocal = () => stat(target).then((info) => info.isFile(), () => false);

	const variant = referenceImageSize(url.searchParams.get('variant'));
	if (type.startsWith('image/') && variant && deps.variants) {
		try {
			const bytes = await deps.variants.read(target, variant);
			const etag = `"${createHash('sha256').update(bytes).digest('hex')}"`;
			const headers = { 'content-type': 'image/webp', 'cache-control': 'private, max-age=3600', etag };
			return new Response(request.headers.get('if-none-match') === etag ? null : new Uint8Array(bytes), { status: request.headers.get('if-none-match') === etag ? 304 : 200, headers });
		} catch {
			if (await hasLocal()) error(503, 'Reference thumbnail is not ready; retry shortly');
			// No local file to make it from: the original below stands in.
		}
	}

	const storedKey = storeKeyOfPath(path);
	const location = storedKey ? { store_key: storedKey } : await deps.locate(projectId, `/api/projects/${projectId}/files/${path}`);
	// A local playback copy is kept while the file is still here (the studio store gets its own, #118): instant playback.
	const localProxyFirst = want === 'proxy' && (await hasLocal());
	if (location && !localProxyFirst) {
		let remote: Response | null = null, failed = false;
		for (let where: FileLocation | undefined = location; where && !remote; where = where.fallback) {
			try {
				remote = 'review_room' in where
					? await fromReviewRoom(deps, where.review_room, want, request, type, at)
					: await fromStudioStore(deps, where.store_key, want, request, type, at);
				failed = false;
			} catch (cause) {
				failed = true;
				console.warn(`Media for ${path} could not be read from the server: ${cause instanceof Error ? cause.message : cause}`);
			}
		}
		if (remote) return remote;
		if (!(await hasLocal())) error(failed ? 502 : 404, failed ? 'The media server is not reachable' : 'File not found');
	}
	return serveLocal(deps.projectRoot, target, type, want, at, request);
}

/** The old path: a file on this computer, and the poster/strip/proxy made from it. */
async function serveLocal(projectRoot: string, target: string, type: string, want: Want, at: number, request: Request): Promise<Response> {
	const cached = (bytes: Buffer) => {
		const etag = `"${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}"`;
		const headers = { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=86400', etag };
		return new Response(request.headers.get('if-none-match') === etag ? null : new Uint8Array(bytes), { status: request.headers.get('if-none-match') === etag ? 304 : 200, headers });
	};
	// ?poster=1 on a video: a small cached JPEG still, so boards don't download whole clips for one frame.
	if (want === 'poster') {
		try { return cached(await videoPoster(target, join(dirname(projectRoot), 'video-posters'), at)); }
		catch { error(404, 'No poster for this file'); }
	}
	// ?strip=1 on a video: its frame strip, for hover-scrub and the viewer's frame lane.
	if (want === 'strip') {
		try { return cached(await readFile(await videoStrip(target, projectRoot))); }
		catch { error(404, 'No frame strip for this file'); }
	}
	// ?proxy=1 on a video: the 480p editing proxy (made on first request when ingest didn't already make it).
	let file = target;
	if (want === 'proxy') {
		try { file = await videoProxy(target, proxyCacheDir(projectRoot)); }
		catch { error(404, 'File not found'); }
	}
	let size: number, mtime: number;
	try { const info = await stat(file); size = info.size; mtime = info.mtimeMs; }
	catch { error(404, 'File not found'); }
	// Proxies and originals never change in place (a new take is a new file), so a validator is enough.
	const etag = `"${size.toString(16)}-${Math.round(mtime).toString(16)}"`;
	const headers = { 'content-type': file === target ? type : 'video/mp4', 'cache-control': file === target ? 'no-cache' : 'private, max-age=86400', 'accept-ranges': 'bytes', etag };
	if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers });
	// Byte ranges let video players and the GPU decoder seek without re-downloading the whole file; streamed from disk.
	const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '');
	if (range && (range[1] || range[2])) {
		const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
		const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
		if (start >= size || start > end) return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${size}` } });
		return new Response(stream(file, start, end), { status: 206, headers: { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) } });
	}
	return new Response(stream(file, 0, size - 1), { headers: { ...headers, 'content-length': String(size) } });
}

const stream = (file: string, start: number, end: number) => Readable.toWeb(createReadStream(file, { start, end })) as unknown as ReadableStream<Uint8Array>;

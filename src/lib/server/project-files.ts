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

/**
 * The media route `GET /api/projects/[projectId]/files/[...path]` (ADR 0016, #116). The address a take is played at
 * stays the same; where its bytes come from is decided per request:
 *   1. a stored take (Review Room version) plays from Review Room's presigned original, poster from the same reply;
 *   2. an unstored take (studio-store key) streams from the studio store;
 *   3. a local file under `<root>/<projectId>/files/`, while it still exists, is the fallback.
 * Byte ranges pass through every path so the players and the GPU decoder can seek. Nothing here writes media to disk
 * except the old local poster/strip/proxy derivatives, made only from a local file.
 */

export const MIME: Record<string, string> = {
	'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
	'.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
	'.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4'
};

export type FileLocation = { review_room: string } | { store_key: string };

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
}

const pathOf = (url: string) => {
	const bare = url.split(/[?#]/)[0];
	try { return decodeURIComponent(bare); } catch { return bare; }
};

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
export function createFileLocator(read: (projectId: string) => Promise<{ production: { assets: ProductionAsset[] } } | null>, stamp: (projectId: string) => Promise<number | null>) {
	const cache = new Map<string, { stamp: number; index: Map<string, FileLocation> }>();
	return async (projectId: string, fileUrl: string): Promise<FileLocation | null> => {
		const current = await stamp(projectId);
		if (current === null) return null;
		let entry = cache.get(projectId);
		if (entry?.stamp !== current) {
			const project = await read(projectId);
			const index = new Map<string, FileLocation>();
			for (const asset of project?.production.assets ?? []) {
				const location = locateTake([asset], asset.url);
				if (location) index.set(pathOf(asset.url), location);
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

async function fromReviewRoom(deps: ProjectFileDeps, versionId: string, want: Want, request: Request, type: string, at: number): Promise<Response | null> {
	if (!deps.media || want === 'strip') return null;
	if (want === 'poster' && at > 0) return null;
	const media = await deps.media.get(versionId);
	const link = want === 'poster' ? media.poster?.url : media.original.url;
	if (!link) return null;
	if (isMediaElement(request)) return redirect(link);
	const range = request.headers.get('range');
	const upstream = await deps.fetch(link, { headers: range ? { range } : {} });
	if (!upstream.ok && upstream.status !== 416) { await upstream.body?.cancel(); throw new Error(`Review Room media answered ${upstream.status}`); }
	return relay(upstream, want === 'poster' ? 'image/jpeg' : media.original.mimeType || type, 'private, max-age=300');
}

async function fromStudioStore(deps: ProjectFileDeps, key: string, want: Want, request: Request, type: string, at: number): Promise<Response | null> {
	if (!deps.store) return null;
	const range = request.headers.get('range');
	if (want === 'poster' || want === 'strip') {
		if (want === 'poster' && at > 0) return null;
		const still = await deps.store.read(besideKey(key, want === 'poster' ? 'poster.jpg' : 'strip.jpg'));
		return still && relay(still, 'image/jpeg', 'private, max-age=86400');
	}
	// Until a playback copy sits beside the original (made on arrival, #118), the original plays in its place.
	const proxy = want === 'proxy' ? await deps.store.read(besideKey(key, 'proxy.mp4'), range) : null;
	if (proxy) return relay(proxy, 'video/mp4', 'private, max-age=86400');
	const original = await deps.store.read(key, range);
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

	const location = await deps.locate(projectId, `/api/projects/${projectId}/files/${path}`);
	// A local playback copy is kept while the file is still here (the studio store gets its own, #118): instant playback.
	const localProxyFirst = want === 'proxy' && (await hasLocal());
	if (location && !localProxyFirst) {
		let remote: Response | null = null, failed = false;
		try {
			remote = 'review_room' in location
				? await fromReviewRoom(deps, location.review_room, want, request, type, at)
				: await fromStudioStore(deps, location.store_key, want, request, type, at);
		} catch (cause) {
			failed = true;
			console.warn(`Media for ${path} could not be read from the server: ${cause instanceof Error ? cause.message : cause}`);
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

import { error } from '@sveltejs/kit';
import { stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { extname } from 'node:path';
import type { RequestHandler } from './$types';
import { getPublishedReader, LocalPublishedStore } from '$lib/server/published-store';

const MIME: Record<string, string> = {
	'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
	'.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4'
};

const stream = (file: string, start: number, end: number) => Readable.toWeb(createReadStream(file, { start, end })) as unknown as ReadableStream<Uint8Array>;

/**
 * Published media from the local published folder (read-only, ranged for video). The public bucket serves its own.
 * Streamed from disk, one range at a time, as the media route's local path does: a seek never reads the whole file.
 */
export const GET: RequestHandler = async ({ params, request }) => {
	const reader = getPublishedReader();
	if (!(reader instanceof LocalPublishedStore)) error(404, 'Not found');
	const type = MIME[extname(params.path).toLowerCase()];
	if (!type) error(415, 'Unsupported media type');
	const target = reader.filePath(params.slug, params.path);
	if (!target) error(404, 'Not found');
	let size: number;
	try {
		const info = await stat(target);
		if (!info.isFile()) error(404, 'Not found');
		size = info.size;
	} catch { error(404, 'Not found'); }
	const headers = { 'content-type': type, 'cache-control': 'public, max-age=300', 'accept-ranges': 'bytes' };
	const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '');
	if (range && (range[1] || range[2])) {
		const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
		const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
		if (start >= size || start > end) return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${size}` } });
		return new Response(stream(target, start, end), { status: 206, headers: { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) } });
	}
	if (size === 0) return new Response(new Uint8Array(0), { headers: { ...headers, 'content-length': '0' } });
	return new Response(stream(target, 0, size - 1), { headers: { ...headers, 'content-length': String(size) } });
};

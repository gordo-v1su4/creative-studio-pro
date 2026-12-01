import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StudioStore } from '../../src/lib/server/studio-store';

/** A real 2-second 720p clip with sound, made once per test run, for the poster/strip/proxy makers. */
const dir = await mkdtemp(join(tmpdir(), 'csp-clip-'));
const clipPath = join(dir, 'take.mp4');
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=24:duration=2', '-f', 'lavfi', '-i', 'sine=duration=2', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', clipPath]);
export const CLIP = new Uint8Array(await readFile(clipPath));
await rm(dir, { recursive: true, force: true });

/** The studio store in memory, honouring byte ranges, recording every read and write. */
export function memoryStore(initial: Record<string, Uint8Array> = {}) {
	const objects = new Map(Object.entries(initial));
	const puts: string[] = [];
	const reads: Array<{ key: string; range: string | null }> = [];
	const store: StudioStore = {
		async put(key, bytes) { puts.push(key); objects.set(key, new Uint8Array(bytes)); },
		async delete(key) { objects.delete(key); },
		async read(key, range = null) {
			reads.push({ key, range });
			const bytes = objects.get(key);
			if (!bytes) return null;
			const match = /^bytes=(\d+)-(\d*)$/.exec(range ?? '');
			if (!match) return new Response(bytes as BodyInit, { headers: { 'content-length': String(bytes.length) } });
			const start = Number(match[1]), end = match[2] ? Math.min(Number(match[2]), bytes.length - 1) : bytes.length - 1;
			return new Response(bytes.slice(start, end + 1) as BodyInit, { status: 206, headers: { 'content-length': String(end - start + 1), 'content-range': `bytes ${start}-${end}/${bytes.length}` } });
		}
	};
	return { store, objects, puts, reads };
}

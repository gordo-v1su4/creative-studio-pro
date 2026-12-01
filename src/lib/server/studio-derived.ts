import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StudioStore } from './studio-store';
import { makePoster } from './video-posters';
import { makeProxy } from './video-proxies';
import { makeStrip } from './video-strips';

/**
 * Posters, frame strips and playback copies in the studio store (ADR 0016, #118): made once, by ffmpeg in this
 * app, and kept in the store under the file's sha256 folder, never in `video-posters/`, `video-strips/`,
 * `video-proxies/` on disk. A file passes through a temporary folder only while ffmpeg reads it.
 *
 *   - Unstored take: beside its original (`media-uploads/YYYY/MM_DD/<sha256>/poster.jpg|strip.jpg|proxy.mp4`).
 *   - Stored take: Review Room makes the poster; the strip and playback copy it lacks go to
 *     `media-derived/<sha256>/` (the sha256 Review Room keeps the version under).
 *   - A trimmed clip's poster (in-point t > 0) is `poster-<t>.jpg` in the same folder, made on first ask from the
 *     playback copy: one small still per in-point actually used, so it too is made once.
 *
 * Made in the app rather than on the GPU video worker: ffmpeg already runs here with these exact settings, and the
 * worker would add an upload, a job and a download for a 2-second encode on 480p.
 */
export type DerivedName = 'poster.jpg' | 'strip.jpg' | 'proxy.mp4';
export const DERIVED: readonly DerivedName[] = ['poster.jpg', 'proxy.mp4', 'strip.jpg'];

const VIDEO = /\.(mp4|webm|mov)$/i;
export const isVideoKey = (key: string) => VIDEO.test(key);

/** The folder an original sits in; its derived files sit beside it. */
export const derivedFolderOf = (key: string) => key.slice(0, key.lastIndexOf('/') + 1);

/** The file's sha256 from a Review Room link (`…/videos/<sha256>/original.mp4?…`), or null. */
export function storedTakeSha(link: string): string | null {
	try { return /\/([0-9a-f]{64})\/original\.[a-z0-9]{1,8}$/.exec(new URL(link).pathname)?.[1] ?? null; }
	catch { return null; }
}

/** Where a stored take's strip, playback copy and trimmed posters are kept; a test copy writes under `tests/`. */
export const storedDerivedFolder = (sha256: string, test: boolean) => `${test ? 'tests/' : ''}media-derived/${sha256}/`;

export type Source = () => Promise<Uint8Array>;

export interface DerivedMaker {
	/** Make whichever of `names` the store does not hold yet; resolves with the ones made now. */
	derive(folder: string, source: Source, names?: readonly DerivedName[]): Promise<Partial<Record<DerivedName, Uint8Array>>>;
	/** The poster at a trimmed in-point, made once and kept as `poster-<t>.jpg`. */
	posterAt(folder: string, at: number, source: Source): Promise<Uint8Array>;
}

const TYPES: Record<string, string> = { jpg: 'image/jpeg', mp4: 'video/mp4' };
const typeOf = (name: string) => TYPES[name.slice(name.lastIndexOf('.') + 1)];

// A screen of cards can ask for many at once; ffmpeg runs two jobs at a time.
const LIMIT = 2;
let active = 0;
const queue: Array<() => void> = [];
async function limited<T>(work: () => Promise<T>): Promise<T> {
	if (active >= LIMIT) await new Promise<void>((resolve) => queue.push(resolve));
	active += 1;
	try { return await work(); }
	finally { active -= 1; queue.shift()?.(); }
}

async function inTemp<T>(work: (dir: string) => Promise<T>): Promise<T> {
	const dir = await mkdtemp(join(tmpdir(), 'csp-derived-'));
	try { return await work(dir); }
	finally { await rm(dir, { recursive: true, force: true }); }
}

export function createDerivedMaker(store: StudioStore): DerivedMaker {
	const inFlight = new Map<string, Promise<unknown>>();
	const once = <T>(id: string, work: () => Promise<T>): Promise<T> => {
		const pending = inFlight.get(id) as Promise<T> | undefined;
		if (pending) return pending;
		const started = work().finally(() => inFlight.delete(id));
		inFlight.set(id, started);
		return started;
	};
	const has = async (key: string) => {
		const found = await store.read(key, 'bytes=0-0');
		await found?.body?.cancel();
		return found !== null;
	};
	const bytesOf = async (key: string) => {
		const found = await store.read(key);
		return found && new Uint8Array(await found.arrayBuffer());
	};

	/** The playback copy if the store has one (it decodes fastest), else the original. */
	async function input(dir: string, folder: string, source: Source, proxy: Uint8Array | null): Promise<string> {
		const path = join(dir, proxy ? 'proxy-in.mp4' : 'original');
		await writeFile(path, proxy ?? (await source()));
		return path;
	}

	return {
		derive(folder, source, names = DERIVED) {
			return once(`derive:${folder}:${names.join(',')}`, async () => {
				const missing = (await Promise.all(names.map(async (name) => ((await has(folder + name)) ? null : name)))).filter((name): name is DerivedName => name !== null);
				if (missing.length === 0) return {};
				return limited(() => inTemp(async (dir) => {
					const storedProxy = missing.includes('proxy.mp4') ? null : await bytesOf(folder + 'proxy.mp4');
					const original = await input(dir, folder, source, storedProxy);
					const made: Partial<Record<DerivedName, Uint8Array>> = {};
					const keep = async (name: DerivedName, path: string) => {
						const bytes = new Uint8Array(await readFile(path));
						await store.put(folder + name, bytes, typeOf(name));
						made[name] = bytes;
					};
					// The poster first: it is the one a board is waiting on.
					if (missing.includes('poster.jpg')) { await makePoster(original, join(dir, 'poster.jpg')); await keep('poster.jpg', join(dir, 'poster.jpg')); }
					let stripInput = original;
					if (missing.includes('proxy.mp4')) { await makeProxy(original, join(dir, 'proxy.mp4')); await keep('proxy.mp4', join(dir, 'proxy.mp4')); stripInput = join(dir, 'proxy.mp4'); }
					if (missing.includes('strip.jpg')) { await makeStrip(stripInput, join(dir, 'strip.jpg')); await keep('strip.jpg', join(dir, 'strip.jpg')); }
					return made;
				}));
			});
		},

		posterAt(folder, at, source) {
			const key = `${folder}poster-${at}.jpg`;
			return once(key, async () => {
				const kept = await bytesOf(key);
				if (kept) return kept;
				return limited(() => inTemp(async (dir) => {
					const path = join(dir, 'poster.jpg');
					await makePoster(await input(dir, folder, source, await bytesOf(folder + 'proxy.mp4')), path, at);
					const bytes = new Uint8Array(await readFile(path));
					await store.put(key, bytes, 'image/jpeg');
					return bytes;
				}));
			});
		}
	};
}

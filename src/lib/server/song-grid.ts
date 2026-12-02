import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beatGrid, ENVELOPE_HZ, hasSignal } from '$lib/domain/music';
import { readOnsetEnvelope } from './audio-envelope';

/** A song's length and beat grid, worked out in code from its onset envelope (V1S-126): what a song gets on attach. */
export interface SongGrid { duration_s: number; bpm: number; beats: number[] }

export class SilentSongError extends Error {}

/** Reads a song's bytes through a temp copy; throws `SilentSongError` when there is nothing audible in it. */
export async function songGrid(bytes: Uint8Array, fileName: string): Promise<SongGrid> {
	const stage = await mkdtemp(join(tmpdir(), 'csp-music-'));
	let onset: number[] | null;
	try {
		const target = join(stage, fileName);
		await writeFile(target, bytes);
		onset = await readOnsetEnvelope(target);
	} finally {
		await rm(stage, { recursive: true, force: true });
	}
	if (!hasSignal(onset)) throw new SilentSongError(`${fileName} has no audible audio`);
	const grid = beatGrid(onset);
	return { duration_s: Math.round((onset.length / ENVELOPE_HZ) * 1000) / 1000, bpm: grid.bpm, beats: grid.beats };
}

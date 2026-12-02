import { json } from '@sveltejs/kit';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestHandler } from './$types';
import { idSchema } from '$lib/domain/schemas';
import { uuid7ish } from '$lib/domain/ids';
import { safeFileName } from '$lib/domain/media';
import { beatGrid, ENVELOPE_HZ, hasSignal } from '$lib/domain/music';
import { getGateway, getProjectMedia } from '$lib/server/config';
import { commandStatus } from '$lib/server/http';
import { readOnsetEnvelope } from '$lib/server/audio-envelope';

const AUDIO = /\.(mp3|wav|m4a|aac|flac|ogg|opus|aif|aiff)$/i;
const fail = (status: number, message: string) => json({ ok: false, error: { code: 'INVALID_COMMAND', message, retryable: false, source: 'music' } }, { status });

/**
 * Attach a song to a cut (V1S-126). The raw body is the audio file (name in
 * ?name=). It is kept in the studio store (#124), its beat grid is computed in
 * code, and it is set on the cut (?cut_id=, ?expected_version=). Without a
 * cut_id it becomes the project's score, the song the Agent's first cut is made to.
 */
export const POST: RequestHandler = async ({ params, request, url }) => {
	const projectId = idSchema.safeParse(params.projectId);
	if (!projectId.success) return fail(400, 'Invalid project id');
	const name = url.searchParams.get('name') ?? '';
	if (!AUDIO.test(name)) return fail(415, `${name || 'That file'} is not a song file (mp3, wav, m4a, aac, flac, ogg, aiff)`);
	const rawCutId = url.searchParams.get('cut_id');
	const cutId = rawCutId === null ? null : idSchema.safeParse(rawCutId);
	if (cutId && !cutId.success) return fail(400, 'Invalid cut_id');
	const expectedVersion = Number(url.searchParams.get('expected_version'));
	if (!Number.isInteger(expectedVersion) || expectedVersion < 0) return fail(400, 'expected_version is required');
	if (!request.body) return fail(400, 'Empty upload');

	const fileName = `${uuid7ish().slice(-8)}-${safeFileName(name)}`;
	let bytes: Uint8Array;
	try { bytes = new Uint8Array(await request.arrayBuffer()); } catch { return fail(400, 'Upload was interrupted'); }
	const stage = await mkdtemp(join(tmpdir(), 'csp-music-'));
	let onset: number[] | null;
	try {
		const target = join(stage, fileName);
		await writeFile(target, bytes);
		onset = await readOnsetEnvelope(target);
	} catch (cause) {
		return fail(400, cause instanceof Error ? cause.message : 'Could not read the song');
	} finally {
		await rm(stage, { recursive: true, force: true });
	}
	if (!hasSignal(onset)) return fail(400, `${name} has no audible audio`);
	const grid = beatGrid(onset);
	let kept;
	try { kept = await getProjectMedia().keep(projectId.data, fileName, bytes); }
	catch (cause) { return fail(503, cause instanceof Error ? cause.message : 'The studio store is not reachable'); }
	const music = { url: kept.url, name, duration_s: Math.round((onset.length / ENVELOPE_HZ) * 1000) / 1000, bpm: grid.bpm, beats: grid.beats };
	const outcome = cutId
		? await getGateway().setCutMusic({ command: 'set_cut_music', project_id: projectId.data, expected_version: expectedVersion, cut_id: cutId.data, music })
		: await getGateway().setScore({ command: 'set_score', project_id: projectId.data, expected_version: expectedVersion, music });
	if (!outcome.ok) return json(outcome, { status: commandStatus(outcome.error) });
	return json(outcome);
};

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { idSchema } from '$lib/domain/schemas';
import { uuid7ish } from '$lib/domain/ids';
import { safeFileName } from '$lib/domain/media';
import { getGateway, getProjectMedia } from '$lib/server/config';
import { commandStatus } from '$lib/server/http';
import { SilentSongError, songGrid, type SongGrid } from '$lib/server/song-grid';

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
	let grid: SongGrid;
	try { grid = await songGrid(bytes, fileName); }
	catch (cause) { return fail(400, cause instanceof SilentSongError ? `${name} has no audible audio` : cause instanceof Error ? cause.message : 'Could not read the song'); }
	let kept;
	try { kept = await getProjectMedia().keep(projectId.data, fileName, bytes); }
	catch (cause) { return fail(503, cause instanceof Error ? cause.message : 'The studio store is not reachable'); }
	const music = { url: kept.url, name, ...grid };
	const outcome = cutId
		? await getGateway().setCutMusic({ command: 'set_cut_music', project_id: projectId.data, expected_version: expectedVersion, cut_id: cutId.data, music })
		: await getGateway().setScore({ command: 'set_score', project_id: projectId.data, expected_version: expectedVersion, music });
	if (!outcome.ok) return json(outcome, { status: commandStatus(outcome.error) });
	return json(outcome);
};

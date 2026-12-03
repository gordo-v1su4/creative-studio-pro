import { json } from '@sveltejs/kit';
import { readFile } from 'node:fs/promises';
import type { RequestHandler } from './$types';
import { parseAppMap } from '$lib/domain/app-map';
import { APP_MAP_PATH } from '$lib/server/agent-voice';

/**
 * The app map's "Talk to the Agent" lists (#159): each stage's things to say and the bar's lines, for Details. Drawn
 * from `prompts/app-map.md`, the same file the voice and the Agent read, so the cheat sheet never disagrees with them.
 */
export const GET: RequestHandler = async () => {
	const text = await readFile(APP_MAP_PATH, 'utf8').catch(() => null);
	if (text === null) return json({ ok: false, error: { message: 'The app map could not be read' } }, { status: 503 });
	const { say, bar } = parseAppMap(text);
	return json({ ok: true, data: { say, bar } });
};

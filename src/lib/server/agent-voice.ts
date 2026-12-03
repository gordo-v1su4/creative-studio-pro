import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** The Agent's voice (`prompts/agent-voice.md`): one file, shared by the Brief interview and, later, the Story chat. */
export const AGENT_VOICE_PATH = join(process.cwd(), 'prompts', 'agent-voice.md');

/** Live chat 12 (V1S-577): the story craft the Agent knows (`prompts/story-craft.md`), read the same way. */
export const STORY_CRAFT_PATH = join(process.cwd(), 'prompts', 'story-craft.md');
export const readStoryCraft = (path = STORY_CRAFT_PATH) => readAgentVoice(path);

/** #159: the app map (`prompts/app-map.md`), read by the Live chat voice and the typed Agent alike. */
export const APP_MAP_PATH = join(process.cwd(), 'prompts', 'app-map.md');
export const readAppMap = (path = APP_MAP_PATH) => readAgentVoice(path);

/** The part below the file's first `---` line; '' when the file can't be read, so a turn never fails on it. */
export async function readAgentVoice(path = AGENT_VOICE_PATH): Promise<string> {
	try {
		const text = (await readFile(path, 'utf8')).replace(/\r\n/g, '\n');
		const rule = text.search(/^---$/m);
		return (rule < 0 ? text : text.slice(rule + 3)).trim();
	} catch {
		return '';
	}
}

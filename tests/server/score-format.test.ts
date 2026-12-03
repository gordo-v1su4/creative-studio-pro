import { describe, expect, test } from 'bun:test';
import tools from '../fixtures/suno/tools.json';
import { scorePrompt } from '../../src/lib/server/score-prompt';
import { instrumentalLyrics, mapScoreRequest, type ScoreFields } from '$lib/server/score-takes';
import type { SunoToolInfo } from '$lib/server/suno';
import type { AgentModelClient } from '../../src/lib/server/model-provider';
import type { Project } from '../../src/lib/domain/schemas';

/**
 * GhostSuno's reply end to end (2026-12-03): the model's JSON is parsed into the Score fields, and what goes to
 * Suno has every direction in brackets (Suno sings any loose line) and nothing to avoid left in Styles.
 */
const create = tools.tools.find((tool) => tool.name === 'audio-create') as SunoToolInfo;
const A = '01a0fda5-0000-7000-8000-00000000000a', CUT = '01a0fda5-0000-7000-8000-0000000000c1';
const project = {
	title: 'TR120 — One-Minute Trailer',
	series: { scenes: [{ characters: ['Kai Santana'] }] },
	production: { cards: [{ card_id: A, beat: 'A boy crosses the quad at night.' }], cuts: [{ cut_id: CUT, name: 'Cut 1', entries: [{ entry_id: A, card_id: A, asset_id: A, in_s: 0, out_s: 60 }] }] }
} as unknown as Project;

/** The model answers once with this text; the reply goes through the real parser. */
async function written(reply: string) {
	const client: AgentModelClient = { choice: { provider: 'kimi', model: 'k3' } as never, generate: async () => reply };
	const score = await scorePrompt(client, project, CUT);
	if (!score) throw new Error('no score');
	return score;
}

/** What Suno would be sent for these fields (nothing is sent: mapScoreRequest only builds the call). */
function sent(fields: { cue: string; styles: string; lyrics: string; exclude: string }) {
	const score: ScoreFields = { title: fields.cue, styles: fields.styles, lyrics: fields.lyrics, exclude: fields.exclude };
	return mapScoreRequest(create, score, { length_s: 60, advanced_controls: true, key: '01a0fda5-0000-7000-8000-0000000000f1' }).args;
}

describe('GhostSuno reply → Suno fields', () => {
	test('the new layout parses and goes to Suno exactly as written', async () => {
		const lyrics = '[Intro]\n[low sustained strings, distant metallic hits]\n\n[Build]\n[frame drums enter, pulse tightens]\n\n[Silence]\n\n[Drop]\n[full low ensemble hit, heavy percussion]\n\n[Outro]\n[unresolved low string tail]';
		const styles = 'dark cinematic trailer score, D Phrygian, 120 bpm, staccato low strings, bowed metal, ritual frame drums, heavy hit drops, wide dark mix, instrumental';
		const exclude = 'techno, EDM, dubstep, trap, pop, vocals, singing, choir, heroic, uplifting, triumphant, fanfare, trailer braams, happy, major key';
		const score = await written(JSON.stringify({ cue: 'Trailer cue, dread to drop, 60 s', styles, lyrics, exclude, advice: 'Weirdness low.' }));
		expect(score.lyrics).toBe(lyrics);
		const args = sent(score);
		expect(args.lyrics).toBe(lyrics);
		expect(args.style).toBe(styles);
		expect(args.negative_style).toBe(exclude);
		expect(args.instrumental).toBe(true);
	});

	test('the old layout (loose directions, negatives in Styles) is repaired at send', async () => {
		const lyrics = '[Intro]\n60 bpm; low drones and bowed metal, no drums yet\n[Build]\nframe drums enter, the pulse tightens\n\n[Silence]\n[Drop]\nfull ensemble hit';
		const styles = 'dark cinematic trailer score, D Phrygian, 120 bpm, low strings, -techno, -vocals, no choir, without fanfare';
		const score = await written(JSON.stringify({ cue: 'Trailer cue', styles, lyrics, exclude: 'techno, EDM, vocals', advice: '' }));
		const args = sent(score);
		expect(args.lyrics).toBe('[Intro]\n[60 bpm; low drones and bowed metal, no drums yet]\n[Build]\n[frame drums enter, the pulse tightens]\n\n[Silence]\n[Drop]\n[full ensemble hit]');
		expect(args.style).toBe('dark cinematic trailer score, D Phrygian, 120 bpm, low strings');
		expect(args.negative_style).toBe('techno, EDM, vocals, choir, fanfare');
	});

	test('the all-in-Styles way keeps [Instrumental] as the whole lyrics', async () => {
		const score = await written(JSON.stringify({ cue: 'Cue', styles: 'brooding orchestral trailer score, 120 bpm, low strings and frame drums', lyrics: '[Instrumental]', exclude: 'vocals', advice: '' }));
		expect(sent(score).lyrics).toBe('[Instrumental]');
	});

	test('a tag and its direction on one line become two bracketed lines', () => {
		expect(instrumentalLyrics('[Drop] full low ensemble hit\n[Outro]: [unresolved tail]')).toBe('[Drop]\n[full low ensemble hit]\n[Outro]\n[unresolved tail]');
	});

	test('markdown around the lyrics never reaches Suno', () => {
		expect(instrumentalLyrics('```\n**[Intro]**\n- low strings\n```')).toBe('[Intro]\n[low strings]');
	});
});

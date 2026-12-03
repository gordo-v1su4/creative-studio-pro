import { beforeEach, expect, test } from 'bun:test';
import type { ScoreScreen } from '../../src/lib/domain/score-voice';

/**
 * Score by voice (#147 / V1S-617), the browser end: the spoken moves run the Score panel's own functions (the ones its
 * buttons call), and the two that spend run only on a spoken yes to their price question. Fake panel; nothing real.
 */
const g = globalThis as unknown as Record<string, unknown>;
// Runes code outside the Svelte compiler: `$state(x)` is just x.
g.$state = (value: unknown) => value;

const { scoreVoice } = await import('../../src/lib/ui/cut/score-voice.svelte');

let calls: string[] = [];
let shown: ScoreScreen;
let unregister: () => void = () => {};

beforeEach(() => {
	unregister();
	scoreVoice.reset();
	calls = [];
	shown = {
		filled: true, making: false, ask: { price_credits: 10, credits_left: 1240, can: true, reason: null }, download_credits: 59,
		takes: [{ status: 'ready' }, { status: 'needs_download_credit' }]
	};
	unregister = scoreVoice.provide({
		screen: () => shown,
		rewrite: async (note) => { calls.push(`rewrite:${note}`); return true; },
		play: (n) => calls.push(`play:${n}`),
		listen: (n) => calls.push(`listen:${n}`),
		ask: async () => { calls.push('ask'); return true; },
		use: async (n) => { calls.push(`use:${n}`); return true; }
	});
});

test('free moves run the panel functions at once', async () => {
	expect(await scoreVoice.said('rewrite the score: more pulse')).toContain('The app did it');
	expect(await scoreVoice.said('play take 1')).toContain('playing on its own');
	expect(await scoreVoice.said('play take 1 against the cut')).toContain('against the cut');
	expect(calls).toEqual(['rewrite:more pulse', 'play:1', 'listen:1']);
});

test("a take not downloaded is not played: the voice points at Suno's player", async () => {
	expect(await scoreVoice.said('play take 2')).toContain("Click play on Suno's player for take 2.");
	expect(calls).toEqual([]);
});

test('use take 2: the price question first, the download only on yes', async () => {
	const asked = await scoreVoice.said('use take 2');
	expect(asked).toContain("That's 1 of your download credits, 59 left this month. Use take 2?");
	expect(calls).toEqual([]);
	expect(await scoreVoice.said('yes')).toContain('downloading');
	expect(calls).toEqual(['use:2']);
	// The yes is used up: another yes spends nothing.
	expect(await scoreVoice.said('yes')).toBeNull();
	expect(calls).toEqual(['use:2']);
});

test('ask Suno: a no, or other words, spend nothing', async () => {
	expect(await scoreVoice.said('ask Suno')).toContain("That's 10 credits for two takes, 1,240 left. Ask Suno?");
	expect(await scoreVoice.said('no')).toContain('Nothing was spent');
	expect(await scoreVoice.said('yes')).toBeNull();
	await scoreVoice.said('ask Suno');
	// Other words drop the question and are read as usual.
	expect(await scoreVoice.said('play take 1')).toContain('playing');
	expect(await scoreVoice.said('yes')).toBeNull();
	expect(calls).toEqual(['play:1']);
});

test('a yes after the price moved asks again; nothing is spent', async () => {
	await scoreVoice.said('use take 2');
	shown = { ...shown, download_credits: 58 };
	expect(await scoreVoice.said('yes')).toContain('58 left this month. Use take 2?');
	expect(calls).toEqual([]);
	expect(await scoreVoice.said('yes')).toContain('downloading');
	expect(calls).toEqual(['use:2']);
});

test('a yes long after the question spends nothing', async () => {
	await scoreVoice.said('use take 2', 1000);
	expect(await scoreVoice.said('yes', 1000 + 5 * 60_000)).toContain('nothing was spent');
	expect(calls).toEqual([]);
});

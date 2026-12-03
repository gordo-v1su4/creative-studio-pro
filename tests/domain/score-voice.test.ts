import { describe, expect, test } from 'bun:test';
import { confirmSaid, planScoreMove, scoreMoveSaid, scoreYes, type ScoreScreen } from '../../src/lib/domain/score-voice';

/** Score by voice (#147 / V1S-617): which words are score moves, what each says, and the spoken yes before a spend. */

const screen = (extra: Partial<ScoreScreen> = {}): ScoreScreen => ({
	filled: true, making: false,
	ask: { price_credits: 10, credits_left: 1240, can: true, reason: null },
	download_credits: 59,
	takes: [{ status: 'ready' }, { status: 'needs_download_credit' }],
	...extra
});
const open = { panel: true };
const closed = { panel: false };

describe('the words', () => {
	test('open the score, in a few ways', () => {
		for (const said of ['Open the score.', 'open score', 'show me the score panel', 'Okay, pull up the score', 'score takes']) expect(scoreMoveSaid(said, closed)).toEqual({ type: 'open' });
	});
	test('rewrite the score with a note keeps the note as said', () => {
		expect(scoreMoveSaid('Rewrite the score: needs a pulse from the start, fewer stops.', closed)).toEqual({ type: 'rewrite', note: 'needs a pulse from the start, fewer stops.' });
		expect(scoreMoveSaid('rewrite the score with more drums', closed)).toEqual({ type: 'rewrite', note: 'more drums' });
		expect(scoreMoveSaid('write the score again', closed)).toEqual({ type: 'rewrite', note: '' });
	});
	test('play take N: just the music, only while the score is open', () => {
		expect(scoreMoveSaid('play take 1', open)).toEqual({ type: 'play', take: 1, against_cut: false });
		expect(scoreMoveSaid('Play take two.', open)).toEqual({ type: 'play', take: 2, against_cut: false });
		expect(scoreMoveSaid('play the first take', open)).toEqual({ type: 'play', take: 1, against_cut: false });
		// With the Score panel closed, "play take 1" is the viewer's take (steering), not a score move.
		expect(scoreMoveSaid('play take 1', closed)).toBeNull();
		// "Score take" says which it is, panel or not.
		expect(scoreMoveSaid('play score take 2', closed)).toEqual({ type: 'play', take: 2, against_cut: false });
	});
	test('play take N against the cut', () => {
		expect(scoreMoveSaid('play take 1 against the cut', closed)).toEqual({ type: 'play', take: 1, against_cut: true });
		expect(scoreMoveSaid('Play take two against the picture.', open)).toEqual({ type: 'play', take: 2, against_cut: true });
		expect(scoreMoveSaid('play take 2 with the cut', open)).toEqual({ type: 'play', take: 2, against_cut: true });
	});
	test('ask Suno and use take N', () => {
		expect(scoreMoveSaid('Ask Suno.', closed)).toEqual({ type: 'ask_suno' });
		expect(scoreMoveSaid('send it to suno', closed)).toEqual({ type: 'ask_suno' });
		expect(scoreMoveSaid('use take 2', open)).toEqual({ type: 'use', take: 2 });
		expect(scoreMoveSaid('use score take two', closed)).toEqual({ type: 'use', take: 2 });
		expect(scoreMoveSaid('use take 2', closed)).toBeNull();
	});
	test('other words are not score moves', () => {
		for (const said of ['play', 'pause', 'open DRP_0040', 'what does the score sound like to you']) expect(scoreMoveSaid(said, open)).toBeNull();
	});
});

describe('what each move does', () => {
	test('open, rewrite and a ready take are done at once', () => {
		expect(planScoreMove({ type: 'open' }, screen())).toMatchObject({ kind: 'do' });
		expect(planScoreMove({ type: 'rewrite', note: 'x' }, screen())).toMatchObject({ kind: 'do' });
		expect(planScoreMove({ type: 'play', take: 1, against_cut: false }, screen())).toMatchObject({ kind: 'do' });
		expect(planScoreMove({ type: 'play', take: 1, against_cut: true }, screen())).toMatchObject({ kind: 'do' });
	});
	test('a take not downloaded plays only in Suno\'s player: the voice says so instead', () => {
		expect(planScoreMove({ type: 'play', take: 2, against_cut: false }, screen())).toEqual({ kind: 'refuse', say: "Click play on Suno's player for take 2." });
		expect(planScoreMove({ type: 'play', take: 2, against_cut: true }, screen())).toEqual({ kind: 'refuse', say: "Click play on Suno's player for take 2. To hear it against the cut, use it first." });
	});
	test('takes still making, failed or not there', () => {
		expect(planScoreMove({ type: 'play', take: 1, against_cut: false }, screen({ takes: [{ status: 'making' }] }))).toMatchObject({ kind: 'refuse', say: 'Take 1 is still being made.' });
		expect(planScoreMove({ type: 'play', take: 2, against_cut: false }, screen({ takes: [] }))).toMatchObject({ kind: 'refuse', say: 'There is no take 2 yet.' });
		expect(planScoreMove({ type: 'use', take: 1 }, screen({ takes: [{ status: 'failed' }] }))).toMatchObject({ kind: 'refuse' });
	});
	test('use take N says the price and waits', () => {
		expect(planScoreMove({ type: 'use', take: 2 }, screen())).toEqual({ kind: 'ask', question: "That's 1 of your download credits, 59 left this month. Use take 2?" });
		expect(planScoreMove({ type: 'use', take: 2 }, screen({ download_credits: null }))).toEqual({ kind: 'ask', question: "That's 1 of your download credits; Suno didn't say how many are left. Use take 2?" });
		expect(planScoreMove({ type: 'use', take: 2 }, screen({ download_credits: 0 }))).toMatchObject({ kind: 'refuse' });
		expect(planScoreMove({ type: 'use', take: 1 }, screen({ takes: [{ status: 'ready', used: true }] }))).toEqual({ kind: 'refuse', say: 'Take 1 is already on the Music lane.' });
		// A take with only its listening copy can still be used (#160), and the stems' price is said with the download credit.
		expect(planScoreMove({ type: 'use', take: 1 }, screen({ stem_credits: 10 }))).toEqual({ kind: 'ask', question: "That's 1 of your download credits, 59 left this month and 10 credits for the vocals and instrumental stems. Use take 1?" });
	});
	test('ask Suno says the price and waits; refuses when it cannot be sent', () => {
		expect(planScoreMove({ type: 'ask_suno' }, screen())).toEqual({ kind: 'ask', question: "That's 10 credits for two takes, 1,240 left. Ask Suno?" });
		expect(planScoreMove({ type: 'ask_suno' }, screen({ ask: { price_credits: 10, credits_left: null, can: true, reason: null } }))).toEqual({ kind: 'ask', question: "That's 10 credits for two takes. Ask Suno?" });
		expect(planScoreMove({ type: 'ask_suno' }, screen({ ask: null }))).toMatchObject({ kind: 'refuse' });
		expect(planScoreMove({ type: 'ask_suno' }, screen({ filled: false }))).toMatchObject({ kind: 'refuse' });
		expect(planScoreMove({ type: 'ask_suno' }, screen({ making: true }))).toMatchObject({ kind: 'refuse' });
		expect(planScoreMove({ type: 'ask_suno' }, screen({ ask: { price_credits: 10, credits_left: 4, can: false, reason: 'Not enough credits.' } }))).toEqual({ kind: 'refuse', say: 'Not enough credits.' });
	});
});

describe('the spoken yes', () => {
	test('yes and no words', () => {
		for (const said of ['Yes.', 'yeah', 'yep do it', 'go ahead', 'Okay, use it.', 'sure', 'yes please', 'send it', 'ask them']) expect(confirmSaid(said)).toBe('yes');
		for (const said of ['No.', 'nope', 'cancel', 'not now', "don't", 'never mind', 'no thanks', 'wait']) expect(confirmSaid(said)).toBe('no');
		for (const said of ['play take 1', 'what is it like', 'yes but rewrite it first']) expect(confirmSaid(said)).toBeNull();
	});
	test('a yes runs the move only when it is still the same ask, at the same price, and not stale', () => {
		const pending = { move: { type: 'use' as const, take: 2 }, question: "That's 1 of your download credits, 59 left this month. Use take 2?", at: 1000 };
		expect(scoreYes(pending, screen(), 2000)).toEqual({ kind: 'run' });
		// The count moved (another device used one): ask again with the new count, nothing spent.
		expect(scoreYes(pending, screen({ download_credits: 58 }), 2000)).toEqual({ kind: 'ask', question: "That's 1 of your download credits, 58 left this month. Use take 2?" });
		// The take came in some other way: nothing to spend.
		expect(scoreYes(pending, screen({ takes: [{ status: 'ready' }, { status: 'ready', used: true }] }), 2000)).toMatchObject({ kind: 'refuse' });
		// Two minutes on, a yes is about something else.
		expect(scoreYes(pending, screen(), 1000 + 121_000)).toMatchObject({ kind: 'stale' });
	});
});


describe('the score from anywhere, and notes about the takes (#159)', () => {
	const closed = { panel: false };
	const open = { panel: true };
	test('"let\'s do the music" and asking for Suno open Score takes', () => {
		for (const said of ["Let's do the music.", 'where is Suno?', "Where's the score?", 'can Suno make us a track?', 'have Suno make a song', 'work on the score', 'open Suno']) expect(scoreMoveSaid(said, closed)).toEqual({ type: 'open' });
	});
	test('a note about the takes is a rewrite with their words, only while the score is on screen', () => {
		expect(scoreMoveSaid("It's not trailer enough.", open)).toEqual({ type: 'rewrite', note: "It's not trailer enough." });
		expect(scoreMoveSaid('make it darker and slower', open)).toEqual({ type: 'rewrite', note: 'make it darker and slower' });
		expect(scoreMoveSaid('too many words in the chorus', open)).toEqual({ type: 'rewrite', note: 'too many words in the chorus' });
		expect(scoreMoveSaid("It's not trailer enough.", closed)).toBeNull();
		// On Sound with Score takes closed, a complaint is about the mix: no rewrite, but "take 2" is still a score take.
		expect(scoreMoveSaid("it's too loud", { panel: true, notes: false })).toBeNull();
		expect(scoreMoveSaid('use take 2', { panel: true, notes: false })).toEqual({ type: 'use', take: 2 });
	});
	test('praise, a yes or no, and moves are not notes', () => {
		for (const said of ["it's great", 'love it', 'not now', 'no', 'that\'s the pick', 'go to the latest cut', 'more']) expect(scoreMoveSaid(said, open)).toBeNull();
		expect(scoreMoveSaid("it's good but too slow", open)).toEqual({ type: 'rewrite', note: "it's good but too slow" });
	});
});

describe('takes past two (#160)', () => {
	test('take numbers across requests are heard', () => {
		expect(scoreMoveSaid('use take 5', { panel: true })).toEqual({ type: 'use', take: 5 });
		expect(scoreMoveSaid('play take three against the cut', { panel: false })).toEqual({ type: 'play', take: 3, against_cut: true });
		expect(scoreMoveSaid('play the fourth take', { panel: true })).toEqual({ type: 'play', take: 4, against_cut: false });
	});
});

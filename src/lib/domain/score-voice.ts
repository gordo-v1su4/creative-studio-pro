/**
 * Score by voice (#147 / V1S-617): the spoken score moves, what each one does with the Score panel as it stands, and
 * the spoken yes a paid move waits for. Pure: the browser end (`ui/cut/score-voice.svelte.ts`) runs the panel's own
 * functions, the ones its buttons call.
 *
 * "open the score", "rewrite the score: <note>" (free), "play take 1" (just the music), "play take 1 against the cut",
 * and the two that spend: "ask Suno" (Suno credits) and "use take 2" (a download credit). Those say the price and run
 * only on a spoken yes to that same question. "Play take N" and "use take N" are score moves only while the Score panel
 * is open (or said as "score take N"); otherwise they stay the viewer's takes.
 */

import { parseSteering } from './live-steering';

export type ScoreMove =
	| { type: 'open' }
	| { type: 'rewrite'; note: string }
	| { type: 'play'; take: number; against_cut: boolean }
	| { type: 'ask_suno' }
	| { type: 'use'; take: number };

/** What the Score panel shows, read when a move is checked. */
export type ScoreScreen = {
	/** Suno's fields are written (styles and lyrics), so a request can go. */
	filled: boolean;
	/** Suno's styles as written now (#159: the voice says what a rewrite changed). */
	styles?: string;
	/** Suno is making the latest request's takes. */
	making: boolean;
	/** The priced request, once the panel has the quote; null while it is being checked. */
	ask: { price_credits: number; credits_left: number | null; can: boolean; reason: string | null } | null;
	/** Download credits left this month; null when Suno did not say. */
	download_credits: number | null;
	/** Every take kept, across requests, in order (take 1 first; #160). `used`: already on the Music lane. */
	takes: { status: 'ready' | 'making' | 'needs_download_credit' | 'failed'; used?: boolean }[];
	/** What Use this take's stem split costs in credits (#160); said with the download credit when given. */
	stem_credits?: number;
};

export type ScorePlan =
	| { kind: 'do' }
	| { kind: 'ask'; question: string }
	| { kind: 'refuse'; say: string };

/** A paid move waiting for its yes. */
export type ScorePending = { move: Extract<ScoreMove, { type: 'ask_suno' | 'use' }>; question: string; at: number };

/** How long a price question waits for its answer. */
export const SCORE_YES_WAIT_MS = 120_000;

const NUMBER: Record<string, number> = {
	one: 1, first: 1, two: 2, second: 2, to: 2, too: 2, three: 3, third: 3, four: 4, for: 4, fourth: 4, five: 5, fifth: 5,
	six: 6, sixth: 6, seven: 7, seventh: 7, eight: 8, eighth: 8, nine: 9, ninth: 9, ten: 10, tenth: 10,
	...Object.fromEntries(Array.from({ length: 99 }, (_, i) => [String(i + 1), i + 1]))
};
// Takes stack across requests (#160), so "use take 5" is a take too.
const TAKE = String.raw`(?:the )?(?:(?:score )?take (\d{1,2}|one|two|to|too|three|four|for|five|six|seven|eight|nine|ten)|(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth) (?:score )?take)`;

function said(text: string): string {
	return ` ${text.toLowerCase()} `.replace(/[‘’]/g, "'").replace(/[^a-z0-9': ]+/g, ' ').replace(/\s+/g, ' ').trim()
		.replace(/^(?:(?:ok(?:ay)?|hey|agent|please|so|now|alright|right|can you|could you|let's|lets|let me) )+/, '')
		.replace(/ please$/, '');
}

/** Each score move's name among the voice's moves (the app map's `move:` marks); "open" is the steering move `open_score`. */
export const SCORE_MOVE_NAMES = { rewrite: 'rewrite_score', play: 'play_score_take', ask_suno: 'ask_suno', use: 'use_score_take' } as const;
/** Building the mix after a spoken yes (#159): offered by the steering move `open_build_mix`. */
export const BUILD_MIX_MOVE = 'build_mix';

/** "Let's do the music", "where's Suno?", "can Suno make us a track?": the Score panel, from anywhere (#159). */
const OPEN_SCORE = /^(?:(?:open|show(?: me)?|pull up|bring up|go to|get)(?: up)? (?:the )?score(?: (?:panel|takes))?|(?:the )?score (?:panel|takes)|(?:do|work on|start on|make|write|get) (?:the |some |a )?(?:music|score|soundtrack)|(?:open|go to|show(?: me)?) suno|where(?:'s| is) (?:suno|the score|the music)|(?:can|could) suno make (?:us |me )?(?:a |some |the )?(?:track|song|score|music)|(?:have|get) suno (?:to )?make (?:us |me )?(?:a |some |the )?(?:track|song|score|music))$/;

/**
 * A note about the takes, said while the score is on screen ("it's not trailer enough", "make it darker"): revising
 * by voice (#159) reads it as a free rewrite with their words as the note.
 */
const SCORE_NOTE = /^(?:make (?:it|them|the (?:score|music|takes?))|it'?s|its|it is|they'?re|they are|that'?s|those are|both (?:are|feel|sound)|(?:way |a bit |a little )?too|not|needs?|more|less|i want|i'd like|i wish|can (?:it|they|we) be|should be|it needs|they need|sounds?|feels?|try) /;

/**
 * The score move in the words, or null. `panel`: the Score panel is open or Sound is on screen (#159), so "take 2"
 * means a score take. `notes` (default: `panel`): Score takes itself is open, so a note about the takes is a rewrite;
 * on Sound with it closed, "it's too loud" is about the mix, not the score.
 */
export function scoreMoveSaid(text: string, context: { panel: boolean; notes?: boolean }): ScoreMove | null {
	const words = said(text);
	if (!words) return null;
	if (OPEN_SCORE.test(words)) return { type: 'open' };
	// The note keeps its own words (the punctuation too), so it is read from the original text after the opener.
	const rewrite = /^\s*(?:(?:ok(?:ay)?|hey|agent|please|so|now)[,\s]+)*(?:re-?write|write) (?:the )?score(?: again)?(?:\s*(?:[:,\-–—]|with|and make it|so (?:that )?it)\s*(.*))?$/is.exec(text.trim());
	if (rewrite) return { type: 'rewrite', note: (rewrite[1] ?? '').trim() };
	if (/^(?:ask|send it to|send (?:the score |it )?to|go to) suno$|^ask suno (?:for (?:the )?(?:takes|two takes|a score))$/.test(words)) return { type: 'ask_suno' };
	const scoreSaid = /\bscore take\b|\btake \w+ of the score\b/.test(words);
	let m: RegExpExecArray | null;
	if ((m = new RegExp(`^(?:play|hear|let me hear|listen to) ${TAKE}(?: of the score)? (?:against|with|over|under|on) (?:the )?(?:cut|picture|pictures|edit)$`).exec(words))) return { type: 'play', take: NUMBER[m[1] ?? m[2]], against_cut: true };
	if (!context.panel && !scoreSaid) return null;
	if ((m = new RegExp(`^(?:play|hear|let me hear|listen to) ${TAKE}(?: of the score)?(?: on its own| alone| by itself)?$`).exec(words))) return { type: 'play', take: NUMBER[m[1] ?? m[2]], against_cut: false };
	if ((m = new RegExp(`^(?:use|download|bring in|keep) ${TAKE}(?: of the score)?$`).exec(words))) return { type: 'use', take: NUMBER[m[1] ?? m[2]] };
	if ((context.notes ?? context.panel) && isScoreNote(words, text)) return { type: 'rewrite', note: text.trim() };
	return null;
}

/** Praise ("it's great", "love it") is not a note; with a "not", "too", "more" or "less" in it, it is. */
const PRAISE = /\b(?:great|good|perfect|love|loving|nice|awesome|fine|amazing|cool|works|working|right|brilliant|beautiful)\b/;
const WANTS_CHANGE = /\b(?:not|n't|too|more|less|needs?|want|wish|should|darker|lighter|faster|slower|bigger|smaller|harder|softer)\b/;

function isScoreNote(words: string, text: string): boolean {
	if (words.split(' ').length < 2 || !SCORE_NOTE.test(`${words} `)) return false;
	if (confirmSaid(text) !== null || parseSteering(text)) return false;
	return !PRAISE.test(words) || WANTS_CHANGE.test(words);
}

const left = (n: number) => n.toLocaleString('en-US');

/** What the move does with the panel as it is: done at once, asked first (it spends), or refused with why. */
export function planScoreMove(move: ScoreMove, screen: ScoreScreen): ScorePlan {
	switch (move.type) {
		case 'open': case 'rewrite':
			return { kind: 'do' };
		case 'play': {
			const take = screen.takes[move.take - 1];
			if (!take) return { kind: 'refuse', say: `There is no take ${move.take} yet.` };
			if (take.status === 'making') return { kind: 'refuse', say: `Take ${move.take} is still being made.` };
			if (take.status === 'failed') return { kind: 'refuse', say: `Suno could not make take ${move.take}.` };
			if (take.status === 'needs_download_credit') return { kind: 'refuse', say: `Click play on Suno's player for take ${move.take}.${move.against_cut ? ' To hear it against the cut, use it first.' : ''}` };
			return { kind: 'do' };
		}
		case 'use': {
			const take = screen.takes[move.take - 1];
			if (!take) return { kind: 'refuse', say: `There is no take ${move.take} yet.` };
			if (take.used) return { kind: 'refuse', say: `Take ${move.take} is already on the Music lane.` };
			if (take.status === 'making') return { kind: 'refuse', say: `Take ${move.take} is still being made.` };
			if (take.status === 'failed') return { kind: 'refuse', say: `Suno could not make take ${move.take}.` };
			if (screen.download_credits === 0) return { kind: 'refuse', say: 'No download credits are left this month.' };
			const stems = screen.stem_credits ? ` and ${screen.stem_credits} credits for the vocals and instrumental stems` : '';
			const price = screen.download_credits === null ? `That's 1 of your download credits${stems}; Suno didn't say how many are left.` : `That's 1 of your download credits, ${left(screen.download_credits)} left this month${stems}.`;
			return { kind: 'ask', question: `${price} Use take ${move.take}?` };
		}
		case 'ask_suno': {
			if (screen.making) return { kind: 'refuse', say: 'Suno is still making the last two takes.' };
			if (!screen.filled) return { kind: 'refuse', say: "The score isn't written yet. Say rewrite the score first." };
			if (!screen.ask) return { kind: 'refuse', say: "The price isn't in yet. Ask again in a moment." };
			if (!screen.ask.can) return { kind: 'refuse', say: screen.ask.reason ?? 'Suno cannot take a request right now.' };
			const credits = screen.ask.credits_left === null ? '' : `, ${left(screen.ask.credits_left)} left`;
			return { kind: 'ask', question: `That's ${screen.ask.price_credits} credits for two takes${credits}. Ask Suno?` };
		}
	}
}

/** A yes or a no to a price question, or null (other words: the question is dropped and they are read as usual). */
export function confirmSaid(text: string): 'yes' | 'no' | null {
	const words = said(text).replace(/ (?:thanks|thank you)$/, '');
	if (/^(?:yes|yeah|yep|yup|yes yes|sure|ok|okay|do it|go ahead|go for it|confirm|confirmed|please do|that's fine|fine|use it|send it|ask them|spend it|build it)(?: (?:do it|go ahead|use it|send it|build it|please))*$/.test(words)) return 'yes';
	if (/^(?:no|nope|nah|cancel|cancel that|not now|not yet|don't|do not|never mind|nevermind|forget it|stop|wait|hold on|leave it)(?: (?:thanks|for now|don't))*$/.test(words)) return 'no';
	return null;
}

/**
 * The yes, checked against the panel as it is now: the move runs only if asking again would put the same question
 * (same take, same price, same count). Otherwise the new question is asked, or why it can't run is said.
 */
export function scoreYes(pending: ScorePending, screen: ScoreScreen, now: number): ScorePlan | { kind: 'run' } | { kind: 'stale' } {
	if (now - pending.at > SCORE_YES_WAIT_MS) return { kind: 'stale' };
	const plan = planScoreMove(pending.move, screen);
	if (plan.kind === 'ask' && plan.question === pending.question) return { kind: 'run' };
	return plan;
}

/** The voice's instructions for a price question: say it word for word, then wait. */
export function scoreAskCommentary(question: string): string {
	return `Ask the operator exactly this, word for word, and wait: "${question}" Nothing is spent until they say yes; hand their yes or no over like any move.`;
}

/** How much of the new styles the voice is shown after a rewrite. */
const STYLES_SHOWN = 400;

/**
 * Revising by voice (#159): after a spoken rewrite, the voice says the change in a sentence, then the price question
 * (when there is one), and waits. `question` null: no price yet, or Suno can't take it (`why`).
 */
export function scoreRewriteCommentary(styles: { before: string; after: string }, question: string | null, why: string | null): string {
	const after = styles.after.trim();
	const shown = after.length > STYLES_SHOWN ? `${after.slice(0, STYLES_SHOWN - 1)}…` : after;
	const change = after && after !== styles.before.trim()
		? `GHOSTSUNO rewrote Suno's request with their note, free. Suno's styles were "${styles.before.trim().slice(0, STYLES_SHOWN) || 'empty'}" and are now "${shown}". Say what changed in one plain sentence of your own.`
		: 'GHOSTSUNO rewrote the lyrics with their note, free; the styles are the same. Say so in a sentence.';
	if (question) return `${change} Then ask exactly this, word for word, and wait: "${question}" Nothing is sent to Suno unless they say yes; hand their yes or no over like any move.`;
	return `${change}${why ? ` It can't go to Suno yet: ${why}` : ''}`;
}

/** The voice's words once a score move is done or refused. */
export function scoreDoneCommentary(said: string, ok: boolean): string {
	return ok ? `The app did it: ${said} Say so in a few words.` : `The app did not do it: ${said} Say that in a few words.`;
}

/** The score moves, listed with the voice's other moves (`{{steering}}` in `prompts/live-chat.md`). */
export const SCORE_VOICE_BRIEF = `- score: Score takes on Cut → Sound, from anywhere: the app goes to Sound and opens the panel first. "let's do the music" (opens it), "rewrite the score: <note>" (free), a note about the takes while they are on screen ("it's not trailer enough": a free rewrite with their words), "play take 1" (just the music), "play take 1 against the cut", "ask Suno" and "use take 2". Hand each over like any move. Ask Suno and Use take spend credits: the app gives you a price question to say word for word; then hand over the operator's yes or no too. Never say anything was spent unless the app says so.`;

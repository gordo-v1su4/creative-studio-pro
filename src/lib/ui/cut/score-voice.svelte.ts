import { confirmSaid, planScoreMove, scoreAskCommentary, scoreDoneCommentary, scoreMoveSaid, scoreRewriteCommentary, scoreYes, SCORE_YES_WAIT_MS, type ScoreMove, type ScorePending, type ScoreScreen } from '$lib/domain/score-voice';
import { screenNow } from '$lib/ui/screen-now.svelte';
import { liveSteering } from '$lib/ui/live-steering.svelte';
import { soundDesk } from './sound-desk.svelte';

/**
 * Score by voice (#147 / V1S-617), the browser end. The Score panel registers its own functions here while it is open
 * (the same ones its buttons call), so a spoken move and a click do the same thing. Ask Suno and Use this take wait
 * for a spoken yes to the price question; any other words drop the question.
 */
export type ScoreHandlers = {
	screen: () => ScoreScreen;
	/** Fills the note box with the note and runs Write again; true, or why not. */
	rewrite: (note: string) => Promise<true | string>;
	/** Plays take N (from 1) on its own player. */
	play: (take: number) => void;
	/** Play against the cut (#146) for take N. */
	listen: (take: number) => void;
	/** The Ask Suno button's request at the price on the button; true, or why not. */
	ask: () => Promise<true | string>;
	/** The Use this take button for take N; true, or why not. */
	use: (take: number) => Promise<true | string>;
};

class ScoreVoice {
	private handlers: ScoreHandlers | null = null;
	private pending: ScorePending | null = null;
	/** Build mix is on screen and its question was asked (#159): when, so a late yes builds nothing. */
	private building: number | null = null;

	provide(handlers: ScoreHandlers): () => void {
		this.handlers = handlers;
		screenNow.scoreOpen = true;
		return () => { if (this.handlers === handlers) { this.handlers = null; screenNow.scoreOpen = false; } };
	}

	/** The panel is open. */
	get open() { return this.handlers !== null; }

	/** A new call: no question is waiting. */
	reset() { this.pending = null; this.building = null; }

	/** The steering move put Build mix on screen and asked "Want me to build it?": the next yes builds the mix. */
	offerBuild(now = Date.now()) { this.pending = null; this.building = now; }

	/**
	 * The voice's commentary for the words, or null when they are not a score move (nor the answer to a price
	 * question): then they go on to steering and the Agent as before.
	 */
	async said(text: string, now = Date.now()): Promise<string | null> {
		const pending = this.pending;
		this.pending = null;
		const building = this.building;
		this.building = null;
		if (building !== null && now - building <= SCORE_YES_WAIT_MS) {
			const answer = confirmSaid(text);
			if (answer === 'no') return scoreDoneCommentary('Nothing was built.', true);
			if (answer === 'yes') return this.buildMix();
		}
		if (pending) {
			const answer = confirmSaid(text);
			if (answer === 'no') return scoreDoneCommentary('Nothing was spent.', true);
			if (answer === 'yes') {
				if (!this.handlers) return scoreDoneCommentary('The Score panel closed, so nothing was spent.', false);
				const check = scoreYes(pending, this.handlers.screen(), now);
				if (check.kind === 'stale') return scoreDoneCommentary('That question was a while ago, so nothing was spent. Ask again.', false);
				if (check.kind === 'ask') return this.ask(pending.move, check.question, now);
				if (check.kind === 'refuse') return scoreDoneCommentary(`${check.say} Nothing was spent.`, false);
				if (check.kind === 'run') return this.spend(pending.move);
			}
		}
		// #159: on Sound, "take 2" is a score take, panel open or not; a note about the takes is a rewrite while it's open.
		const move = scoreMoveSaid(text, { panel: this.open || (screenNow.stage === 'cut' && screenNow.tab === 'sound'), notes: this.open });
		if (!move) return null;
		return this.run(move, now);
	}

	/** Runs a score move, from the words above or from the intent model (#159): opens the panel first, from anywhere. */
	async run(move: ScoreMove, now = Date.now()): Promise<string> {
		// Opening is the steering move (its undo, its words); every other move opens the panel first, from anywhere.
		if (move.type === 'open') return liveSteering.run([{ name: 'open_score', arguments: {} }]);
		if (!this.handlers) {
			const opened = await liveSteering.openScore();
			if (opened !== true || !this.handlers) return scoreDoneCommentary(opened === true ? "Score takes didn't open." : opened, false);
		}
		const handlers = this.handlers!;
		const plan = planScoreMove(move, handlers.screen());
		if (plan.kind === 'refuse') return scoreDoneCommentary(plan.say, false);
		if (plan.kind === 'ask' && (move.type === 'ask_suno' || move.type === 'use')) return this.ask(move, plan.question, now);
		return this.free(move, handlers);
	}

	private ask(move: ScorePending['move'], question: string, now: number): string {
		this.pending = { move, question, at: now };
		return scoreAskCommentary(question);
	}

	private async free(move: ScoreMove, handlers: ScoreHandlers): Promise<string> {
		switch (move.type) {
			case 'rewrite': {
				const before = handlers.screen().styles ?? '';
				const done = await handlers.rewrite(move.note);
				if (done !== true) return scoreDoneCommentary(done, false);
				if (!move.note) return scoreDoneCommentary('GHOSTSUNO wrote the score again. No credits spent.', true);
				// Revising by voice (#159): the change in a sentence, then the price question; only a yes to it sends.
				const screen = handlers.screen();
				const plan = planScoreMove({ type: 'ask_suno' }, screen);
				const styles = { before, after: screen.styles ?? '' };
				if (plan.kind === 'ask') { this.pending = { move: { type: 'ask_suno' }, question: plan.question, at: Date.now() }; return scoreRewriteCommentary(styles, plan.question, null); }
				return scoreRewriteCommentary(styles, null, plan.kind === 'refuse' ? plan.say : null);
			}
			case 'play':
				if (move.against_cut) { handlers.listen(move.take); return scoreDoneCommentary(`Take ${move.take} is playing against the cut from the start, Take audio muted. Nothing is saved.`, true); }
				handlers.play(move.take);
				return scoreDoneCommentary(`Take ${move.take} is playing on its own.`, true);
			default:
				return scoreDoneCommentary('The Score panel is open.', true);
		}
	}

	/** Only after the spoken yes to the same question. */
	private async spend(move: ScorePending['move']): Promise<string> {
		const handlers = this.handlers;
		if (!handlers) return scoreDoneCommentary('The Score panel closed, so nothing was spent.', false);
		const done = move.type === 'ask_suno' ? await handlers.ask() : await handlers.use(move.take);
		if (done !== true) return scoreDoneCommentary(done, false);
		return scoreDoneCommentary(move.type === 'ask_suno' ? 'Suno is making two takes; I\'ll say when they are back.' : `Take ${move.take} is downloading into the studio.`, true);
	}

	/** Build mix after the spoken yes: the Sound step's own Build mix (no credits; it renders on the studio's server). */
	private buildMix(): string {
		if (!soundDesk.open) return scoreDoneCommentary('Sound is no longer on screen, so nothing was built.', false);
		if (soundDesk.building) return scoreDoneCommentary('The mix is already building.', true);
		void soundDesk.build();
		return scoreDoneCommentary("Building the mix of this version. It takes a moment; I'll say when it's done.", true);
	}
}

export const scoreVoice = new ScoreVoice();

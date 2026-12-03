import { tick } from 'svelte';
import { confirmSaid, planScoreMove, scoreAskCommentary, scoreDoneCommentary, scoreMoveSaid, scoreYes, type ScoreMove, type ScorePending, type ScoreScreen } from '$lib/domain/score-voice';
import { screenNow } from '$lib/ui/screen-now.svelte';
import { liveSteering } from '$lib/ui/live-steering.svelte';
import { cutView } from './cut-view.svelte';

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

/** How long "open the score" waits for the panel to come up. */
const OPEN_WAIT_TICKS = 20;

class ScoreVoice {
	private handlers: ScoreHandlers | null = null;
	private pending: ScorePending | null = null;

	provide(handlers: ScoreHandlers): () => void {
		this.handlers = handlers;
		return () => { if (this.handlers === handlers) this.handlers = null; };
	}

	/** The panel is open. */
	get open() { return this.handlers !== null; }

	/** A new call: no question is waiting. */
	reset() { this.pending = null; }

	/**
	 * The voice's commentary for the words, or null when they are not a score move (nor the answer to a price
	 * question): then they go on to steering and the Agent as before.
	 */
	async said(text: string, now = Date.now()): Promise<string | null> {
		const pending = this.pending;
		this.pending = null;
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
		const move = scoreMoveSaid(text, { panel: this.open });
		if (!move) return null;
		if (!this.handlers && !(await this.openPanel())) return scoreDoneCommentary(this.whyClosed(), false);
		const handlers = this.handlers!;
		if (move.type === 'open') return scoreDoneCommentary('The Score panel is open.', true);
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
				const done = await handlers.rewrite(move.note);
				return done === true ? scoreDoneCommentary(move.note ? 'GHOSTSUNO rewrote the score with your note. No credits spent.' : 'GHOSTSUNO wrote the score again. No credits spent.', true) : scoreDoneCommentary(done, false);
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

	/** The Sound step with its Score panel, for the cut on screen; true once the panel is up. */
	private async openPanel(): Promise<boolean> {
		const cutId = cutView.cutId ?? screenNow.cut?.cut_id ?? null;
		if (!cutId) return false;
		if (cutView.cutId !== cutId) cutView.open(cutId, screenNow.cut?.version ?? null);
		cutView.scoreAsked = true;
		if (!liveSteering.openView('sound')) return false;
		for (let i = 0; i < OPEN_WAIT_TICKS && !this.handlers; i++) {
			await tick();
			await new Promise((resolve) => setTimeout(resolve, 25));
		}
		return this.handlers !== null;
	}

	private whyClosed(): string {
		return cutView.cutId ?? screenNow.cut?.cut_id ? "The Score panel didn't open. Sound needs a locked version of the cut." : 'No cut is open. Open a cut first; the score is on Cut, Sound.';
	}
}

export const scoreVoice = new ScoreVoice();

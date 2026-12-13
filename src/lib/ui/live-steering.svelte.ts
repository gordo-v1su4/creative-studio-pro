import { tick } from 'svelte';
import type { Project } from '$lib/domain/schemas';
import type { StageId, WorkspaceTab } from '$lib/domain/stages';
import { joinUndos, movesHere, steer, steerStateOf, steeringCommentary, type SteerAction, type SteerPanel, type SteerEntry, type SteerPlayback, type SteerResult, type SteerUndo, type SteeringCall } from '$lib/domain/live-steering';
import type { TakeTrim } from '$lib/domain/live-look';
import { intentCatalog } from '$lib/domain/live-intent';
import { screenNow } from '$lib/ui/screen-now.svelte';
import { ui } from '$lib/ui/app-state.svelte';
import { sendMarker } from '$lib/ui/cut/marker-client';
import { cutView } from '$lib/ui/cut/cut-view.svelte';

/**
 * Live chat 8 (#95 / V1S-573): the client end of steering. The screens that hold what a move changes register
 * here while they are mounted (the project page: stage, view, scene; the Shots work area: the viewer's shot and
 * the pick; the viewer: its take; a player: playback). `run` checks each move with the pure `steer` against the
 * state read from them, applies it, keeps its undo, and answers what the voice is told.
 */

/** A player on screen: the viewer's take, a selection or the cut. The newest one registered is the one steered. */
export type SteerPlayer = {
	surface: SteerPlayback['surface'];
	playing: () => boolean;
	time: () => number;
	length: () => number;
	play: () => void;
	pause: () => void;
	seek: (seconds: number) => void;
	/** Live chat 14, where the player has them: the loop, the sound, and the cut's entries and which are picked. */
	looping?: () => boolean;
	loop?: (on: boolean) => void;
	muted?: () => boolean;
	mute?: (on: boolean) => void;
	entries?: () => SteerEntry[];
	picked?: () => string[];
	pick?: (ids: string[]) => void;
	/** Gemini Live (R&D): the element showing the picture, to grab a frame from, and a line naming it (shot, frame). */
	frame?: () => CanvasImageSource | null;
	frameLabel?: () => string;
	/** The cut's frame rate (Editor 2: a marker lands on a frame). */
	fps?: () => number;
};

type Handlers = {
	project: () => Project | null;
	stage: (stage: StageId) => void;
	view: (tab: WorkspaceTab) => void;
	scene: (groupId: string | null) => void;
	/** Opens the shot in the viewer; null closes it. */
	shot: (cardId: string | null) => void;
	/** Whether the viewer is open. */
	viewer: () => boolean;
	take: (cardId: string, takeId: string | null) => void;
	/** Sets the pick; false when it was not saved. */
	pick: (cardId: string, takeId: string) => Promise<boolean>;
	/** Sets a video take's own trim (null: the whole clip); false when it was not saved. */
	trim: (takeId: string, inS: number | null, outS: number | null) => Promise<boolean>;
	/** Opens the cut on the Cut stage's Picture step (Live chat 14). */
	cut: (cutId: string) => void;
	/** Adds or takes off a marker on the open cut (Editor 2, the cut's marker lane); false when it was not saved. */
	marker: (action: Extract<SteerAction, { type: 'add_marker' | 'remove_marker' }>) => Promise<boolean>;
	/** Opens or closes Details (#159); false when the window is too narrow for it. */
	details: (open: boolean) => boolean;
};

/** How many moves can be undone in a row. */
const UNDO_DEPTH = 20;
/** How long the last move's words stay in the Live chat bar. */
const SHOWN_MS = 6000;
/** How long opening Score takes waits for the panel to come up (the Sound step mounts, then the panel). */
const PANEL_WAIT_TICKS = 20;
const PANEL_WAIT_MS = 25;

class LiveSteering {
	private handlers: Partial<Handlers> = {};
	private players: SteerPlayer[] = [];
	private undos: SteerUndo[] = [];
	/** The last moves' words for the screen ("Paused at 0:42."), for a few seconds. */
	last = $state<string | null>(null);
	private lastTimer: ReturnType<typeof setTimeout> | null = null;
	/** A question a move left for the operator's yes (#159: Build mix), taken once by Live chat. */
	private offered: SteerPanel | null = null;

	/** Registers one handler while its screen is mounted; the returned function unregisters it (if still its own). */
	provide<K extends keyof Handlers>(key: K, handler: Handlers[K]): () => void {
		this.handlers[key] = handler;
		return () => { if (this.handlers[key] === handler) delete this.handlers[key]; };
	}

	player(player: SteerPlayer): () => void {
		this.players.push(player);
		return () => { this.players = this.players.filter((entry) => entry !== player); };
	}

	/** Forgets the undo history (a new call, another project). */
	reset() { this.undos = []; this.last = null; }

	/** The project on screen, or null with none open. */
	project(): Project | null { return this.handlers.project?.() ?? null; }

	/** The picture on screen now, for Gemini Live to look at (the newest player that can give one). */
	picture(): { source: CanvasImageSource; label: string } | null {
		const player = this.players.at(-1);
		const source = player?.frame?.() ?? null;
		return player && source ? { source, label: player.frameLabel?.() ?? '' } : null;
	}

	/** What is playing now, if anything (the newest player). */
	playback(): SteerPlayback | null {
		const player = this.players.at(-1);
		if (!player) return null;
		return {
			surface: player.surface, playing: player.playing(), time_s: player.time(), length_s: player.length(),
			...(player.looping ? { looping: player.looping() } : {}),
			...(player.muted ? { muted: player.muted() } : {}),
			...(player.fps ? { fps: player.fps() } : {}),
			...(player.entries ? { entries: player.entries(), picked: player.picked?.() ?? [] } : {})
		};
	}

	/** The state a move is checked against, or null with no project open. */
	state() {
		const project = this.handlers.project?.() ?? null;
		if (!project) return null;
		const viewer = this.handlers.viewer?.() ?? false;
		return steerStateOf(project, { stage: screenNow.stage, tab: screenNow.stage ? screenNow.tab : null, panels: { score: screenNow.scoreOpen, details: screenNow.details }, shot_id: screenNow.shotId, scene_id: screenNow.sceneId, take_id: viewer ? screenNow.takeId : null, viewer, cut_id: screenNow.cut?.cut_id ?? null, cut_version: screenNow.cut?.version ?? null }, this.playback(), this.undos.at(-1) ?? null);
	}

	/** What can be acted on, for the fast model (Live chat 14), or null with no project open. */
	catalog(): string | null {
		const state = this.state();
		return state ? intentCatalog(state) : null;
	}

	/** Whether the words read as moves are moves here (a loose scene name that names no scene is work for the Agent). */
	knows(calls: SteeringCall[]): boolean { return movesHere(calls, this.state()); }

	/**
	 * A better cut point from the Agent (Live chat 13): each take's new trim, saved on the board, undone together by
	 * "undo that". True once all are saved; on a failure the ones already saved are put back.
	 */
	async trim(trims: TakeTrim[]): Promise<boolean> {
		if (!trims.length) return false;
		const after: SteerAction[] = trims.map((trim) => ({ type: 'trim', take_id: trim.take_id, ...trim.after }));
		const before: SteerAction[] = trims.map((trim) => ({ type: 'trim', take_id: trim.take_id, ...trim.before }));
		for (const [i, action] of after.entries()) {
			if ((await this.apply([action])) !== true) { await this.apply(before.slice(0, i)); return false; }
		}
		this.undos = [...this.undos, { actions: before, what: `the trim of ${trims.map((trim) => trim.code).join(' and ')}` }].slice(-UNDO_DEPTH);
		this.show(`Trimmed ${trims.map((trim) => `${trim.code} to ${trim.now.toFixed(2)} s`).join(', ')}.`);
		return true;
	}

	private show(text: string) {
		this.last = text;
		if (this.lastTimer) clearTimeout(this.lastTimer);
		this.lastTimer = setTimeout(() => { this.last = null; }, SHOWN_MS);
	}

	/**
	 * The moves in order, each checked against the state the one before it left; stops at the first refusal. What one
	 * ask did is one undo step ("select 47 to 51, loop it, mute": one "undo that" puts all three back).
	 */
	async run(calls: SteeringCall[]): Promise<string> {
		const results: SteerResult[] = [];
		this.offered = null;
		const before = this.undos.length;
		for (const call of calls) {
			const state = this.state();
			const result: SteerResult = state ? steer(call, state) : { ok: false, reason: 'No project is open.' };
			if (result.ok) {
				const applied = await this.apply(result.action);
				if (applied !== true) { results.push({ ok: false, reason: applied }); break; }
				if (result.undoing) this.undos.pop();
				else if (result.undo) this.undos = [...this.undos, result.undo];
			}
			results.push(result);
			if (!result.ok) break;
		}
		this.undos = joinUndos(this.undos, before).slice(-UNDO_DEPTH);
		this.show(results.map((result) => (result.ok ? result.say : result.reason)).join(' '));
		return steeringCommentary(results);
	}

	/** True, or why the screen could not do it. */
	private async apply(actions: SteerAction[]): Promise<true | string> {
		const h = this.handlers;
		for (const action of actions) {
			switch (action.type) {
				case 'play': case 'pause': case 'seek': {
					const player = this.players.at(-1);
					if (!player) return 'Nothing is open to play any more.';
					if (action.type === 'play') player.play();
					else if (action.type === 'pause') player.pause();
					else player.seek(action.to_s);
					break;
				}
				case 'stage':
					if (!h.stage) return 'The stages are not on screen.';
					h.stage(action.stage);
					break;
				case 'view':
					if (!h.view) return 'The stages are not on screen.';
					h.view(action.tab);
					break;
				case 'panel': {
					const opened = await this.openPanel(action.panel, action.open);
					if (opened !== true) return opened;
					break;
				}
				case 'scene':
					if (!h.scene) return 'The canvas is not on screen.';
					h.scene(action.group_id);
					break;
				case 'shot':
					if (action.card_id === null) { h.shot?.(null); break; }
					if (!(await this.openShot(action.card_id))) return 'The Shots grid did not open.';
					break;
				case 'take':
					if (!(await this.openShot(action.card_id))) return 'The Shots grid did not open.';
					await tick();
					if (!h.take) return 'The viewer did not open.';
					h.take(action.card_id, action.take_id);
					break;
				case 'pick':
					if (!h.pick) return 'The Shots work area is not on screen, so the pick was not set.';
					if (!(await h.pick(action.card_id, action.take_id))) return 'The pick did not save.';
					break;
				case 'trim':
					if (!h.trim) return 'No project is open, so the trim was not set.';
					if (!(await h.trim(action.take_id, action.in_s, action.out_s))) return 'The trim did not save.';
					break;
				case 'entries': {
					const pick = this.players.at(-1)?.pick;
					if (!pick) return 'The cut is not open any more.';
					pick(action.ids);
					break;
				}
				case 'loop': {
					const loop = this.players.at(-1)?.loop;
					if (!loop) return 'The cut is not open any more.';
					loop(action.on);
					break;
				}
				case 'mute': {
					const mute = this.players.at(-1)?.mute;
					if (!mute) return 'Nothing with sound is open any more.';
					mute(action.on);
					break;
				}
				case 'add_marker': case 'remove_marker':
					if (!h.marker) return 'The cut\'s timeline is not on screen, so the marker was not set.';
					if (!(await h.marker(action))) return action.type === 'add_marker' ? 'The marker did not save.' : 'The marker did not come off.';
					break;
				case 'note': {
					const answered = await this.answerNote(action);
					if (answered !== true) return answered;
					break;
				}
				case 'cut':
					if (action.cut_id === null) break;
					if (!h.cut) return 'The Cut stage is not on screen.';
					h.cut(action.cut_id);
					// The cut player mounts for the cut; wait for it before the next move (a seek, a loop) reaches it.
					await tick();
					await tick();
					break;
			}
			await tick();
		}
		return true;
	}

	/**
	 * Keep, revert or deny an Editor's note, or undo that (Editor 10), through the cuts route as the note's own keys do;
	 * the saved project is adopted by the page. True, or the app's reason ("A1 v002 is locked or moved on…").
	 */
	private async answerNote(action: Extract<SteerAction, { type: 'note' }>): Promise<true | string> {
		const project = this.project();
		if (!project) return 'No project is open, so the note was not answered.';
		try {
			ui.adoptIfOpen(await sendMarker(project, { command: 'answer_editor_note', cut_id: action.cut_id, marker_id: action.marker_id, action: action.action }));
			return true;
		} catch (cause) {
			return cause instanceof Error && cause.message ? cause.message : 'The answer to the note did not save.';
		}
	}

	/** The question the last moves left for a yes (Build mix), once: Live chat hands it to the score voice. */
	takeOffer(): SteerPanel | null {
		const offered = this.offered;
		this.offered = null;
		return offered;
	}

	/** Score takes, Build mix (both on Sound) or Details; true, or why not. */
	private async openPanel(panel: SteerPanel, open: boolean): Promise<true | string> {
		if (panel === 'details') {
			if (!this.handlers.details) return 'The project is not on screen.';
			return this.handlers.details(open) ? true : 'Details needs a wider window; it shows from 1024 pixels across.';
		}
		if (panel === 'score') return this.openScore();
		if (!this.openView('sound')) return 'The project is not on screen.';
		await tick();
		await tick();
		// Take them there: the Build mix button beside Score takes gets the focus.
		document.querySelector<HTMLButtonElement>('.scorestrip button.go')?.focus({ preventScroll: false });
		this.offered = 'build_mix';
		return true;
	}

	/**
	 * Score takes on the cut's Sound step (#159; #147 waited for it the same way): the cut on screen, its Sound step,
	 * and the panel opened through the heads-up's ask (`cutView.scoreAsked`). True once the panel is up.
	 */
	async openScore(): Promise<true | string> {
		if (screenNow.scoreOpen) return true;
		const cutId = cutView.cutId ?? screenNow.cut?.cut_id ?? null;
		if (!cutId) return 'No cut is open. Open a cut first; the score is on Cut, Sound.';
		if (cutView.cutId !== cutId) cutView.open(cutId, screenNow.cut?.version ?? null);
		cutView.scoreAsked = true;
		if (!this.openView('sound')) return 'The project is not on screen.';
		for (let i = 0; i < PANEL_WAIT_TICKS && !screenNow.scoreOpen; i++) {
			await tick();
			await new Promise((resolve) => setTimeout(resolve, PANEL_WAIT_MS));
		}
		if (screenNow.scoreOpen) return true;
		cutView.scoreAsked = false;
		return "Score takes didn't open. Sound needs a locked version of the cut: lock one on Picture first.";
	}

	/** Opens a work area (Score by voice, #147: Sound); false when the project page is not on screen. */
	openView(tab: WorkspaceTab): boolean {
		if (!this.handlers.view) return false;
		this.handlers.view(tab);
		return true;
	}

	/** Opens the shot in the viewer (a heads-up's Show it, #145); false when the Shots grid did not open. */
	showShot(cardId: string): Promise<boolean> { return this.openShot(cardId); }

	/** The Shots grid, with the shot in the viewer. */
	private async openShot(cardId: string): Promise<boolean> {
		if (this.handlers.viewer?.() && screenNow.shotId === cardId) return true;
		this.handlers.view?.('beats');
		await tick();
		if (!this.handlers.shot) return false;
		this.handlers.shot(cardId);
		await tick();
		return true;
	}
}

export const liveSteering = new LiveSteering();

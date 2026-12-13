import { LIVE_DEFAULT_DAILY_WARN_USD, LiveTranscript, isQuiet, usageOf, type LiveEngine, type LiveStatus, type LiveUsage } from '$lib/domain/live-chat';
import { GEMINI_FRAME_MS, GEMINI_WATCH_MAX_MS, addUsage, durationMs, noTokens, toolFailure, type GeminiCall, type GeminiEvent, type GeminiTokens } from '$lib/domain/gemini-live';
import { cutsOf } from '$lib/domain/cuts';
import { GeminiSocket } from './gemini-socket';
import { liveMarks } from './live-marks.svelte';
import { grabFrame } from './live-frame';
import { councilRun } from '$lib/ui/cut/council-run.svelte';
import { commentaryFor, delegationTask } from '$lib/domain/live-delegation';
import { parseSteering, type SteeringCall } from '$lib/domain/live-steering';
import type { ScoreMove } from '$lib/domain/score-voice';
import { isWatchAsk, watchRefusal } from '$lib/domain/live-watch';
import { cutSpoken, isCutAsk, isLookAsk, lookRefusal, type CutCard } from '$lib/domain/live-look';
import { followScreen, followStart, screenAppend, screenLine, type FollowState } from '$lib/domain/live-screen';
import type { ScreenState } from '$lib/domain/screen-context';
import { buildStoryOpener, loglineChoice, loglinePickCommentary } from '$lib/domain/front-door';
import { isLoglinesCard, type LoglinesCard } from '$lib/domain/logline-card';
import { ui } from '$lib/ui/app-state.svelte';
import { screenNow } from '$lib/ui/screen-now.svelte';
import { liveSteering } from '$lib/ui/live-steering.svelte';
import { editorPass } from '$lib/ui/cut/editor-pass.svelte';
import { editorAnswerCommentary, editorCopyFor, isEditorAsk, passEndCommentary } from '$lib/domain/live-editor';
import { headsUpCommentary, talkLevelSaid, talkLevelSay } from '$lib/domain/heads-up';
import { headsUps } from './heads-up.svelte';
import { scoreVoice } from '$lib/ui/cut/score-voice.svelte';

/**
 * Live chat in the browser (ADR 0014, ticket 6 #93 / V1S-571). One call at a time:
 *
 * on → microphone, RTCPeerConnection with the mic track and the `oai-events` data channel, the offer (after ICE
 * gathering) to our session route, OpenAI's answer back, then `session.started`. Audio goes straight between this
 * browser and OpenAI; the key stays on the server.
 *
 * off → `session.close`, wait for `session.closed` (up to 15 s), then the microphone and the connection are released.
 * The button, two quiet minutes, a failed connection or leaving the page all turn it off.
 *
 * While on: both sides' speech is saved into the project's conversation as spoken turns, and GPT-Live's usage goes
 * to the server's cost ledger, which answers "this chat" and "today".
 *
 * Delegation (ticket 7 #94 / V1S-572): `session.delegation.created` hands a job to the Agent. The task is what the
 * operator said since the last hand-over; the server runs it as an ordinary Agent turn. The voice keeps talking
 * meanwhile (GPT-Live acknowledges by itself, and a running job keeps the call from counting as quiet). The answer
 * goes back with `session.commentary.append` only once the Story chat has the turn on screen, so the voice says
 * "up" only when it is.
 *
 * Steering (ticket 8 #95 / V1S-573): GPT-Live has no tools of its own, so a move is handed over the same way. When
 * the operator's words are a move (`parseSteering`), the app does it at once (ui/live-steering) and the commentary
 * says what happened; the Agent is not called. Natural speech the regex misses (ticket 14 #102 / V1S-579) goes to a
 * small fast model first (`live-chat/intent`), which answers the moves or hands the words on to the Agent.
 *
 * Following the screen (ticket 13 #101 / V1S-578): while the call is on, what's on screen is read four times a
 * second, and once it has held still for a second (and nothing plays) its line goes to the session with
 * `session.instructions.append`. "What's in this shot?" sends the frame on screen to the Agent (the look route), and
 * "find a better place to cut" the cut point (the cut route), whose trim is applied here as an undoable move.
 *
 * The Editor (Editor 10 #113 / V1S-590): when an edit pass ends, the voice is told at once (session-wide commentary);
 * a question about the Editor's notes ("why did you drop 49?") goes to the Editor itself (`cuts/editor/ask`), and
 * "keep that" / "deny that" are moves on the note under the playhead.
 */
export type LiveState = 'off' | 'connecting' | 'on' | 'closing';

const CLOSE_WAIT_MS = 15_000;
const SAVE_AFTER_MS = 1500;
const QUIET_CHECK_MS = 5000;
/** How long after the answer we wait for `session.started` before giving up. */
const START_WAIT_MS = 20_000;
/** How long a delegated result may take to show before the voice is told it isn't on screen: short when no Story chat
 * is open, longer when one is (a typed reply streaming there holds the reload until it ends). */
const LAND_WAIT_MS = 5000;
const LAND_WAIT_OPEN_MS = 60_000;
/** The browser stops waiting for a delegated job a little after the server would give up on it. */
const DELEGATION_WAIT_MS = 200_000;
/** A watch job (ticket 9) reads stills, which a slow model takes longer over; the server gives up at 240 s. */
const WATCH_WAIT_MS = 270_000;
/** The browser stops waiting for the fast model a little after the server would (6 s); then the Agent has it. */
const INTENT_WAIT_MS = 8000;
/** The browser stops waiting for the Editor's answer a little after the server would (90 s). */
const EDITOR_ASK_WAIT_MS = 100_000;
/** How often what's on screen is read during a call. */
const FOLLOW_TICK_MS = 250;
/** The browser stops waiting for the session route a little after the server gives up on OpenAI (15 s). */
const SESSION_WAIT_MS = 20_000;
/** A save of spoken turns gives up after this, so a stalled request never holds a call open. */
const SAVE_WAIT_MS = 15_000;

class LiveChat {
	available = $state(false);
	state = $state<LiveState>('off');
	chatUsd = $state(0);
	todayUsd = $state(0);
	warnUsd = $state(LIVE_DEFAULT_DAILY_WARN_USD);
	error = $state<string | null>(null);
	/** Why the last call ended, shown until the next one starts. */
	ended = $state<string | null>(null);
	/** Goes up each time spoken turns are saved, so the open chat reloads its thread. */
	savedTurns = $state(0);
	/** Delegated jobs the Agent is working on right now. */
	working = $state(0);
	projectId = $state<string | null>(null);
	/** Which voice the next call uses (Settings → Live chat), and which voices have a key (R&D). */
	engine = $state<LiveEngine>('gpt-live');
	engines = $state<Record<LiveEngine, boolean>>({ 'gpt-live': false, 'gemini-live': false });
	/** Gemini Live is looking at the player now (frames going up). */
	watching = $state(false);

	// Gemini Live (R&D): the socket, when the call is on it, and what it has used.
	private gemini: GeminiSocket | null = null;
	private geminiTokens: GeminiTokens = noTokens();
	private callStart = 0;
	private watchTimer: ReturnType<typeof setInterval> | null = null;
	private watchUntil = 0;
	private marksSeen = 0;
	private cancelledCalls = new Set<string>();
	private resuming = false;

	private pc: RTCPeerConnection | null = null;
	private channel: RTCDataChannel | null = null;
	/** The microphone while a call is open; the listening meter reads its level. */
	mic = $state.raw<MediaStream | null>(null);
	private audio: HTMLAudioElement | null = null;
	private sessionId: string | null = null;
	private threadId: string | null = null;
	private transcript: LiveTranscript | null = null;
	private lastSpeechAt = 0;
	private quietTimer: ReturnType<typeof setInterval> | null = null;
	private saveTimer: ReturnType<typeof setTimeout> | null = null;
	/** Set while `stop` waits for `session.closed`; calling it ends the wait. */
	private resolveClosed: (() => void) | null = null;
	private loaded = false;
	/** Which start is current; see `start`. */
	private attempt = 0;
	/** Where the last hand-over was in the call (ms); the next task is what was said after it. */
	private delegatedAt = 0;
	/** Turn ids the Story chat has on screen, and those waiting to land. */
	private onScreen = new Set<string>();
	private landing = new Map<string, () => void>();
	/** The thread each project's open Story chat shows (none when it is closed); the call uses its own project's. */
	private shownThreads = new Map<string, string>();
	private get shownThread(): string | null { return (this.projectId && this.shownThreads.get(this.projectId)) || null; }
	/** Following the screen: the line the session last heard, and the timer that reads the screen. */
	private follow: FollowState | null = null;
	private followTimer: ReturnType<typeof setInterval> | null = null;
	private openedLine: string | null = null;
	private lines = 0;
	/** Stops hearing edit passes end (set while a call is on). */
	private unhearPass: (() => void) | null = null;
	/** Spoken turns whose last save failed: sent again with the next save, so no words are lost. */
	private unsaved = new Set<string>();

	get warning() { return this.todayUsd >= this.warnUsd && this.warnUsd > 0; }

	/** Whether Live chat is offered (the server has the key) and today's total. Read once; cheap. */
	async load(force = false) {
		if (this.loaded && !force) return;
		this.loaded = true;
		const result = await fetch('/api/live-chat').then((r) => r.json()).catch(() => null) as { ok: boolean; data?: LiveStatus } | null;
		if (!result?.ok || !result.data) return;
		this.available = result.data.available;
		this.todayUsd = result.data.today_usd;
		this.warnUsd = result.data.daily_warn_usd;
		this.engine = result.data.engine ?? 'gpt-live';
		this.engines = result.data.engines ?? { 'gpt-live': result.data.available, 'gemini-live': false };
	}

	toggle(projectId: string) {
		if (this.state === 'off') void this.start(projectId);
		else if (this.state === 'on' || this.state === 'connecting') void this.stop('Turned off');
	}

	/**
	 * Turns a call on. Each attempt has its own number: `stop` (or a newer attempt) moves the number on, and an attempt
	 * that wakes from an await to find itself stale releases only what it made itself (its microphone, its connection)
	 * and leaves the rest alone. So "off" while the microphone prompt or the session request is pending still releases
	 * the microphone, and off-then-on can't tear down the newer call.
	 */
	async start(projectId: string) {
		if (this.state !== 'off') return;
		if (this.engine === 'gemini-live') return this.startGemini(projectId);
		const attempt = ++this.attempt;
		const stale = () => attempt !== this.attempt;
		this.state = 'connecting';
		this.error = null;
		this.ended = null;
		this.chatUsd = 0;
		this.projectId = projectId;
		this.delegatedAt = 0;
		liveSteering.reset();
		scoreVoice.reset();
		let mic: MediaStream | null = null;
		let pc: RTCPeerConnection | null = null;
		const dropOwn = () => { mic?.getTracks().forEach((track) => track.stop()); pc?.close(); };
		try {
			mic = await navigator.mediaDevices.getUserMedia({ audio: true });
			if (stale()) return dropOwn();
			const peer = (pc = new RTCPeerConnection());
			const audio = new Audio();
			audio.autoplay = true;
			peer.addEventListener('track', (event) => { if (!stale()) { audio.srcObject = new MediaStream([event.track]); void audio.play().catch(() => {}); } });
			// "disconnected" is often a passing blip that WebRTC recovers from; only "failed" ends the call.
			// A failed connection can't carry the close handshake: release at once.
			peer.addEventListener('connectionstatechange', () => { if (!stale() && peer.connectionState === 'failed') void this.stop('The connection dropped', false); });
			for (const track of mic.getAudioTracks()) peer.addTrack(track, mic);
			const channel = peer.createDataChannel('oai-events');
			channel.addEventListener('message', (message) => { if (!stale()) this.onEvent(message.data); });
			channel.addEventListener('close', () => { if (!stale() && this.state === 'on') void this.stop('The call ended'); });
			this.mic = mic; this.pc = peer; this.channel = channel; this.audio = audio;

			await peer.setLocalDescription(await peer.createOffer());
			await iceGathered(peer);
			if (stale()) return dropOwn();
			const response = await fetch(`/api/projects/${projectId}/live-chat`, {
				method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(SESSION_WAIT_MS),
				body: JSON.stringify({ sdp: peer.localDescription?.sdp, screen: this.screen() })
			});
			const result = await response.json().catch(() => null) as { ok: boolean; data?: { session_id: string; sdp: string; thread_id: string; today_usd: number }; error?: { message: string } } | null;
			// Turned off while the session was opening: the session was never connected, so OpenAI ends it; the
			// ledger already holds its 15 s start.
			if (stale()) return dropOwn();
			if (!result?.ok || !result.data) throw new Error(result?.error?.message ?? `Live chat could not start (${response.status})`);
			// The session opened knowing this screen; the follower sends only what changes after it.
			this.openedLine = this.lineNow();
			this.sessionId = result.data.session_id;
			this.threadId = result.data.thread_id;
			this.todayUsd = result.data.today_usd;
			this.transcript = new LiveTranscript(`live-${result.data.session_id}`);
			await peer.setRemoteDescription({ type: 'answer', sdp: result.data.sdp });
			setTimeout(() => {
				if (stale() || this.state !== 'connecting') return;
				this.error = 'GPT-Live did not start the call';
				void this.stop('No answer');
			}, START_WAIT_MS);
		} catch (cause) {
			if (stale()) return dropOwn();
			const message = cause instanceof Error ? cause.message : String(cause);
			const name = (cause as { name?: string })?.name;
			this.error = name === 'NotAllowedError' ? 'Microphone permission was denied' : name === 'TimeoutError' ? 'Live chat did not open in time' : message;
			dropOwn();
			this.release();
		}
	}

	/**
	 * Ends the call: `session.close`, then up to 15 s for `session.closed`, then everything is released. `handshake`
	 * false (OpenAI already closed the session, or the connection failed) skips the close and the wait, so the
	 * microphone stops at once.
	 */
	async stop(reason: string, handshake = true) {
		if (this.state === 'off' || this.state === 'closing') return;
		if (this.gemini || this.engine === 'gemini-live') return this.stopGemini(reason);
		const wasOn = this.state === 'on';
		if (!wasOn) this.attempt++; // a start still on its way finds itself stale and drops what it made
		this.state = 'closing';
		this.ended = reason;
		if (handshake && wasOn && this.channel?.readyState === 'open') {
			await new Promise<void>((resolve) => {
				const timer = setTimeout(resolve, CLOSE_WAIT_MS);
				this.resolveClosed = () => { clearTimeout(timer); resolve(); };
				this.send({ type: 'session.close', event_id: `csp_close_${Date.now()}` });
			});
		}
		if (handshake) {
			await this.saveTurns();
			this.attempt++;
			this.release();
			return;
		}
		// The session is already gone: the microphone and the connection stop now, and the last words are saved after.
		const saving = this.saveTurns();
		this.attempt++;
		this.release();
		await saving;
	}

	private release() {
		this.stopWatching();
		this.gemini?.close();
		this.gemini = null;
		this.cancelledCalls.clear();
		liveMarks.reset();
		if (this.quietTimer) clearInterval(this.quietTimer);
		if (this.followTimer) clearInterval(this.followTimer);
		this.followTimer = null;
		this.unhearPass?.();
		this.unhearPass = null;
		this.follow = null;
		if (this.saveTimer) clearTimeout(this.saveTimer);
		this.quietTimer = this.saveTimer = null;
		this.resolveClosed = null;
		this.mic?.getTracks().forEach((track) => track.stop());
		this.channel?.close();
		this.pc?.close();
		if (this.audio) this.audio.srcObject = null;
		this.mic = this.pc = this.channel = this.audio = null;
		for (const resolve of this.landing.values()) resolve();
		this.landing.clear();
		this.sessionId = this.threadId = null;
		this.transcript = null;
		this.unsaved.clear();
		this.state = 'off';
	}

	private send(event: object) {
		if (this.channel?.readyState === 'open') this.channel.send(JSON.stringify(event));
	}

	/** The call is on: the quiet rule, the edit pass's end, and following the screen. Both voices. */
	private began() {
		this.state = 'on';
		this.lastSpeechAt = Date.now();
		// A job the Agent is still on isn't quiet: the call stays up however long it takes.
		// An edit pass running counts as a job too: the voice says when it ends.
		this.quietTimer = setInterval(() => { if (!this.working && !editorPass.busy() && !this.gemini?.speaking && isQuiet(this.lastSpeechAt, Date.now())) void this.stop('Two quiet minutes'); }, QUIET_CHECK_MS);
		this.unhearPass?.();
		this.unhearPass = editorPass.onEnd((end) => {
			if (this.state !== 'on' || end.project_id !== this.projectId) return;
			this.lastSpeechAt = Date.now();
			this.say(passEndCommentary(end), 'editor');
		});
		this.follow = followStart(this.openedLine, Date.now());
		this.followTimer = setInterval(() => this.followTick(), FOLLOW_TICK_MS);
	}

	/** Something for the voice to say now (an edit pass ended, a heads-up), whichever voice it is. */
	private say(content: string, kind: string) {
		if (this.gemini) this.gemini.send({ clientContent: { turns: [{ role: 'user', parts: [{ text: `(The app, not the operator:) ${content}` }] }], turnComplete: true } });
		else this.send({ type: 'session.commentary.append', event_id: `csp_${kind}_${Date.now()}`, delegation_id: null, content });
	}

	/** A line the voice should know but not answer (what's on screen now). */
	private note(line: string) {
		if (!this.gemini) return this.send(screenAppend(line, `csp_screen_${++this.lines}`));
		// Context only: it would cut the voice off mid-sentence, so it waits until the voice is quiet.
		if (this.gemini.speaking) return;
		this.gemini.send({ clientContent: { turns: [{ role: 'user', parts: [{ text: `(The app, not the operator:) ${line}` }] }], turnComplete: false } });
	}

	private onEvent(data: unknown) {
		let event: { type?: string; delegation?: { id?: string } };
		try { event = JSON.parse(String(data)); } catch { return; }
		switch (event.type) {
			case 'session.started':
				this.began();
				return;
			case 'session.delegation.created':
				if (event.delegation?.id) void this.delegate(event.delegation.id, (event as { offset_ms?: unknown }).offset_ms);
				return;
			case 'session.usage.updated':
				void this.reportUsage(usageOf(event), false);
				return;
			case 'session.closed':
				void this.reportUsage(usageOf(event), true);
				this.resolveClosed?.();
				if (this.state === 'on') void this.stop('The call ended', false);
				return;
			case 'error':
				this.error = (event as { error?: { message?: string } }).error?.message ?? 'GPT-Live reported an error';
				return;
		}
		if (this.transcript?.add(event)) {
			this.lastSpeechAt = Date.now();
			if (!this.saveTimer) this.saveTimer = setTimeout(() => { this.saveTimer = null; void this.saveTurns(); }, SAVE_AFTER_MS);
		}
	}

	/** What's on screen, with the viewer's playhead in the take on screen. */
	private screen(): ScreenState {
		const payload = screenNow.payload();
		const playback = liveSteering.playback();
		return { ...payload, take_time_s: payload.take_id && playback?.surface === 'viewer' ? Math.max(0, playback.time_s) : null };
	}

	private lineNow(): string | null {
		const project = liveSteering.project();
		return project ? screenLine(project, this.screen()) : null;
	}

	/** One read of the screen; a line that has settled goes to the session. */
	private followTick() {
		if (!this.follow || this.state !== 'on' || this.leftProject()) return;
		const { state, send } = followScreen(this.follow, { line: this.lineNow(), playing: liveSteering.playback()?.playing ?? false, now: Date.now() });
		this.follow = state;
		if (send) this.note(send);
		// Gemini Live: drawing on the picture means "look at this", so frames start.
		if (this.gemini && liveMarks.drawnAt > this.marksSeen) { this.marksSeen = liveMarks.drawnAt; this.startWatching(); }
		// Heads-up (#145): at a quiet moment (nothing playing, nobody talking, no job handed over), the voice says one.
		const project = liveSteering.project();
		const item = this.working || editorPass.busy() ? null : headsUps.toSay({ live: !!project && project.project_id === this.projectId, playing: liveSteering.playback()?.playing ?? false, quiet_ms: Date.now() - this.lastSpeechAt });
		if (item && !this.gemini?.speaking) { this.lastSpeechAt = Date.now(); this.say(headsUpCommentary(item), 'headsup'); }
	}

	/** The Story chat reports what it shows; a delegated turn among them has landed. */
	shown(projectId: string, ids: string[]) {
		if (projectId !== this.projectId) return;
		this.onScreen = new Set(ids);
		for (const [id, resolve] of this.landing) if (this.onScreen.has(id)) { this.landing.delete(id); resolve(); }
	}

	/**
	 * The Story chat says which thread it shows, or null when it closes (then nothing waiting can land). Another
	 * project's chat is not this call's: its thread is never where a delegated turn goes.
	 */
	showing(projectId: string, threadId: string | null) {
		if (threadId) this.shownThreads.set(projectId, threadId);
		else this.shownThreads.delete(projectId);
		if (projectId !== this.projectId) return;
		if (!threadId) { this.onScreen.clear(); for (const resolve of this.landing.values()) resolve(); this.landing.clear(); }
	}

	/**
	 * The operator opened another project mid-call: the session, its thread and its routes are this project's, so the
	 * call ends rather than talk about (or act on) the other one. No project open (the front door) is not a switch.
	 */
	private leftProject(): boolean {
		const open = liveSteering.project();
		if (this.state !== 'on' || !open || open.project_id === this.projectId) return false;
		void this.stop('Switched project');
		return true;
	}

	/** True once the open Story chat shows the turn; false if it doesn't in time (the panel is closed). */
	private landed(turnId: string): Promise<boolean> {
		if (this.onScreen.has(turnId)) return Promise.resolve(true);
		return new Promise((resolve) => {
			const timer = setTimeout(() => { this.landing.delete(turnId); resolve(false); }, this.shownThread ? LAND_WAIT_OPEN_MS : LAND_WAIT_MS);
			this.landing.set(turnId, () => { clearTimeout(timer); resolve(this.onScreen.has(turnId)); });
		});
	}

	/** One hand-over: the task from the transcript, the Agent's turn on the server, then the voice's commentary. */
	private async delegate(delegationId: string, offsetMs: unknown) {
		const attempt = this.attempt;
		const projectId = this.projectId;
		const since = this.delegatedAt;
		if (typeof offsetMs === 'number') this.delegatedAt = offsetMs;
		const answer = (content: string) => { if (attempt === this.attempt) this.send({ type: 'session.commentary.append', event_id: `csp_${Date.now()}`, delegation_id: delegationId, content }); };
		if (!projectId || this.leftProject()) return;
		this.working += 1;
		try {
			// The spoken words go into the conversation first, so the Agent's turn comes after them; by then the last
			// words of the ask (deltas still arriving with the hand-over) are in the transcript too.
			await this.saveTurns();
			const { task, turn_ids } = delegationTask(this.transcript?.all() ?? [], since);
			if (!task) return answer(commentaryFor({ ok: false, error: "the app didn't catch what to do" }));
			const said = await this.runTask(projectId, task, turn_ids, delegationId, attempt);
			if (said !== null) answer(said);
		} finally {
			this.working = Math.max(0, this.working - 1);
			this.lastSpeechAt = Date.now();
		}
	}

	/**
	 * One ask, done: a talk level, a score move, a move, a logline pick, a question for the Editor, a picture ask, or
	 * work for the Agent. Answers what the voice is told (null: the call moved on meanwhile). Shared by both voices:
	 * GPT-Live hands asks over by delegation, Gemini Live through its `app` tool.
	 */
	private async runTask(projectId: string, task: string, turn_ids: string[], delegationId: string, attempt: number): Promise<string | null> {
		try {
			// Heads-up (#145): "be quiet", "only when I ask", "speak up" set how much the Agent talks.
			const level = talkLevelSaid(task);
			if (level) { headsUps.setLevel(level); return `The app did it: ${talkLevelSay(level)} Say so in a few words.`; }
			// Score by voice (#147): a score move, or the yes/no to a price question, through the Score panel's own functions.
			const scored = await scoreVoice.said(task);
			if (scored) return scored;
			// A move (play, open DRP_0040, mark that one) is done here at once; anything else is work for the Agent.
			const moves = parseSteering(task);
			if (moves && liveSteering.knows(moves)) return await this.steer(moves);
			// "The second one" (ticket 10): a pick from the newest loglines card builds the story, as the typed pick does.
			const choice = loglineChoice(task);
			const picked = choice === null ? null : await this.pickLogline(projectId, choice);
			if (picked) return picked;
			// A question about the Editor's notes (Editor 10) goes to the Editor, when it has made a copy here.
			const project = liveSteering.project();
			if (isEditorAsk(task) && project?.project_id === projectId && editorCopyFor(project.production, screenNow.cut?.cut_id ?? null)) {
				return await this.askEditor(projectId, task);
			}
			// Pictures (tickets 9 and 13): a cut point ("find a better place to cut"), the frame on screen ("what's in
			// this shot?"), or the stretch of the cut around the playhead ("let me watch it") go to the Agent as stills.
			const screen = this.screen();
			const route = isCutAsk(task) ? 'cut'
				: isLookAsk(task) || (isWatchAsk(task) && screen.stage !== 'cut' && !!(screen.shot_id || screen.take_id)) ? 'look'
					: isWatchAsk(task) ? 'watch' : 'delegate';
			// Natural speech the regex missed (ticket 14): before plain Agent work, the fast model reads it into moves or
			// says it's the Agent's. Picture asks above never wait on it.
			if (route === 'delegate') {
				const intended = await this.intent(projectId, task);
				if (attempt !== this.attempt) return null;
				if (intended?.score) return await scoreVoice.run(intended.score);
				if (intended?.moves.length && liveSteering.knows(intended.moves)) return await this.steer(intended.moves);
			}
			const response = await fetch(`/api/projects/${projectId}/live-chat/${route}`, {
				method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(route === 'delegate' ? DELEGATION_WAIT_MS : WATCH_WAIT_MS),
				body: JSON.stringify({ delegation_id: delegationId, thread_id: this.shownThread ?? this.threadId ?? undefined, task, turn_ids, screen })
			});
			const result = await response.json().catch(() => null) as { ok: boolean; data?: { turn: { id: string }; summary: string; cards: number; card?: CutCard }; error?: { message: string; code?: string } } | null;
			if (attempt !== this.attempt) return null;
			const refused = result?.error?.code;
			if (route === 'watch' && (refused === 'NO_IMAGES' || refused === 'NO_CUT')) return watchRefusal(result!.error!.message);
			if ((route === 'look' || route === 'cut') && (refused === 'NO_IMAGES' || refused === 'NO_FRAME' || refused === 'NO_CUT_POINT')) return lookRefusal(result!.error!.message);
			if (!result?.ok || !result.data) return commentaryFor({ ok: false, error: result?.error?.message ?? `the request failed (${response.status})` });
			const landing = this.landed(result.data.turn.id);
			this.savedTurns += 1; // the open Story chat reloads its thread, then reports what it shows
			// A better cut point is applied at once, as an undoable move on the takes' own trims.
			const card = result.data.card;
			const summary = card ? cutSpoken(card, card.trims.length ? await liveSteering.trim(card.trims) : null) : result.data.summary;
			return commentaryFor({ ok: true, summary, cards: result.data.cards, landed: await landing });
		} catch (cause) {
			return commentaryFor({ ok: false, error: (cause as { name?: string })?.name === 'TimeoutError' ? 'it took too long' : cause instanceof Error ? cause.message : String(cause) });
		}
	}

	// --- Gemini Live (R&D, 2026-12-11) ----------------------------------------------------------------------------

	/**
	 * A Gemini Live call: the microphone, a token from our server, Google's socket, then the same call as GPT-Live's
	 * (quiet rule, screen lines, spoken turns saved). Its tools do the work: `app` runs an ask the way a GPT-Live
	 * hand-over does, `watch` sends the player's frames, `ask_council` has the council judge the locked cut.
	 */
	private async startGemini(projectId: string) {
		const attempt = ++this.attempt;
		const stale = () => attempt !== this.attempt;
		this.state = 'connecting';
		this.error = null; this.ended = null; this.chatUsd = 0;
		this.projectId = projectId;
		this.geminiTokens = noTokens();
		liveSteering.reset();
		scoreVoice.reset();
		let mic: MediaStream | null = null;
		let socket: GeminiSocket | null = null;
		const dropOwn = () => { mic?.getTracks().forEach((track) => track.stop()); socket?.close(); };
		try {
			mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
			if (stale()) return dropOwn();
			const response = await fetch(`/api/projects/${projectId}/live-chat/gemini`, {
				method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(SESSION_WAIT_MS),
				body: JSON.stringify({ screen: this.screen() })
			});
			const result = await response.json().catch(() => null) as { ok: boolean; data?: { session_id: string; token: string; ws_url: string; model: string; voice: string; instructions: string; thread_id: string; today_usd: number }; error?: { message: string } } | null;
			if (stale()) return dropOwn();
			if (!result?.ok || !result.data) throw new Error(result?.error?.message ?? `Gemini Live could not start (${response.status})`);
			const data = result.data;
			this.openedLine = this.lineNow();
			socket = new GeminiSocket(data.ws_url, data.token, data.instructions, data.voice, data.model, {
				onEvent: (event) => { if (!stale()) this.onGemini(event, attempt); },
				onClose: (info) => { if (!stale() && !info.planned) void this.geminiDropped(info.code, info.reason); }
			});
			this.sessionId = data.session_id;
			this.threadId = data.thread_id;
			this.todayUsd = data.today_usd;
			this.transcript = new LiveTranscript(`live-${data.session_id}`);
			await socket.open();
			if (stale()) return dropOwn();
			await socket.listen(mic);
			if (stale()) return dropOwn();
			this.mic = mic; this.gemini = socket;
			this.callStart = Date.now();
			this.marksSeen = Date.now();
			liveMarks.offered = true;
			this.began();
		} catch (cause) {
			if (stale()) return dropOwn();
			const name = (cause as { name?: string })?.name;
			this.error = name === 'NotAllowedError' ? 'Microphone permission was denied' : name === 'TimeoutError' ? 'Gemini Live did not open in time' : cause instanceof Error ? cause.message : String(cause);
			dropOwn();
			this.gemini = null;
			this.release();
		}
	}

	private async stopGemini(reason: string) {
		this.attempt++;
		this.state = 'closing';
		this.ended = reason;
		await this.reportGeminiUsage(true);
		await this.saveTurns();
		this.release();
	}

	/** Google dropped the socket without a goAway first: one try to carry on with the same conversation. */
	private async geminiDropped(code: number, reason: string) {
		if (this.state !== 'on') return;
		if (!(await this.resumeGemini())) {
			this.error = reason || `Gemini Live closed the connection (${code})`;
			void this.stop('The call ended');
		}
	}

	private async resumeGemini(): Promise<boolean> {
		const socket = this.gemini;
		if (!socket?.handle || this.resuming) return false;
		this.resuming = true;
		try { await socket.resume(); return true; } catch { return false; } finally { this.resuming = false; }
	}

	private onGemini(event: GeminiEvent, attempt: number) {
		const at = Date.now() - this.callStart;
		switch (event.type) {
			case 'heard':
			case 'said':
				this.lastSpeechAt = Date.now();
				if (this.transcript?.add({ type: event.type === 'heard' ? 'session.input_transcript.delta' : 'session.output_transcript.delta', delta: event.text, start_ms: at, end_ms: at })) {
					if (!this.saveTimer) this.saveTimer = setTimeout(() => { this.saveTimer = null; void this.saveTurns(); }, SAVE_AFTER_MS);
				}
				return;
			case 'audio':
				this.lastSpeechAt = Date.now();
				return;
			case 'tool_calls':
				for (const call of event.calls) void this.geminiTool(call, attempt);
				return;
			case 'tool_cancel':
				for (const id of event.ids) this.cancelledCalls.add(id);
				return;
			case 'go_away': {
				// Google ends the connection soon: open the next one with the resumption handle before it does.
				const left = durationMs(event.time_left) ?? 0;
				setTimeout(() => { if (attempt === this.attempt) void this.resumeGemini(); }, Math.max(0, Math.min(left - 500, 5000)));
				return;
			}
			case 'usage':
				this.geminiTokens = addUsage(this.geminiTokens, event.usage);
				return;
			case 'turn_complete':
				void this.reportGeminiUsage(false);
				return;
			case 'error':
				this.error = event.message;
				return;
		}
	}

	private answerTool(call: GeminiCall, attempt: number, result: string, scheduling?: 'INTERRUPT' | 'WHEN_IDLE' | 'SILENT') {
		if (attempt !== this.attempt || this.cancelledCalls.delete(call.id)) return;
		this.gemini?.answer(call.id, call.name, result, scheduling);
	}

	private async geminiTool(call: GeminiCall, attempt: number) {
		const projectId = this.projectId;
		if (!projectId || this.leftProject()) return;
		if (call.name === 'watch') {
			const on = call.args.on !== false;
			if (!on) { this.stopWatching(); return this.answerTool(call, attempt, 'Stopped looking at the player.'); }
			const picture = liveSteering.picture();
			if (!picture) return this.answerTool(call, attempt, toolFailure('show you the picture', 'no player is open on screen (open a shot\'s take, a selection or the cut)'));
			this.startWatching();
			return this.answerTool(call, attempt, `Watching ${picture.label || 'the player'}: a frame about once a second, with the operator's marks when they draw. Turn it off when the look is done.`);
		}
		this.working += 1;
		try {
			if (call.name === 'app') {
				const request = typeof call.args.request === 'string' ? call.args.request.trim() : '';
				if (!request) return this.answerTool(call, attempt, toolFailure('do it', 'the request came through empty'));
				await this.saveTurns();
				const turnIds = (this.transcript?.all() ?? []).filter((turn) => turn.role === 'user').slice(-2).map((turn) => turn.id);
				const said = await this.runTask(projectId, request, turnIds, call.id, attempt);
				if (said !== null) this.answerTool(call, attempt, said);
				return;
			}
			if (call.name === 'ask_council') return this.answerTool(call, attempt, await this.askCouncil(projectId, typeof call.args.question === 'string' ? call.args.question : ''));
			this.answerTool(call, attempt, toolFailure(`run ${call.name}`, 'there is no such tool'));
		} finally {
			this.working = Math.max(0, this.working - 1);
			this.lastSpeechAt = Date.now();
		}
	}

	/** The council on the newest locked version of the cut on screen; answers what the voice is told. */
	private async askCouncil(projectId: string, question: string): Promise<string> {
		const project = liveSteering.project();
		const cutId = screenNow.stage === 'cut' ? screenNow.cut?.cut_id ?? null : null;
		const cut = project && cutId ? cutsOf(project.production).find((entry) => entry.cut_id === cutId) : null;
		const locked = cut?.versions?.at(-1) ?? null;
		if (!cut || !locked) return toolFailure('ask the council', cut ? `${cut.name} has no locked version yet; lock one in Picture first` : 'no cut is on screen (go to Cut first)');
		if (councilRun.busy()) return 'The council is already sitting on a cut. Say it will answer when it is done.';
		const label = `${cut.name} v${String(locked.version).padStart(3, '0')}`;
		await councilRun.run(projectId, cut.cut_id, locked.version, label, question);
		const answer = councilRun.current;
		if (!answer || answer.state !== 'done' || !answer.answer) return toolFailure('get a verdict from the council', answer?.error ?? 'it did not answer');
		const seats = answer.answer.seats.filter((seat) => seat.ok);
		const scores = seats.map((seat) => `${seat.seat} ${seat.score_round2 ?? seat.score_round1 ?? '?'}/10`).join(', ');
		const top = answer.answer.notes.filter((note) => note.agree >= 2).slice(0, 3).map((note) => `at ${note.at_s.toFixed(1)} s${note.code ? ` (${note.code})` : ''}: ${note.note}`).join(' | ');
		return `The council on ${label} (${scores}): ${answer.answer.verdict}${top ? ` Notes most of them agreed on: ${top}.` : ''} All ${answer.answer.notes.length} notes are in Cut → Editor. Say the verdict in two or three sentences, then offer to go through the notes.`;
	}

	/** Frames of the player go up about once a second, until the look ends or a minute passes with no new ask. */
	private startWatching() {
		this.watchUntil = Date.now() + GEMINI_WATCH_MAX_MS;
		if (this.watchTimer) return;
		this.watching = true;
		const tick = () => {
			if (!this.gemini || Date.now() > this.watchUntil) return this.stopWatching();
			const picture = liveSteering.picture();
			if (!picture) return;
			const frame = grabFrame(picture.source, picture.label, liveMarks.strokes);
			if (frame) this.gemini.sendFrame(frame);
		};
		tick();
		this.watchTimer = setInterval(tick, GEMINI_FRAME_MS);
	}

	private stopWatching() {
		if (this.watchTimer) clearInterval(this.watchTimer);
		this.watchTimer = null;
		this.watching = false;
	}

	private async reportGeminiUsage(closed: boolean) {
		if (!this.sessionId?.startsWith('gl_')) return;
		const result = await fetch('/api/live-chat/usage', {
			method: 'POST', headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ session_id: this.sessionId, tokens: this.geminiTokens, closed })
		}).then((r) => r.json()).catch(() => null) as { ok: boolean; data?: { chat_usd: number; today_usd: number } } | null;
		if (!result?.ok || !result.data) return;
		this.chatUsd = result.data.chat_usd;
		this.todayUsd = result.data.today_usd;
	}

	/** The moves, done; a question they leave (#159: Build mix's "Want me to build it?") waits for the spoken yes. */
	private async steer(moves: SteeringCall[]): Promise<string> {
		const said = await liveSteering.run(moves);
		if (liveSteering.takeOffer() === 'build_mix') scoreVoice.offerBuild();
		return said;
	}

	/** The Editor's answer about its notes, as the voice is told it. */
	private async askEditor(projectId: string, task: string): Promise<string> {
		const cut = screenNow.stage === 'cut' ? screenNow.cut : null;
		const playback = liveSteering.playback();
		try {
			const response = await fetch(`/api/projects/${projectId}/cuts/editor/ask`, {
				method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(EDITOR_ASK_WAIT_MS),
				body: JSON.stringify({ task, cut_id: cut?.cut_id ?? null, time_s: cut && playback?.surface === 'cut' ? Math.max(0, playback.time_s) : null })
			});
			const result = await response.json().catch(() => null) as { ok: boolean; data?: { answer: string; copy_name: string }; error?: { message: string } } | null;
			if (!result?.ok || !result.data) return editorAnswerCommentary({ ok: false, error: result?.error?.message ?? `the request failed (${response.status})` });
			return editorAnswerCommentary({ ok: true, copy_name: result.data.copy_name, answer: result.data.answer });
		} catch (cause) {
			return editorAnswerCommentary({ ok: false, error: (cause as { name?: string })?.name === 'TimeoutError' ? 'it took too long' : cause instanceof Error ? cause.message : String(cause) });
		}
	}

	/** The fast model's moves (or score move, #159) for the words, or null (no project open, the Agent's, or no answer in time). */
	private async intent(projectId: string, task: string): Promise<{ moves: SteeringCall[]; score: ScoreMove | null } | null> {
		const catalog = liveSteering.catalog();
		if (!catalog) return null;
		const result = await fetch(`/api/projects/${projectId}/live-chat/intent`, {
			method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(INTENT_WAIT_MS),
			body: JSON.stringify({ task, catalog })
		}).then((response) => response.json()).catch(() => null) as { ok: boolean; data?: { agent: boolean; moves: SteeringCall[]; score?: ScoreMove | null } } | null;
		if (!result?.ok || !result.data || result.data.agent) return null;
		const score = result.data.score ?? null;
		return score || result.data.moves.length ? { moves: result.data.moves, score } : null;
	}

	/**
	 * A spoken pick: the newest loglines card in the shown thread, and the pitch at `index` (-1: the last) sent to the
	 * Story chat as "Build the story from the pick". Null when no loglines card is there (the words go to the Agent).
	 */
	private async pickLogline(projectId: string, index: number): Promise<string | null> {
		const result = await fetch(`/api/projects/${projectId}/agent/chat/thread`).then((r) => r.json()).catch(() => null) as { ok: boolean; data?: { thread: { turns: { parts: { output?: unknown }[] }[] } } } | null;
		const card = result?.data?.thread.turns.flatMap((turn) => turn.parts).map((part) => part.output).filter(isLoglinesCard).at(-1) as LoglinesCard | undefined;
		if (!card) return null;
		const at = index < 0 ? card.pitches.length - 1 : index;
		const pitch = card.pitches[at];
		if (!pitch) return loglinePickCommentary({ count: card.pitches.length });
		ui.chatOpen = true;
		ui.storyAsk = { projectId, text: buildStoryOpener({ logline: pitch.logline, description: pitch.description ?? '' }) };
		return loglinePickCommentary({ index: at, logline: pitch.logline });
	}

	private async reportUsage(usage: LiveUsage | null, closed: boolean) {
		if (!usage || !this.sessionId) return;
		const result = await fetch('/api/live-chat/usage', {
			method: 'POST', headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ session_id: this.sessionId, usage, closed })
		}).then((r) => r.json()).catch(() => null) as { ok: boolean; data?: { chat_usd: number; today_usd: number } } | null;
		if (!result?.ok || !result.data) return;
		this.chatUsd = result.data.chat_usd;
		this.todayUsd = result.data.today_usd;
	}

	private async saveTurns() {
		const transcript = this.transcript;
		const turns = transcript ? retryTurns(transcript.takeChanged(), transcript.all(), this.unsaved) : [];
		if (!turns.length || !this.threadId || !this.projectId) return;
		const attempt = this.attempt;
		const response = await fetch(`/api/projects/${this.projectId}/live-chat/turns`, {
			method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(SAVE_WAIT_MS),
			body: JSON.stringify({ thread_id: this.threadId, turns: turns.map(({ id, role, text }) => ({ id, role, text })) })
		}).catch(() => null);
		// A failed save keeps its turns for the next one (a call's transcript only grows, so the newest text goes).
		const ids = turns.map((turn) => turn.id);
		// Its call's release moves the number on once; a new call moves it again. A save that lands after a new call began
		// must not mark that call's turns or show it a warning.
		const sameCall = this.attempt <= attempt + 1;
		if (response?.ok) { if (sameCall) for (const id of ids) this.unsaved.delete(id); this.savedTurns += 1; }
		else if (sameCall) { for (const id of ids) this.unsaved.add(id); this.error = 'Spoken turns could not be saved'; }
	}
}

/**
 * The turns to save: those changed since the last save, plus any whose earlier save failed (at their newest text),
 * in the transcript's order.
 */
export function retryTurns<T extends { id: string }>(changed: T[], all: T[], unsaved: ReadonlySet<string>): T[] {
	if (!unsaved.size) return changed;
	const ids = new Set([...changed.map((turn) => turn.id), ...unsaved]);
	return all.filter((turn) => ids.has(turn.id));
}

/** Waits for ICE gathering to finish (the offer then carries every candidate), at most 10 s. */
function iceGathered(pc: RTCPeerConnection) {
	return new Promise<void>((resolve) => {
		if (pc.iceGatheringState === 'complete') return resolve();
		const done = () => { if (pc.iceGatheringState === 'complete') { pc.removeEventListener('icegatheringstatechange', done); resolve(); } };
		pc.addEventListener('icegatheringstatechange', done);
		setTimeout(resolve, 10_000);
	});
}

export const liveChat = new LiveChat();

if (typeof window !== 'undefined') window.addEventListener('pagehide', () => { void liveChat.stop('Left the page'); });

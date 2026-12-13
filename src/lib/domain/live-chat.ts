/**
 * Live chat (ADR 0014, ticket 6 #93 / V1S-571): the pure parts shared by the server and the browser. GPT-Live's
 * published price, the transcript deltas folded into spoken turns, and the two-minute quiet rule.
 */

/** GPT-Live (`gpt-live-1.1`), per minute, billed per second: active talk, and Standby (paused). */
export const LIVE_RATE_ACTIVE_PER_MIN = 0.05;
export const LIVE_RATE_STANDBY_PER_MIN = 0.02;
/** A WebRTC session start bills 15 s of active time up front; it counts against the duration charge. */
export const LIVE_START_SECONDS = 15;
/** The app ends a Live chat after two minutes with no speech from either side. */
export const LIVE_QUIET_MS = 120_000;
/** GPT-Live's own Standby: after this many quiet seconds it pauses and bills at the Standby rate. */
export const LIVE_IDLE_TIMEOUT_S = 20;
/** The daily warning amount when the operator hasn't set one. */
export const LIVE_DEFAULT_DAILY_WARN_USD = 2;

export type LiveUsage = { active_seconds: number; paused_seconds: number };
/** Which voice a Live chat uses (R&D): GPT-Live (ADR 0014), or Gemini Live, which also sees the player. */
export type LiveEngine = 'gpt-live' | 'gemini-live';
/**
 * What `GET /api/live-chat` answers: whether Live chat is offered (the chosen engine's key is set), today's total,
 * the warning amount, the chosen engine and which engines have a key.
 */
export type LiveStatus = { available: boolean; today_usd: number; daily_warn_usd: number; engine: LiveEngine; engines: Record<LiveEngine, boolean> };
/** The published price, as the app says it. */
export const LIVE_PRICE_TEXT = `GPT-Live costs $${LIVE_RATE_ACTIVE_PER_MIN.toFixed(2)} a minute talking and $${LIVE_RATE_STANDBY_PER_MIN.toFixed(2)} a minute in Standby`;

const seconds = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);

/**
 * What one session costs, in dollars: active and Standby seconds at their rates, and never less than the 15 s billed
 * when it starts (that charge is credited against the duration, not added to it).
 */
export function liveSessionCost(usage: Partial<LiveUsage> | null | undefined): number {
	const active = seconds(usage?.active_seconds);
	const paused = seconds(usage?.paused_seconds);
	const duration = (active * LIVE_RATE_ACTIVE_PER_MIN + paused * LIVE_RATE_STANDBY_PER_MIN) / 60;
	const start = (LIVE_START_SECONDS * LIVE_RATE_ACTIVE_PER_MIN) / 60;
	return Math.max(duration, start);
}

/** "$0.04": cents, or tenths of a cent under a cent so a short chat doesn't read as free. */
export function formatUsd(usd: number): string {
	const value = Math.max(0, usd);
	return value > 0 && value < 0.01 ? `$${value.toFixed(3)}` : `$${value.toFixed(2)}`;
}

/** An amount's colour (operator, 2026-12-03): green, yellow from $5, red from $10. */
export const LIVE_USD_YELLOW = 5;
export const LIVE_USD_RED = 10;
export function usdTier(usd: number): 'green' | 'yellow' | 'red' {
	return usd >= LIVE_USD_RED ? 'red' : usd >= LIVE_USD_YELLOW ? 'yellow' : 'green';
}

/** The usage block a `session.usage.updated` or `session.closed` event carries, or null. */
export function usageOf(event: unknown): LiveUsage | null {
	const usage = (event as { usage?: unknown } | null)?.usage as Partial<LiveUsage> | undefined;
	if (!usage || typeof usage !== 'object') return null;
	return { active_seconds: seconds(usage.active_seconds), paused_seconds: seconds(usage.paused_seconds) };
}

/** Quiet for two minutes: nobody has said anything since `lastSpeechAt`. */
export function isQuiet(lastSpeechAt: number, now: number): boolean {
	return now - lastSpeechAt >= LIVE_QUIET_MS;
}

export type SpokenTurn = { id: string; role: 'user' | 'assistant'; text: string; start_ms: number; end_ms: number };

/** A gap longer than this inside one side's speech starts a new turn. */
const TURN_GAP_MS = 1500;
/** "Mm-hmm", "okay", "yeah sure" from the other side don't cut a turn in two. */
const BACKCHANNEL_WORDS = 2;
const words = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

/**
 * Folds GPT-Live's transcript deltas (`session.input_transcript.delta` is the operator, `output` the voice) into
 * turns. Each side has an open turn; a delta joins it unless that side paused for more than 1.5 s, or the other side
 * spoke after it (a reply or an interruption, not just "mm-hmm"), which starts a new turn. Turns come back in the order they began, and
 * each turn keeps its id as it grows, so saving them again replaces them in place.
 */
export class LiveTranscript {
	private turns: SpokenTurn[] = [];
	private open: Partial<Record<SpokenTurn['role'], SpokenTurn>> = {};
	private changed = new Set<string>();

	constructor(private readonly idPrefix: string) {}

	/** Takes one data-channel event; true when it was speech (it changed a turn). */
	add(event: unknown): boolean {
		const ev = event as { type?: string; delta?: unknown; start_ms?: unknown; end_ms?: unknown } | null;
		const role = ev?.type === 'session.input_transcript.delta' ? 'user' : ev?.type === 'session.output_transcript.delta' ? 'assistant' : null;
		if (!role || typeof ev?.delta !== 'string' || !ev.delta) return false;
		const start = typeof ev.start_ms === 'number' ? ev.start_ms : (this.turns.at(-1)?.end_ms ?? 0);
		const end = typeof ev.end_ms === 'number' ? ev.end_ms : start;
		const other = this.open[role === 'user' ? 'assistant' : 'user'];
		let turn = this.open[role];
		const otherSpoke = Boolean(turn && other && other.end_ms > turn.end_ms && words(other.text) > BACKCHANNEL_WORDS);
		if (!turn || start - turn.end_ms > TURN_GAP_MS || otherSpoke) {
			turn = { id: `${this.idPrefix}-${this.turns.length + 1}`, role, text: '', start_ms: start, end_ms: end };
			this.turns.push(turn);
			this.open[role] = turn;
		}
		turn.text += ev.delta;
		turn.end_ms = Math.max(turn.end_ms, end);
		this.changed.add(turn.id);
		return true;
	}

	/** Every turn, in the order they began, text trimmed. */
	all(): SpokenTurn[] {
		return [...this.turns].sort((a, b) => a.start_ms - b.start_ms).map((turn) => ({ ...turn, text: turn.text.trim() })).filter((turn) => turn.text);
	}

	/** The turns that changed since the last call, to save. */
	takeChanged(): SpokenTurn[] {
		const ids = this.changed;
		this.changed = new Set();
		return this.all().filter((turn) => ids.has(turn.id));
	}
}

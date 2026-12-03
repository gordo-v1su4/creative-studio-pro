import { answeredOnScreen, canSpeak, headsUpBar, headsUpsFor, isTalkLevel, waiting, type HeadsUp, type HeadsUpKind, type HeadsUpMove, type HeadsUpScreen, type TalkLevel } from '$lib/domain/heads-up';
import type { Project } from '$lib/domain/schemas';

/**
 * Heads-up in the browser (#145 / V1S-615). The rules (`domain/heads-up`) read the open project; this keeps what the
 * operator said to them and how much the Agent talks:
 *
 * - **Level** (On / Quiet / Only when I ask): kept in this browser until changed (localStorage).
 * - **× and acting**: that heads-up is gone, also after a reload (localStorage, the newest few hundred ids).
 * - **I'll do it**: that kind of offer is not made again this session (sessionStorage).
 * - **Seen**: opening the chat sees them all; seen ones leave the bar line but stay in the chat until answered or stale.
 * - **Answered on screen**: looking at the new take, the Editor's copy or the mix is having done it.
 *
 * Nothing here opens anything by itself. The page gives the project, what's on screen and how to act on a move; live
 * chat asks `toSay` at its quiet moments.
 */

const LEVEL_KEY = 'csp.heads-up.level';
const DISMISSED_KEY = 'csp.heads-up.dismissed';
const DECLINED_KEY = 'csp.heads-up.declined';
const SEEN_KEY = 'csp.heads-up.seen';
const KEEP_DISMISSED = 300;
/** The clock moves on this often (conditions go stale, the second shimmer comes due). */
const TICK_MS = 30_000;
/** A heads-up still unopened this long after its first shimmer gets one more. */
export const SECOND_SHIMMER_MS = 4 * 60_000;

function read<T>(store: Storage | undefined, key: string, fallback: T): T {
	try { const raw = store?.getItem(key); return raw ? (JSON.parse(raw) as T) : fallback; } catch { return fallback; }
}
function write(store: Storage | undefined, key: string, value: unknown) {
	try { store?.setItem(key, JSON.stringify(value)); } catch { /* private mode: kept for this page only */ }
}
const local = () => (typeof localStorage === 'undefined' ? undefined : localStorage);
const session = () => (typeof sessionStorage === 'undefined' ? undefined : sessionStorage);

class HeadsUps {
	level = $state<TalkLevel>('on');
	project = $state<Project | null>(null);
	screen = $state<HeadsUpScreen>({ tab: null, cut_id: null, card_id: null });
	now = $state(Date.now());
	/** When this app session started watching: a job counts as just finished only after it. */
	readonly since = Date.now();
	private dismissed = $state<string[]>([]);
	private declined = $state<HeadsUpKind[]>([]);
	private seenIds = $state<string[]>([]);
	/** Goes up for each shimmer sweep across "Agent". */
	shimmer = $state(0);
	private shimmered = new Map<string, number>();
	private spoken = new Set<string>();
	private act: ((move: HeadsUpMove) => void) | null = null;
	private timer: ReturnType<typeof setInterval> | null = null;

	/** Every heads-up the project gives now (before answers and the level). */
	readonly all = $derived(headsUpsFor(this.project, { now: this.now, since: this.since }));
	/** The ones still waiting at this level: what the chat shows. */
	readonly items = $derived(waiting(this.all, this.level, { dismissed: new Set(this.dismissed), declined: new Set(this.declined) }));
	readonly bar = $derived(headsUpBar(this.items, this.level, new Set(this.seenIds)));

	/** Reads what this browser kept, and starts the clock. Once, on the page. */
	start() {
		if (this.timer) return;
		const level = read<unknown>(local(), LEVEL_KEY, 'on');
		this.level = isTalkLevel(level) ? level : 'on';
		this.dismissed = read<string[]>(local(), DISMISSED_KEY, []);
		this.declined = read<HeadsUpKind[]>(session(), DECLINED_KEY, []);
		this.seenIds = read<string[]>(session(), SEEN_KEY, []);
		this.timer = setInterval(() => this.tick(), TICK_MS);
	}

	/** The page acts on a move (opens the score, the cut, the shot). */
	onAct(act: (move: HeadsUpMove) => void): () => void {
		this.act = act;
		return () => { if (this.act === act) this.act = null; };
	}

	setLevel(level: TalkLevel) {
		this.level = level;
		write(local(), LEVEL_KEY, level);
	}

	/** The action: it goes, and the page takes the operator there. */
	take(item: HeadsUp) {
		this.dismiss(item);
		this.act?.(item.action.move);
	}

	/** "I'll do it": this one goes, and its kind is not offered again this session. */
	decline(item: HeadsUp) {
		this.dismiss(item);
		if (!this.declined.includes(item.kind)) this.declined = [...this.declined, item.kind];
		write(session(), DECLINED_KEY, this.declined);
	}

	/** ×: this one goes. */
	dismiss(item: HeadsUp) {
		if (this.dismissed.includes(item.id)) return;
		this.dismissed = [...this.dismissed, item.id].slice(-KEEP_DISMISSED);
		write(local(), DISMISSED_KEY, this.dismissed);
	}

	/** The chat is open: everything waiting is seen (it leaves the bar line, stays in the chat). */
	seeAll() {
		const ids = this.items.map((item) => item.id).filter((id) => !this.seenIds.includes(id));
		if (!ids.length) return;
		this.seenIds = [...this.seenIds, ...ids].slice(-KEEP_DISMISSED);
		write(session(), SEEN_KEY, this.seenIds);
	}

	/** What's on screen now; a heads-up about what the operator is looking at is answered. */
	look(screen: HeadsUpScreen) {
		this.screen = screen;
		for (const item of this.items) if (answeredOnScreen(item, screen)) this.dismiss(item);
	}

	/** A new unseen heads-up sweeps "Agent" once (On only), and once more if it is still unopened a while later. */
	noticeNew() {
		if (!this.bar.shimmer) return;
		const seen = new Set(this.seenIds);
		let sweep = false;
		for (const item of this.items) {
			if (seen.has(item.id)) continue;
			const first = this.shimmered.get(item.id);
			if (first === undefined) { this.shimmered.set(item.id, this.now); sweep = true; }
			else if (first > 0 && this.now - first >= SECOND_SHIMMER_MS) { this.shimmered.set(item.id, -1); sweep = true; }
		}
		if (sweep) this.shimmer += 1;
	}

	/** The newest heads-up the voice has not said yet, when it may speak now; it counts as said. */
	toSay(state: { live: boolean; playing: boolean; recording?: boolean; quiet_ms: number }): HeadsUp | null {
		if (!canSpeak(this.level, state)) return null;
		// An Editor pass ending is said by live chat already (passEndCommentary), so its heads-up is not said twice.
		const item = this.items.find((each) => each.kind !== 'edit_pass_done' && !this.spoken.has(each.id) && !this.seenIds.includes(each.id));
		if (!item) return null;
		this.spoken.add(item.id);
		return item;
	}

	private tick() {
		this.now = Date.now();
		this.noticeNew();
	}
}

export const headsUps = new HeadsUps();

import type { Cut, CutEntry, CutMusic, CutVersion, ProductionState, ScoreRequest, SoundPlan } from './schemas';
import type { TakeResult } from './takes';
import { programElapsed } from '../media/speed-curve';
import { isSlateId, slateCardId } from './slate';
import { carryMarkers, copyMarkers } from './markers';

/**
 * Cuts (CONTEXT.md: Cut, Push, Trim, Speed ramp). A push snapshots a selection
 * into a new named cut: each entry names its beat and take and carries its own
 * copy of the trim and ramp. From then on the cut and the board are apart:
 * board edits (trims on takes, picks, benching, rewiring) never reach a cut,
 * and editing a cut never touches takes or beats.
 */

export type CutEntryInput = Omit<CutEntry, 'entry_id'>;

export function cutsOf(production: ProductionState): Cut[] {
	return production.cuts ?? [];
}

/** "Cut N" for the first N not already taken. */
export function nextCutName(production: ProductionState): string {
	const names = new Set(cutsOf(production).map((cut) => cut.name));
	let n = cutsOf(production).length + 1;
	while (names.has(`Cut ${n}`)) n += 1;
	return `Cut ${n}`;
}

/** Running length in seconds: each entry's kept span as its ramp plays it. */
export function cutLength(cut: Pick<Cut, 'entries'>): number {
	return cut.entries.reduce((sum, entry) => sum + programElapsed(entry.speed, entry.out_s - entry.in_s), 0);
}

/** A deep copy so the cut never shares a ramp array with a take or a caller. */
function copyEntry(entry: CutEntry): CutEntry {
	const { speed, ...rest } = entry;
	return speed?.length ? { ...rest, speed: speed.map((point) => ({ ...point })) } : rest;
}

function checkTrim(entry: CutEntryInput): string | null {
	return entry.out_s > entry.in_s ? null : `Trim out (${entry.out_s}s) must be after in (${entry.in_s}s)`;
}

function checkTake(production: ProductionState, entry: CutEntryInput): string | null {
	if (!production.cards.some((card) => card.card_id === entry.card_id)) return `Beat ${entry.card_id} not on this project`;
	// A missing shot plays as its text card (V1S-495): the card's own slate id, never another shot's.
	if (isSlateId(entry.asset_id)) return slateCardId(entry.asset_id) === entry.card_id ? null : `${entry.asset_id} is not the card of shot ${entry.card_id}`;
	const take = production.assets.find((asset) => asset.asset_id === entry.asset_id);
	if (!take || take.kind === 'audio' || take.card_id !== entry.card_id) return `Take ${entry.asset_id} is not a take of beat ${entry.card_id}`;
	if (take.rejected) return `${take.name} is rejected; restore it on the board to use it`;
	return null;
}

function withCuts(production: ProductionState, cuts: Cut[]): ProductionState {
	return { ...production, cuts };
}

/** A whole-production save (board, beats, takes) keeps the stored cuts, whatever the saved copy holds. */
export function keepStoredCuts(saved: ProductionState, stored: ProductionState): ProductionState {
	const { cuts: _cuts, score: _score, score_request: _request, score_history: _history, ...rest } = saved;
	return {
		...rest,
		...(stored.cuts ? { cuts: stored.cuts } : {}),
		...(stored.score ? { score: stored.score } : {}),
		...(stored.score_request ? { score_request: stored.score_request } : {}),
		...(stored.score_history ? { score_history: stored.score_history } : {})
	};
}

/**
 * Record or clear the latest score request (#131). A new request (another id) moves the one before it into the
 * history, so every take stays until the operator clears them (#160). `history`, when given, is the history as it now
 * stands (clearing, a used take's progress); `cut_music` places a used take's song on a cut's Music lane in the same change.
 */
export function applySetScoreRequest(production: ProductionState, request: ScoreRequest | null, change: { history?: ScoreRequest[]; cut_music?: { cut_id: string; music: CutMusic }; now?: string } = {}): TakeResult {
	const { score_request: old, score_history: oldHistory, ...rest } = production;
	let history = change.history ?? oldHistory ?? [];
	if (!change.history && old && request && old.request_id !== request.request_id && !history.some((entry) => entry.request_id === old.request_id)) history = [...history, old];
	let next: ProductionState = { ...rest, ...(request ? { score_request: request } : {}), ...(history.length ? { score_history: history.slice(-200) } : {}) };
	if (change.cut_music) {
		const placed = applySetCutMusic(next, change.cut_music.cut_id, change.cut_music.music, change.now ?? new Date().toISOString());
		if (!placed.ok) return placed;
		next = placed.production;
	}
	return { ok: true, production: next };
}

/** Set or clear the project's score. */
export function applySetScore(production: ProductionState, music: CutMusic | null): TakeResult {
	const { score: _old, ...rest } = production;
	return { ok: true, production: music ? { ...rest, score: { ...music, beats: [...music.beats] } } : rest };
}

export function applyPushCut(
	production: ProductionState,
	cut: { cut_id: string; name: string; entries: CutEntryInput[]; music?: CutMusic },
	newId: () => string,
	now: string
): TakeResult {
	if (cut.entries.length === 0) return { ok: false, message: 'A cut needs at least one take' };
	if (cutsOf(production).some((existing) => existing.cut_id === cut.cut_id)) return { ok: false, message: `Cut ${cut.cut_id} already exists` };
	for (const entry of cut.entries) {
		const problem = checkTrim(entry) ?? checkTake(production, entry);
		if (problem) return { ok: false, message: problem };
	}
	const pushed: Cut = {
		cut_id: cut.cut_id,
		name: cut.name.trim(),
		version: 1,
		locked: false,
		entries: cut.entries.map((entry) => copyEntry({ ...entry, entry_id: newId() })),
		...(cut.music ? { music: { ...cut.music, beats: [...cut.music.beats] } } : {}),
		created_at: now,
		updated_at: now
	};
	return { ok: true, production: withCuts(production, [...cutsOf(production), pushed]) };
}

/**
 * Replace a cut's entries (order, trims, ramps, dropped entries). Each entry
 * must already be in the cut or name a live take of its beat; an entry kept
 * unchanged from the cut stays valid even if its take has since gone.
 */
export function applyEditCut(production: ProductionState, cutId: string, entries: CutEntry[], now: string): TakeResult {
	const cut = cutsOf(production).find((entry) => entry.cut_id === cutId);
	if (!cut) return { ok: false, message: `Cut ${cutId} not found` };
	if (cut.locked) return { ok: false, message: `${cut.name} is locked; unlock it to edit` };
	if (entries.length === 0) return { ok: false, message: 'A cut needs at least one take' };
	if (new Set(entries.map((entry) => entry.entry_id)).size !== entries.length) return { ok: false, message: 'Cut entries must be unique' };
	const before = new Map(cut.entries.map((entry) => [entry.entry_id, entry]));
	for (const entry of entries) {
		const known = before.get(entry.entry_id);
		const sameTake = known && known.card_id === entry.card_id && known.asset_id === entry.asset_id;
		const problem = checkTrim(entry) ?? (sameTake ? null : checkTake(production, entry));
		if (problem) return { ok: false, message: problem };
	}
	const edited: Cut = { ...cut, entries: entries.map(copyEntry), updated_at: now };
	return { ok: true, production: withCuts(production, cutsOf(production).map((entry) => (entry.cut_id === cutId ? edited : entry))) };
}

/** Lock: the picture of the current version is frozen and recorded, readable from then on. */
export function applyLockCut(production: ProductionState, cutId: string, now: string): TakeResult {
	const cut = cutsOf(production).find((entry) => entry.cut_id === cutId);
	if (!cut) return { ok: false, message: `Cut ${cutId} not found` };
	if (cut.locked) return { ok: false, message: `${cut.name} v${cut.version} is already locked` };
	const versions = [...(cut.versions ?? []).filter((v) => v.version !== cut.version), { version: cut.version, entries: cut.entries.map(copyEntry), locked_at: now }];
	const locked: Cut = { ...cut, locked: true, locked_at: now, versions, updated_at: now };
	return { ok: true, production: withCuts(production, cutsOf(production).map((entry) => (entry.cut_id === cutId ? locked : entry))) };
}

/** Unlock: the next version starts as a copy of the locked one, its markers too; the locked version stays as it was. */
export function applyUnlockCut(production: ProductionState, cutId: string, now: string, newId: () => string = () => crypto.randomUUID()): TakeResult {
	const cut = cutsOf(production).find((entry) => entry.cut_id === cutId);
	if (!cut) return { ok: false, message: `Cut ${cutId} not found` };
	if (!cut.locked) return { ok: false, message: `${cut.name} is not locked` };
	const { locked_at: _was, ...rest } = cut;
	const next: Cut = carryMarkers({ ...rest, locked: false, version: cut.version + 1, entries: cut.entries.map(copyEntry), updated_at: now }, cut.version, cut.version + 1, newId, now);
	return { ok: true, production: withCuts(production, cutsOf(production).map((entry) => (entry.cut_id === cutId ? next : entry))) };
}

const COPY = ' · copy';

/**
 * Duplicate cut (#107): a new cut, unlocked at v1, from one version of another, named "<name> · copy", for someone to
 * play with without touching the original. It keeps the version's entries (ids too, so anything pinned to an entry
 * still points at it) and the cut's song, and carries any other field the version record holds (its markers, E2);
 * the version's sound and lock stay with the original.
 */
export function applyDuplicateCut(production: ProductionState, cutId: string, version: number, newCutId: string, now: string, newMarkerId: () => string = () => crypto.randomUUID()): TakeResult {
	const cut = cutsOf(production).find((entry) => entry.cut_id === cutId);
	if (!cut) return { ok: false, message: `Cut ${cutId} not found` };
	const entries = cutVersionEntries(cut, version);
	if (!entries) return { ok: false, message: `${cut.name} has no v${version}` };
	if (cutsOf(production).some((existing) => existing.cut_id === newCutId)) return { ok: false, message: `Cut ${newCutId} already exists` };
	const record = cut.versions?.find((v) => v.version === version);
	const { version: _v, entries: _e, locked_at: _l, sound: _s, ...carried } = record ?? ({} as Partial<CutVersion>);
	// The current picture's own extras (anything the cut holds beyond what every cut has) come along too.
	const { cut_id: _i, name: _n, version: _cv, locked: _k, locked_at: _kl, versions: _vs, music: _m, copied_from: _f, entries: _ce, created_at: _c, updated_at: _u, markers: _mk, edit_pass: _ep, ...current } = cut;
	const markers = copyMarkers(cut, version, 1, newMarkerId, now);
	const copy: Cut = structuredClone({
		...(version === cut.version ? current : {}),
		...carried,
		cut_id: newCutId,
		name: `${cut.name.trim().slice(0, 120 - COPY.length)}${COPY}`,
		version: 1,
		locked: false,
		...(cut.music ? { music: cut.music } : {}),
		copied_from: { cut_id: cut.cut_id, version, by: 'operator' as const },
		entries: entries.map(copyEntry),
		...(markers.length ? { markers } : {}),
		created_at: now,
		updated_at: now
	});
	return { ok: true, production: withCuts(production, [...cutsOf(production), copy]) };
}

/** A version's entries: a recorded locked version, or the cut's current picture. */
export function cutVersionEntries(cut: Cut, version: number): CutEntry[] | null {
	if (version === cut.version) return cut.entries;
	return cut.versions?.find((v) => v.version === version)?.entries ?? null;
}

/** Attach or remove a cut's song. Music isn't picture, so a locked cut can take one. */
export function applySetCutMusic(production: ProductionState, cutId: string, music: CutMusic | null, now: string): TakeResult {
	const cut = cutsOf(production).find((entry) => entry.cut_id === cutId);
	if (!cut) return { ok: false, message: `Cut ${cutId} not found` };
	const { music: _old, ...rest } = cut;
	const next: Cut = music ? { ...rest, music, updated_at: now } : { ...rest, updated_at: now };
	return { ok: true, production: withCuts(production, cutsOf(production).map((entry) => (entry.cut_id === cutId ? next : entry))) };
}

/** Save the sound plan of a locked version (sound always belongs to an exact locked picture). */
export function applySetSoundPlan(production: ProductionState, cutId: string, version: number, plan: SoundPlan, now: string): TakeResult {
	const cut = cutsOf(production).find((entry) => entry.cut_id === cutId);
	if (!cut) return { ok: false, message: `Cut ${cutId} not found` };
	const locked = cut.versions?.find((v) => v.version === version);
	if (!locked) return { ok: false, message: `${cut.name} v${version} is not a locked version; lock the cut to lay sound against it` };
	const versions = cut.versions!.map((v) => (v.version === version ? { ...v, sound: plan } : v));
	return { ok: true, production: withCuts(production, cutsOf(production).map((entry) => (entry.cut_id === cutId ? { ...cut, versions, updated_at: now } : entry))) };
}

export function applyRenameCut(production: ProductionState, cutId: string, name: string, now: string): TakeResult {
	const cut = cutsOf(production).find((entry) => entry.cut_id === cutId);
	if (!cut) return { ok: false, message: `Cut ${cutId} not found` };
	const renamed: Cut = { ...cut, name: name.trim(), updated_at: now };
	return { ok: true, production: withCuts(production, cutsOf(production).map((entry) => (entry.cut_id === cutId ? renamed : entry))) };
}

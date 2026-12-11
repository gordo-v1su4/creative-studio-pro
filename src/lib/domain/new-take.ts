import { cutVersionEntries } from './cuts';
import { counterAt } from './frame-counter';
import { MARKER_KIND_LABEL, markerSeconds } from './markers';
import type { Marker, MarkerAuthor, ProductionState } from './schemas';
import { isSlateId } from './slate';
import { pickFor } from './takes';

/**
 * Needs a new take (Editor 9, ADR 0015). A technical or continuity marker, the operator's or the Editor's, says the
 * take under it is wrong: it flags that take's shot on the Shots board with the reason ("Hand morphs at frame 140"),
 * and when the take is re-rendered the reason goes into the prompt change as a fix. The flag is read from the markers,
 * never stored: it clears once the shot's pick is another take. Nothing here re-renders; the operator queues it.
 */

/** The marker kinds that say a take is wrong (a note or a change the Editor made does not). */
export const NEW_TAKE_KINDS = ['technical', 'continuity'] as const;
export type NewTakeKind = (typeof NEW_TAKE_KINDS)[number];

/** Takes' frame rate where the app has not read it: renders come back at 24 fps. */
export const TAKE_FPS = 24;

/** One problem marked on a take. */
export interface TakeFix {
	marker_id: string;
	cut_id: string;
	version: number;
	kind: NewTakeKind;
	author: MarkerAuthor;
	card_id: string;
	asset_id: string;
	/** The take's own frame, from 1, as the frame counter shows it. */
	frame: number;
	/** Seconds into the take. */
	at_s: number;
	/** The marker's note as written. */
	note: string;
	/** What the board shows and the prompt is told to fix: the note with its frame. */
	reason: string;
}

const isNewTakeKind = (kind: Marker['kind']): kind is NewTakeKind => (NEW_TAKE_KINDS as readonly string[]).includes(kind);
/** A marker the operator reverted or denied no longer says anything. */
const stands = (marker: Marker) => marker.state === 'open' || marker.state === 'kept';

/** "Hand morphs at frame 140": the note with its frame, unless the note already names one. */
export function fixReason(note: string, kind: NewTakeKind, frame: number): string {
	const text = note.trim().replace(/[.\s]+$/, '');
	if (!text) return `${MARKER_KIND_LABEL[kind]} problem at frame ${frame}`;
	const said = text.charAt(0).toUpperCase() + text.slice(1);
	return /\bframe\s*\d/i.test(said) ? said : `${said} at frame ${frame}`;
}

/**
 * Every standing technical or continuity marker on every cut, as the take it sits on and that take's frame. The same
 * problem carried into later versions or copied into another cut is listed once.
 */
export function takeFixes(production: ProductionState): TakeFix[] {
	const durations = new Map(production.assets.map((asset) => [asset.asset_id, asset.duration_s ?? null]));
	const seen = new Set<string>();
	const fixes: TakeFix[] = [];
	for (const cut of production.cuts ?? []) {
		for (const marker of cut.markers ?? []) {
			if (!isNewTakeKind(marker.kind) || !stands(marker)) continue;
			const entries = cutVersionEntries(cut, marker.version);
			if (!entries?.length) continue;
			const reading = counterAt(entries.map((entry) => ({ code: entry.card_id, in_s: entry.in_s, out_s: entry.out_s, speed: entry.speed, fps: TAKE_FPS, duration_s: durations.get(entry.asset_id) ?? null, slate: isSlateId(entry.asset_id) })), markerSeconds(marker));
			// A marker on a missing shot's text card sits on no take, so it asks for no new take.
			if (!reading || reading.slate) continue;
			const entry = entries[reading.index];
			const note = marker.note.trim();
			const key = `${entry.asset_id}|${marker.kind}|${reading.frame}|${note.toLowerCase()}`;
			if (seen.has(key)) continue;
			seen.add(key);
			fixes.push({
				marker_id: marker.marker_id, cut_id: cut.cut_id, version: marker.version, kind: marker.kind, author: marker.author,
				card_id: entry.card_id, asset_id: entry.asset_id, frame: reading.frame, at_s: Math.round(reading.source_s * 1000) / 1000,
				note, reason: fixReason(note, marker.kind, reading.frame)
			});
		}
	}
	return fixes.toSorted((a, b) => a.frame - b.frame);
}

/** The problems marked on one take, in frame order: what its re-render is told to fix. */
export function fixesForTake(production: ProductionState, assetId: string): TakeFix[] {
	return takeFixes(production).filter((fix) => fix.asset_id === assetId);
}

/**
 * The shots that need a new take, by card id: those whose pick has a standing technical or continuity marker on it.
 * Picking another take (or a new take landing as the pick) clears the flag.
 */
export function needsNewTake(production: ProductionState): Map<string, TakeFix[]> {
	const flagged = new Map<string, TakeFix[]>();
	const fixes = takeFixes(production);
	if (!fixes.length) return flagged;
	for (const card of production.cards) {
		const pick = pickFor(production, card);
		const own = pick ? fixes.filter((fix) => fix.asset_id === pick.asset_id) : [];
		if (own.length) flagged.set(card.card_id, own);
	}
	return flagged;
}

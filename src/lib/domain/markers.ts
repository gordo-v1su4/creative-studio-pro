import type { Cut, Marker, MarkerAuthor, MarkerKind, MarkerState, ProductionState } from './schemas';
import type { TakeResult } from './takes';

/**
 * Markers (CONTEXT.md: Marker; ADR 0015). A marker is a flag at one frame of a cut version's timeline, saying what is
 * there: a note, a change the Editor made, a technical problem in a take, or a continuity break. The operator and the
 * Editor share them: the operator's are instructions to an edit pass, the Editor's are its notes, which the operator
 * keeps, reverts or denies. A marker is not picture, so a locked version takes, changes and loses markers freely.
 *
 * Markers live on the cut (`cut.markers`), each naming its version. Unlocking a version starts the next as a copy of
 * it, markers included; a cut made from a version (a duplicate, the Editor's copy) gets them through `copyMarkers`.
 */

export const MARKER_KIND_LABEL: Record<MarkerKind, string> = { note: 'Note', change: 'Change', technical: 'Technical', continuity: 'Continuity' };
export const MARKER_STATE_LABEL: Record<MarkerState, string> = { open: 'Open', kept: 'Kept', reverted: 'Reverted', denied: 'Denied' };
export const MARKER_AUTHOR_LABEL: Record<MarkerAuthor, string> = { operator: 'You', editor: 'Editor' };

export type MarkerInput = { marker_id: string; version: number; frame: number; fps: number; kind: MarkerKind; author: MarkerAuthor; note: string };
export type MarkerPatch = Partial<Pick<Marker, 'frame' | 'kind' | 'note' | 'state'>>;

/** A version's markers in timeline order (frame, then when they were made). */
export function markersOf(cut: Pick<Cut, 'markers'>, version: number): Marker[] {
	return (cut.markers ?? []).filter((marker) => marker.version === version).toSorted((a, b) => a.frame - b.frame || a.created_at.localeCompare(b.created_at));
}

/** Where a marker sits in program seconds. */
export function markerSeconds(marker: Pick<Marker, 'frame' | 'fps'>): number {
	return marker.frame / marker.fps;
}

/** The whole frame at a program time (a hair of float error never drops a frame). */
export function frameAt(seconds: number, fps: number): number {
	return Math.max(0, Math.floor(seconds * fps + 1e-6));
}

function hasVersion(cut: Cut, version: number): boolean {
	return version === cut.version || !!cut.versions?.some((entry) => entry.version === version);
}

function changeCut(production: ProductionState, cutId: string, change: (cut: Cut) => Cut | string): TakeResult {
	const cuts = production.cuts ?? [];
	const cut = cuts.find((entry) => entry.cut_id === cutId);
	if (!cut) return { ok: false, message: `Cut ${cutId} not found` };
	const next = change(cut);
	if (typeof next === 'string') return { ok: false, message: next };
	return { ok: true, production: { ...production, cuts: cuts.map((entry) => (entry.cut_id === cutId ? next : entry)) } };
}

function withMarkers(cut: Cut, markers: Marker[], now: string): Cut {
	const { markers: _old, ...rest } = cut;
	return markers.length ? { ...rest, markers, updated_at: now } : { ...rest, updated_at: now };
}

/** Add a marker at a frame of a version (any version the cut has, locked or not). New markers start open. */
export function applyAddMarker(production: ProductionState, cutId: string, input: MarkerInput, now: string): TakeResult {
	return changeCut(production, cutId, (cut) => {
		if (!hasVersion(cut, input.version)) return `${cut.name} has no v${input.version}`;
		if ((cut.markers ?? []).some((marker) => marker.marker_id === input.marker_id)) return `Marker ${input.marker_id} already exists`;
		const marker: Marker = { ...input, note: input.note.trim(), state: 'open', created_at: now, updated_at: now };
		return withMarkers(cut, [...(cut.markers ?? []), marker], now);
	});
}

/** Change a marker's kind, note, state or frame. */
export function applyEditMarker(production: ProductionState, cutId: string, markerId: string, patch: MarkerPatch, now: string): TakeResult {
	return changeCut(production, cutId, (cut) => {
		const marker = cut.markers?.find((entry) => entry.marker_id === markerId);
		if (!marker) return `Marker ${markerId} is not on ${cut.name}`;
		const changed: Marker = { ...marker, ...patch, ...(patch.note !== undefined ? { note: patch.note.trim() } : {}), updated_at: now };
		return withMarkers(cut, cut.markers!.map((entry) => (entry.marker_id === markerId ? changed : entry)), now);
	});
}

export function applyRemoveMarker(production: ProductionState, cutId: string, markerId: string, now: string): TakeResult {
	return changeCut(production, cutId, (cut) => {
		if (!cut.markers?.some((entry) => entry.marker_id === markerId)) return `Marker ${markerId} is not on ${cut.name}`;
		return withMarkers(cut, cut.markers.filter((entry) => entry.marker_id !== markerId), now);
	});
}

/**
 * A version's markers as they go into a cut made from it (a duplicate, the Editor's copy) or into the next version:
 * same frames, kinds, authors, notes and states, new ids, pinned to `toVersion`.
 */
export function copyMarkers(cut: Pick<Cut, 'markers'>, fromVersion: number, toVersion: number, newId: () => string, now: string): Marker[] {
	return markersOf(cut, fromVersion).map((marker) => ({ ...marker, marker_id: newId(), version: toVersion, created_at: now, updated_at: now }));
}

/** The cut with `fromVersion`'s markers also on `toVersion` (unlocking: the next version starts as a copy). */
export function carryMarkers(cut: Cut, fromVersion: number, toVersion: number, newId: () => string, now: string): Cut {
	const copied = copyMarkers(cut, fromVersion, toVersion, newId, now);
	return copied.length ? { ...cut, markers: [...(cut.markers ?? []), ...copied] } : cut;
}

import { placeName, prepAspect, squash, type PrepEntry, type PrepKind, type PrepScene } from './prep';
import { INTAKE_FORMS, type Found, type IntakeImage, type IntakePlacement } from './intake-schema';

export { INTAKE_FORMS, INTAKE_KINDS, foundSchema, intakeImageSchema, intakePlacementSchema } from './intake-schema';
export type { Found, IntakeImage, IntakePlacement } from './intake-schema';

/**
 * Prep intake (slice 6): the operator drops every reference image at once and corrects only the exceptions.
 * Each image gets a placement (which reference it belongs to, and what sort of picture it is) from its file
 * name first, then from the Agent, then from the operator, whose word is final. Accepting a placement makes a
 * finished sheet in the house format the reference as it is, and anything else a source image; a character
 * with only source images goes to the CastKit sheet step, which stays behind the price card.
 */

type Form = IntakePlacement['form'];
const PREP_KINDS: PrepKind[] = ['character', 'location', 'prop'];
const unplaced = (why: string, form: Form = 'still', by: IntakePlacement['by'] = null): IntakePlacement => ({ kind: 'unplaced', key: null, name: '', form, why, by });
const on = (entry: PrepEntry, form: Form, why: string, by: IntakePlacement['by']): IntakePlacement => ({ kind: entry.kind, key: entry.key, name: entry.name, form, why, by });

const baseName = (fileName: string) => fileName.replace(/\.[^.]+$/, '');
/** `Kai_HoodieSantana-02` → kai, hoodie, santana, 02. */
const words = (text: string) => text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** `Kai "Hoodie" Santana` → Kai. */
const firstName = (name: string) => name.replace(/"[^"]*"\s*/g, '').trim().split(/\s+/)[0] ?? '';

export function formFromName(fileName: string): Form {
	const found = words(baseName(fileName));
	if (found.includes('sheet')) return 'sheet';
	return found.some((word) => ['headshot', 'portrait', 'face', 'closeup'].includes(word)) ? 'headshot' : 'still';
}

/** How much of a file name names this reference: the length of the match, 0 for none. */
function nameMatch(fileName: string, entry: PrepEntry): number {
	const base = baseName(fileName);
	const full = squash(entry.name);
	if (!full) return 0;
	const found = words(base);
	if (words(entry.name).length > 1 && squash(base).includes(full)) return full.length;
	if (found.includes(full)) return full.length;
	const first = squash(firstName(entry.name));
	return entry.kind === 'character' && first.length >= 3 && found.includes(first) ? first.length : 0;
}

/** Where a file name alone puts an image: on the one reference it names, else nowhere. */
export function placeByName(fileName: string, entries: PrepEntry[]): IntakePlacement {
	const form = formFromName(fileName);
	const matches = entries.map((entry) => ({ entry, size: nameMatch(fileName, entry) })).filter((match) => match.size > 0).sort((a, b) => b.size - a.size);
	if (!matches.length) return unplaced('', form);
	const [best, ...rest] = matches;
	// "Video Haven interior" beats "Video Haven"; two different names in one file name decide nothing.
	if (rest.some((other) => !squash(best.entry.name).includes(squash(other.entry.kind === 'character' && other.size < squash(other.entry.name).length ? firstName(other.entry.name) : other.entry.name)))) return unplaced(`The file name names ${matches.map((match) => match.entry.name).join(' and ')}`, form);
	return on(best.entry, form, 'Named in the file name', 'name');
}

/** A finished sheet is in the house format when it has the house shape: 16:9, or 4:3 for a prop. */
export function houseFormat(kind: PrepKind, width: number | null, height: number | null): boolean {
	if (!width || !height) return false;
	const [w, h] = prepAspect(kind).split(':').map(Number);
	return Math.abs(width / height / (w / h) - 1) <= 0.03;
}

export type AcceptStep =
	/** A finished sheet in the house format: it becomes the reference as it is. */
	| { do: 'reference' }
	/** A source image; `sheet` when its character should go to the CastKit sheet step. */
	| { do: 'source'; sheet: boolean }
	| { do: 'leave'; why: string };

export function acceptStep(image: IntakeImage): AcceptStep {
	const { kind, name, form } = image.placement;
	if (kind === 'unplaced') return { do: 'leave', why: image.placement.why || 'Not placed yet' };
	if (!name.trim()) return { do: 'leave', why: 'It needs a name' };
	if (form === 'sheet' && houseFormat(kind, image.width, image.height)) return { do: 'reference' };
	return { do: 'source', sheet: kind === 'character' };
}

/** The entry a spoken or typed name means, of one kind when given. */
function entryNamed(name: string, entries: PrepEntry[], kind?: PrepKind): PrepEntry | null {
	const said = squash(name);
	if (!said) return null;
	const pool = kind ? entries.filter((entry) => entry.kind === kind) : entries;
	return pool.find((entry) => squash(entry.name) === said) ?? pool.find((entry) => entry.kind === 'character' && said.length >= 3 && squash(firstName(entry.name)) === said) ?? null;
}

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

/**
 * The Agent's answer laid over the images: `{ images: [{ image: 1, kind, name, form, why }] }`, numbered as sent.
 * A listed name is spelt as its reference spells it and the reference decides the kind; a name on no list
 * proposes a new reference; a person with no name stays unplaced. A file name that named a reference keeps
 * it (the Agent only adds the form), and the operator's own placement is never changed.
 */
export function placeFromAgent(answer: unknown, images: IntakeImage[], entries: PrepEntry[]): IntakeImage[] {
	const list = typeof answer === 'object' && answer !== null && 'images' in answer && Array.isArray(answer.images) ? answer.images : null;
	if (!list) return images;
	const next = [...images];
	for (const row of list) {
		if (typeof row !== 'object' || row === null) continue;
		const index = Number((row as { image?: unknown }).image) - 1;
		const image = Number.isInteger(index) ? next[index] : undefined;
		if (!image || image.placement.by === 'operator') continue;
		const said = row as { kind?: unknown; name?: unknown; form?: unknown; why?: unknown };
		const form = INTAKE_FORMS.find((entry) => entry === said.form) ?? image.placement.form;
		if (image.placement.by === 'name') { next[index] = { ...image, placement: { ...image.placement, form: image.placement.form === 'still' ? form : image.placement.form } }; continue; }
		const kind = PREP_KINDS.find((entry) => entry === said.kind) ?? null;
		const name = text(said.name, 200);
		const why = text(said.why, 200);
		const known = entryNamed(name, entries, kind ?? undefined) ?? entryNamed(name, entries);
		const placement: IntakePlacement = known ? on(known, form, why, 'agent')
			: kind && name ? { kind, key: null, name, form, why, by: 'agent' }
			: unplaced(why || (kind === 'character' ? 'A person, but the picture does not say who' : 'The Agent could not tell what this is'), form, 'agent');
		next[index] = { ...image, placement };
	}
	return next;
}

export type PlaceTarget = { key: string } | { kind: PrepKind; name?: string } | { kind: 'unplaced' };

/** The operator's correction: onto a reference, onto a column (a new reference, named or after the file), or back to the tray. */
export function placeOn(image: IntakeImage, target: PlaceTarget, entries: PrepEntry[]): IntakeImage {
	const form = image.placement.form;
	if ('key' in target) {
		const entry = entries.find((candidate) => candidate.key === target.key);
		return entry ? { ...image, placement: on(entry, form, '', 'operator') } : image;
	}
	if (target.kind === 'unplaced') return { ...image, placement: unplaced('', form, 'operator') };
	const name = (target.name ?? '').trim().slice(0, 200) || baseName(image.name).slice(0, 200);
	const known = entryNamed(name, entries, target.kind);
	return { ...image, placement: known ? on(known, form, '', 'operator') : { kind: target.kind, key: null, name, form, why: '', by: 'operator' } };
}

export function intakeCounts(images: IntakeImage[]): { total: number; sorted: number; unplaced: number } {
	const left = images.filter((image) => acceptStep(image).do === 'leave').length;
	return { total: images.length, sorted: images.length - left, unplaced: left };
}

/**
 * Found in the story: what the scenes name that has no reference, once each, with the scene that first names
 * it. Places and people come straight from the scenes; props are whatever the Agent read out of the story
 * (`more`), since no scene lists its props.
 */
export function foundInStory(scenes: Array<Pick<PrepScene, 'title' | 'number' | 'location' | 'characters'>>, entries: PrepEntry[], more: Found[] = []): Found[] {
	const found: Found[] = [];
	const add = (kind: PrepKind, raw: string, scene: string) => {
		const name = raw.trim().replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
		if (!squash(name) || entryNamed(name, entries, kind)) return;
		if (kind === 'character' && entries.some((entry) => entry.kind === 'character' && squash(firstName(entry.name)) === squash(firstName(name)))) return;
		if (kind === 'location' && entries.some((entry) => entry.kind === 'location' && squash(name).startsWith(squash(entry.name)))) return;
		if (found.some((entry) => entry.kind === kind && squash(entry.name) === squash(name))) return;
		found.push({ kind, name, scene });
	};
	for (const scene of scenes.toSorted((a, b) => a.number - b.number)) {
		add('location', placeName(scene.location), scene.title);
		for (const name of scene.characters) add('character', name, scene.title);
	}
	for (const entry of more) add(entry.kind, entry.name, entry.scene);
	return found;
}

export type ReferenceStatus = 'approved' | 'awaiting' | 'missing' | 'progress';
export interface ReferenceFacts { kind: PrepKind; sources: number; made: boolean; outside: boolean; making: boolean; existing: boolean; spec: boolean; /** Intake images proposed for it and not accepted yet. */ pending: number }

/** How a reference reads on the board: one state line, its status word's colour, and a short note for the handle line. */
export function referenceState(facts: ReferenceFacts): { line: string; status: ReferenceStatus; note: string } {
	const waiting = facts.pending ? `${facts.pending} ${facts.pending === 1 ? 'image' : 'images'} to accept` : '';
	const note = facts.spec ? 'spec written' : facts.sources || facts.made || facts.existing ? '' : 'made from its spec';
	const state = (line: string, status: ReferenceStatus) => ({ line: waiting ? `${line} · ${waiting}` : line, status, note });
	if (facts.making) return state(facts.kind === 'location' ? 'Making the pack' : 'Making the sheet', 'progress');
	if (facts.made) return state(facts.kind === 'location' ? 'Location pack' : 'Sheet · house format', 'approved');
	if (facts.existing && !facts.sources) return state('Existing reference', 'approved');
	if (facts.sources) {
		if (facts.kind === 'character') return state('Headshot · needs a sheet', 'awaiting');
		if (facts.kind === 'location') return state(`${facts.sources} ${facts.sources === 1 ? 'still' : 'stills'} · no pack yet`, 'awaiting');
		return state('Still only', 'awaiting');
	}
	return waiting ? { line: waiting, status: 'awaiting', note } : { line: 'No image yet', status: 'missing', note };
}

interface Listed { entry: PrepEntry; state: { sources: Array<{ url: string }>; result: { url: string } | null; job: unknown }; current: { url: string } | null }

/** The cast for the top of the dock: each character that has a picture, by first name; waiting until a sheet exists. */
export function castOf(items: Listed[]): Array<{ key: string; name: string; url: string; waiting: boolean }> {
	return items.filter((item) => item.entry.kind === 'character').flatMap((item) => {
		const url = item.state.sources[0]?.url ?? item.state.result?.url ?? item.current?.url;
		return url ? [{ key: item.entry.key, name: firstName(item.entry.name), url, waiting: !item.state.result && !item.current }] : [];
	});
}

/** Characters with source images and no sheet made or on its way: the ones "Make sheets" is about. */
export function sheetsToMake(items: Listed[]): string[] {
	return items.filter((item) => item.entry.kind === 'character' && item.state.sources.length > 0 && !item.state.result && !item.state.job).map((item) => item.entry.key);
}

import type { DriftChoice, DriftItem } from './drift';
import type { PrepKind } from './prep';

/**
 * One answer for several drift items (Drift 10, GitHub #38 / V1S-514; spec GitHub #28, story 40). "add all six",
 * "add the locations" or a press on a group picks the items it covers; the server then writes them one at a time,
 * the first alone and checked (`src/lib/server/drift-batch.ts`). A count that does not match what is listed picks
 * nothing, so a misheard number never writes the wrong set. Only "add to Notion" can be batched today; link and
 * mark as old join by adding their verb here and their writer on the server.
 */

/** One line the Agent says while several items are answered: a write, or the check of the first, as it runs and ends. */
export interface BatchEvent { key: string; state: 'doing' | 'done' | 'failed'; text: string; /** The check of the first write, not a write. */ check?: true }

export type BatchAnswer = { ok: true; choice: DriftChoice; keys: string[] } | { ok: false; message: string };

/** The items one choice can be pressed for in a batch: "add to Notion" needs a Prep it was found in. */
export function batchable(items: DriftItem[], choice: DriftChoice = 'add_to_notion'): DriftItem[] {
	return items.filter((item) => item.choices.includes(choice) && (choice !== 'add_to_notion' || item.found.prep.length > 0));
}

const NUMBERS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

/** "6", "six", "twenty", "twenty-one": a count, or null when the word is not one. */
function numberOf(word: string): number | null {
	if (/^\d+$/.test(word)) return Number(word);
	const small = NUMBERS.indexOf(word);
	if (small >= 0) return small;
	const [tens, unit, ...rest] = word.split('-');
	const ten = TENS.indexOf(tens);
	if (ten < 2 || rest.length) return null;
	if (unit === undefined) return ten * 10;
	const one = NUMBERS.indexOf(unit);
	return one >= 1 && one <= 9 ? ten * 10 + one : null;
}

/** The operator's words, with "twenty-one" and "twenty one" kept as one count. */
function wordsOf(text: string): string[] {
	const raw = text.toLowerCase().replace(/[’']/g, '').split(/[^a-z0-9-]+/).flatMap((word) => (numberOf(word) === null ? word.split('-') : [word])).filter(Boolean);
	const out: string[] = [];
	for (const word of raw) {
		const last = out.at(-1);
		const unit = NUMBERS.indexOf(word);
		if (last && TENS.includes(last) && unit >= 1 && unit <= 9) out[out.length - 1] = `${last}-${word}`;
		else out.push(word);
	}
	return out;
}

const KIND_WORDS: Record<string, { kinds: PrepKind[] | null; one: boolean }> = {
	character: { kinds: ['character'], one: true }, characters: { kinds: ['character'], one: false }, person: { kinds: ['character'], one: true }, people: { kinds: ['character'], one: false },
	location: { kinds: ['location'], one: true }, locations: { kinds: ['location'], one: false }, place: { kinds: ['location'], one: true }, places: { kinds: ['location'], one: false },
	prop: { kinds: ['prop'], one: true }, props: { kinds: ['prop'], one: false },
	reference: { kinds: null, one: true }, references: { kinds: null, one: false }, item: { kinds: null, one: true }, items: { kinds: null, one: false }, thing: { kinds: null, one: true }, things: { kinds: null, one: false }
};
const QUANTIFIERS = new Set(['all', 'both', 'every', 'each', 'them', 'these', 'those']);
/** Quantifiers that mean every one of them, whatever number the kind word is in ("every location"). */
const ALL = new Set(['all', 'every', 'each']);
const FILLER = new Set(['the', 'of', 'and', 'to', 'into', 'in', 'notion', 'notions', 'please', 'now']);
const LEADING = new Set(['yes', 'yeah', 'yep', 'ok', 'okay', 'sure', 'please', 'go', 'ahead', 'then']);
const KIND_PLURAL: Record<PrepKind, string> = { character: 'characters', location: 'locations', prop: 'props' };

/** The kinds a list holds, in the order they first appear, singular for one item and plural for more. */
function kindsLabel(list: DriftItem[]): string {
	const kinds = [...new Set(list.map((item) => item.kind))];
	return kinds.map((kind) => (list.length === 1 ? kind : KIND_PLURAL[kind])).join(' and ');
}

/** A count that does not match what is listed: nothing is written, and the operator hears how many there are. */
function mismatch(list: DriftItem[], count: number, named: boolean): BatchAnswer {
	const n = list.length;
	const label = kindsLabel(list);
	return { ok: false, message: `There ${n === 1 ? 'is 1' : `are ${n}`} ${label} to add to Notion, not ${count}. Nothing was written; say "add all ${n}${named ? ` ${label}` : ''}" to add ${n === 1 ? 'it' : 'them'}.` };
}

/**
 * Reads the operator's words as an answer for several items, or returns null when they are not one ("add Pool",
 * "what's out of step?"). Every word after "add" must be a count, a kind, "all"/"every"/"each"/"both"/"them", or "to Notion"; zero is refused.
 */
export function batchAnswer(text: string, items: DriftItem[]): BatchAnswer | null {
	const words = wordsOf(text);
	let at = 0;
	while (at < words.length && LEADING.has(words[at])) at += 1;
	if (words[at] !== 'add') return null;
	let count: number | null = null;
	let kinds: Set<PrepKind> | null = null;
	/** Each singular kind word ("the character and location") asks for exactly one of its kind; null is any kind. */
	const ones: Array<PrepKind | null> = [];
	let all = false;
	let zero = false;
	let sure = false;
	for (const word of words.slice(at + 1)) {
		const number = numberOf(word);
		if (number === 0) { zero = true; sure = true; }
		else if (number !== null) { if (count !== null) return null; count = number; sure = true; }
		else if (Object.hasOwn(KIND_WORDS, word)) {
			const kind = KIND_WORDS[word];
			if (kind.kinds) { kinds ??= new Set(); kind.kinds.forEach((one) => kinds!.add(one)); }
			if (kind.one) ones.push(kind.kinds?.[0] ?? null);
			sure = true;
		}
		else if (QUANTIFIERS.has(word)) {
			if (word === 'both') count ??= 2;
			if (ALL.has(word)) all = true;
			sure = true;
		}
		else if (!FILLER.has(word)) return null;
	}
	if (!sure) return null;
	if (zero) return { ok: false, message: 'Zero is nothing to add. Nothing was written.' };

	const target = batchable(items).filter((item) => !kinds || kinds.has(item.kind));
	if (!target.length) {
		const what = kinds ? [...kinds].map((kind) => KIND_PLURAL[kind]).join(' and ') : '';
		return { ok: false, message: kinds ? `There are no ${what} to add to Notion here. Nothing was written.` : 'None of these can be added to Notion in one go. Nothing was written.' };
	}
	if (count !== null) {
		if (count !== target.length) return mismatch(target, count, !!kinds);
	} else if (!all) {
		for (const kind of ones) {
			const ofKind = kind ? target.filter((item) => item.kind === kind) : target;
			if (kind && !ofKind.length) return { ok: false, message: `There are no ${KIND_PLURAL[kind]} to add to Notion here. Nothing was written.` };
			if (ofKind.length !== 1) return mismatch(ofKind, 1, !!kind);
		}
	}
	return { ok: true, choice: 'add_to_notion', keys: target.map((item) => item.key) };
}

/**
 * Handle compile (V1S-327): writers type `@Kai`; before a prompt is linted or sent, each `@Handle` is swapped
 * for its reference's image label and exact name (`@Image_1 (Kai "Hoodie" Santana)`), the image is declared
 * once at the top (`@Image_1 = Kai "Hoodie" Santana — definitive identity and wardrobe lock`), and the
 * reference is listed for attaching. Images are numbered per prompt: characters → location → props, then in
 * order of first mention. Only `@Handles` are touched; plain words are left alone. Deterministic, no LLM.
 */

import { extractDeclarations, promptToText } from './prompt-lint';

/** `ghost` (V1S-375): Ghost's tags, `Kai "Hoodie" Santana (image 1)` in the text and one `N s. Upload: image 1 = <exact name>, …` header line. */
export type HandleTarget = 'seedance' | 'nano_banana' | 'ghost';

/** A reference as the compile needs it (a SeriesReference fits). */
export interface HandleReference { name: string; kind: string; handles: string[] }

export interface CompiledImage<R extends HandleReference = HandleReference> { image: number; reference: R }

export interface CompileResult<R extends HandleReference = HandleReference> {
	prompt: string;
	/** The references to attach, in image order. */
	images: CompiledImage<R>[];
	/** Handles that match no reference (left in the prompt for the linter to flag). */
	unknown: string[];
	/** Handles that match more than one reference (also left in place). */
	ambiguous: string[];
	/** Images that are not references (the previous shot's last frame), numbered after them. */
	extras: Array<{ image: number; text: string }>;
}

export interface CompileOptions<R> {
	/** The first image number; defaults to one past the highest image the prompt already declares. */
	firstImage?: number;
	/** References attached to the shot by hand: declared and attached even when no handle names them. */
	include?: R[];
	/** Declarations for images after the references, e.g. "the last frame of the previous shot — continuity reference". */
	extras?: string[];
}

/** `@Kai`, `@Old-Man`, never `@Image_1` / `@Image 2`; a trailing `'s` is not part of the handle. */
const HANDLE = /@(?!Image[ _]?\d)([A-Za-z][A-Za-z0-9_]*(?:-[A-Za-z0-9_]+)*)/g;

const kindKey = (kind: string) => kind.trim().toLowerCase().replace(/s$/, '');
const KIND_RANK: Record<string, number> = { character: 0, location: 1, prop: 2 };
const LOCK: Record<string, string> = {
	character: 'definitive identity and wardrobe lock',
	location: 'exact location lock',
	prop: 'exact prop lock'
};
const WHOLE_HANDLE = new RegExp(`^${HANDLE.source}$`);
/** Is this one whole handle (`@Kai`), by the same rule the compile finds them with? */
export const isHandle = (text: string) => WHOLE_HANDLE.test(text);
const norm = (handle: string) => handle.replace(/^@/, '').toLowerCase();

export const imageLabel = (target: HandleTarget, image: number) => (target === 'seedance' ? `@Image_${image}` : target === 'ghost' ? `image ${image}` : `Image ${image}`);

/** Every `@Handle` in a prompt, in order (repeats included). */
export function handlesIn(prompt: string): string[] {
	return [...prompt.matchAll(HANDLE)].map((m) => `@${m[1]}`);
}

export function compileHandles<R extends HandleReference>(prompt: string, references: R[], target: HandleTarget, options: CompileOptions<R> = {}): CompileResult<R> {
	const byHandle = new Map<string, R[]>();
	for (const reference of references) {
		for (const handle of reference.handles) {
			const key = norm(handle);
			if (!key) continue;
			const list = byHandle.get(key) ?? [];
			if (!list.includes(reference)) list.push(reference);
			byHandle.set(key, list);
		}
	}
	const unknown: string[] = [];
	const ambiguous: string[] = [];
	const used: R[] = [];
	for (const m of prompt.matchAll(HANDLE)) {
		const found = byHandle.get(norm(m[1])) ?? [];
		const handle = `@${m[1]}`;
		if (found.length === 0) { if (!unknown.includes(handle)) unknown.push(handle); continue; }
		if (found.length > 1) { if (!ambiguous.includes(handle)) ambiguous.push(handle); continue; }
		if (!used.includes(found[0])) used.push(found[0]);
	}
	for (const reference of options.include ?? []) if (!used.includes(reference)) used.push(reference);
	const extraTexts = options.extras ?? [];
	if (used.length === 0 && extraTexts.length === 0) return { prompt, images: [], unknown, ambiguous, extras: [] };

	const rank = (reference: R) => KIND_RANK[kindKey(reference.kind)] ?? 3;
	const ordered = used.map((reference, mention) => ({ reference, mention })).sort((a, b) => rank(a.reference) - rank(b.reference) || a.mention - b.mention);
	// Images the prompt already declares (a start frame, a hand-written block) keep their numbers.
	const declared = extractDeclarations(promptToText(prompt)).declarations.flatMap((d) => (d.image === null ? [] : [d.image]));
	const first = options.firstImage ?? Math.max(0, ...declared) + 1;
	const images = ordered.map(({ reference }, i) => ({ image: first + i, reference }));
	const imageOf = new Map(images.map((entry) => [entry.reference, entry.image]));
	const extras = extraTexts.map((text, i) => ({ image: first + images.length + i, text }));

	const body = prompt.replace(HANDLE, (whole, name: string) => {
		const found = byHandle.get(norm(name)) ?? [];
		if (found.length !== 1) return whole;
		const image = imageOf.get(found[0])!;
		// Nano Banana binds the picture better with the name first, the way the operator writes it (2026-10-20 tests).
		if (target === 'ghost') return `${found[0].name} (image ${image})`;
		return target === 'seedance' ? `${imageLabel(target, image)} (${found[0].name})` : `${found[0].name} from image ${image}`;
	});
	if (target === 'ghost') return { prompt: ghostUpload(body, [...images.map(({ image, reference }) => ({ image, text: reference.name })), ...extras]), images, unknown, ambiguous, extras };
	const declarations = [
		...images.map(({ image, reference }) => `${imageLabel(target, image)} = ${reference.name} — ${LOCK[kindKey(reference.kind)] ?? 'exact reference lock'}`),
		...extras.map(({ image, text }) => `${imageLabel(target, image)} = ${text}`)
	];
	return { prompt: `${declarations.join('\n')}\n\n${body.trimStart()}`, images, unknown, ambiguous, extras };
}


/** Ghost's header line: `6 s. Upload: image 1 = Kai "Hoodie" Santana, image 2 = Video Haven`. Replaces the one the prompt has (keeping its seconds), else goes on top. */
export const UPLOAD_LINE = /^(\d+(?:\.\d+)?) ?s\. Upload:.*$/m;
export function ghostUpload(prompt: string, images: Array<{ image: number; text: string }>): string {
	const list = images.length ? images.map(({ image, text }) => `image ${image} = ${text}`).join(', ') : 'none';
	const found = prompt.match(UPLOAD_LINE);
	return found ? prompt.replace(UPLOAD_LINE, `${found[1]} s. Upload: ${list}`) : `Upload: ${list}\n\n${prompt.trimStart()}`;
}
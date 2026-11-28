/**
 * Prep's card grid (Prep look 2, GitHub #57 / V1S-535): what a reference card and the work bar say. A card shows its
 * Review Room code without the show's `XXX_REF_` prefix (`CHR_KAI_HOODIE_SANTANA`), its name, then which version is
 * in use, or "Needs a sheet" when there is no picture yet.
 */
import type { PrepKind } from './prep';
import type { IntakeImage } from './intake-schema';
import { referenceCode, referenceFolderKey } from './series-tree';

export const PREP_KINDS: Array<{ kind: PrepKind; code: string; label: string; singular: string }> = [
	{ kind: 'character', code: 'CHR', label: 'Characters', singular: 'Character' },
	{ kind: 'location', code: 'LOC', label: 'Locations', singular: 'Location' },
	{ kind: 'prop', code: 'PRP', label: 'Props', singular: 'Prop' }
];
export const kindInfo = (kind: PrepKind) => PREP_KINDS.find((one) => one.kind === kind)!;

/** `CHR_KAI_HOODIE_SANTANA`: the reference's Review Room code (`BLR_REF_CHR_…`) less the show and `REF`. */
export function cardCode(kind: PrepKind, name: string): string {
	return referenceCode(undefined, referenceFolderKey(kind) ?? '', name).replace(/^[A-Z]{3}_REF_/, '');
}

export interface CardVersion { made_at: string; current: boolean }
export interface CardInput {
	entry: { key: string; kind: PrepKind; name: string };
	state: { result: { url: string } | null; job?: unknown };
	current: { url: string } | null;
	versions: CardVersion[];
}
export type CardStatus = 'ready' | 'needs' | 'making' | 'proposed';
export interface CardFacts { key: string; code: string; name: string; url: string | null; status: CardStatus; line: string }

/**
 * `v003 in use · 4 versions`: versions are numbered oldest first, as Review Room numbers them, and set-aside ones
 * still count. A sheet with no saved versions here (the series' own, or one read from a reference project) is
 * "Existing sheet".
 */
export function versionLine(versions: CardVersion[]): string {
	if (!versions.length) return 'Existing sheet';
	const oldest = versions.toSorted((a, b) => a.made_at.localeCompare(b.made_at));
	const at = oldest.findIndex((version) => version.current);
	const count = `${versions.length} ${versions.length === 1 ? 'version' : 'versions'}`;
	return at < 0 ? count : `v${String(at + 1).padStart(3, '0')} in use · ${count}`;
}

export function cardFacts(item: CardInput): CardFacts {
	const url = item.state.result?.url ?? item.current?.url ?? null;
	const base = { key: item.entry.key, code: cardCode(item.entry.kind, item.entry.name), name: item.entry.name, url };
	if (item.state.job) return { ...base, status: 'making', line: 'Making the sheet' };
	if (!url) return { ...base, status: 'needs', line: 'Needs a sheet' };
	return { ...base, status: 'ready', line: versionLine(item.versions) };
}

/** `10 · 3 need a sheet` for a kind's references (or `38` when none needs one). */
export function kindCount(items: CardInput[]): string {
	const need = items.filter((item) => !item.state.result && !item.current).length;
	return need ? `${items.length} · ${need} ${need === 1 ? 'needs' : 'need'} a sheet` : String(items.length);
}

const FORM: Record<string, string> = { headshot: 'Headshot', sheet: 'Sheet', still: 'Still' };
/**
 * A dropped image waiting to be accepted, as a card: the code of the reference it is proposed for (`New ·` when
 * accepting would add that reference), its file name, and how it was placed; "Not sorted" when nothing placed it.
 */
export function waitingFacts(image: IntakeImage): CardFacts {
	const at = image.placement;
	const base = { key: image.id, name: image.name, url: image.url, status: 'proposed' as const };
	if (at.kind === 'unplaced') return { ...base, code: 'Not sorted', line: at.why ? `Not sorted · ${at.why}` : 'Not sorted' };
	const by = at.by === 'name' ? 'by its name' : at.by === 'agent' ? 'by the Agent' : 'by you';
	return { ...base, code: cardCode(at.kind, at.name), line: `${at.key ? '' : 'New · '}${FORM[at.form ?? ''] ?? 'Image'} · ${by}` };
}

/**
 * Prep look 3 (GitHub #58 / V1S-536): a reference's code in the left list, `KAI` or `MARA`: the first word of its
 * name with any quoted nickname dropped, up to four letters. The card keeps the full code; this one only has to tell
 * the rows of one kind apart at a glance, and the name is beside it (or in its tooltip, folded).
 */
export function listCode(name: string): string {
	const plain = name.replace(/"[^"]*"/g, ' ').trim() || name.replace(/"/g, '').trim();
	return (plain.split(/\s+/)[0] ?? '').replace(/[^\p{L}\p{N}]/gu, '').slice(0, 4).toUpperCase();
}

export interface ListedReference { key: string; kind: PrepKind; code: string; name: string; needs: boolean }
/** The rows of the left list: one per reference, its short code, and whether it still needs a sheet (amber). */
export function listedReferences(items: CardInput[]): ListedReference[] {
	return items.map((item) => ({ key: item.entry.key, kind: item.entry.kind, code: listCode(item.entry.name), name: item.entry.name, needs: !item.state.result && !item.current }));
}

export interface OpenTile { id: string; url: string; label: string; current: boolean; removed: boolean; saved: boolean }
/**
 * Prep look 4 (GitHub #59 / V1S-537): the version strip of an open reference, oldest first and numbered as
 * `versionLine` numbers them (set-aside ones keep their number). A sheet with no saved versions here shows as one
 * "Existing sheet" tile, in use, with nothing to use or set aside.
 */
export function openVersions(versions: Array<CardVersion & { id: string; url: string; removed?: boolean }>, url: string | null): OpenTile[] {
	if (!versions.length) return url ? [{ id: 'existing', url, label: 'Existing sheet', current: true, removed: false, saved: false }] : [];
	return versions.toSorted((a, b) => a.made_at.localeCompare(b.made_at)).map((version, at) => ({ id: version.id, url: version.url, label: `v${String(at + 1).padStart(3, '0')}`, current: version.current, removed: !!version.removed, saved: true }));
}

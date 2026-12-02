import { afterAll, afterEach, expect, test } from 'bun:test';

/** Cut → Sound's hidden outline (#134): remembered in this browser, and `[` is not taken from a field being typed in. */
const g = globalThis as unknown as Record<string, unknown>;
// The module is runes code; outside the Svelte compiler `$state(x)` is just x, which is all these checks need.
g.$state = (value: unknown) => value;

type Mod = typeof import('../../src/lib/ui/cut/cut-list.svelte');
let n = 0;
/** A fresh copy of the module, so its constructor reads the storage set up for that test. */
const load = (): Promise<Mod> => import(`../../src/lib/ui/cut/cut-list.svelte.ts?fresh=${++n}`) as Promise<Mod>;

function storage(initial: Record<string, string> = {}): Storage & { data: Record<string, string> } {
	const data = { ...initial };
	return {
		data,
		get length() { return Object.keys(data).length; },
		clear: () => { for (const key of Object.keys(data)) delete data[key]; },
		getItem: (key: string) => (key in data ? data[key] : null),
		key: (i: number) => Object.keys(data)[i] ?? null,
		removeItem: (key: string) => { delete data[key]; },
		setItem: (key: string, value: string) => { data[key] = String(value); }
	};
}

afterEach(() => { delete g.localStorage; });
afterAll(() => { delete g.$state; });

test('a stored "1" restores the outline hidden', async () => {
	g.localStorage = storage({ 'csp.cut-list.hidden': '1' });
	expect((await load()).cutList.hidden).toBe(true);
});

test('shown when nothing is stored, when there is no storage, or when reading it throws', async () => {
	g.localStorage = storage();
	expect((await load()).cutList.hidden).toBe(false);
	delete g.localStorage;
	expect((await load()).cutList.hidden).toBe(false);
	g.localStorage = { getItem: () => { throw new Error('storage off'); }, setItem: () => { throw new Error('storage off'); } };
	const { cutList } = await load();
	expect(cutList.hidden).toBe(false);
	cutList.toggle(); // a throwing write still toggles for this page
	expect(cutList.hidden).toBe(true);
});

test('toggle flips it and writes it back, round trip', async () => {
	const store = storage();
	g.localStorage = store;
	const { cutList } = await load();
	cutList.toggle();
	expect(cutList.hidden).toBe(true);
	expect(store.data['csp.cut-list.hidden']).toBe('1');
	expect((await load()).cutList.hidden).toBe(true);
	cutList.toggle();
	expect(store.data['csp.cut-list.hidden']).toBe('0');
	expect((await load()).cutList.hidden).toBe(false);
});

test('typing() is true in an input, textarea, select or editable text, false elsewhere', async () => {
	const { typing } = await load();
	const node = (tagName: string, isContentEditable = false) => ({ tagName, isContentEditable }) as unknown as EventTarget;
	for (const tag of ['INPUT', 'TEXTAREA', 'SELECT']) expect(typing(node(tag))).toBe(true);
	expect(typing(node('DIV', true))).toBe(true);
	expect(typing(node('DIV'))).toBe(false);
	expect(typing(node('BUTTON'))).toBe(false);
	expect(typing(null)).toBe(false);
});

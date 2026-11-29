import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { auditionSelection, SELECTION_PRESETS } from '../../src/lib/ui/selection-audition';

/** Shots look 1 (GitHub #47 / V1S-525): graphite greys, one top glow, one side tone. */
const css = readFileSync('src/routes/layout.css', 'utf8');
const theme = css.slice(css.indexOf('@theme {'), css.indexOf('}', css.indexOf('@theme {')));
const page = readFileSync('src/routes/+page.svelte', 'utf8');
const layout = readFileSync('src/routes/+layout.svelte', 'utf8');
const workspace = readFileSync('src/lib/ui/ProductionWorkspace.svelte', 'utf8');

/** The zinc greys the tokens carried before the graphite pass. */
const ZINC = ['#0c0c0e', '#141417', '#1e1e22', '#17171a', '#e4e4e7', '#a1a1aa', '#7c7c86', '#71717a', '#d4d4d8', '#c8c8ce', '#52525b', '#101012', '#08080a', '#2a2a30', '#3a3a42', '#3a3a40', '#26262b', '#10221f', '#0c1a18'];

test('no zinc grey is left in the stylesheet', () => {
	for (const hex of ZINC) expect(css.toLowerCase()).not.toContain(hex);
});

test('the graphite scale is the tokens, hue 70', () => {
	for (const stop of ['50', '100', '200', '300', '400', '500', '600', '700', '800', '900', '950']) {
		expect(theme).toMatch(new RegExp(`--color-graphite-${stop}: oklch\\([.\\d]+ [.\\d]+ 70\\);`));
	}
	for (const name of ['ground', 'panel', 'raised', 'control', 'ink', 'ink-2', 'ink-3', 'surface-base', 'text-primary', 'text-muted', 'text-dim']) {
		expect(theme).toMatch(new RegExp(`--color-${name}: (oklch\\([.\\d]+ [.\\d]+ 70\\)|var\\(--color-(graphite-\\d+|ground)\\));`));
	}
});

test('the selection fill is graphite, one token', () => {
	expect(theme.match(/--color-selected:/g)?.length).toBe(1);
	expect(theme).toContain('--color-selected: oklch(.24 .004 70);');
});

test('one glow, black along the bottom and warm only towards the top corners; side columns clear (Look fix 1)', () => {
	expect(theme).toContain('--color-ground: oklch(.105 .003 70);');
	expect(theme).toContain('--color-side: transparent;');
	expect(css).toContain('--ground-glow: radial-gradient(120% 125% at 55% 100%, oklch(.1 .002 70) 50%, oklch(.215 .007 62) 100%);');
});

test('the project screen sits on the glow; its panels carry no fills of their own but the one side tone', () => {
	expect(layout).toMatch(/page\.url\.pathname === '\/' \? 'ground-glow'/);
	expect(page).not.toContain('bg-panel');
	expect(page).not.toContain('bg-ground');
	expect(page).toMatch(/<main class="wa-main [^"]*"/);
	expect(page.match(/<main class="wa-main [^"]*"/)?.[0]).not.toMatch(/\bbg-/);
	expect(page).toMatch(/wa-outline [^"]*bg-side/);
	expect(page).toMatch(/wa-rail [^']*bg-side/);
	expect(page).toMatch(/'wa-inspector [^']*side-solid/);
	expect(page).toMatch(/wa-dock [^"]*lg:bg-side/);
	expect(workspace).toMatch(/bands-area [^"]*side-solid/);
	expect(workspace).not.toContain('bg-panel');
});

test('a side surface that covers scrolled work is the side tone over the same fixed glow', () => {
	expect(css).toMatch(/\.side-solid \{[^}]*background: linear-gradient\(var\(--color-side\), var\(--color-side\)\), var\(--ground-glow\);[^}]*background-attachment: fixed;/);
});

test('the selection can be auditioned live on the local copy', () => {
	expect(auditionSelection(null)).toBeNull();
	expect(auditionSelection('')).toBeNull();
	expect(auditionSelection('graphite')).toBe(SELECTION_PRESETS.graphite);
	expect(auditionSelection('solid')).toBe('oklch(.29 .0045 70)');
	expect(auditionSelection('#1c1c21', () => true)).toBe('#1c1c21');
	expect(auditionSelection('not a colour', () => false)).toBeNull();
	expect(layout).toContain('auditionSelection(');
	expect(layout).toMatch(/localCopy[^\n]*\n?[^\n]*searchParams\.get\('sel'\)/);
});

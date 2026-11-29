import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * DESIGN.md's hard rules that can be read off a stylesheet, checked on every component of the new screens, so a
 * new file in these folders is covered without writing its own test. Folders still carrying the old look are
 * added here as they are restyled.
 */
const FOLDERS = ['src/lib/ui/shots', 'src/lib/ui/shell', 'src/lib/ui/story', 'src/lib/ui/cut', 'src/lib/ui/timeline', 'src/lib/ui/prep', 'src/lib/ui/settings', 'src/lib/ui/chat', 'src/lib/ui/controls'];
/** Single components restyled inside a folder that still carries the old look. */
const FILES = [
	'src/lib/ui/nodes/StoryCardNode.svelte',
	'src/lib/ui/StoryPlan.svelte',
	'src/lib/ui/PrepWorkspace.svelte',
	'src/lib/ui/ProductionWorkspace.svelte',
	'src/lib/ui/SequencePlayer.svelte',
	'src/lib/ui/AnimatePanel.svelte',
	'src/lib/ui/HiggsfieldImport.svelte',
	'src/lib/ui/ShotSpecReview.svelte',
	'src/lib/ui/TakeReview.svelte',
	'src/lib/ui/ScorePromptPanel.svelte',
	'src/lib/ui/SeriesCodes.svelte',
	'src/lib/ui/CommandPalette.svelte'
];
const files = [...FOLDERS.flatMap((folder) => readdirSync(folder).filter((name) => name.endsWith('.svelte')).map((name) => join(folder, name))), ...FILES];
const styleOf = (file: string) => { const source = readFileSync(file, 'utf8'); const at = source.indexOf('<style>'); return at < 0 ? '' : source.slice(at); };

test('the new screens are found', () => {
	expect(files.length).toBeGreaterThanOrEqual(8);
});

for (const file of files) {
	const style = styleOf(file);
	test(`${file}: no borders, no pills, no circles, nothing bold`, () => {
		expect(style).not.toMatch(/border(-(top|bottom|left|right))?: [^0;]/);
		expect(style).not.toMatch(/border-radius: (50%|9999?px|100px)/);
		expect(style).not.toMatch(/font-weight: (bold|[5-9]00)/);
		expect(style).not.toMatch(/font:[^;]*\b(bold|[5-9]00)\b/);
		expect(style).not.toMatch(/border-style: (dashed|dotted)|outline: [^;]*(dashed|dotted)/);
	});
	// A local class with a Tailwind utility's name also gets the utility: `.fixed` took a label out of its row, `.outline` drew a frame.
	test(`${file}: no class named after a layout utility`, () => {
		expect(style).not.toMatch(/(^|[\s,{}])\.(fixed|absolute|relative|sticky|static|hidden|flex|grid|block|inline|contents|truncate|invisible|collapse|outline|border|ring|shadow)(?![\w-])/);
	});
}

/**
 * Look fix 3 (#64): nothing glows, and teal is a quiet text or mark colour, never a fill. Checked on every component of
 * the project screen, the canvas and the shared stylesheet, so an old teal fill or a glow coming back fails here
 * (operator, 2026-11-28: "It should never glow").
 */
const SWEPT = ['src/lib/ui', 'src/lib/ui/shots', 'src/lib/ui/shell', 'src/lib/ui/story', 'src/lib/ui/cut', 'src/lib/ui/timeline', 'src/lib/ui/prep', 'src/lib/ui/nodes', 'src/lib/ui/edges', 'src/lib/ui/chat', 'src/lib/ui/controls', 'src/lib/ui/settings'];
const swept = [...SWEPT.flatMap((folder) => readdirSync(folder).filter((name) => name.endsWith('.svelte')).map((name) => join(folder, name))), 'src/routes/+page.svelte', 'src/routes/layout.css'];
const cssOf = (file: string) => (file.endsWith('.css') ? readFileSync(file, 'utf8') : styleOf(file));
const TEAL = /--color-teal(?![-\w]*ink)|#7dd9c8|#1b4741|#235e55|125[ ,]+217[ ,]+200/;

test('the swept files are found', () => {
	expect(swept.length).toBeGreaterThanOrEqual(40);
});

for (const file of swept) {
	const css = cssOf(file);
	test(`${file}: nothing glows`, () => {
		const shadows = css.match(/(box-shadow|text-shadow|filter):[^;]*/g) ?? [];
		// A ring (`inset 0 0 0 1.5px`, no blur) marks a picked thing; a glow is a coloured shadow with a blur.
		for (const shadow of shadows.filter((one) => !/^box-shadow:\s*inset 0 0 0 [\d.]+px/.test(one))) {
			expect(shadow).not.toMatch(TEAL);
			expect(shadow).not.toMatch(/--color-agent-purple|167[ ,]+139[ ,]+250|drop-shadow\([^)]*(teal|purple|#7dd9c8)/);
		}
	});
	test(`${file}: teal is never a fill`, () => {
		const fills = css.match(/background(-color)?:[^;]*/g) ?? [];
		for (const fill of fills) expect(fill).not.toMatch(/--color-teal-deep|#1b4741|#235e55|#0b0d11/);
	});
}

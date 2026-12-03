import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

/** Shots look 4 (GitHub #50 / V1S-527): a 40px icon rail on the right edge. */
const page = readFileSync('src/routes/+page.svelte', 'utf8');
const css = readFileSync('src/routes/layout.css', 'utf8');
const rail = page.slice(page.indexOf('<nav class="wa-icons iconrail'), page.indexOf('</nav>', page.indexOf('<nav class="wa-icons iconrail')));

test('the rail holds Search, Review Room and Details at the top and Settings at the bottom, each named with its key', () => {
	const order = ['data-tip="Search" data-key="/"', 'data-tip="Review Room"', 'data-tip="Details" data-key="I"', '<span class="grow"></span>', 'data-tip="Settings"'].map((bit) => rail.indexOf(bit));
	expect(order.every((at) => at >= 0)).toBe(true);
	expect([...order].sort((a, b) => a - b)).toEqual(order);
	expect(rail).toContain('href="/settings"');
	// The tooltip shows the name, then the key.
	expect(page).toContain(".iconrail .ib[data-key]:hover::after { content: attr(data-tip) '\\2002' attr(data-key); }");
});

test('the open one takes the graphite fill; nothing else adds colour', () => {
	expect(rail).toContain('aria-pressed={ui.paletteOpen}');
	expect(rail).toContain('aria-pressed={detailsOpen}');
	expect(page).toMatch(/\.iconrail \.ib\[aria-pressed='true'\] \{ background: var\(--color-selected\); color: var\(--color-ink\); \}/);
	const styles = page.slice(page.indexOf('/* The icon rail (Shots look 4)'), page.indexOf('.iconrail .ib[data-key]'));
	expect(styles).not.toMatch(/--color-(teal|amber|agent)[^;]*;[^\n]*background/);
	expect(styles).not.toMatch(/border:\s*1px/);
});

test('the rail sits on the one side tone, 40px, and folds away on a phone', () => {
	expect(page).toMatch(/\.iconrail \{[^}]*background: var\(--color-side\);/);
	expect(rail.startsWith('<nav class="wa-icons iconrail hidden min-h-0 md:ml-[3px] md:flex"')).toBe(true);
	expect(css).toContain('minmax(0, 1fr) var(--inspector-width, 0px) var(--dock-width, 0px) var(--agent-width, 0px) 43px;');
	expect(css).toContain('.wa-icons { grid-column: 7; }');
});

test('/ opens Search and I shows or hides the details column, never while typing', () => {
	const keys = page.slice(page.indexOf('function onRailKeydown'), page.indexOf('function onAgentKeyup'));
	expect(keys).toContain('editing(event.target)');
	expect(keys).toContain("if (event.key === '/') { event.preventDefault(); ui.paletteOpen = true; }");
	expect(keys).toContain('detailsOpen = !detailsOpen');
});

test('I in the player sets its in point and does not also open the details', () => {
	const page = readFileSync('src/routes/+page.svelte', 'utf8');
	const player = readFileSync('src/lib/ui/SequencePlayer.svelte', 'utf8');
	expect(player).toContain("(event.key === 'i' || event.key === 'I') && current) { event.preventDefault();");
	expect(page).toContain('setTimeout(() => { if (!event.defaultPrevented) detailsOpen = !detailsOpen; })');
});

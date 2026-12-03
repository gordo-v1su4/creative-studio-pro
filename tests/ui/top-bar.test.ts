import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

/** Shots look 2 (GitHub #48 / V1S-526): the top bar with stages and a joined dropdown. */
const page = readFileSync('src/routes/+page.svelte', 'utf8');
const layout = readFileSync('src/routes/+layout.svelte', 'utf8');
const css = readFileSync('src/routes/layout.css', 'utf8');
const joined = readFileSync('src/lib/ui/shell/JoinedDropdown.svelte', 'utf8');
const bar = page.slice(page.indexOf('<div class="topbar'), page.indexOf('<!-- Work area'));

test('the top bar holds the crumb, the stages and Review Room, nothing on its right but that', () => {
	expect(bar).toContain('class="crumb"');
	expect(bar).toContain('aria-label="Stages"');
	expect(bar).toContain('Review Room <b');
	for (const gone of ['>Agent</button>', '>Menu</button>', '⌘K', 'aria-label="View"']) expect(bar).not.toContain(gone);
});

test('the local test copy banner is gone', () => {
	expect(layout).not.toContain('Local test copy');
	expect(layout).not.toContain('nothing here syncs there');
});

test('a stage with views and the crumb open joined dropdowns, drawn as a tone with the line off by one token', () => {
	// The stage's views and the project menu, and the Agent mark's talk level (Heads-up, #145). The Agent's chat
	// no longer drops out of the bar: it docks beside the work (Detached chat, #150).
	expect(bar.match(/<JoinedDropdown /g)?.length).toBe(3);
	expect(css).toContain('--joined-line: transparent;');
	// A dark bar; its menus start in its tone and go to a see-through black (Look fix 1), with 14px inward curves.
	expect(css).toMatch(/--bar-tone: oklch\(/);
	expect(page).toMatch(/\.topbar \{ background: var\(--bar-tone\);/);
	expect(css).toContain('--joined-tone: oklch(.115 .003 70 / .97);');
	expect(css).toContain('--joined-flare: 14px;');
	expect(joined).toContain('stroke: var(--joined-line)');
	// Opaque where it leaves the bar, more see-through towards the bottom.
	expect(joined).toContain('.top { stop-color: var(--joined-tone); }');
	expect(joined).toContain('.end { stop-color: var(--joined-tone-end); }');
	expect(css).toMatch(/--joined-tone-end: oklch\(/);
	// Grows over ~190ms, folds over ~140ms; Esc and a click elsewhere close it.
	expect(joined).toMatch(/OPEN_MS = 190/);
	expect(joined).toMatch(/CLOSE_MS = 140/);
	expect(joined).toContain("event.key === 'Escape'");
	expect(joined).toContain('onpointerdowncapture');
});

test('at phone width the bar stays one row: no wrap, the wordmark gives way, the series truncates', () => {
	expect(bar).toContain('flex-nowrap');
	expect(bar).not.toContain('flex-wrap');
	expect(bar).toMatch(/class="wordmark[^"]*max-sm:hidden/);
	expect(page).toMatch(/\.crumb \.series \{[^}]*text-overflow: ellipsis/);
});

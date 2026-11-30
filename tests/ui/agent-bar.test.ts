import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

/** Shots look 3 (GitHub #49 / V1S-530): the Agent as a glass bar in the top bar, its chat dropping out of it. */
const page = readFileSync('src/routes/+page.svelte', 'utf8');
const layout = readFileSync('src/routes/+layout.svelte', 'utf8');
const chat = readFileSync('src/lib/ui/chat/AgentChat.svelte', 'utf8');
const css = readFileSync('src/routes/layout.css', 'utf8');
const bar = page.slice(page.indexOf('<div class="topbar'), page.indexOf('<!-- Work area'));

test('the top bar holds a glass Agent bar that reads "Agent · Ask, or hold V to talk"', () => {
	expect(bar).toContain('class={[\'agentbar\'');
	expect(bar).toContain('<span class="cp who">Agent</span><span class="hint">Ask, or hold V to talk</span>');
	expect(page).toMatch(/\.agentbar \{[^}]*background: var\(--agent-glass\);[^}]*backdrop-filter: blur\(/);
	// Plain text at rest, like the stages; a box only on hover (Look fix 1).
	expect(css).toContain('--agent-glass: transparent;');
	expect(page).toMatch(/\.agentbar:hover \{ background: oklch\(/);
	// The purple mark brightens when the Agent has something to say, and never glows (Look fix 3).
	// Live chat 5: dim at rest, brighter with news, lit while the Agent works. Live chat 11 (#99, operator
	// 2026-11-30): while she works or talks it pulses, and stops when she's done; only the working mark moves.
	expect(page).toContain('.agent-mark.news { opacity: .7; }');
	expect(page).toContain('.agent-mark.working { opacity: 1; animation: agent-pulse 1.2s ease-in-out infinite; }');
	expect(page).not.toMatch(/\.agent-mark(?!\.working)[^{]*\{[^}]*animation/);
	expect(page).not.toMatch(/\.agent-mark[^{]*\{[^}]*box-shadow/);
});

test('the chat drops out of the bar as one joined shape and folds back', () => {
	expect(bar).toContain('<JoinedDropdown bind:open={ui.chatOpen} trigger={agentButton}');
	expect(bar).toContain('<AgentChat bind:open={ui.chatOpen} place="drop"');
	// Dropped, it stays mounted so it folds back with its text; it waits to be asked, as the dock did.
	expect(chat).toContain('{#if open || dropped}');
	expect(chat).toContain('let docked = $derived(dropped || ui.chatMode === \'dock\');');
	expect(chat).toMatch(/\.agent-shell\.agent-drop \{[^}]*var\(--agent-drop-tone\)/);
});

test('no Agent column is left on the project screen', () => {
	expect(page).not.toContain('dockTab');
	expect(page).not.toContain('csp.agent-open');
	expect(page).toContain('aria-label="Details"');
	// The layout mounts the Agent only off the project screen.
	expect(layout).toContain("{#if page.url.pathname !== '/'}");
});

test('holding V opens the Agent and talks, never while typing', () => {
	expect(page).toContain('function onAgentKeydown(event: KeyboardEvent)');
	expect(page).toMatch(/event\.repeat \|\| event\.metaKey \|\| event\.ctrlKey \|\| event\.altKey \|\| editing\(event\.target\)/);
	expect(page).toContain('talk={agentTalk}');
	expect(chat).toContain('else if (!talk && listening) recognition?.stop();');
});

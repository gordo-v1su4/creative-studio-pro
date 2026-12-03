import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

/** Shots look 3 (GitHub #49 / V1S-530): the Agent as a glass bar in the top bar, its chat dropping out of it. */
const page = readFileSync('src/routes/+page.svelte', 'utf8');
const layout = readFileSync('src/routes/+layout.svelte', 'utf8');
const chat = readFileSync('src/lib/ui/chat/AgentChat.svelte', 'utf8');
const css = readFileSync('src/routes/layout.css', 'utf8');
const bar = page.slice(page.indexOf('<div class="topbar'), page.indexOf('<!-- Work area'));

test('the top bar holds a glass Agent bar that reads "Agent · Ask, or press V to talk"', () => {
	expect(bar).toContain('class={[\'agentbar\'');
	// Heads-up (#145): the hint gives way to a heads-up's line; "Agent" can sweep once.
	expect(bar).toContain("<span class={['cp', 'who', headsUps.shimmer > 0 && headsUpBar.shimmer && 'shimmer']}>Agent</span>");
	expect(bar).toContain('{:else}Ask, or press V to talk{/if}</span>{#if liveChat.state === "on" && liveChat.mic}<ListenMeter stream={liveChat.mic} />{/if}');
	expect(page).toMatch(/\.agentbar \{[^}]*background: var\(--agent-glass\);[^}]*backdrop-filter: blur\(/);
	// Plain text at rest, like the stages; a box only on hover (Look fix 1).
	expect(css).toContain('--agent-glass: transparent;');
	expect(page).toMatch(/\.agentbar:hover \{ background: oklch\(/);
	// The purple mark brightens when the Agent has something to say, and never glows (Look fix 3).
	// Live chat 5: dim at rest, brighter with news, lit while the Agent works; it never pulses.
	expect(page).toContain('.agent-mark.news { opacity: .7; }');
	expect(page).toContain('.agent-mark.working { opacity: 1; }');
	expect(page).not.toMatch(/\.agent-mark[^{]*\{[^}]*animation/);
	expect(page).not.toMatch(/\.agent-mark[^{]*\{[^}]*box-shadow/);
});

test('the chat drops out of the bar as one joined shape and folds back', () => {
	expect(bar).toContain('<JoinedDropdown bind:open={() => ui.chatOpen && !ui.chatFloat, (open) => { if (!ui.chatFloat) ui.chatOpen = open; }} trigger={agentButton}');
	expect(bar).toContain('<AgentChat bind:open={ui.chatOpen} place="drop"');
	// Pop out (operator, 2026-12-02): a window floating over the app, opening on the left, dragged and resized; Dock puts it back.
	expect(bar).toContain('{#if ui.chatFloat && ui.chatOpen}');
	expect(chat).toContain('onclick={() => (ui.chatFloat = true)}');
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

test('V starts Live chat, and a meter shows it listening (operator, 2026-12-02)', () => {
	expect(page).toContain('void liveChat.load().then(() => { if (liveChat.available && liveChat.state === "off") liveChat.toggle(projectId); });');
	expect(bar).toContain('<span class="listening">Listening</span>');
	const composer = readFileSync('src/lib/ui/chat/StoryChat.svelte', 'utf8');
	expect(composer).toContain("{#if liveChat.state === 'on' && liveChat.mic}<ListenMeter stream={liveChat.mic} />{/if}");
});

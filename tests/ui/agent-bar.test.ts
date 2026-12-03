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
	// Heads-up (#145): the hint gives way to a heads-up's line; "Agent" can sweep once.
	expect(bar).toContain("<span class={['cp', 'who', headsUps.shimmer > 0 && headsUpBar.shimmer && 'shimmer']}>Agent</span>");
	expect(bar).toContain('{:else}Ask, or hold V to talk{/if}');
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

// Detached chat (gordo-v1su4/creative-studio-pro#150, V1S-618): the chat docks beside the work, never over it.
test('the chat docks as a side panel in a column of its own, and the bar opens, collapses or fronts its window', () => {
	const panel = readFileSync('src/lib/ui/chat/AgentPanel.svelte', 'utf8');
	expect(bar).not.toContain('<AgentChat');
	expect(bar).toContain('onclick={pressAgent}');
	expect(page).toContain('<AgentPanel talk={agentTalk} projectTitle={ui.activeProjectTitle} project={activeProject} />');
	expect(page).toContain('--agent-width: ${agentWidth}px');
	expect(css).toContain('var(--dock-width, 0px) var(--agent-width, 0px) 43px');
	// Mounted once with place 'panel', so it keeps its text; it waits to be asked.
	expect(panel).toContain("place: 'panel' as const");
	expect(chat).toContain('{#if open || paneled}');
	expect(chat).toContain('let docked = $derived(paneled || ui.chatMode === \'dock\');');
	expect(chat).toMatch(/\.agent-shell\.agent-panel \{[^}]*var\(--agent-drop-tone\)/);
	// Pop out, Dock and Hide; Pop out is not offered on a phone.
	expect(chat).toContain('>Pop out</button>');
	expect(chat).toContain('>Dock</button>');
	expect(chat).toContain('>Hide</button>');
	expect(chat).toContain('@media (max-width: 767px) { .pop-out { display: none; } }');
	// On a phone the panel is a full-width sheet under the top bar, opened only by a tap.
	expect(panel).toMatch(/@media \(max-width: 767px\) \{\s*\.wa-agent \{ position: fixed; inset: 40px 0 0 0;/);
	// The old corner box is gone.
	expect(page).not.toContain('AgentDock');
});

test('popped out, it is the same chat moved to its own window, and hold V still reaches the page', () => {
	const store = readFileSync('src/lib/ui/chat/agent-window.svelte.ts', 'utf8');
	expect(store).toContain('doc.body.append(this.host);');
	expect(store).toContain("win.addEventListener('keydown', down);");
	expect(store).toContain("win.addEventListener('pagehide', gone);");
	expect(page).toContain('agentWindow.keys = { down: onAgentKeydown, up: onAgentKeyup');
	// Closing the window from its own close box puts the chat back in the panel, collapsed.
	expect(readFileSync('src/lib/ui/chat/AgentPanel.svelte', 'utf8')).toContain('agentWindow.onClosed = () => { ui.chatOpen = false; };');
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

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

/** Live chat 11 (gordo-v1su4/creative-studio-pro#99, V1S-576): page proposals, the one-line chat note, the dock and the pulse. */
const read = (path: string) => readFileSync(path, 'utf8');

describe('Story page live fill (design A, Docked)', () => {
	test('page cards draw a one-line note in the chat, before the full-card branch; replies render as Markdown', () => {
		const chat = read('src/lib/ui/chat/StoryChat.svelte');
		expect(chat.indexOf('{:else if onPagePart(part)}')).toBeGreaterThan(0);
		expect(chat.indexOf('{:else if onPagePart(part)}')).toBeLessThan(chat.indexOf('{:else if isCardPart(part)}'));
		expect(chat).toContain('{@html chatMarkdown(part.text)}');
	});

	test('the Story page shows the proposals with Write to Notion on each item; nothing writes but the click', () => {
		const page = read('src/lib/ui/story/LiveStory.svelte');
		expect(page).toContain("onclick={() => storyLive.write?.(entry.id)}");
		expect(read('src/lib/ui/ProductionWorkspace.svelte')).toContain('<LiveStory projectId={project.project_id} />');
	});

	test('Fold turns the chat into the dock, opening it again unfolds, and the mark pulses while the Agent works', () => {
		expect(read('src/lib/ui/chat/AgentChat.svelte')).toContain('storyLive.folded = true; open = false;');
		const page = read('src/routes/+page.svelte');
		expect(page).toContain('{#if storyLive.folded && !ui.chatOpen && activeProject}<AgentDock');
		expect(page).toMatch(/\.agent-mark\.working \{[^}]*animation: agent-pulse/);
		expect(page).toContain('liveChat.working > 0');
	});
});

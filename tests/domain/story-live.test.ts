import { describe, expect, test } from 'bun:test';
import { liveSections, pageNote } from '../../src/lib/domain/story-live';
import { chatMarkdown } from '../../src/lib/domain/chat-markdown';
import type { StoryCard } from '../../src/lib/domain/story-card';

/** Live chat 11 (gordo-v1su4/creative-studio-pro#99, V1S-576): proposals land on the Story page; the chat keeps a line. */
const card = (kind: StoryCard['kind'], where: string, title = where): StoryCard => ({ ok: true, card: true, tool: 'write_scene', action: 'create', kind, where, title, fields: [] });

describe('The Story page fills in live', () => {
	test('proposals sort into the page sections in story order; a series card stays in the chat', () => {
		const items = [
			card('scene', 'Act 2 · Scene 030'), card('story beat', 'Catalyst · Episode 101'), card('scene', 'Act 1 · Scene 020'),
			card('episode', 'Episode 101'), card('story beat', 'Opening Image'), card('scene', 'Teaser · Scene 010'), card('series', 'Creative Studio Pro · template v3')
		].map((c) => ({ card: c }));
		const live = liveSections(items);
		expect(live.beats.map((item) => item.card.where)).toEqual(['Opening Image', 'Catalyst · Episode 101']);
		expect(live.outlines).toHaveLength(1);
		expect(live.scenes.map((item) => item.card.where)).toEqual(['Teaser · Scene 010', 'Act 1 · Scene 020', 'Act 2 · Scene 030']);
	});

	test('the chat says what landed in one line', () => {
		expect(pageNote([...Array(6)].map(() => card('story beat', 'Catalyst')))).toBe('Six story beats are on the page');
		expect(pageNote([card('story beat', 'Catalyst'), card('episode', 'Episode 101'), card('scene', 'Act 1 · Scene 010'), card('scene', 'Act 1 · Scene 020')])).toBe('One story beat, the outline and two scenes are on the page');
		expect(pageNote([card('scene', 'Act 1 · Scene 010')])).toBe('One scene is on the page');
		expect(pageNote([card('series', 'x')])).toBeNull();
	});

	test('replies show as Markdown, escaped first', () => {
		expect(chatMarkdown('**Action** comes first, *then* `Dialogue`.')).toBe('<p><strong>Action</strong> comes first, <em>then</em> <code>Dialogue</code>.</p>');
		expect(chatMarkdown('Notes:\n- Kai stays\n- Mara leaves\n\n1. One\n2. Two')).toBe('<p>Notes:</p><ul><li>Kai stays</li><li>Mara leaves</li></ul><ol><li>One</li><li>Two</li></ol>');
		expect(chatMarkdown('## Season\nLine one\nline two')).toBe('<p class="h">Season</p><p>Line one<br>line two</p>');
		expect(chatMarkdown('<img src=x onerror=alert(1)> **hi**')).toBe('<p>&lt;img src=x onerror=alert(1)&gt; <strong>hi</strong></p>');
		expect(chatMarkdown('Kai_s file and 2*3*4 stay as they are')).toBe('<p>Kai_s file and 2*3*4 stay as they are</p>');
	});
});

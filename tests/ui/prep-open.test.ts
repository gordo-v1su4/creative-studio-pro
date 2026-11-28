import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

/**
 * Prep look 4 (GitHub #59 / V1S-537): an open reference grows in place to a block with the other cards around it,
 * its details beside the picture, and fits on screen with every picture 16:9.
 */
const prep = readFileSync('src/lib/ui/PrepWorkspace.svelte', 'utf8');
const open = readFileSync('src/lib/ui/prep/OpenReference.svelte', 'utf8');

test('the open reference is a block of about four columns in a dense grid, sliding like a grown shot', () => {
	expect(prep).toContain('const blockSpan = $derived(Math.min(4, columns));');
	expect(prep).toMatch(/\.run \{[^}]*grid-auto-flow: dense;/);
	expect(prep).toContain('slideFrom(before, cardsOnGrid(), keyOf);');
	expect(open).toContain('grid-column: span var(--span); grid-row: span var(--rows);');
	// Esc closes it; another double-click on its card or the block closes it too.
	expect(prep).toContain('else if (list.openKey) list.openKey = null;');
	expect(prep).toContain('list.openKey = list.openKey === item.entry.key ? null : item.entry.key;');
	expect(open).toContain('ondblclick={(event) => { if (!inside(event)) onclose(); }}');
});

test('the picture keeps 16:9, fills its frame and is capped so the block fits the grid', () => {
	expect(open).toMatch(/\.frame \{[^}]*aspect-ratio: 16 \/ 9;/);
	expect(open).toMatch(/\.frame img \{[^}]*object-fit: cover;/);
	expect(prep).toContain('Math.min(room, (fit * 16) / 9)');
	// The details sit 16px from the picture; on a phone the block takes the full width and stacks.
	expect(open).toContain('grid-template-columns: var(--pw) minmax(180px, 300px); gap: 16px;');
	expect(open).toContain('.open.stacked { grid-column: 1 / -1; grid-row: auto; grid-template-columns: minmax(0, 1fr); }');
});

test('versions: use, set aside, restore, add (kept until used); remove says what it removes first', () => {
	expect(prep).toContain("{ action: 'use_version', key, version_id: id }");
	expect(prep).toContain("{ action: 'set_version_removed', key, version_id: id, removed: aside }");
	expect(prep).toContain("form.set('use', '0');");
	expect(open).toContain('Removes {entry.name} from {linked ? "Notion\'s References and from " : \'\'}Prep. The sheets stay in Review Room.');
	expect(prep).toContain("{ action: 'remove_entry', key }");
});

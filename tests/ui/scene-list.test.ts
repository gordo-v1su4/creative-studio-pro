import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

/** Shots look 5 (GitHub #51 / V1S-528): a scene list that folds to codes. */
const outline = readFileSync('src/lib/ui/shell/Outline.svelte', 'utf8');
const style = outline.slice(outline.indexOf('<style>'), outline.indexOf('</style>'));
const rule = (selector: string) => style.split('\n').filter((line) => line.trim().startsWith(selector)).join('\n');

test('a scene is code, title and count; a shot is number and line, and nothing else', () => {
	expect(outline).toMatch(/<span class="code">\{group\.code[^}]*\}<\/span><span class="name">\{group\.title \?\? group\.name\}<\/span><span class="count">\{group\.count\}<\/span>/);
	expect(outline).toContain('<span class="num">{shotNumber(shot.code)}</span><span class="name">{shot.title}</span>');
	for (const word of ['beat', 'purpose', 'file_name', 'filename', '.name.split']) expect(outline).not.toContain(word);
});

test('a shot number is the code\'s last part', () => {
	const body = /const shotNumber = \(code: string\) => (.+);/.exec(outline)?.[1];
	expect(body).toBeTruthy();
	const shortName = (code: string) => /^[A-Z]{3}_(?:TR|EP)\d{3}_(.+)$/.exec(code)?.[1] ?? code;
	const shotNumber = new Function('shortName', `return (code) => ${body}`)(shortName) as (code: string) => string;
	expect(shotNumber('BLR_TR130_DRP_0010')).toBe('0010');
	expect(shotNumber('DRP_0120')).toBe('0120');
	expect(shotNumber('TRAILER')).toBe('TRAILER');
});

test('the open scene is never filled; only the selected shot is', () => {
	expect(rule(".group[aria-current='true']")).not.toContain('background');
	expect(rule(".group[aria-current='true'] .code")).toContain('var(--color-teal)');
	expect(rule(".shot[aria-current='true']")).toContain('background: var(--color-selected)');
	expect(style.match(/background: var\(--color-selected\)/g)?.length).toBe(2); // the shot, and the open story level on the Story stage
	expect(outline).toContain("aria-current={selected === shot.id ? 'true' : undefined}");
});

test('the chevron and [ fold and unfold it; folded, the names are in tooltips', () => {
	expect(outline).toContain('folded = $bindable(false)');
	expect(outline).toContain('onclick={toggleFold}');
	expect(outline).toMatch(/event\.key !== '\['/);
	expect(outline).toContain('<svelte:window onkeydown={key} />');
	expect(outline).toContain("title={folded ? `${group.code ? `${group.code} · ` : ''}${group.title ?? group.name}");
	expect(outline).toContain('title={`${shortName(shot.code)} · ${shot.title}`}');
	expect(rule('.tree.folded .name')).toContain('display: none');
});

test('folded, the column is 64px, at about 200ms', () => {
	expect(style).toContain(':global(.work-area:has(.wa-outline .tree.folded)) { --outline-width: 64px !important; }');
	expect(style).toContain('transition-duration: 200ms !important');
});

// Approval fix 2 (GitHub #85 / V1S-563): folded, the codes keep their tree. Nothing re-centres them or takes their
// indent, size or row height away, and what hides above them keeps its height.
test('folded, every code keeps its place in the tree; only the names go', () => {
	const folded = style.split('\n').filter((line) => line.includes('.tree.folded')).join('\n');
	expect(folded).not.toContain('justify-content: center');
	expect(folded).not.toContain('text-align: center');
	expect(folded).not.toMatch(/padding|height|font-size/);
	expect(rule('.tree.folded :is(.lock, .head.sub, .room)')).toContain('visibility: hidden');
	expect(outline).not.toContain('&& !folded}');
});

test('up and down step through the rows, folded or not', () => {
	expect(outline).toContain("querySelectorAll<HTMLElement>('[data-step]')");
	expect(outline.match(/data-step/g)!.length).toBeGreaterThanOrEqual(4);
});

test('it sits on the one side shade: no fill of its own', () => {
	expect(rule('.tree {')).not.toContain('background');
});

/** Look fix 4 (GitHub #65 / V1S-541): clicking the open scene folds its shots away, and again shows them. */
test('clicking the open scene folds its shots; again shows them; another scene opens that one', async () => {
	const { sceneClick } = await import('../../src/lib/ui/shell/scene-click');
	expect(sceneClick('A', 'A', null)).toEqual({ open: null, shut: 'A' });
	expect(sceneClick('A', 'A', 'A')).toEqual({ open: null, shut: null });
	expect(sceneClick('B', 'A', 'A')).toEqual({ open: 'B', shut: null });
	expect(sceneClick('B', 'A', null)).toEqual({ open: 'B', shut: null });
});

test('a folded-away scene hangs no shots and no Review Room link, folded to codes or not', () => {
	expect(outline).toContain('{#if open && shut !== group.group_id}');
	expect(outline).toContain('onclick={() => clickScene(group.group_id)}');
	expect(outline).toContain('sceneClick(groupId, openGroupId, shut)');
	// The scene opened from elsewhere shows its shots again.
	expect(outline).toMatch(/if \(shut !== null && shut !== openGroupId\) shut = null/);
});

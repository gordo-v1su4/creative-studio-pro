import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { openSection, shotsLine, workLength, type ShotSection } from '../../src/lib/domain/shot-sections';

/** Shots look 6 (GitHub #52 / V1S-531): the open scene's grid, work bar and card. */
const workspace = readFileSync('src/lib/ui/ProductionWorkspace.svelte', 'utf8');
const card = readFileSync('src/lib/ui/shots/ShotCard.svelte', 'utf8');
const cutStage = readFileSync('src/lib/ui/cut/CutStage.svelte', 'utf8');
const markup = (source: string) => source.slice(source.indexOf('</script>'), source.indexOf('<style>'));
const style = (source: string) => source.slice(source.indexOf('<style>'));
const shotsTab = markup(workspace).slice(markup(workspace).indexOf("{:else if tab === 'beats'}"), markup(workspace).indexOf('<!-- The Cut stage'));

test('lengths read as 1.8s, 34s, then 1:05; a work bar line is "15 shots · 34s"', () => {
	expect(workLength(1800)).toBe('1.8s');
	expect(workLength(34_200)).toBe('34s');
	expect(workLength(65_000)).toBe('1:05');
	expect(shotsLine([{ duration_ms: 1000 }])).toBe('1 shot · 1s');
	expect(shotsLine(Array.from({ length: 15 }, () => ({ duration_ms: 2280 })))).toBe('15 shots · 34s');
});

test('Scene view shows the open scene; with Main open and empty, the first scene that has shots', () => {
	const shot = { card_id: 'a' } as ShotSection['cards'][number];
	const sections: ShotSection[] = [
		{ groupId: 'drp', code: 'DRP', title: 'The drop', cards: [shot] },
		{ groupId: 'mrn', code: 'MRN', title: 'The morning', cards: [] }
	];
	expect(openSection(sections, 'mrn')?.groupId).toBe('mrn');
	expect(openSection(sections, 'main')?.groupId).toBe('drp');
	expect(openSection([...sections, { groupId: 'main', code: null, title: 'Unplaced', cards: [shot] }], 'main')?.groupId).toBe('main');
});

test('the work bar is code, title, count · length, Scene / All and Add shot, and nothing else', () => {
	const bar = shotsTab.slice(shotsTab.indexOf('<div class="workbar">'), shotsTab.indexOf('{#if shotNotice}'));
	expect(bar).toContain('<span class="sc">{shown.code}</span>{/if}<span class="ttl">{shown.title}</span><span class="ct">{shotsLine(shown.cards)}</span>');
	expect(bar).toContain('aria-pressed={scope === \'scene\'}');
	expect(bar).toContain('aria-pressed={scope === \'all\'}');
	expect(bar).toContain('<JoinedDropdown bind:open={addOpen} trigger={addButton}');
	for (const item of ['Empty shot', 'Files…', 'Folder…', 'From Higgsfield…']) expect(bar).toContain(`<span>${item}</span>`);
	expect(bar.match(/<button /g)).toHaveLength(7); // Scene, All, Add shot and its four items
});

test('nothing from the old Shots toolbar is on Shots; score, tags and first cut moved to Cut, Save to the details', () => {
	for (const gone of ['Add files…', 'Add folder…', 'Add score…', 'First cut to score', 'Tag shots', 'Save workspace', 'agent-mini']) expect(shotsTab).not.toContain(gone);
	expect(workspace).toContain("!onCutStage && tab !== 'beats' && tab !== 'prep'}");
	expect(workspace).toContain('{#snippet scoreLine()}');
	expect(workspace).toContain('score={scoreLine}');
	expect(cutStage).toContain("{#if score && step === 'picture'}{@render score()}{/if}");
	expect(workspace).toContain("{#if unsaved}<p class=\"save\">");
	// Files dropped on the grid still become shots.
	expect(shotsTab).toContain('ondragover={shotsDragOver}');
	expect(shotsTab).toContain('ondrop={shotsDrop}');
});

test('All shows every scene under a sticky heading', () => {
	expect(shotsTab).toContain('{#each sections as section (section.groupId)}');
	expect(style(workspace)).toMatch(/\.sech \{ position: sticky; top: 0;/);
});

test('the card is code with the version, the shot line, then status · takes; never beat, purpose or a file name', () => {
	const meta = markup(card).slice(markup(card).indexOf('<div class="meta">'));
	expect(meta).toContain('<span class="code" title={facts.code}>{facts.short}</span>{#if facts.version}<span class="ver">{facts.version}</span>{/if}');
	expect(meta).toContain('<p class="l2" title={card.title}>{card.title}</p>');
	expect(meta).toContain('<span class="status">{facts.statusLabel}</span>');
	for (const word of ['beat', 'purpose', '.file', '.name']) expect(meta).not.toContain(word);
	expect(style(card)).toContain(".l1 .code { overflow: hidden; text-overflow: ellipsis; color: var(--color-ink); font: 12px var(--font-mono);");
});

test('every frame is 16:9 at any width and its picture fills it; selection is the graphite fill', () => {
	expect(style(card)).toMatch(/\.frame \{[^}]*width: 100%; aspect-ratio: 16 \/ 9;/);
	expect(style(card)).toContain('.frame img, .frame video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }');
	expect(style(card)).toContain('.shot.selected { background: var(--color-selected); }');
	expect(style(workspace)).toContain('minmax(min(190px, 100%), 1fr)');
	expect(style(workspace)).toContain(".workbar .tg[aria-pressed='true'] { color: var(--color-ink); }");
});

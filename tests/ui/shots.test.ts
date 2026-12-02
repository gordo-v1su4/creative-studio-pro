import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const card = readFileSync('src/lib/ui/shots/ShotCard.svelte', 'utf8');
const band = readFileSync('src/lib/ui/shots/TakesBand.svelte', 'utf8');
const workspace = readFileSync('src/lib/ui/ProductionWorkspace.svelte', 'utf8');
const markup = (source: string) => source.slice(source.indexOf('</script>'), source.indexOf('<style>'));

// DESIGN.md hard rule 7: nothing reflows on click.

test('selecting a shot changes only how the card is drawn, never what it contains', () => {
	// `selected` sets the class and aria-pressed; no block that would add or remove rows.
	expect(markup(card)).toContain("selected && 'selected'");
	expect(markup(card)).toContain('aria-pressed={selected}');
	expect(markup(card)).not.toMatch(/\{#if [^}]*selected/);
});

test('the takes band has one fixed height whatever is selected', () => {
	expect(band).toMatch(/\.row \{[^}]*height: var\(--take-h, 92px\);/);
	expect(band).toMatch(/\.frame \{[^}]*aspect-ratio: 16 \/ 9;/);
	expect(band).toMatch(/\.frame img \{[^}]*object-fit: cover;/);
});

test("the shot's takes and editing live in the band and the dock, not inside the card", () => {
	expect(workspace).toContain('<TakesBand');
	expect(workspace).toContain('use:portal={detailsHost}');
	expect(workspace).not.toContain('card-face');
	expect(markup(card)).not.toContain('<textarea');
});

test('shot cards and the band draw no borders', () => {
	for (const source of [card, band]) expect(source.slice(source.indexOf('<style>'))).not.toMatch(/border(-(top|bottom|left|right))?: [^0;]/);
});

const strip = readFileSync('src/lib/ui/shots/SceneStrip.svelte', 'utf8');

test('Shots look 8 (#54): takes lead with two thirds, the scene a third; narrow, they stack with the scene on top', () => {
	expect(workspace).toContain('grid-template-columns: minmax(0, 2fr) minmax(0, 1fr)');
	expect(workspace).toMatch(/@container \(max-width: 720px\) \{ \.bands \{ grid-template-columns: minmax\(0, 1fr\);/);
	expect(workspace).toContain('<SceneStrip project={live}');
	expect(workspace).not.toContain('SelectionStrip');
});

test('clicking a take only watches it; the pick changes on the take itself (Make pick) or with P', () => {
	expect(markup(band)).toContain('onclick={() => onwatch(mark.id)}');
	expect(markup(band)).toContain('onclick={() => onpick(mark.id)}');
	expect(markup(band)).toContain('>Make pick</button>');
	// Make pick is drawn on every take that is not the pick, shown on hover; never added by watching.
	expect(markup(band)).not.toMatch(/\{#if [^}]*watched/);
	expect(workspace).toContain("onwatch={(takeId) => (watching = { shot: selectedShotId, take: takeId })}");
	expect(workspace).toContain('pickByKey({ busy: pickBusy || unsaved || shotBusy !== null');
});

test('the scene strip shows the open scene in order, each shot as wide as it is long, with Play scene as its one go button', () => {
	expect(markup(strip)).toContain('style:flex-grow={shot.seconds}');
	expect(markup(strip).match(/class="key go"/g)).toHaveLength(1);
	expect(markup(strip)).not.toContain('set_pick');
	expect(strip.slice(strip.indexOf('<style>'))).not.toMatch(/border(-(top|bottom|left|right))?: [^0;]/);
	// The push note keeps to its own width on one line, so the buttons never move.
	expect(strip).toMatch(/\.ttl \{[^}]*min-width: 0; flex: 1 1 0; overflow: hidden; text-overflow: ellipsis;/);
	expect(markup(strip)).toContain('title={note || title}>{note || title}</span>');
	expect(markup(strip)).toContain('disabled={!pushable || busy}');
	// Its buttons are always drawn; what is gathered only changes their words.
	expect(markup(strip).slice(markup(strip).indexOf('class="tg"'))).not.toMatch(/\{#if [^}]*gathered/);
});

test('a shot is gathered by shift-click, on its card or in the scene strip', () => {
	expect(card).toContain('onclick={(event) => onselect(event.shiftKey)}');
	expect(card).toContain('setData(SHOT_DRAG, card.card_id)');
	expect(strip).toContain("onselect(event.shiftKey ? `+${cardId}` : cardId)");
	// On a touch screen, holding a shot gathers it.
	expect(strip).toContain("if (event.pointerType !== 'touch') return;");
});

const sections = readFileSync('src/lib/ui/shots/PromptSections.svelte', 'utf8');
const make = readFileSync('src/lib/ui/shots/MakeTake.svelte', 'utf8');

test('a prompt is one 20px row per section, and choosing a row never adds or removes anything', () => {
	expect(sections).toMatch(/\.row \{[^}]*height: 20px;/);
	// The editor is always there; only its text follows the chosen row.
	expect(markup(sections)).toContain('<textarea rows="5" value={shown}');
	expect(markup(sections)).not.toMatch(/\{#if [^}]*(chosen|current)/);
	expect(workspace).toContain('<PromptSections title="Video prompt" skill="Ghost"');
	expect(workspace).toContain('<PromptSections title="Image prompt" skill="ONE SHOT"');
});

test('Get price and Confirm are two buttons, and only Confirm can spend', () => {
	const buttons = markup(make);
	expect(buttons).toContain('>Get price</button>');
	expect(buttons).toMatch(/class="key go" disabled=\{!open\} onclick=\{\(\) => void confirm\(\)\}/);
	// Asking for a price is the estimate action; sending is the only request that carries a confirmed price.
	expect(make.match(/action: 'estimate'/g)).toHaveLength(1);
	expect(make.match(/action: 'send'/g)).toHaveLength(1);
	expect(make).toContain("mode: { kind: 'confirm', confirmed_credits: credits }");
	expect(make).not.toContain('yolo');
	// The price step never sends.
	const getPrice = make.slice(make.indexOf('async function getPrice'), make.indexOf('async function confirm'));
	expect(getPrice).not.toContain("'send'");
});

test('the make-a-take block keeps its shape: every control is always drawn', () => {
	const steps = markup(make).slice(markup(make).indexOf('class="set"'), markup(make).indexOf('class="why"'));
	expect(steps).not.toContain('{#if');
	expect(make).toMatch(/\.why \{[^}]*min-height: 18px;/);
});

test('asking for a price always shows an outcome, even when the answer is not the app\'s own', () => {
	// The last request's message is shown ahead of what is in the way, and a non-JSON answer becomes a plain message.
	expect(make).toContain("const line = $derived((said?.shot === card.card_id ? said.text : '') || blockers[0] || '');");
	expect(make).toContain('try { return JSON.parse(text) as Answer; }');
	expect(make).toContain('making takes may not be set up here');
});

const outline = readFileSync('src/lib/ui/shell/Outline.svelte', 'utf8');
const page = readFileSync('src/routes/+page.svelte', 'utf8');

test('the grid and the outline ask the one resolver what a drop means', () => {
	for (const source of [workspace, outline]) expect(source).toContain("from '$lib/domain/drops'");
	expect(workspace).toContain("dropMeaning({ kind: 'files', media: files.map((file) => mediaKind(file.name) ?? 'other') }, target, dropContext)");
	expect(outline).toContain("dropMeaning(dragged, { kind: 'group', groupId }");
	// The same drag type is used wherever a shot is picked up.
	expect(card).toContain('setData(SHOT_DRAG, card.card_id)');
	expect(outline).toContain('setData(SHOT_DRAG, shot.id)');
});

test('G makes a group with no dialog, in the grid and on the canvas', () => {
	expect(workspace).toContain('const name = nextGroupName(project.production);');
	expect(workspace).toContain("if (key === 'g') { event.preventDefault(); void groupGathered(); return; }");
	// The window's keydown runs canvasKey first (hold V for the Agent, Shots look 3, and the rail's keys, Shots look 4, share it).
	expect(page).toContain('<svelte:window onkeydown={(event) => { canvasKey(event); onAgentKeydown(event); onRailKeydown(event); }}');
	const boxed = page.slice(page.indexOf('function groupBoxed()'), page.indexOf('function canvasKey'));
	expect(boxed).toContain('nextGroupName(activeProject.production)');
	expect(boxed).not.toContain('newGroupName');
});

const node = readFileSync('src/lib/ui/nodes/StoryCardNode.svelte', 'utf8');
const brief = readFileSync('src/lib/ui/shots/ShotBrief.svelte', 'utf8');

test('a shot on the canvas is the grid card, and its actions float beside it instead of changing its size', () => {
	expect(markup(node)).toContain('<ShotCard {card} {facts} {takes} onpick={(takeId) => story.onPick?.(takeId)} pick={shown} {selected}');
	expect(markup(node)).toContain('draggable={false}');
	expect(markup(node)).toContain('<NodeToolbar position={Position.Bottom}');
	// Everything the old card carried is in the bar: takes, bench, hold, animate, split, exclude, references.
	const bar = markup(node).slice(markup(node).indexOf('<NodeToolbar'), markup(node).indexOf('</NodeToolbar>'));
	for (const action of ['step(-1)', 'onBench', 'openHold', 'onAnimate', 'onSplit', 'restore', 'reject', 'onAttachPrevious', 'onRemoveReference']) expect(bar).toContain(action);
	expect(node).not.toContain('face-tab');
});

test('on the canvas the dock shows the selected shot read-only, and canvas drops ask the one resolver', () => {
	expect(page).toContain('<ShotBrief project={activeProject} card={briefCard}');
	expect(brief.match(/readonly/g)!.length).toBeGreaterThanOrEqual(3);
	expect(brief).not.toContain('onedit');
	expect(page).toContain("dropMeaning({ kind: 'shots', cardIds: beats }, { kind: 'group', groupId: target }, dropContext)");
	expect(page).toContain("cardId ? { kind: 'shot', cardId } : { kind: 'space', groupId: space }, dropContext)");
});

test('takes can be seen and chosen on the canvas card: marks open into chips, with nothing added or removed on click', () => {
	const cardStyle = card.slice(card.indexOf('<style>'));
	// The chips are always in the card; hovering, selecting or focusing it only shows them in place of the marks.
	expect(cardStyle).toMatch(/\.chips \{[^}]*position: absolute;[^}]*display: none;/);
	expect(cardStyle).toContain('.shot:hover .chips, .shot.selected .chips, .shot:focus-within .chips { display: flex; }');
	expect(markup(card)).toContain("onpointerenter={() => (looking = take.id)}");
	expect(markup(card)).toContain('if (choosable) onpick(take.id);');
	// The pick and excluded takes cannot be chosen, and nothing can while a pick is being saved.
	expect(markup(card)).toContain('{@const choosable = !take.pick && !take.excluded && !pickBusy}');
	// Shots look 6: on the Shots grid the card shows its takes as marks only (the takes band chooses); the canvas keeps the chips.
	expect(workspace).not.toContain('onpick={(takeId) => void makePick(card.card_id, takeId)}');
	expect(workspace).toContain('onpick={(takeId) => selectedShot && void makePick(selectedShot.card_id, takeId)}');
});

test('a pick that does not reach Review Room is reported, kept and sent again', () => {
	const board = readFileSync('src/routes/api/projects/[projectId]/board/+server.ts', 'utf8');
	const state = readFileSync('src/lib/ui/review-room-state.svelte.ts', 'utf8');
	expect(board).toContain('room_error: failed');
	expect(board).not.toContain('.catch(() => {})');
	expect(state).toContain("JSON.stringify({ action: 'current', take_id: change.take_id })");
	expect(workspace).toContain('roomState.keepPick(result);');
	expect(page).toContain('roomState.keepPick(result);');
});

test('double-click or Enter grows a shot in place; Esc shrinks it, arrows move it, M mutes (Shots look 7)', () => {
	const shotPlayer = readFileSync('src/lib/ui/shots/ShotPlayer.svelte', 'utf8');
	// A single click only selects; a double-click grows (or shrinks) the card.
	expect(card).toContain('onclick={(event) => onselect(event.shiftKey)}');
	expect(card).toContain('ondblclick={(event) => { if (event.shiftKey) return; if (ongrow) ongrow(); else onopen(); }}');
	expect(card).toContain('<ShotPlayer take={pick}');
	// The other cards slide aside over 260ms instead of jumping (the slide is shared with Prep's open reference, Prep look 4).
	const grow = readFileSync('src/lib/ui/grow-in-place.ts', 'utf8');
	expect(grow).toContain('export const GROW_MS = 260;');
	expect(grow).toContain("{ duration: GROW_MS, easing: EASE }");
	expect(workspace).toContain('slideFrom(before, cardsOnGrid(), keyOf);');
	expect(workspace).toContain("if (key === 'Escape') { event.preventDefault(); toggleGrown(grownId); return; }");
	expect(workspace).toContain("stepGrown(key === 'ArrowDown' ? 1 : -1)");
	expect(workspace).toContain("if (key === 'm') { event.preventDefault(); muted = !muted; return; }");
	// A scene's cards are one dense grid, so neighbours fill in around the grown card without crossing a heading.
	expect(workspace).toMatch(/\.run \{[^}]*grid-auto-flow: dense;/);
	// The picture keeps 16:9 and fits the grid's height, leaving room under the lanes for the scrub preview.
	expect(shotPlayer).toContain('aspect-ratio: 16 / 9');
	expect(shotPlayer).toContain('<ScrubLanes {take} {time} {length} {aspect} peek="below" onseek={seek} />');
	expect(workspace).toContain('Math.max(0, PREVIEW - around.below)');
	// A visible mute control sits with the play controls.
	expect(shotPlayer).toContain("onclick={() => (muted = !muted)}");
});

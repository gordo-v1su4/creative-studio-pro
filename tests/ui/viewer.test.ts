import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const viewer = readFileSync('src/lib/ui/shots/Viewer.svelte', 'utf8');
const player = readFileSync('src/lib/ui/SequencePlayer.svelte', 'utf8');
const banks = readFileSync('src/lib/media/gpu/clipBanks.ts', 'utf8');
const styles = viewer.slice(viewer.indexOf('<style>'));
// The lanes (frames, scrub bar, sound, playhead, notes) are one component the viewer and a grown shot share (Shots look 7).
const lanes = readFileSync('src/lib/ui/shots/ScrubLanes.svelte', 'utf8');
const laneStyles = lanes.slice(lanes.indexOf('<style>'));

test('the viewer plays a take from its proxy in a plain video element, not a frame bank', () => {
	expect(viewer).toContain('<video bind:this={video} src={proxyUrl(shown.url)}');
	expect(viewer).not.toContain('loadBank');
});

test('the playhead is a tall rectangle and nothing in the viewer is round or bordered', () => {
	expect(viewer).toContain('<ScrubLanes take={shown} {time} {length} {aspect} {marks} onseek={seek} />');
	expect(laneStyles).toMatch(/\.playhead \{[^}]*top: 2px; bottom: 4px; width: 3px;/);
	for (const css of [styles, laneStyles]) {
		expect(css).not.toContain('border-radius: 50%');
		expect(css).not.toContain('border-radius: 999px');
		expect(css).not.toMatch(/border(-(top|bottom|left|right))?: [^0;]/);
	}
});

test('the scrub bar thickens under the pointer', () => {
	expect(laneStyles).toMatch(/\.scrub:hover \.track \{ height: 8px;/);
});

test('a still is held as a clip, and one unreadable clip does not stop a timeline', () => {
	expect(banks).toContain('if (!pending && isStillUrl(url))');
	expect(banks).toContain('bank.loadStill(image, STILL_SECONDS, STILL_FPS, maxHeight)');
	expect(player).toContain('loadClipMetadata(item.src).catch(() => null)');
	expect(player).toContain('playing the rest, edits are not saved');
});

test('frames, scrub bar and sound are lanes of one bar under one playhead, each with a fixed height', () => {
	const bar = lanes.slice(lanes.indexOf('<div class="scrub"'), lanes.indexOf('<style>'));
	expect(bar.indexOf('class="frames"')).toBeLessThan(bar.indexOf('class="track"'));
	expect(bar.indexOf('class="track"')).toBeLessThan(bar.indexOf('class="wave"'));
	expect(bar.match(/class="playhead"/g)).toHaveLength(1);
	expect(laneStyles).toMatch(/\.wave \{[^}]*height: 22px; flex: none;/);
	expect(lanes).toContain("const FRAME_LANE = 30;");
});

test('the frame under the pointer comes from the strip, not from seeking the video', () => {
	expect(lanes).toContain('stripFrameStyle(strip, stripIndex(hover, length))');
});

test('hovering a shot card plays its pick muted, from its in point, over its still (Shots look 6)', () => {
	const card = readFileSync('src/lib/ui/shots/ShotCard.svelte', 'utf8');
	expect(card).toContain('<video bind:this={video} class:playing src={`${proxyUrl(pick.url)}#t=${spanIn}`} muted loop playsinline');
	// Grown, the card plays its pick in its own player instead (Shots look 7).
	expect(card).toContain("onpointerenter={(event) => { if (event.pointerType !== 'touch' && !grown) play(); }}");
	expect(card).toContain('onpointerleave={stop}');
});

test('a timeline opens from what is already known and reads its files while it plays', () => {
	// Only clips with no known length are read before the timeline is laid out.
	expect(player).toContain('const mustRead = items.flatMap((item, at) => (canOpenUnread(item) ? [] : [at]));');
	expect(player.indexOf('frame = requestAnimationFrame(tick);\n\t\t\t\t// The rest are read in play order')).toBeGreaterThan(0);
	// A save never writes a length that was only assumed.
	expect(player).toMatch(/async function save\(\) \{\s*saveTimer = null;\s*\/\/[^\n]*\n\s*await allRead;/);
	// The clip at the playhead shows a frame of its strip until its own frames are in memory.
	expect(player).toContain('stripFrameStyle(strip, stripIndex(playhead, current.duration))');
});

test('notes from Review Room are amber rectangles on the bar and rows in the review block, and a click seeks', () => {
	expect(lanes).toContain('{#each marks as mark (mark.id)}<button type="button" class="note"');
	expect(laneStyles).toMatch(/\.track \.note \{[^}]*width: 4px; height: 12px;[^}]*background: var\(--color-amber\);/);
	expect(lanes).toContain('onclick={() => onseek(mark.at)}');
	expect(viewer).toContain('onclick={() => note.timecodeSec !== null && seek(note.timecodeSec)}');
	// A click on a mark is a seek to the note, not a scrub of the bar underneath it.
	expect(lanes).toContain('onpointerdown={(event) => event.stopPropagation()}');
});

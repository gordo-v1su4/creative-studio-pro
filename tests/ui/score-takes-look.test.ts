import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

/** Score takes, reworked (#160): the panel's shape, the Suno label, the rows and the stems mark, read from the source. */
const step = readFileSync('src/lib/ui/cut/SoundStep.svelte', 'utf8');
const panel = readFileSync('src/lib/ui/cut/ScorePanel.svelte', 'utf8');
const suno = readFileSync('src/lib/ui/cut/SunoConnect.svelte', 'utf8');

test('the panel drops from the Score takes button with the joined shape, opening leftward, in the Agent drop\'s glass', () => {
	expect(step).toContain('<JoinedDropdown bind:open={scoring} trigger={scoreButton} width={560} align="end"');
	// Lined up with the button's right end, so it opens into the room on the left.
	expect(step).toContain('bind:this={scoreButton}');
	expect(panel).toMatch(/\.panel \{[^}]*background: var\(--agent-drop-tone\)/);
	// No floating box of its own any more: no raised black, no drop shadow.
	expect(step).not.toMatch(/\.scorepanel \{[^}]*box-shadow/);
	expect(panel).not.toContain('var(--color-raised)');
	// A phone keeps it under the Score line in the page.
	expect(step).toContain("{#if phone && scoring}<div class=\"scorepanel\">");
});

test('Suno is orange while signed in, grey when not', () => {
	expect(suno).toContain('{#if connected}<span class="suno">Suno</span> · {/if}');
	expect(suno).toMatch(/\.suno \{[^}]*linear-gradient\(90deg, #ff9f43, #ff6a1f\)/);
});

test('every take shows Suno\'s card, Play, Play against the cut and its BPM and length; Use asks first and folds the panel', () => {
	expect(panel).toContain('{#each shown as entry, i (entry.take.clip_id)}');
	expect(panel).toContain('src={`https://suno.com/embed/${encodeURIComponent(take.clip_id)}`}');
	// The card is no longer only for takes waiting on a download credit.
	expect(panel).toContain("{#if take.status !== 'failed' && take.status !== 'making'}");
	expect(panel).toContain('>Play against the cut</button>');
	expect(panel).toContain('{music.bpm} BPM · {music.duration_s.toFixed(1)} s');
	expect(panel).toContain("onclick={() => void useTake(take.clip_id)}>{using === take.clip_id ? 'Bringing it in…' : 'Yes, use it'}</button>");
	expect(panel).toContain('stems ${STEM_SPLIT_CREDITS} credits');
	expect(step).toContain('onused={() => { audition = null; scoring = false; }}');
	// No browser-default audio controls; no left-edge selection bar.
	expect(panel).not.toMatch(/<audio[^>]*controls/);
	expect(panel).not.toMatch(/border-left/);
});

test('the Music clip carries a small vocals · instrumental mark, never extra lanes', () => {
	expect(step).toContain("{#each [['vocals', 'vocals'], ['instrumental', 'instrumental']] as const as [part, label], i (part)}");
	expect(step).toContain("{ key: 'music', label: 'Music'");
	expect(step).not.toContain("key: 'vocals'");
	expect(step).not.toMatch(/<audio[^>]*controls/);
});

<script lang="ts">
	import type { SpeedPoint } from '$lib/media/speed-curve';
	import SpeedLane from '$lib/ui/timeline/SpeedLane.svelte';

	/**
	 * The Modify window (CONTEXT.md; V1S-561): a pop-up over the Cut player's deck for one entry or a picked run of
	 * side-by-side entries. The player loops them in the picture above, with the curve applied as it is drawn; the curve
	 * runs across the whole run, with a mark where each entry starts. Keep brings it back to the cut (one undo step);
	 * Cancel or Esc throws it away. Built to take more kinds of change later; today it holds speed.
	 */
	let { titles, curve, marks, phase, paused, time, note = '', ontoggle, onchange, onkeep, oncancel }: {
		/** The entries it is for, as "number · title". */
		titles: string[];
		/** The one curve across the run (undefined: 1× throughout). */
		curve: SpeedPoint[] | undefined;
		/** Where each entry after the first starts, 0..1 of the curve. */
		marks: number[];
		/** Where the playhead is in the run, 0..1, or null when it is elsewhere. */
		phase: number | null;
		paused: boolean;
		/** The run's playing time and length, as the transport shows it. */
		time: string;
		/** Why it opened for one entry when a run was picked, and the like. */
		note?: string;
		ontoggle: () => void;
		onchange: (points: SpeedPoint[]) => void;
		onkeep: () => void;
		oncancel: () => void;
	} = $props();

	const heading = $derived(titles.length === 1 ? titles[0] : `${titles.length} entries · ${titles[0].split(' · ')[0]}–${titles.at(-1)!.split(' · ')[0]}`);
</script>

<div class="modify" role="dialog" aria-label="Modify" aria-modal="false">
	<div class="top">
		<span class="cp">Modify</span>
		<span class="what" title={titles.join('\n')}>{heading}</span>
		<span class="grow"></span>
		<button type="button" class="ib" onclick={ontoggle} aria-label={paused ? 'Play' : 'Pause'} title="Play / pause (Space) · it loops">{#if paused}<svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="currentColor"><path d="M3 1.5v9l7-4.5z" /></svg>{:else}<svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="currentColor"><rect x="2" y="1.5" width="3" height="9" /><rect x="7" y="1.5" width="3" height="9" /></svg>{/if}</button>
		<span class="code">{time}</span>
	</div>
	<div class="curve">
		<span class="cp side" aria-hidden="true">Speed</span>
		<div class="plot"><SpeedLane height={150} points={curve} {phase} {marks} {onchange} /></div>
	</div>
	<div class="foot">
		<span class="hint">{note || 'Click to add a point, drag to shape, double-click to remove · quarter steps, Alt for free values'}</span>
		<span class="grow"></span>
		<button type="button" class="key" onclick={oncancel} title="Throw this away (Esc)">Cancel</button>
		<button type="button" class="key go" onclick={onkeep} title="Bring it back to the cut (one undo step)">Keep</button>
	</div>
</div>

<style>
	.modify { position: absolute; left: 50%; bottom: 10px; z-index: 20; display: flex; width: min(720px, calc(100% - 16px)); flex-direction: column; gap: 6px; transform: translateX(-50%); border-radius: 8px; background: linear-gradient(oklch(.205 .003 70), oklch(.175 .0025 70)); box-shadow: inset 0 1px 0 #ffffff12, 0 18px 48px rgba(0, 0, 0, 0.6); padding: 8px 10px 10px; color: var(--color-ink-2); font: 12.5px/1.35 var(--font-sans); }
	.top, .foot { display: flex; min-width: 0; align-items: center; gap: 8px; }
	.cp { color: var(--color-ink-3); }
	.what { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-ink); }
	.grow { flex: 1; }
	.code { color: var(--color-ink-3); font: 10.5px var(--font-mono); white-space: nowrap; font-variant-numeric: tabular-nums; }
	.ib { display: inline-flex; width: 26px; height: 22px; flex: none; align-items: center; justify-content: center; border: 0; border-radius: 5px; background: var(--color-control); padding: 0; color: var(--color-ink); cursor: pointer; }
	.ib:hover { background: oklch(.26 .0039 70); }
	.curve { display: flex; min-width: 0; gap: 4px; }
	.side { display: flex; width: 12px; flex: none; align-items: center; justify-content: center; writing-mode: vertical-rl; transform: rotate(180deg); }
	.plot { min-width: 0; flex: 1; overflow: hidden; border-radius: 4px; }
	.hint { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-ink-3); font-size: 11.5px; }
	@media (max-width: 767px) { .modify { bottom: 0; width: 100%; border-radius: 8px 8px 0 0; } .hint { display: none; } }
</style>

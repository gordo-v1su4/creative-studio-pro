<script lang="ts">
	import { page } from '$app/state';
	import { BaseEdge, EdgeLabel, EdgeReconnectAnchor, getBezierPath, useSvelteFlow, type EdgeProps } from '@xyflow/svelte';

	/**
	 * A spine connector. Click it to select it: an Unhook key appears on the line
	 * and grab points at both ends. Unhook (or Delete) removes the link; drag an
	 * end onto another beat to rehook it there, or onto empty canvas to unhook it.
	 */
	let { id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, selected, markerEnd, style }: EdgeProps = $props();
	let [path, labelX, labelY] = $derived(getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition }));
	let reconnecting = $state(false);
	/** An id safe inside url(#…): edge ids carry "->". */
	/** Look fix 6 switch, until the operator picks; one purple, toned down: grade=in (see-through to solid), dark (dark to
	 *  light), soft (the light purple a selected link has, easing a little darker). */
	let grade = $derived(page.url.searchParams.get('grade') ?? 'in');
	const STOPS: Record<string, [string, string]> = {
		in: ['oklch(.62 .09 290 / .15)', 'oklch(.62 .09 290 / .9)'],
		dark: ['oklch(.34 .07 290)', 'oklch(.62 .09 290)'],
		soft: ['oklch(.74 .08 290)', 'oklch(.52 .08 290)']
	};
	let stops = $derived(STOPS[grade] ?? STOPS.in);
	let gradient = $derived(`spine-${id.replace(/[^\w-]/g, '_')}`);
	const flow = useSvelteFlow();
</script>

<!-- The link is the Agent's purple, graded along its length so the direction of play reads at a glance
     (Look fix 6, operator: "make a gradient of them… a little cooler"; purple to pink was tried and not liked). -->
<defs>
	<linearGradient id={gradient} gradientUnits="userSpaceOnUse" x1={sourceX} y1={sourceY} x2={targetX} y2={targetY}>
		<stop offset="0" stop-color={stops[0]} />
		<stop offset="1" stop-color={stops[1]} />
	</linearGradient>
</defs>
{#if !reconnecting}
	<BaseEdge {path} {markerEnd} style={`${style ?? ''};stroke:url(#${gradient})`} interactionWidth={24} />
{/if}
{#if selected && !reconnecting}
	<EdgeLabel x={labelX} y={labelY} transparent selectEdgeOnClick={false}>
		<button type="button" class="unhook nodrag nopan" onclick={() => void flow.deleteElements({ edges: [{ id }] })} title="Unhook this link (Delete). To hook it elsewhere, drag one of its round ends onto another beat.">× Unhook</button>
	</EdgeLabel>
{/if}
{#if selected}
	<EdgeReconnectAnchor bind:reconnecting type="source" size={22} position={{ x: sourceX, y: sourceY }} class="spine-anchor" />
	<EdgeReconnectAnchor bind:reconnecting type="target" size={22} position={{ x: targetX, y: targetY }} class="spine-anchor" />
{/if}

<style>
	/* Look fix 6: the grab points are tone squares with round corners (no ring); Unhook is a chrome key on the bar tone. */
	:global(.spine-anchor) { border: 0; border-radius: 4px; background: var(--color-graphite-400); cursor: grab; }
	:global(.spine-anchor:hover) { background: var(--color-graphite-300); }
	.unhook { pointer-events: all; height: 20px; border: 0; border-radius: 5px; background: var(--bar-tone); padding: 1px 8px 0 9px; color: var(--color-ink-2); font: 400 9.5px/1 var(--font-mono); letter-spacing: 0.11em; text-transform: uppercase; white-space: nowrap; cursor: pointer; }
	.unhook:hover { color: #ff7a6b; }
</style>

<script lang="ts">
	import { BaseEdge, EdgeLabel, EdgeReconnectAnchor, getBezierPath, useSvelteFlow, type EdgeProps } from '@xyflow/svelte';

	/**
	 * A link in the story order. Click it to select it: an Unhook key appears on the line
	 * and grab points at both ends. Unhook (or Delete) takes the next shot out of the order;
	 * drag an end onto another shot to put that shot there, or onto empty canvas to unhook.
	 */
	let { id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, selected, markerEnd, style }: EdgeProps = $props();
	let [path, labelX, labelY] = $derived(getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition }));
	let reconnecting = $state(false);
	/** An id safe inside url(#…): edge ids carry "->". */
	const flow = useSvelteFlow();
</script>

{#if !reconnecting}
	<BaseEdge {path} {markerEnd} {style} interactionWidth={24} />
{/if}
{#if selected && !reconnecting}
	<EdgeLabel x={labelX} y={labelY} transparent selectEdgeOnClick={false}>
		<button type="button" class="unhook nodrag nopan" onclick={() => void flow.deleteElements({ edges: [{ id }] })} title="Take the next shot out of the order (Delete); it waits, unlinked, at the end of the group. To move a shot instead, drag an end of the link onto another shot.">× Unhook</button>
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

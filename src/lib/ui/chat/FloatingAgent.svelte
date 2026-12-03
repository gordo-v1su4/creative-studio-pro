<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import { ui } from '$lib/ui/app-state.svelte';

	/**
	 * The Agent popped out (operator, 2026-12-02): the chat lifted out of the bar into a window floating over the app.
	 * It opens over on the left; drag it anywhere by its top strip, and resize it from its bottom-right corner. Where
	 * it was left and its size are kept (this browser). It stays open while you work; Dock puts it back in the bar's
	 * drop in the middle, × closes it. Not a browser window: it never leaves the page.
	 */
	let { children }: { children: Snippet } = $props();

	const KEY = 'csp.agent.float';
	const MARGIN = 8;
	const MIN = { w: 320, h: 260 };
	type Box = { x: number; y: number; w: number; h: number };
	function saved(): Box {
		const fresh: Box = { x: 24, y: 72, w: 440, h: Math.min(600, window.innerHeight - 120) };
		try {
			const box = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Box> | null;
			if (box && [box.x, box.y, box.w, box.h].every((n) => Number.isFinite(n))) return box as Box;
		} catch { /* a fresh place */ }
		return fresh;
	}
	/** Kept on screen: never narrower or shorter than MIN, never past the window's edges. */
	function fitted(box: Box): Box {
		const w = Math.min(Math.max(MIN.w, box.w), window.innerWidth - 2 * MARGIN);
		const h = Math.min(Math.max(MIN.h, box.h), window.innerHeight - 2 * MARGIN);
		return {
			w, h,
			x: Math.min(Math.max(MARGIN, box.x), window.innerWidth - w - MARGIN),
			y: Math.min(Math.max(MARGIN, box.y), window.innerHeight - h - MARGIN)
		};
	}
	let box = $state(fitted(saved()));
	let grab: { kind: 'move' | 'size'; x: number; y: number; from: Box } | null = null;

	function down(kind: 'move' | 'size', event: PointerEvent) {
		if (kind === 'move' && (event.target as HTMLElement).closest('button')) return;
		event.preventDefault();
		grab = { kind, x: event.clientX, y: event.clientY, from: { ...box } };
		try { (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId); } catch { /* moves still arrive */ }
	}
	function move(event: PointerEvent) {
		if (!grab) return;
		const dx = event.clientX - grab.x, dy = event.clientY - grab.y, from = grab.from;
		box = fitted(grab.kind === 'move' ? { ...from, x: from.x + dx, y: from.y + dy } : { ...from, w: from.w + dx, h: from.h + dy });
	}
	function up() {
		if (!grab) return;
		grab = null;
		try { localStorage.setItem(KEY, JSON.stringify(box)); } catch { /* kept for this page */ }
	}
	$effect(() => {
		const fit = () => untrack(() => (box = fitted(box)));
		window.addEventListener('resize', fit);
		return () => window.removeEventListener('resize', fit);
	});
</script>

<div class="float" style:left={`${box.x}px`} style:top={`${box.y}px`} style:width={`${box.w}px`} style:height={`${box.h}px`} role="dialog" aria-label="Agent, popped out">
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div class="grip" onpointerdown={(event) => down('move', event)} onpointermove={move} onpointerup={up} onpointercancel={up} title="Drag to move the Agent">
		<span class="mark" aria-hidden="true"></span><span class="cp who">Agent</span>
		<span class="grow"></span>
		<button type="button" class="tg" onclick={() => (ui.chatFloat = false)} title="Put the Agent back in the bar, dropping in the middle">Dock</button>
		<button type="button" class="tg x" onclick={() => { ui.chatFloat = false; ui.chatOpen = false; }} aria-label="Close the Agent" title="Close">×</button>
	</div>
	<div class="body">{@render children()}</div>
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div class="corner" onpointerdown={(event) => down('size', event)} onpointermove={move} onpointerup={up} onpointercancel={up} title="Drag to resize the Agent"></div>
</div>

<style>
	.float { position: fixed; z-index: 60; display: flex; flex-direction: column; overflow: hidden; border-radius: 11px; background: oklch(.17 .004 70 / .92); box-shadow: inset 0 1px 0 #ffffff12, 0 22px 60px #000a; backdrop-filter: blur(18px); -webkit-backdrop-filter: blur(18px); }
	.grip { display: flex; flex: none; align-items: center; gap: 8px; height: 30px; padding: 0 4px 0 10px; cursor: grab; touch-action: none; user-select: none; }
	.grip:active { cursor: grabbing; }
	.mark { flex: none; width: 6px; height: 6px; border-radius: 1px; background: var(--color-agent-purple); }
	.who { color: #8f86b8; }
	.grow { flex: 1; }
	.x { padding-inline: 6px; font-size: 13px; line-height: 1; }
	.body { display: flex; min-height: 0; flex: 1; flex-direction: column; }
	.body :global(.agent-shell.agent-drop) { flex: 1; height: auto; min-height: 0; }
	/* The resize corner: two short diagonal strokes, bottom right. */
	.corner { position: absolute; right: 0; bottom: 0; width: 16px; height: 16px; cursor: nwse-resize; touch-action: none; background: linear-gradient(135deg, transparent 0 55%, #ffffff33 55% 62%, transparent 62% 72%, #ffffff33 72% 79%, transparent 79%); }
</style>

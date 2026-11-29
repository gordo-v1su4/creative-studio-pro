<script lang="ts">
	import { fade, fly } from 'svelte/transition';
	import { quintOut } from 'svelte/easing';
	import type { PaletteAction } from '$lib/ui/app-state.svelte';

	let {
		open = $bindable(false),
		actions = []
	}: { open?: boolean; actions?: PaletteAction[] } = $props();

	let query = $state('');
	let activeIndex = $state(0);

	let filtered = $derived(
		actions.filter((a) => a.label.toLowerCase().includes(query.trim().toLowerCase()))
	);

	function close() {
		open = false;
		query = '';
		activeIndex = 0;
	}

	function runAction(action: PaletteAction | undefined) {
		if (!action || action.disabled) return;
		close();
		action.run?.();
	}

	function onInputKeydown(e: KeyboardEvent) {
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			activeIndex = Math.min(activeIndex + 1, filtered.length - 1);
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			activeIndex = Math.max(activeIndex - 1, 0);
		} else if (e.key === 'Enter') {
			e.preventDefault();
			runAction(filtered[activeIndex]);
		} else if (e.key === 'Escape') {
			e.preventDefault();
			close();
		}
	}
</script>

{#if open}
	<!-- Backdrop -->
	<button
		type="button"
		class="fixed inset-0 z-50 cursor-default bg-black/50 backdrop-blur-[2px]"
		transition:fade={{ duration: 160 }}
		onclick={close}
		aria-label="Close command palette"
		tabindex="-1"
	></button>

	<!-- The settled look (Approval fix 1, #84): the Agent drop's dark, round, tone not lines; no ring, no border. -->
	<div class="palette" transition:fly={{ y: -14, duration: 240, easing: quintOut }} role="dialog" aria-label="Command palette">
		<div class="find">
			<input
				{@attach (node: HTMLInputElement) => node.focus()}
				bind:value={query}
				oninput={() => (activeIndex = 0)}
				onkeydown={onInputKeydown}
				placeholder="Type a command"
				aria-label="Search commands"
			/>
			<small>⌘K</small>
		</div>

		<ul role="listbox" aria-label="Commands">
			{#each filtered as action, i (action.id)}
				<li role="option" aria-selected={i === activeIndex}>
					<button
						type="button"
						class={['row', i === activeIndex && !action.disabled && 'on']}
						onclick={() => runAction(action)}
						onmouseenter={() => {
							if (!action.disabled) activeIndex = i;
						}}
						disabled={action.disabled}
					>
						<span>{action.label}</span>
						{#if action.hint}<small>{action.hint}</small>{/if}
					</button>
				</li>
			{:else}
				<li class="none cp">No matches</li>
			{/each}
		</ul>

		<p class="keys cp"><span>↑↓ Move · Enter Run</span><span>Esc Close</span></p>
	</div>
{/if}

<style>
	.palette {
		position: fixed;
		left: 50%;
		top: 18vh;
		z-index: 50;
		width: 440px;
		max-width: calc(100vw - 32px);
		overflow: hidden;
		transform: translateX(-50%);
		border-radius: 12px;
		background:
			var(--agent-drop-tone),
			linear-gradient(var(--joined-tone), var(--joined-tone-mid) 45%, var(--joined-tone-end));
		box-shadow: inset 0 1px 0 #ffffff0d, 0 24px 80px rgb(0 0 0 / 0.55);
		backdrop-filter: blur(22px) saturate(1.25);
		-webkit-backdrop-filter: blur(22px) saturate(1.25);
	}
	.find { display: flex; height: 44px; align-items: center; gap: 8px; padding: 0 14px; }
	.find input {
		min-width: 0;
		flex: 1;
		border: 0;
		background: none;
		color: var(--color-ink);
		font: 13px var(--font-sans);
		outline: none;
		caret-color: var(--color-ink);
	}
	.find input::placeholder { color: var(--color-ink-3); }
	.find small, .row small { flex: none; color: var(--color-ink-3); font: 10.5px var(--font-mono); }
	ul { display: flex; max-height: 280px; flex-direction: column; gap: 1px; margin: 0; overflow-y: auto; padding: 0 6px 4px; list-style: none; overscroll-behavior: contain; }
	.row {
		display: flex;
		width: 100%;
		height: 28px;
		align-items: center;
		gap: 8px;
		border: 0;
		border-radius: 5px;
		background: none;
		padding: 0 8px;
		color: var(--color-ink-2);
		font: 12.5px var(--font-sans);
		text-align: left;
		white-space: nowrap;
		cursor: pointer;
	}
	.row > span { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; }
	/* One filled row: the one the keys or the pointer are on. */
	.row.on { background: oklch(.2 .0036 70 / .7); color: var(--color-ink); }
	.row:disabled { opacity: 0.4; cursor: default; }
	.row:focus-visible { outline: none; }
	.none { padding: 14px 8px; color: var(--color-ink-3); }
	.keys { display: flex; justify-content: space-between; margin: 0; padding: 6px 14px 10px; color: var(--color-ink-3); }
</style>

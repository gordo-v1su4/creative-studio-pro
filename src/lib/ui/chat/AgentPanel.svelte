<script lang="ts">
	import { mount, onMount, unmount } from 'svelte';
	import type { Project } from '$lib/domain/schemas';
	import { chatShown } from '$lib/domain/agent-window';
	import { ui } from '$lib/ui/app-state.svelte';
	import AgentChat from './AgentChat.svelte';
	import { agentWindow } from './agent-window.svelte';

	/**
	 * Detached chat (gordo-v1su4/creative-studio-pro#150, V1S-618): the Agent chat docked as a side panel beside the
	 * work, never over it. The work area gives it a column of its own, so the picture and the timeline move over
	 * rather than being covered; collapsed or popped out, the column is gone. On a phone it is a full-width sheet,
	 * opened only by a tap on the Agent bar.
	 *
	 * The chat is mounted once into its own element (agent-window.svelte.ts moves that element to the popped-out
	 * window and back), so there is one conversation whichever place it is in.
	 */
	let { project = null, projectTitle = '', talk = false }: { project?: Project | null; projectTitle?: string; talk?: boolean } = $props();
	let slot = $state<HTMLElement>();
	/** Said in the chat when the browser refused the window; the chat stays docked. */
	let popNote = $state<string | null>(null);
	const popped = $derived(agentWindow.where === 'window');
	const shown = $derived(chatShown(agentWindow.where, ui.chatOpen));

	onMount(() => {
		const host = document.createElement('div');
		host.className = 'agent-host';
		const chat = mount(AgentChat, {
			target: host,
			props: {
				get open() { return chatShown(agentWindow.where, ui.chatOpen); },
				// Closing the chat from inside it: docked, it collapses; popped out, the window closes and it docks, collapsed.
				set open(value: boolean) {
					if (value) { ui.chatOpen = true; return; }
					if (agentWindow.where === 'window') agentWindow.dock();
					ui.chatOpen = false;
				},
				place: 'panel' as const,
				get popped() { return agentWindow.where === 'window'; },
				onPopOut: () => {
					if (agentWindow.popOut()) { popNote = null; ui.chatOpen = false; }
					else popNote = 'The browser blocked the window. Allow pop-ups for this site, then Pop out again.';
				},
				get popNote() { return popNote; },
				onDock: () => { agentWindow.dock(); ui.chatOpen = true; },
				get talk() { return talk; },
				get project() { return project; },
				get projectTitle() { return projectTitle; }
			}
		});
		agentWindow.host = host;
		agentWindow.attach(slot ?? null);
		// The window closed from its own close box: the chat is back in the panel, collapsed (nothing unfolds by itself).
		agentWindow.onClosed = () => { ui.chatOpen = false; };
		return () => {
			agentWindow.dock();
			agentWindow.onClosed = null;
			agentWindow.host = null;
			void unmount(chat);
			host.remove();
		};
	});
</script>

<aside id="agent-panel" class={['wa-agent', shown && !popped && 'open']} aria-label="Agent" hidden={!shown || popped}>
	<div class="slot" bind:this={slot}></div>
</aside>

<style>
	.wa-agent { display: flex; min-width: 0; min-height: 0; flex-direction: column; overflow: hidden; }
	.wa-agent[hidden] { display: none; }
	.slot { display: flex; min-height: 0; flex: 1; flex-direction: column; }
	.slot > :global(.agent-host) { display: flex; min-height: 0; flex: 1; flex-direction: column; }
	/* On a phone there is no column to spare: the panel is a full-width sheet under the top bar, opened only by a tap. */
	@media (max-width: 767px) {
		.wa-agent { position: fixed; inset: 40px 0 0 0; z-index: 45; background: var(--color-panel); }
	}
</style>

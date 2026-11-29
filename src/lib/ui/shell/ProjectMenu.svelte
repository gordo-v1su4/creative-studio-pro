<script lang="ts">
	/**
	 * The project menu, dropped from the crumb (Shots look 2): every project to switch to, then what used to sit at
	 * the top bar's right (new project, publish, the app's other pages, the references drawer, status).
	 * Its rows only; the joined dropdown around it is the top bar's.
	 */
	type MenuLink = { label: string; href: string; hint: string };
	type ProjectRow = { value: string; label: string; hint: string };
	let {
		open = $bindable(false),
		projects,
		current = null,
		links,
		version = null,
		hasProject = false,
		creating = false,
		refsOpen = false,
		onPick,
		onNew,
		onPublish,
		onRefs,
		onStatus
	}: {
		open?: boolean;
		/** The projects (and the archive rows) as the old picker listed them. */
		projects: ProjectRow[];
		current?: string | null;
		links: MenuLink[];
		version?: number | null;
		hasProject?: boolean;
		creating?: boolean;
		refsOpen?: boolean;
		onPick: (value: string) => void;
		onNew: () => void;
		onPublish: () => void;
		onRefs: () => void;
		onStatus: () => void;
	} = $props();

	function run(action: () => void) {
		open = false;
		action();
	}
</script>

<div class="jm">
	<p class="jm-head cp">Projects</p>
	<div class="list">
		{#each projects as project (project.value)}
			<button type="button" class="jm-item" role="menuitemradio" aria-checked={project.value === current} title={project.label} onclick={() => run(() => onPick(project.value))}><span>{project.label}</span>{#if project.hint}<small>{project.hint}</small>{/if}</button>
		{/each}
	</div>
	<button type="button" class="jm-item" role="menuitem" onclick={() => run(onNew)} disabled={creating}><span>{creating ? 'Creating…' : 'New project'}</span></button>
	<button type="button" class="jm-item" role="menuitem" onclick={() => run(onPublish)} disabled={!hasProject} title="Publish this project to the public watch pages (read-only)"><span>Publish…</span></button>
	<button type="button" class="jm-item" role="menuitem" onclick={() => run(onRefs)} title="Character headshots, places, seed and voices"><span>References drawer</span><small>{refsOpen ? 'open' : ''}</small></button>
	<p class="jm-head cp">App</p>
	{#each links as link (link.href)}
		<a class="jm-item" role="menuitem" href={link.href} title={link.hint} onclick={() => (open = false)}><span>{link.label}</span></a>
	{/each}
	<button type="button" class="jm-item" role="menuitem" onclick={() => run(onStatus)} title="Which machines and services are reachable"><span>Status</span></button>
	{#if version !== null}<p class="jm-head cp">Project version {version}</p>{/if}
</div>

<style>
	/* A long project list scrolls inside the menu; the actions under it stay in reach. */
	.list { display: flex; max-height: min(320px, 40vh); flex-direction: column; gap: 1px; overflow-y: auto; }
</style>

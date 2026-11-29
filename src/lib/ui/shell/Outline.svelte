<script lang="ts">
	/**
	 * The outline panel of the shell. On top, the story plan's five levels and where each stands (decision 3);
	 * under them the scenes with their scene codes, then "Unplaced": the groups that are not scenes
	 * (decision 15). The open group lists its shots by number and line, with their review status.
	 *
	 * Shots look 5 (GitHub #51 / V1S-528): the open scene shows by brighter text and a teal code, never a fill;
	 * only the selected shot is filled. Folded (the chevron, or `[`), the column is 58px of codes: each scene's
	 * three-letter code and the open scene's shot numbers, the names in tooltips.
	 *
	 * Prep look 3 (GitHub #58 / V1S-536): on the Prep stage the same list holds references instead. The kinds are the
	 * rows (`CHR Characters 10`); under the open kind its references by a short code and name, the selected one
	 * filled, one without a sheet with its code in amber. It folds the same way, and folds itself while a reference
	 * is open.
	 */
	import type { PrepList } from '$lib/ui/prep/prep-list.svelte';
	import { PREP_KINDS } from '$lib/domain/prep-cards';
	import type { Project } from '$lib/domain/schemas';
	import { groupOf, groupsOf, MAIN_GROUP } from '$lib/domain/groups';
	import { shotStatus } from '$lib/domain/next-line';
	import { dropLabel, dropMeaning, type Dragged } from '$lib/domain/drops';
	import { mediaKind } from '$lib/domain/media';
	import { playItemFor } from '$lib/domain/slate';
	import { droppedFiles } from '$lib/ui/dropped-files';
	import { SHOT_DRAG } from '$lib/ui/shots/SelectionStrip.svelte';
	import { page } from '$app/state';
	import { sceneRoomLink } from '$lib/domain/review-room-links';
	import { shortName, shotCode } from '$lib/domain/shot-card';
	import { sceneClick } from './scene-click';
	import { magnifyMode, magnifyScale } from './magnify';
	import { levelCounts, levelLabel, levelOpen, levelStates, levelSummary, nextLevel, placedGroups, sceneLabel, STORY_LEVELS, type StoryLevel } from '$lib/domain/story-levels';

	let { project, openGroupId, onOpenGroup, onMoveShots, onAddFiles, level = null, onOpenLevel, fresh = false, selectedShotId, onSelectShot, folded = $bindable(false), references = null }: {
		/** The front door is showing: the five levels a new project will go through, with nothing in them yet. */
		fresh?: boolean;
		project: Project | null; openGroupId: string; onOpenGroup: (groupId: string) => void;
		/** The story plan level open on the Story stage, when that stage is showing. */
		level?: StoryLevel | null;
		onOpenLevel?: (level: StoryLevel) => void;
		/** Shots dropped on a group: move them there (they keep their numbers and codes). */
		onMoveShots?: (groupId: string, cardIds: string[]) => void;
		/** Files dropped on a group: each becomes a new shot in it. */
		onAddFiles?: (groupId: string, files: File[]) => void;
		/** The selected shot, the one filled row. Left out, the list keeps its own (the last one clicked or stepped to). */
		selectedShotId?: string | null;
		onSelectShot?: (cardId: string) => void;
		/** Folded to codes. Bind it to fold the column from outside (a grown shot folds it, ticket 7). */
		folded?: boolean;
		/** Prep's references (shared with its grid): set, the list shows them instead of the story plan and scenes. */
		references?: PrepList | null;
	} = $props();

	// The list folds itself while a reference is open, and unfolds when it closes.
	let wasOpen = false;
	$effect(() => {
		const open = !!references?.openKey;
		if (open === wasOpen) return;
		wasOpen = open;
		folded = open;
		folding = true;
	});

	// Look fix 4 (GitHub #65 / V1S-541): the open scene, while its shots are folded away. The grid keeps showing it.
	let shut = $state<string | null>(null);
	// A scene opened from elsewhere (the grid, a drop) shows its shots again.
	$effect(() => { if (shut !== null && shut !== openGroupId) shut = null; });
	function clickScene(groupId: string) {
		const next = sceneClick(groupId, openGroupId, shut);
		shut = next.shut;
		if (next.open) onOpenGroup(next.open);
	}

	let picked = $state<string | null>(null);
	const selected = $derived(selectedShotId === undefined ? picked : selectedShotId);
	function selectShot(cardId: string) { picked = cardId; onSelectShot?.(cardId); }

	/** A shot's number: `BLR_TR130_DRP_0010` → `0010`; a code without one stays as it is. */
	const shotNumber = (code: string) => /_(\d{3,5})$/.exec(code)?.[1] ?? shortName(code);

	// The grid column follows the fold (the rule at the foot of the style); for one toggle it runs at the fold's own pace.
	let folding = $state(false);
	function toggleFold() { folded = !folded; folding = true; }
	$effect(() => { if (!folding) return; const timer = setTimeout(() => (folding = false), 260); return () => clearTimeout(timer); });

	// Look fix 5 (GitHub #66 / V1S-543), a try-out behind `?magnify=1` (dock) or `?magnify=one`: folded, the code under
	// the pointer grows (with the dock, its two neighbours less). Only a scale on the code itself, so no row and no grid column moves. Off under reduced motion.
	const magnify = $derived(magnifyMode(page.url));
	let lensed: HTMLElement[] = [];
	function unlens() { for (const row of lensed) row.style.removeProperty('--lens'); lensed = []; }
	function lens(event: PointerEvent) {
		if (!magnify || !folded || event.pointerType === 'touch' || matchMedia('(prefers-reduced-motion: reduce)').matches) return unlens();
		const row = (event.target as Element | null)?.closest<HTMLElement>('[data-step]');
		if (!row || !nav) return unlens();
		// Neighbours are in the same list: a scene never lifts the story plan's last level across the heading.
		const level = row.classList.contains('level');
		const rows = [...nav.querySelectorAll<HTMLElement>('[data-step]')].filter((one) => one.classList.contains('level') === level);
		const at = rows.indexOf(row);
		const next = rows.slice(Math.max(0, at - 1), at + 2);
		for (const old of lensed) if (!next.includes(old)) old.style.removeProperty('--lens');
		for (const one of next) one.style.setProperty('--lens', String(magnifyScale(rows.indexOf(one) - at, magnify ?? 'dock')));
		lensed = next;
	}
	$effect(() => { if (!folded || !magnify) unlens(); });

	const typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
	function key(event: KeyboardEvent) {
		if (nav?.contains(event.target as Node)) step(event);
		if (event.key !== '[' || event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return;
		event.preventDefault();
		toggleFold();
	}

	/** Up and down step through the rows, folded or not; stepping onto a shot selects it. */
	let nav = $state<HTMLElement | null>(null);
	function step(event: KeyboardEvent) {
		if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
		const rows = [...(nav?.querySelectorAll<HTMLElement>('[data-step]') ?? [])];
		const at = rows.indexOf(document.activeElement as HTMLElement);
		if (at < 0) return;
		event.preventDefault();
		const next = rows[(at + (event.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length];
		next.focus();
		if (next.dataset.shot) selectShot(next.dataset.shot);
		if (next.dataset.refKey) references?.pick(next.dataset.refKey);
	}

	// A group is a drop target (domain/drops): a shot dropped on it moves there, files become new shots in it.
	let over = $state<{ groupId: string; line: string; ok: boolean } | null>(null);
	const meaningOf = (dragged: Dragged, groupId: string) => dropMeaning(dragged, { kind: 'group', groupId }, {
		groupOf: (cardId) => { const card = project?.production.cards.find((entry) => entry.card_id === cardId); return card ? groupOf(card) : null; },
		playable: (cardId) => { const card = project?.production.cards.find((entry) => entry.card_id === cardId); return !!project && !!card && !!playItemFor(project, card); }
	});
	const held = (event: DragEvent): Dragged | null => {
		const types = event.dataTransfer?.types ?? [];
		// While dragging, a page may see what kinds of thing are held but not which shot; that is read on the drop.
		return types.includes(SHOT_DRAG) ? { kind: 'shots', cardIds: [] } : types.includes('Files') ? { kind: 'files' } : null;
	};

	function dragOver(event: DragEvent, group: { group_id: string; name: string }) {
		const dragged = held(event);
		if (!dragged) return;
		event.preventDefault();
		const name = project ? sceneLabel(project, group) : group.name;
		const line = dragged.kind === 'files' ? dropLabel(meaningOf(dragged, group.group_id), { group: name }) : `Drop to move the shot to ${name}`;
		if (over?.groupId !== group.group_id || over.line !== line) over = { groupId: group.group_id, line, ok: true };
	}

	function drop(event: DragEvent, group: { group_id: string; name: string }) {
		const data = event.dataTransfer;
		over = null;
		if (!data) return;
		const shot = data.getData(SHOT_DRAG);
		if (shot) {
			event.preventDefault();
			const meaning = meaningOf({ kind: 'shots', cardIds: [shot] }, group.group_id);
			if (meaning.kind === 'move') onMoveShots?.(meaning.groupId, meaning.cardIds);
			else if (meaning.kind === 'nothing') said = meaning.why;
			return;
		}
		if (!data.types.includes('Files')) return;
		event.preventDefault();
		void droppedFiles(data).then((files) => {
			const meaning = meaningOf({ kind: 'files', media: files.map((file) => mediaKind(file.name) ?? 'other') }, group.group_id);
			if (meaning.kind === 'new-shots') onAddFiles?.(meaning.groupId, files);
			else if (meaning.kind === 'nothing') said = meaning.why;
		});
	}

	/** One line under the heading: what a held drop will do, or why the last one did nothing. */
	let said = $state('');
	$effect(() => { if (!said) return; const text = said; const timer = setTimeout(() => { if (said === text) said = ''; }, 3500); return () => clearTimeout(timer); });

	const groups = $derived(project ? groupsOf(project.production).filter((group) => group.count > 0 || (group.group_id === openGroupId && group.group_id !== MAIN_GROUP)) : []);
	const placed = $derived(project ? placedGroups(project, groups) : { scenes: [], unplaced: [] });

	// The story plan's levels: shown for a project that has one.
	const levels = $derived.by(() => {
		if (fresh) return { next: null, rows: STORY_LEVELS.map((id) => ({ id, label: levelLabel(id), state: 'empty' as const, line: '' })) };
		if (!project?.production.story_plan) return null;
		const counts = levelCounts(project), open = levelOpen(project), approved = project.production.story_levels?.approved ?? {};
		const states = levelStates(counts, approved, open);
		return { next: nextLevel(states), rows: STORY_LEVELS.map((id) => ({ id, label: levelLabel(id), state: states[id], line: levelSummary(id, states[id], counts[id], open[id], !!approved[id]) })) };
	});
	const shots = $derived(
		project
			? project.production.cards
					.filter((card) => groupOf(card) === openGroupId)
					.sort((a, b) => a.order - b.order)
					.map((card, index) => ({
						id: card.card_id,
						// A shot's code once it has one (it may have come from another scene); its place until then.
						code: shotCode(project, card, String(card.shot_number ?? (index + 1) * 10).padStart(4, '0')),
						title: card.title,
						status: shotStatus(project.production.assets.filter((asset) => asset.card_id === card.card_id))
					}))
			: []
	);
</script>

{#snippet groupRow(group: { group_id: string; name: string; count: number; code?: string; title?: string })}
	{@const open = group.group_id === openGroupId}
	{@const label = project ? sceneLabel(project, group) : group.name}
	<button type="button" data-step class={['group', over?.groupId === group.group_id && 'over']} aria-current={open ? 'true' : undefined} onclick={() => clickScene(group.group_id)}
		title={folded ? `${group.code ? `${group.code} · ` : ''}${group.title ?? group.name} · ${group.count} ${group.count === 1 ? 'shot' : 'shots'}` : `Open ${label} on the canvas. Drop a shot here to move it, or files to add them as shots.`}
		ondragover={(event) => dragOver(event, group)} ondragleave={() => { if (over?.groupId === group.group_id) over = null; }} ondrop={(event) => drop(event, group)}>
		<span class="code">{group.code ?? (folded ? group.name.slice(0, 3).toUpperCase() : '')}</span><span class="name">{group.title ?? group.name}</span><span class="count">{group.count}</span>
	</button>
	{#if open && shut !== group.group_id}
		{@const roomHref = project ? sceneRoomLink(page.data.reviewRoomUrl, project, group.group_id) : null}
		{#if roomHref && !folded}<a class="cp room" href={roomHref} target="_blank" rel="noopener" title="Open this scene's folder in Review Room">Open in Review Room</a>{/if}
		<ul>
			{#each shots as shot (shot.id)}
				<li data-status={shot.status} draggable="true" ondragstart={(event) => { event.dataTransfer?.setData(SHOT_DRAG, shot.id); if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copyMove'; }}>
					<button type="button" class="shot" data-step data-shot={shot.id} aria-current={selected === shot.id ? 'true' : undefined} title={`${shortName(shot.code)} · ${shot.title}`} onclick={() => selectShot(shot.id)}><span class="num">{shotNumber(shot.code)}</span><span class="name">{shot.title}</span></button>
				</li>
			{/each}
		</ul>
	{/if}
{/snippet}

{#snippet foldButton()}
	<button type="button" class="fold" onclick={toggleFold} aria-pressed={folded} aria-label={folded ? 'Show names' : 'Fold to codes'} title={folded ? 'Show names  [' : 'Fold to codes  ['}>
		<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={folded ? 'M6 4l4 4-4 4' : 'M10 4 6 8l4 4'} /></svg>
	</button>
{/snippet}

<svelte:window onkeydown={key} />

<nav class={['tree', folded && 'folded']} data-folding={folding ? '' : undefined} data-story={level ? '' : undefined} data-magnify={magnify ? '' : undefined} aria-label={references ? 'References' : 'Outline'} bind:this={nav} onpointermove={lens} onpointerleave={unlens}>
	{#if references}
		<p class="cp head"><span class="lab">References</span>{@render foldButton()}</p>
		{#each PREP_KINDS as one (one.kind)}
			{@const rows = references.refs.filter((ref) => ref.kind === one.kind)}
			{@const open = references.kind === one.kind}
			<button type="button" data-step class="group" aria-current={open ? 'true' : undefined} onclick={() => references.showKind(one.kind)} title={folded ? `${one.code} · ${one.label} · ${rows.length}` : `Show ${one.label.toLowerCase()}`}>
				<span class="code">{one.code}</span><span class="name">{one.label}</span><span class="count">{rows.length}</span>
			</button>
			{#if open}
				<ul>
					{#each rows as ref (ref.key)}
						<li data-ref={ref.needs ? 'needs' : 'ready'}>
							<button type="button" class="shot" data-step data-ref-key={ref.key} aria-current={references.selectedKey === ref.key ? 'true' : undefined} title={`${ref.name}${ref.needs ? ' · Needs a sheet' : ''}`} onclick={() => references.pick(ref.key)}><span class="num">{ref.code}</span><span class="name">{ref.name}</span></button>
						</li>
					{/each}
				</ul>
			{/if}
		{/each}
	{:else}
	{#if levels}
		<p class="cp head"><span class="lab">Story plan</span>{@render foldButton()}</p>
		{#each levels.rows as row, i (row.id)}
			<button type="button" data-step class="level" data-state={row.state} disabled={fresh} aria-current={!fresh && (level ?? levels.next) === row.id ? 'step' : undefined} data-open={level === row.id ? '' : undefined} onclick={() => onOpenLevel?.(row.id)} title={folded ? `${row.label}${row.line ? ` · ${row.line}` : ''}` : fresh ? `${row.label}: proposed by the Agent, approved by you` : `Open ${row.label.toLowerCase()} in the story plan`}>
				<span class="num">{String(i + 1).padStart(2, '0')}</span><span class="name">{row.label}</span><span class="cp line">{row.line}</span>
			</button>
		{/each}
		{#if (levels.next || fresh) && !folded}<p class={['cp lock', fresh && 'long']}>{fresh ? 'Names lock as each level is approved, and stay the same in Review Room' : 'Names lock as each level is approved'}</p>{/if}
	{/if}
	{#if !fresh}<p class="cp head"><span class="lab">{levels ? 'Scenes' : 'Outline'}</span><span class="said" aria-live="polite">{over?.line ?? said}</span>{#if !levels}{@render foldButton()}{/if}</p>{/if}
	{#if fresh}
		<!-- Nothing to list yet. -->
	{:else if !project}
		<p class="none" title="No project open">{folded ? '—' : 'No project open'}</p>
	{:else if groups.length === 0}
		<p class="none" title="No shots yet">{folded ? '—' : 'No shots yet'}</p>
	{:else}
		{#each placed.scenes as group (group.group_id)}{@render groupRow(group)}{/each}
		{#if placed.scenes.length && placed.unplaced.length && !folded}<p class="cp head sub" title="Groups that are not scenes. Drag a shot onto a scene to place it; it keeps its code.">Unplaced</p>{/if}
		{#each placed.unplaced as group (group.group_id)}{@render groupRow(group)}{/each}
	{/if}
	{/if}
</nav>

<style>
	/* Not "outline": that name is a Tailwind utility and drew a frame round the panel. */
	.tree { display: flex; height: 100%; min-height: 0; flex-direction: column; overflow-x: hidden; overflow-y: auto; scrollbar-width: none; padding: 6px; }
	/* A long scene keeps every row whole: the list scrolls rather than squeezing its headings. */
	.tree > * { flex: none; }
	.head { display: flex; min-width: 0; align-items: center; gap: 8px; margin: 0; overflow: hidden; padding: 4px 8px 6px; color: var(--color-ink-3); }
	.head .lab { flex: none; }
	.said { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; color: var(--color-teal-ink); letter-spacing: 0.02em; text-transform: none; }
	.fold { display: inline-flex; width: 22px; height: 22px; flex: none; align-items: center; justify-content: center; margin: -4px -6px -4px auto; border: 0; border-radius: 5px; background: none; padding: 0; color: var(--color-ink-3); cursor: pointer; }
	.fold:hover { background: var(--color-selected-row); color: var(--color-ink); }
	.fold:focus-visible { outline: 2px solid var(--color-teal); outline-offset: -2px; }
	.room { display: block; flex: none; padding: 2px 8px 3px 16px; color: var(--color-amber); }
	.room:hover { color: var(--color-ink); }
	.group.over { background: var(--color-teal-deep); color: var(--color-teal-ink); }
	.head.sub { padding-top: 10px; }
	.level { display: flex; width: 100%; height: 24px; flex: none; align-items: center; gap: 10px; overflow: hidden; border: 0; border-radius: 5px; background: none; padding: 0 8px; color: var(--color-ink-2); font: 12.5px var(--font-sans); text-align: left; white-space: nowrap; cursor: pointer; }
	.level:hover { color: var(--color-ink); }
	.level .num { color: var(--color-ink-3); }
	.level[data-state='approved'] .num, .level[aria-current='step'] .num { color: var(--color-teal); }
	.level[data-state='empty'] { color: var(--color-ink-3); }
	.level[aria-current='step'] { color: var(--color-teal-ink); }
	/* The next level is filled only on the Story stage; elsewhere the selected shot is the one filled row. */
	.tree[data-story] .level[aria-current='step'] { background: var(--color-selected-row); }
	.level[data-open] { background: var(--color-selected); color: var(--color-teal-ink); }
	.level:focus-visible { outline: 2px solid var(--color-teal); outline-offset: -2px; }
	.level .line { flex: none; color: var(--color-ink-3); }
	.level[data-state='approved'] .line { color: var(--color-teal); }
	.lock { margin: 0; overflow: hidden; padding: 4px 8px 10px; text-overflow: ellipsis; color: var(--color-ink-3); }
	/* The one place chrome runs to a sentence: it wraps here rather than lose its second half. */
	.lock.long { white-space: normal; line-height: 1.6; }
	.level:disabled { cursor: default; }
	.none { margin: 0; padding: 4px 8px; color: var(--color-ink-3); font-size: 12px; white-space: nowrap; }
	/* A scene: code, title, shot count. Open, it is brighter with a teal code; it is never filled. */
	.group { display: flex; width: 100%; height: 24px; flex: none; align-items: center; gap: 8px; overflow: hidden; border: 0; border-radius: 5px; background: none; padding: 0 8px; color: var(--color-ink-2); font: 12.5px var(--font-sans); text-align: left; white-space: nowrap; cursor: pointer; }
	.group:hover, .shot:hover { color: var(--color-ink); }
	.group[aria-current='true'] { color: var(--color-ink); }
	.group .code { width: 30px; flex: none; overflow: hidden; color: var(--color-ink-3); font: 10.5px var(--font-mono); letter-spacing: 0.01em; }
	.group[aria-current='true'] .code { color: var(--color-teal); }
	.group:focus-visible, .shot:focus-visible { outline: 2px solid var(--color-teal); outline-offset: -2px; }
	.name { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; }
	.count, .num { font: 10.5px var(--font-mono); letter-spacing: 0.01em; }
	.count { color: var(--color-ink-3); }
	ul { margin: 0; padding: 0; list-style: none; }
	/* A shot: number and line. The selected one is the only filled row. */
	.shot { display: flex; width: 100%; height: 22px; align-items: center; gap: 8px; overflow: hidden; border: 0; border-radius: 5px; background: none; padding: 0 8px 0 16px; color: var(--color-ink-2); font: 12px var(--font-sans); text-align: left; white-space: nowrap; cursor: pointer; }
	.shot .num { width: 34px; flex: none; overflow: hidden; text-overflow: ellipsis; color: var(--color-amber); }
	.shot[aria-current='true'] { background: var(--color-selected); color: var(--color-ink); }
	li[data-status='approved'] .num { color: var(--color-teal); }
	li[data-status='awaiting'] .num { color: var(--color-amber); }
	li[data-status='changes'] .num { color: #ff7a6b; }
	li[data-status='progress'] .num { color: #7fb2ff; }
	li[data-status='missing'] .num { color: var(--color-ink-3); }
	/* A reference: its code quiet, amber while it needs a sheet, teal once selected. */
	li[data-ref] .num { color: var(--color-ink-3); }
	li[data-ref='needs'] .num { color: var(--color-amber); }
	li[data-ref] .shot[aria-current='true'] .num { color: var(--color-teal); }

	/* Folded to codes: only the codes and numbers are left, centred; the names are in the tooltips. */
	.tree.folded .head { justify-content: center; padding: 4px 0 6px; }
	.tree.folded .head .lab, .tree.folded .said { display: none; }
	.tree.folded .fold { margin: -4px 0; }
	.tree.folded .group, .tree.folded .level, .tree.folded .shot { justify-content: center; gap: 0; padding: 0; }
	.tree.folded .name, .tree.folded .count, .tree.folded .level .line { display: none; }
	.tree.folded .group .code, .tree.folded .shot .num { width: auto; text-align: center; }
	.tree.folded .shot { height: 20px; }
	.tree.folded .shot .num { font-size: 10px; }
	.tree.folded .none { padding: 4px 0; text-align: center; }

	/* Look fix 5, behind ?magnify=1: the hovered code and its neighbours scale (set as --lens on the row); the rows keep
	   their size, so nothing beside them moves. It eases back when the pointer leaves. */
	.tree.folded[data-magnify] :is(.group .code, .level .num, .shot .num) { transform: scale(var(--lens, 1)); transform-origin: center; transition: transform 140ms cubic-bezier(0.2, 0.8, 0.2, 1); }
	@media (prefers-reduced-motion: reduce) { .tree.folded[data-magnify] :is(.group .code, .level .num, .shot .num) { transform: none; transition: none; } }

	/* The page's grid column follows the fold: 58px of codes. It already animates its columns; the fold runs at ~200ms. */
	:global(.work-area:has(.wa-outline .tree.folded)) { --outline-width: 58px !important; }
	:global(.work-area:has(.wa-outline .tree[data-folding])) { transition-duration: 200ms !important; }
</style>

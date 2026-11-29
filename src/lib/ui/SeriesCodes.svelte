<script lang="ts">
	import type { SeriesRecord } from '$lib/server/series';
	import type { Project } from '$lib/domain/schemas';
	import { CODE_LEGEND, CODE_PATTERN, codeProblems, episodeCode, formatShotCode, sceneOrder, suggestCode } from '$lib/domain/shot-codes';
	import { actRank } from '$lib/domain/notion-series';

	/**
	 * Shot codes for one series (V1S-274): the show code, each imported episode's scene codes, and the lock.
	 * Codes are editable until locked; locking is for good (it happens on its own when the first take is sent).
	 */
	let { series, busy = false, onchange }: { series: SeriesRecord; busy?: boolean; onchange: (record: SeriesRecord) => void } = $props();

	let show = $state('');
	let open = $state(false);
	let legend = $state(false);
	let error = $state<string | null>(null);
	let saving = $state<string | null>(null);
	let episodes = $state<Record<string, Project>>({});
	let drafts = $state<Record<string, Record<string, string>>>({});
	// A series connected before shot codes has none yet: offer the suggestion, saved on Save.
	$effect(() => { show = series.show_code ?? suggestCode(series.title); });

	const locked = $derived(!!series.codes_locked_at);
	const imported = $derived(series.episodes.filter((episode) => series.episode_projects[episode.page_id]));

	async function post(payload: Record<string, unknown>, label: string) {
		saving = label; error = null;
		try {
			const response = await fetch(`/api/series/${series.series_id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
			const body = await response.json();
			if (!body.ok) throw new Error(body.error?.message ?? 'Saving failed');
			onchange(body.data as SeriesRecord);
			return body as { data: SeriesRecord; project?: Project };
		} catch (cause) { error = cause instanceof Error ? cause.message : 'Saving failed'; return null; }
		finally { saving = null; }
	}

	async function loadEpisodes() {
		const loaded: Record<string, Project> = {};
		for (const episode of imported) {
			const response = await fetch(`/api/projects/${series.episode_projects[episode.page_id]}`);
			if (response.ok) loaded[episode.page_id] = ((await response.json()) as { project: Project }).project;
		}
		episodes = loaded;
	}
	$effect(() => { if (open) void loadEpisodes(); });

	const saveShow = () => void post({ action: 'show_code', show_code: show.trim().toUpperCase() }, 'show');
	async function saveEpisode(pageId: string) {
		const project = episodes[pageId];
		const edits = Object.fromEntries(Object.entries(drafts[pageId] ?? {}).map(([group, code]) => [group, code.trim().toUpperCase()]).filter(([, code]) => code));
		const done = await post({ action: 'episode_codes', project_id: project.project_id, expected_version: project.version, scene_codes: edits }, `episode:${pageId}`);
		if (done?.project) { episodes = { ...episodes, [pageId]: done.project }; drafts = { ...drafts, [pageId]: {} }; }
	}
	let roomProject = $state('');
	let roomNote = $state<string | null>(null);
	$effect(() => { roomProject = series.review_room?.project_id ?? ''; });
	async function syncRoom() {
		roomNote = null;
		const done = (await post({ action: 'review_room_sync', project_id: roomProject }, 'room')) as unknown as { created: number; renamed: number; folders: number } | null;
		if (done) roomNote = `Review Room: ${done.folders} locked folders (${done.created} created, ${done.renamed} renamed).`;
	}
	// Higgsfield project (ADR 0013, GitHub #68): look among the operator's projects, ask about the match, link it.
	type HfProject = { id: string; name: string };
	type HfLookup = { name: string; projects: HfProject[]; suggested: HfProject | null; linked: HfProject | null; not_filed: number };
	let hf = $state<HfLookup | null>(null);
	let hfPicking = $state(false);
	let hfChoice = $state('');
	let hfNote = $state<string | null>(null);
	const hfLinked = $derived(series.higgsfield ?? null);
	const takes = (n: number) => `${n} Higgsfield take${n === 1 ? '' : 's'}`;
	async function findHiggsfield() {
		hfNote = null; hfPicking = false;
		const done = (await post({ action: 'higgsfield_projects' }, 'hf-look')) as unknown as { higgsfield: HfLookup } | null;
		if (!done) return;
		hf = done.higgsfield;
		hfChoice = hf.suggested?.id ?? hf.linked?.id ?? hf.projects[0]?.id ?? '';
		if (!hf.suggested) hfPicking = hf.projects.length > 0 && !!hfLinked;
	}
	async function linkHiggsfield(projectId: string) {
		const done = (await post({ action: 'higgsfield_link', project_id: projectId }, 'hf-link')) as unknown as { data: SeriesRecord; not_filed: number } | null;
		if (!done) return;
		hf = null; hfPicking = false;
		hfNote = `Linked to ${done.data.higgsfield?.project_name ?? 'the project'}. ${done.not_filed ? `${takes(done.not_filed)} not filed yet; filing them waits for your word.` : 'Every Higgsfield take is filed.'}`;
	}
	// Filing (#69): the not-filed count, then "File now" shows where they go and waits for a yes.
	type HfPreview = { not_filed: number; folders: Array<{ path: string; takes: number }>; new_folders: number };
	let hfPreview = $state<HfPreview | null>(null);
	let hfAsking = $state(false);
	async function loadPreview() {
		try {
			const response = await fetch(`/api/series/${series.series_id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'higgsfield_file_preview' }) });
			const body = await response.json();
			hfPreview = body.ok ? (body.preview as HfPreview) : null;
		} catch { hfPreview = null; }
	}
	$effect(() => { if (series.higgsfield?.project_id) void loadPreview(); else hfPreview = null; });
	async function fileNow() {
		if (!hfPreview) return;
		hfAsking = false; hfNote = null;
		const done = (await post({ action: 'higgsfield_file', expected_not_filed: hfPreview.not_filed }, 'hf-file')) as unknown as { filed: number; folders_made: number; failed: unknown[]; not_filed: number; stopped: string | null } | null;
		if (done) hfNote = `Filed ${takes(done.filed)}${done.folders_made ? `, ${done.folders_made} new folder${done.folders_made === 1 ? '' : 's'}` : ''}.${done.stopped ? ` ${done.stopped}.` : done.not_filed ? ` ${done.not_filed} still not filed; File now tries them again.` : ''}`;
		await loadPreview();
	}
	// #87: the show's clip bank (a project kept for shots that might be used); its takes file into one Clip bank folder.
	type BankOption = { project_id: string; title: string; code: string | null };
	let bankOptions = $state<BankOption[]>([]);
	async function loadBankOptions() {
		try {
			const response = await fetch(`/api/series/${series.series_id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'clip_bank_options' }) });
			const body = await response.json();
			if (body.ok) bankOptions = body.projects as BankOption[];
		} catch { bankOptions = []; }
	}
	$effect(() => { if (series.higgsfield?.project_id) void loadBankOptions(); });
	async function setClipBank(projectId: string) {
		const done = await post({ action: 'clip_bank', project_id: projectId || null }, 'bank');
		if (done) await loadPreview();
	}
	let confirming = $state(false);
	async function lock() {
		confirming = false;
		await post({ action: 'lock_codes' }, 'lock');
	}

	const scenesOf = (project: Project) => (project.series?.scenes ?? []).toSorted((a, b) => actRank(a.act) - actRank(b.act) || a.number - b.number);
	const codeFor = (pageId: string, groupId: string, current?: string) => drafts[pageId]?.[groupId] ?? current ?? '';
	function setDraft(pageId: string, groupId: string, value: string) {
		drafts = { ...drafts, [pageId]: { ...(drafts[pageId] ?? {}), [groupId]: value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3) } };
	}
	function shotRange(project: Project, groupId: string, scene: string) {
		const numbers = project.production.cards.filter((card) => card.group_id === groupId && card.shot_number).map((card) => card.shot_number!).sort((a, b) => a - b);
		if (!numbers.length || !series.show_code || !CODE_PATTERN.test(scene)) return '';
		const ep = episodeCode(project.series?.season ?? null, project.series?.episode_number ?? 0);
		const first = formatShotCode({ show: series.show_code, episode: ep, scene, shot: numbers[0] });
		return numbers.length === 1 ? first : `${first} … ${String(numbers.at(-1)).padStart(4, '0')} · ${numbers.length} shots`;
	}
	function problems(project: Project, pageId: string) {
		const scenes = scenesOf(project).map((scene) => ({ title: scene.title, code: codeFor(pageId, scene.group_id, scene.code) || null }));
		return codeProblems(series.show_code ?? null, scenes).filter((problem) => !/has no scene code/.test(problem));
	}
</script>

<div class="codes">
	<div class="row">
		<span class="cap">Shot codes</span>
		<input class="code" value={show} maxlength="3" aria-label="Show code" disabled={locked || busy || !!saving}
			oninput={(event) => (show = event.currentTarget.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3))}
			onkeydown={(event) => { if (event.key === 'Enter' && show.length === 3) saveShow(); }} />
		{#if !locked && show !== (series.show_code ?? '')}
			<button type="button" class="key accent" onclick={saveShow} disabled={show.length !== 3 || !!saving}>{saving === 'show' ? 'Saving…' : 'Save'}</button>
		{/if}
		<span class={['state', locked && 'locked']}>{locked ? `Locked ${new Date(series.codes_locked_at!).toLocaleDateString()}` : 'Editable until the first take is sent'}</span>
		<span class="grow"></span>
		<button type="button" class="link" onclick={() => (legend = !legend)} aria-expanded={legend}>Legend</button>
		<button type="button" class="key" onclick={() => (open = !open)} aria-expanded={open} disabled={imported.length === 0} title={imported.length ? 'Scene codes of the imported episodes' : 'Import an episode first'}>{open ? 'Hide scenes' : 'Scene codes'}</button>
		{#if !locked && !confirming}<button type="button" class="key" onclick={() => (confirming = true)} disabled={!series.show_code || !!saving}>{saving === 'lock' ? 'Locking…' : 'Lock'}</button>{/if}
	</div>
	{#if confirming}
		<div class="row confirm" role="alertdialog" aria-label="Lock the codes">
			<span>Lock the codes for {series.title}? The show code and every scene code stay as they are for good.</span>
			<button type="button" class="key accent" onclick={() => void lock()}>Lock for good</button>
			<button type="button" class="key" onclick={() => (confirming = false)}>Cancel</button>
		</div>
	{/if}

	{#if legend}
		<dl class="legend">
			<p class="example">{series.show_code ?? 'BLR'}_EP101_PAR_0020_v003</p>
			{#each CODE_LEGEND as item (item.part)}<div><dt>{item.part}</dt><dd>{item.means}</dd></div>{/each}
		</dl>
	{/if}

	{#if open}
		{#each imported as episode (episode.page_id)}
			{@const project = episodes[episode.page_id]}
			<div class="episode">
				<p class="title"><span class="ep">{episodeCode(project?.series?.season ?? episode.season, episode.number)}</span> {episode.title}</p>
				{#if !project}
					<p class="hint">Loading…</p>
				{:else}
					{@const rows = scenesOf(project)}
					{@const issues = problems(project, episode.page_id)}
					{@const missing = rows.some((scene) => !scene.code) || project.production.cards.some((card) => card.group_id && rows.some((s) => s.group_id === card.group_id) && !card.shot_number)}
					<div class="scenes">
						{#each rows as scene, i (scene.group_id)}
							<div class="scene">
								<span class="order">{sceneOrder(i)}</span>
								<input class="code" value={codeFor(episode.page_id, scene.group_id, scene.code)} maxlength="3" aria-label={`Scene code for ${scene.title}`} placeholder="—"
									disabled={locked || !!saving} oninput={(event) => setDraft(episode.page_id, scene.group_id, event.currentTarget.value)} />
								<span class="name" title={scene.title}>{scene.title}</span>
								<span class="range">{shotRange(project, scene.group_id, codeFor(episode.page_id, scene.group_id, scene.code))}</span>
							</div>
						{/each}
					</div>
					{#if issues.length}<ul class="issues">{#each issues as issue (issue)}<li>{issue}</li>{/each}</ul>{/if}
					{#if !locked && (missing || Object.keys(drafts[episode.page_id] ?? {}).length)}
						<button type="button" class="key accent" onclick={() => void saveEpisode(episode.page_id)} disabled={!!saving || issues.length > 0}>
							{saving === `episode:${episode.page_id}` ? 'Saving…' : missing ? 'Assign missing codes' : 'Save scene codes'}
						</button>
					{/if}
				{/if}
			</div>
		{/each}
	{/if}
	<!-- Review Room (V1S-275): the series' project and its locked folder tree -->
	<div class="row">
		<span class="cap">Review Room</span>
		<input class="field" value={roomProject} placeholder="Review Room project id" aria-label="Review Room project id for this series" disabled={!!saving}
			oninput={(event) => (roomProject = event.currentTarget.value.trim())} />
		<button type="button" class="key accent" onclick={() => void syncRoom()} disabled={!roomProject || !!saving} title="Create or rename this series' locked folders in Review Room (safe to repeat)">{saving === 'room' ? 'Syncing…' : series.review_room ? 'Sync folders' : 'Link and create folders'}</button>
		{#if series.review_room?.synced_at}<span class="state">{Object.keys(series.review_room.folders).length} folders · synced {new Date(series.review_room.synced_at).toLocaleString()}</span>{/if}
	</div>
	{#if roomNote}<p class="state" role="status">{roomNote}</p>{/if}
	<!-- Higgsfield project (ADR 0013): the operator makes it in the web app; the app finds and links it, never creates one -->
	<div class="row">
		<span class="cap">Higgsfield</span>
		{#if hfLinked}
			<span class="linked">{hfLinked.project_name ?? hfLinked.project_id}</span>
			<span class="state">{hfPreview ? (hfPreview.not_filed ? `${takes(hfPreview.not_filed)} not filed` : 'All filed') : `Linked ${new Date(hfLinked.linked_at).toLocaleDateString()}`}</span>
			{#if hfPreview?.not_filed && !hfAsking}<button type="button" class="key accent" onclick={() => (hfAsking = true)} disabled={!!saving} title="Show where they go first; nothing is written until you say yes">File now</button>{/if}
		{:else}
			<span class="state one" title={`Make “${series.title}” in the Higgsfield web app, keep it private, then Find project. Renders still go ahead; they are filed once it is linked.`}>No Higgsfield project linked · make “{series.title}”, keep it private</span>
		{/if}
		<button type="button" class="key" onclick={() => void findHiggsfield()} disabled={!!saving} title="List your Higgsfield projects and find this show's (reads only)">{saving === 'hf-look' ? 'Looking…' : hfLinked ? 'Change' : 'Find project'}</button>
	</div>
	{#if hfLinked}
		<div class="row">
			<span class="cap">Clip bank</span>
			<select class="field bank" value={series.clip_bank_project_id ?? ''} aria-label="The show's clip bank project" disabled={!!saving || !bankOptions.length}
				onchange={(event) => void setClipBank(event.currentTarget.value)}>
				<option value="">None</option>
				{#each bankOptions as option (option.project_id)}<option value={option.project_id}>{option.code ? `${option.code} · ` : ''}{option.title}</option>{/each}
			</select>
			<span class="state one" title="Its takes are filed into one Clip bank folder, not a folder of their own; a take a shot uses is filed with that shot.">{series.clip_bank_project_id ? 'Files into one Clip bank folder' : 'A project kept for shots you might use'}</span>
		</div>
	{/if}
	{#if hfAsking && hfPreview}
		<div class="filing" role="alertdialog" aria-label="File the takes">
			<p>File {takes(hfPreview.not_filed)} into <b>{hfLinked?.project_name ?? 'the project'}</b>? They are attached by job id; nothing is copied or charged.{hfPreview.new_folders ? ` ${hfPreview.new_folders} folder${hfPreview.new_folders === 1 ? '' : 's'} will be made.` : ''}</p>
			<ul>{#each hfPreview.folders as folder (folder.path)}<li><span class="path">{folder.path}</span><span class="count">{folder.takes}</span></li>{/each}</ul>
			<div class="row">
				<button type="button" class="key accent" onclick={() => void fileNow()} disabled={!!saving}>{saving === 'hf-file' ? 'Filing…' : `File ${hfPreview.not_filed}`}</button>
				<button type="button" class="key" onclick={() => (hfAsking = false)} disabled={!!saving}>Cancel</button>
			</div>
		</div>
	{/if}
	{#if hf}
		{#if hf.suggested && !hfPicking}
			<div class="row confirm" role="alertdialog" aria-label="Link the Higgsfield project">
				<span>Is <b>{hf.suggested.name}</b> the right one?</span>
				<button type="button" class="key accent" onclick={() => void linkHiggsfield(hf!.suggested!.id)} disabled={!!saving}>{saving === 'hf-link' ? 'Linking…' : 'Link'}</button>
				<button type="button" class="key" onclick={() => (hfPicking = true)} disabled={!!saving}>Pick another</button>
				<button type="button" class="key" onclick={() => (hf = null)} disabled={!!saving}>Cancel</button>
			</div>
		{:else if !hf.suggested && !hfPicking}
			<div class="row confirm" role="status">
				<span>No Higgsfield project is named <b>{hf.name}</b>. Make one in the Higgsfield web app with that name, keep it private, then look again.</span>
				<button type="button" class="key" onclick={() => void findHiggsfield()} disabled={!!saving}>Look again</button>
				{#if hf.projects.length}<button type="button" class="key" onclick={() => (hfPicking = true)} disabled={!!saving}>Pick another</button>{/if}
			</div>
		{:else}
			<div class="row confirm">
				<select class="field" bind:value={hfChoice} aria-label="Higgsfield project for this show" disabled={!!saving}>
					{#each hf.projects as project (project.id)}<option value={project.id}>{project.name || project.id}</option>{/each}
				</select>
				<button type="button" class="key accent" onclick={() => void linkHiggsfield(hfChoice)} disabled={!hfChoice || !!saving}>{saving === 'hf-link' ? 'Linking…' : 'Link'}</button>
				<button type="button" class="key" onclick={() => { hf = null; hfPicking = false; }} disabled={!!saving}>Cancel</button>
			</div>
		{/if}
		{#if hf.not_filed}<p class="state">{takes(hf.not_filed)} not filed yet.</p>{/if}
	{/if}
	{#if hfNote}<p class="state" role="status">{hfNote}</p>{/if}
	{#if error}<p class="error" role="alert">{error}</p>{/if}
</div>

<style>
	.codes { display: grid; gap: 10px; }
	.row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
	.grow { flex: 1; }
	.cap { color: var(--color-nr-dim); font: 10px var(--font-mono); letter-spacing: 0.1em; text-transform: uppercase; }
	.code { width: 52px; border: 0; border-radius: 4px; background: var(--color-raised); padding: 3px 6px; color: var(--color-nr-ink); font: 12px var(--font-mono); letter-spacing: 0.12em; text-align: center; outline: none; }
	.code:focus-visible { outline: 2px solid var(--color-teal); outline-offset: -1px; }
	.code:disabled { color: var(--color-nr-muted); opacity: 0.8; }
	.state { color: var(--color-nr-faint); font-size: 11px; }
	.field { min-width: 0; width: 240px; max-width: 100%; border: 0; border-radius: 4px; background: var(--color-raised); padding: 3px 8px; color: var(--color-nr-ink); font: 11.5px var(--font-mono); outline: none; }
	.field:focus-visible { outline: 2px solid var(--color-teal); outline-offset: -1px; }
	.confirm { border: 0; border-radius: 6px; background: var(--color-raised); padding: 8px 10px; color: var(--color-nr-text); font-size: 12px; }
	.state.locked { color: var(--color-nr-accent); }
	.state.one { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.linked { color: var(--color-nr-ink); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 240px; }
	.confirm b, .filing b { color: var(--color-nr-ink); font-weight: 400; }
	.filing { display: grid; gap: 8px; border-radius: 6px; background: var(--color-raised); padding: 8px 10px; color: var(--color-nr-text); font-size: 12px; }
	.filing ul { display: grid; gap: 2px; width: 100%; max-width: 320px; max-height: 180px; overflow-y: auto; }
	.filing li { display: flex; justify-content: space-between; gap: 12px; }
	.filing .path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 11.5px var(--font-mono); color: var(--color-nr-muted); }
	.filing .count { font: 11.5px var(--font-mono); color: var(--color-nr-ink); }
	select.field.bank { width: 260px; }
	select.field { appearance: none; height: 22px; padding: 0 24px 0 8px; font: 11.5px var(--font-sans, inherit);
		background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='5' viewBox='0 0 8 5'%3E%3Cpath d='M1 1l3 3 3-3' fill='none' stroke='%23a29e97' stroke-width='1.2'/%3E%3C/svg%3E");
		background-repeat: no-repeat; background-position: right 8px center; }
	.key { display: inline-flex; align-items: center; border: 0; border-radius: 4px; background: var(--color-control); padding: 0 9px; color: var(--color-ink-2); font: 9.5px/22px var(--font-mono); letter-spacing: 0.1em; text-transform: uppercase; white-space: nowrap; transition: background-color 140ms ease, color 140ms ease; }
	.key:hover:not(:disabled) { background: oklch(.26 .0039 70); color: var(--color-ink); }
	.key.accent { color: var(--color-teal); }
	.key:disabled { opacity: 0.4; }
	.link { border: 0; background: transparent; padding: 0; color: var(--color-nr-accent); font-size: 11.5px; text-decoration: underline; text-underline-offset: 2px; }
	.legend { display: grid; gap: 4px; border: 0; border-radius: 6px; background: var(--color-panel); padding: 10px 12px; font-size: 11.5px; }
	.legend .example { color: var(--color-nr-ink); font: 13px var(--font-mono); letter-spacing: 0.04em; margin-bottom: 4px; }
	.legend div { display: grid; grid-template-columns: 130px minmax(0, 1fr); gap: 10px; }
	.legend dt { color: var(--color-nr-accent); font-family: var(--font-mono); }
	.legend dd { color: var(--color-nr-muted); }
	.episode { display: grid; gap: 6px; border: 0; border-radius: 6px; background: var(--color-panel); padding: 10px 12px; justify-items: start; }
	.title { color: var(--color-nr-ink); font-size: 12.5px; }
	.ep { color: var(--color-teal); font: 11.5px var(--font-mono); margin-right: 6px; }
	.scenes { display: grid; gap: 3px; width: 100%; }
	.scene { display: grid; grid-template-columns: 30px 52px minmax(0, 1fr) minmax(0, auto); align-items: center; column-gap: 10px; }
	.order { color: var(--color-nr-faint); font: 11px var(--font-mono); }
	.name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-nr-text); font-size: 12px; }
	.range { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-nr-dim); font: 11px var(--font-mono); }
	.hint { color: var(--color-nr-faint); font-size: 11px; }
	.issues, .error { color: var(--color-nr-danger-text); font-size: 11.5px; }
	@media (max-width: 640px) {
		.legend div { grid-template-columns: 90px minmax(0, 1fr); }
		.scene { grid-template-columns: 26px 46px minmax(0, 1fr); }
		.range { grid-column: 3; }
	}
</style>

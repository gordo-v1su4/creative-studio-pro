<script lang="ts">
	import { referenceImageUrl } from '$lib/media/reference-images';
	import type { Project } from '$lib/domain/schemas';
	import type { PrepEntry, PrepState, ReferenceSpec, UnsentSheet } from '$lib/domain/prep';
	import { factsGaps, handOffLine, identityGaps, notesOf, prepStage } from '$lib/domain/prep';
	import type { StillApproval } from '$lib/domain/stills';
	import type { ImageModelId } from '$lib/domain/image-models';
	import ImageModelPicker from './ImageModelPicker.svelte';
	import SheetTemplateFields from './SheetTemplateFields.svelte';
	import StillApprovalCard from './StillApprovalCard.svelte';
	import Pick from './controls/Pick.svelte';
	import { seriesIdOf } from '$lib/domain/drift';
	import type { Standing } from '$lib/domain/drift-standing';
	import { agentWork } from '$lib/ui/story/agent-work.svelte';
	import PrepCard from './prep/PrepCard.svelte';
	import OpenReference from './prep/OpenReference.svelte';
	import { boxesOf, bringIntoView, slideFrom } from './grow-in-place';
	import { prepList } from './prep/prep-list.svelte';
	import JoinedDropdown from './shell/JoinedDropdown.svelte';
	import { PREP_KINDS, cardCode, cardFacts, kindCount, kindInfo, listedReferences, waitingFacts } from '$lib/domain/prep-cards';
	import { tick, untrack } from 'svelte';
	import type { PrepKind } from '$lib/domain/prep';
	import type { Found, IntakeImage } from '$lib/domain/intake-schema';
	import { sameName } from '$lib/domain/prep';
	import { dropLabel, dropMeaning, type DropMeaning, type DropTarget, type Dragged } from '$lib/domain/drops';
	import { droppedFiles } from './dropped-files';
	import { mediaKind } from '$lib/domain/media';

	/**
	 * Prep (V1S-374): the references an episode needs, as a dependency graph per entry — source images →
	 * facts → prompt (one pass from the skill and the images) → price card → reference → the scenes that use it. Characters first, then
	 * locations, then props added by name. Every sheet goes through the approval card; a finished one lands in
	 * the series' References drawer.
	 */
	let { project, onUpdated, onContinue }: {
		project: Project;
		onUpdated: (project: Project) => void;
		onContinue?: () => void;
	} = $props();
	// Which kind shows, the selected card, the open reference: shared with the left column's list (Prep look 3).
	const list = prepList;
	$effect(() => { if (list.projectId !== project.project_id) list.reset(project.project_id); });

	type View = { entry: PrepEntry; state: PrepState; template: string; current: { url: string } | null; versions: Array<{ id: string; name?: string; url: string; made_at: string; outside: boolean; current: boolean; removed?: boolean }> };
	let items = $state<View[]>([]);
	let spent = $state(0);
	/** #125: landed sheets that are not in Review Room (ADR 0012: shown, never silent). */
	let unsent = $state<UnsentSheet[]>([]);
	let unsentOpen = $state(false);
	let unsentButton = $state<HTMLButtonElement>();
	let loading = $state(true);
	let error = $state<string | null>(null);
	let entryErrors = $state<Record<string, string>>({});
	let factsStarted = $state<Record<string, number>>({});
	let factsStatus = $state<Record<string, string>>({});
	let busy = $state<Record<string, string>>({});
	let approvals = $state<Record<string, StillApproval>>({});
	let comparisonErrors = $state<Record<string, string>>({});
	type Identity = NonNullable<ReferenceSpec['identity']>;
	type Draft = { from: string; notes: string; identity: Identity; owned_element: string; colour_name: string; colour_hex: string; powers: string; ownership_lock: string };
	let drafts = $state<Record<string, Draft>>({});
	const emptyIdentity = (): Identity => ({ sex: '', age: null, height_cm: null, build: '', face: '', eyes: '', hair: '', marks: '' });
	let promptDrafts = $state<Record<string, string>>({});
	let sheetDirty = $state<Record<string, boolean>>({});
	/** The earlier project whose references this one reuses (read in place, never copied), and the choice to change it. */
	let referenceProject = $state<{ project_id: string; title: string } | null>(null);
	let choosingReference = $state(false);
	let referenceBusy = $state(false);
	let projectList = $state<Array<{ project_id: string; title: string; archived_at?: string | null }>>([]);
	const NO_REFERENCE = '__none__';
	const referenceOptions = $derived([
		{ value: NO_REFERENCE, label: 'No reference project', hint: 'only this project' },
		...projectList.filter((other) => other.project_id !== project.project_id && (!other.archived_at || other.project_id === referenceProject?.project_id)).map((other) => ({ value: other.project_id, label: other.title, hint: other.archived_at ? 'archived' : '' }))
	]);
	async function openReferenceChoice() {
		choosingReference = true;
		if (projectList.length) return;
		try { projectList = (await (await fetch('/api/projects')).json()).projects ?? []; }
		catch { error = 'Could not load the project list'; }
	}
	async function setReferenceProject(id: string) {
		const plan = project.production.story_plan;
		if (!plan) return;
		referenceBusy = true; error = null;
		try {
			const { prep_source_project_id: _old, ...rest } = $state.snapshot(plan);
			const next = id === NO_REFERENCE ? rest : { ...rest, prep_source_project_id: id };
			const body = await (await fetch(`/api/projects/${project.project_id}/plan`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'save', expected_version: project.version, plan: next }) })).json();
			if (!body.ok) throw new Error(body.error?.message ?? 'Could not change the reference project');
			onUpdated(body.data);
			choosingReference = false;
		} catch (cause) { error = cause instanceof Error ? cause.message : 'Could not change the reference project'; }
		finally { referenceBusy = false; }
	}
	/**
	 * Drift 09 (GitHub #37 / V1S-513, ADR 0012): opening Prep runs the drift check, once per project opened and never
	 * on a timer (if the Agent is busy, as soon as it is free). Its findings go to the Agent's chat; here each entry
	 * shows where it stands, with the "only in this project" count.
	 */
	let checkedFor: string | null = null;
	$effect(() => {
		const id = project.project_id;
		if (checkedFor === id || agentWork.busy !== null || !seriesIdOf(project)) return;
		checkedFor = id;
		void agentWork.checkDrift(project);
	});
	const standing = $derived(agentWork.standing?.project_id === project.project_id ? agentWork.standing : null);
	const standingOf = $derived(new Map(standing?.entries.map((entry) => [entry.key, entry.standing]) ?? []));
	const STANDING: Record<Standing, string> = { in_review_room: 'In Review Room', waiting_for_picture: 'Waiting for a picture', missing_from_notion: 'Missing from Notion' };
	const standingCount = (which: Standing) => standing?.entries.filter((entry) => entry.standing === which).length ?? 0;
	/** The picture shown big (click any picture; Esc or a click closes it). */
	let zoom = $state<{ src: string; alt: string } | null>(null);

	const base = $derived(`/api/projects/${project.project_id}/prep`);

	// --- The grid (Prep look 2, GitHub #57 / V1S-535): a work bar, then the cards, which scroll on their own.
	type Intake = { images: IntakeImage[]; counts: { total: number; sorted: number; unplaced: number }; found: Found[] };
	const NO_INTAKE: Intake = { images: [], counts: { total: 0, sorted: 0, unplaced: 0 }, found: [] };
	/** Images dropped on the page and not accepted yet, each with where it is proposed to go. */
	let intake = $state<Intake>(NO_INTAKE);
	const ofKind = (which: PrepKind) => items.filter((item) => item.entry.kind === which);
	// The left column's list (Prep look 3) shows these references, and a row picked there scrolls its card into view.
	$effect(() => { if (list.projectId === project.project_id) list.refs = listedReferences(items); });
	$effect(() => {
		const to = list.scrollTo;
		if (!to) return;
		void tick().then(() => document.querySelector(`.prep [data-ref="${CSS.escape(to.key)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
	});
	// --- An open reference (Prep look 4, GitHub #59 / V1S-537): double-click or Enter grows its card in place to a
	// block about four columns wide, the next cards fill the space beside it and the earlier ones stay put, all sliding
	// there over 260ms (Shots look 7's grow). Esc or another double-click shrinks it. The list (Prep look 3) and the
	// grid both set `list.openKey`; the block follows it here so every change slides.
	let blockKey = $state<string | null>(null);
	const blockItem = $derived(blockKey ? (items.find((item) => item.entry.key === blockKey) ?? null) : null);
	/** The reference's sheet page (making a sheet and its inputs), opened from the block; the grid comes back after it. */
	let workKey = $state<string | null>(null);
	const workItem = $derived(workKey ? (items.find((item) => item.entry.key === workKey) ?? null) : null);
	let gridBox = $state<HTMLElement | null>(null);
	let gridWidth = $state(0);
	let gridHeight = $state(0);
	const GAP = 6, MIN_CARD = 220, DETAILS = 250;
	const columns = $derived(Math.max(1, Math.floor((gridWidth - 16 + GAP) / (MIN_CARD + GAP))));
	const blockSpan = $derived(Math.min(4, columns));
	/** Fewer than three columns (a phone): the block takes the full width and stacks. */
	const stacked = $derived(columns < 3);
	/** Measured on the block: its left column's height besides the picture. */
	let blockRest = $state(120);
	let blockRows = $state(3);
	/** The open picture: its columns' width less the details, or narrower so the whole block fits the grid's height. */
	const pictureWidth = $derived.by(() => {
		const column = (gridWidth - 16 - (columns - 1) * GAP) / columns;
		const room = blockSpan * column + (blockSpan - 1) * GAP - 12 - 16 - DETAILS;
		const fit = gridHeight - 18 - 12 - (list.scope === 'all' ? 44 : 0) - blockRest;
		return Math.floor(Math.max(Math.min(room, 200), Math.min(room, (fit * 16) / 9)));
	});
	const cardsOnGrid = () => [...(gridBox?.querySelectorAll<HTMLElement>('[data-ref]') ?? [])];
	/** Measures the block and gives it the rows its height covers, so the cards beside it pack tight. */
	async function settleBlock() {
		await tick();
		// Read now, not when the resize observer reports: the list may have just folded (snapped, see `sizing`).
		if (gridBox && (gridBox.clientWidth !== gridWidth || gridBox.clientHeight !== gridHeight)) { gridWidth = gridBox.clientWidth; gridHeight = gridBox.clientHeight; await tick(); }
		const block = gridBox?.querySelector<HTMLElement>('.open');
		if (!block) return;
		const left = block.querySelector<HTMLElement>('.left'), frame = block.querySelector<HTMLElement>('.frame');
		const rest = (left?.offsetHeight ?? 0) - (frame?.offsetHeight ?? 0);
		if (Math.abs(rest - blockRest) > 1) { blockRest = rest; await tick(); }
		const other = gridBox?.querySelector<HTMLElement>('[data-ref]:not(.open)');
		blockRows = other && !stacked ? Math.max(1, Math.ceil((block.offsetHeight + GAP) / (other.offsetHeight + GAP))) : 1;
		await tick();
	}
	/** Set for the moment the block lays out, so the shell's columns (the list folding) snap instead of sliding under it. */
	let sizing = $state(false);
	/** Opens, shrinks or moves the block and slides every card from where it was to where it lands. */
	async function moveBlock(to: string | null) {
		const keyOf = (card: HTMLElement) => card.dataset.ref;
		const before = boxesOf(cardsOnGrid(), keyOf);
		sizing = true;
		blockKey = to;
		await settleBlock();
		slideFrom(before, cardsOnGrid(), keyOf);
		requestAnimationFrame(() => (sizing = false));
		const block = gridBox?.querySelector<HTMLElement>('.open');
		if (block && gridBox) {
			if (!block.contains(document.activeElement)) block.focus({ preventScroll: true });
			bringIntoView(gridBox, block, list.scope === 'all' ? 44 : 8);
		}
	}
	$effect(() => { const to = list.openKey; if (to !== untrack(() => blockKey)) untrack(() => void moveBlock(to)); });
	// The block shrinks, without moving anything, when its reference leaves the grid (another kind, removed).
	$effect(() => {
		const key = blockKey;
		if (!key || loading) return;
		const there = items.some((item) => item.entry.key === key && (list.scope === 'all' || item.entry.kind === list.kind));
		if (!there) untrack(() => { blockKey = null; list.openKey = null; });
	});
	// The grid's size changes the open picture's, so its rows are measured again.
	$effect(() => { void gridWidth; void gridHeight; void list.scope; if (blockKey) untrack(() => void settleBlock()); });

	/** A version uploaded from the block: saved beside the others, used only on "Use this". */
	async function addVersions(key: string, files: File[]) {
		for (const [index, file] of files.entries()) {
			const form = new FormData();
			form.set('action', 'attach'); form.set('key', key); form.set('file', file); form.set('use', '0');
			if (!(await call(key, `Adding ${index + 1}/${files.length}: ${file.name}…`, form))) break;
		}
	}
	/** "Remove reference…", once confirmed: Notion's References page to Notion's Trash, then the series and Prep. */
	async function removeEntry(key: string) {
		if (!(await call(key, 'Removing…', { action: 'remove_entry', key }))) return;
		if (list.selectedKey === key) list.selectedKey = null;
		list.openKey = null;
		void agentWork.recheck(project);
	}
	let kindOpen = $state(false);
	let kindButton = $state<HTMLButtonElement>();
	let addOpen = $state(false);
	let addButton = $state<HTMLButtonElement>();
	/** The kind being added from the Add reference menu, once one is chosen; then the menu asks for its name. */
	let adding = $state<PrepKind | null>(null);
	let addName = $state('');
	/** Add reference: Notion's References first (Drift 02), then the Prep entry; its card is selected. */
	async function addNamed() {
		const which = adding, name = addName.trim();
		if (!which || !name) return;
		const body = await call('add-reference', 'Adding…', { action: 'add_entry', kind: which, name });
		if (!body) return;
		addOpen = false; adding = null; addName = '';
		list.kind = which; list.scope = 'kind';
		list.selectedKey = items.find((item) => item.entry.kind === which && item.entry.name === name)?.entry.key ?? list.selectedKey;
		void agentWork.recheck(project);
	}

	// --- Found in the story (Prep look 5, GitHub #60 / V1S-538): what the story names that has no reference yet, on
	// one line under the work bar. Clicking one (or "Add all") opens a one-line confirm, since adding writes Notion's
	// References first (Drift 02); the new reference gets its code at once and a "Needs a sheet" card.
	let foundOpen = $state(false);
	let foundTrigger = $state<HTMLElement>();
	/** What the open confirm adds: one found item, or all of them. */
	let foundPick = $state<Found | 'all' | null>(null);
	function pickFound(pick: Found | 'all', trigger: HTMLElement) {
		const same = foundOpen && foundPick !== null && (pick === 'all' ? foundPick === 'all' : foundPick !== 'all' && foundPick.kind === pick.kind && foundPick.name === pick.name);
		foundPick = pick; foundTrigger = trigger; foundOpen = !same;
	}
	async function addFound() {
		const pick = foundPick;
		if (!pick) return;
		const adding = pick === 'all' ? intake.found : [pick];
		const body = await call('found', adding.length === 1 ? 'Adding…' : `Adding ${adding.length}…`, { action: 'add_found', items: adding.map(({ kind, name }) => ({ kind, name })) });
		foundOpen = false;
		// "Add all" stops at the first refusal; the ones added before it show after a reload, with the refusal kept.
		if (!body) { const message = error; if (adding.length > 1) { await load(); error = message; } return; }
		if (pick !== 'all') {
			list.kind = pick.kind; list.scope = 'kind';
			list.selectedKey = items.find((item) => item.entry.kind === pick.kind && sameName(item.entry.name, pick.name))?.entry.key ?? list.selectedKey;
		}
		void agentWork.recheck(project);
	}

	// Dropping: pictures on a card are its source images; anywhere else they are taken in to be sorted. An image
	// waiting in intake is placed by dropping it on a card, or left unsorted by dropping it on open space.
	const INTAKE_DRAG = 'application/x-csp-intake';
	let dropHint = $state<string | null>(null);
	let dropKey = $state<string | null>(null);
	const NO_CONTEXT = { groupOf: () => null };
	function dropOf(event: DragEvent): { meaning: DropMeaning; key: string | null } | null {
		const types = event.dataTransfer?.types ?? [];
		const dragged: Dragged | null = types.includes(INTAKE_DRAG) ? { kind: 'intake', imageIds: ['…'] } : types.includes('Files') ? { kind: 'files' } : null;
		if (!dragged) return null;
		const key = (event.target as Element | null)?.closest('[data-ref]')?.getAttribute('data-ref') ?? null;
		const onRef = key && items.some((item) => item.entry.key === key) ? key : null;
		const target: DropTarget = onRef ? { kind: 'reference', referenceId: onRef } : { kind: 'intake' };
		return { meaning: dropMeaning(dragged, target, NO_CONTEXT), key: onRef };
	}
	function workDragOver(event: DragEvent) {
		const drop = dropOf(event);
		if (!drop) return;
		event.preventDefault();
		dropKey = drop.key;
		const name = drop.key ? items.find((item) => item.entry.key === drop.key)?.entry.name : undefined;
		dropHint = drop.meaning.kind === 'source-image' && name ? `Drop to add to ${name}` : dropLabel(drop.meaning, {});
	}
	async function workDrop(event: DragEvent) {
		const drop = dropOf(event);
		dropHint = null; dropKey = null;
		if (!drop) return;
		event.preventDefault();
		const moved = event.dataTransfer?.getData(INTAKE_DRAG);
		if (moved) {
			if (drop.meaning.kind === 'source-image') await call('intake', 'Placing…', { action: 'place_intake', ids: [moved], target: { key: drop.meaning.referenceId } });
			else if (drop.meaning.kind === 'unplace') await call('intake', 'Placing…', { action: 'place_intake', ids: [moved], target: { kind: 'unplaced' } });
			return;
		}
		const files = (await droppedFiles(event.dataTransfer)).filter((file) => mediaKind(file.name) === 'image');
		if (!files.length) { error = 'Only pictures can be dropped in Prep'; return; }
		if (drop.meaning.kind === 'source-image') { await send(drop.meaning.referenceId, 'source', files); return; }
		// Taken in one at a time; each is placed by its file name where it can be, and waits for Accept.
		for (const [index, file] of files.entries()) {
			const form = new FormData();
			form.set('action', 'intake'); form.set('file', file);
			if (!(await call('intake', `Taking in ${index + 1}/${files.length}: ${file.name}…`, form))) break;
		}
	}


	function take(body: { data?: { items: View[]; episode_spent: number; reference_project?: { project_id: string; title: string } | null; intake?: Intake; not_in_review_room?: UnsentSheet[] } | null; project?: Project }) {
		if (body.data) { items = body.data.items; spent = body.data.episode_spent; referenceProject = body.data.reference_project ?? null; intake = body.data.intake ?? NO_INTAKE; unsent = body.data.not_in_review_room ?? []; }
		if (body.project) onUpdated(body.project);
		for (const item of items) {
			const s = item.state.spec;
			// A spec that changed on the server (drafted, filled, saved) replaces the local draft.
			if (s && drafts[item.entry.key]?.from !== JSON.stringify(s)) drafts[item.entry.key] = { from: JSON.stringify(s), notes: notesOf(s), identity: { ...emptyIdentity(), ...(s.identity ?? {}) }, owned_element: s.owned_element ?? '', colour_name: s.owned_colour?.name ?? '', colour_hex: s.owned_colour?.hex ?? '', powers: (s.powers ?? []).join(', '), ownership_lock: s.ownership_lock ?? '' };
			if (!item.state.spec) delete drafts[item.entry.key];
			if (item.state.prompt !== null && promptDrafts[item.entry.key] === undefined) promptDrafts[item.entry.key] = item.state.prompt;
			if (item.state.prompt === null) delete promptDrafts[item.entry.key];
		}
	}

	async function load() {
		loading = true; error = null;
		try {
			const body = await (await fetch(base)).json();
			if (!body.ok) throw new Error(body.error?.message ?? 'Prep could not load');
			take(body);
		} catch (cause) { error = cause instanceof Error ? cause.message : 'Prep could not load'; }
		finally { loading = false; }
	}
	$effect(() => { void project.project_id; void project.production.story_plan?.prep_source_project_id; void load().then(() => { for (const item of items) if (item.state.job) void watch(item.entry.key); }); });

	async function call(key: string, label: string, payload: Record<string, unknown> | FormData) {
		busy[key] = label; error = null; delete entryErrors[key];
		try {
			const init: RequestInit = payload instanceof FormData ? { method: 'POST', body: payload } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) };
			const body = await (await fetch(base, init)).json();
			if (!body.ok) throw new Error([body.error?.message, ...(body.error?.reasons ?? [])].filter(Boolean).join(' — '));
			take(body);
			return body;
		} catch (cause) { error = cause instanceof Error ? cause.message : 'That did not work'; entryErrors[key] = error; return null; }
		finally { delete busy[key]; }
	}

	async function draftFacts(key: string) {
		factsStarted[key] = Date.now(); delete factsStatus[key];
		try {
			const body = await call(key, 'The Agent is drafting the facts…', { action: 'draft_spec', key });
			if (body) {
				const spec = items.find(item => item.entry.key === key)?.state.spec;
				if (!spec) entryErrors[key] = 'The request finished without saved facts. Please retry; no draft was accepted.';
				else factsStatus[key] = 'Facts returned and saved. Review the fields below.';
			}
		} finally { delete factsStarted[key]; }
	}

	const upload = async (key: string, action: 'source' | 'attach', input: HTMLInputElement) => {
		const files = Array.from(input.files ?? []);
		input.value = '';
		await send(key, action, files);
	};
	async function send(key: string, action: 'source' | 'attach', files: File[]) {
		for (const [index, file] of files.entries()) {
			const form = new FormData();
			form.set('action', action); form.set('key', key); form.set('file', file);
			const result = await call(key, `${action === 'source' ? 'Adding' : 'Attaching'} ${index + 1}/${files.length}: ${file.name}…`, form);
			if (!result) {
				const message = error;
				await load();
				error = `${file.name}: ${message ?? 'Upload failed'}. Remaining files were not uploaded.`;
				break;
			}
		}
	}
	const specOf = (item: View): ReferenceSpec => {
		const d = drafts[item.entry.key];
		const base = { name: item.entry.name, kind: item.entry.kind, template: item.template as ReferenceSpec['template'], notes: d.notes, description: '', must_hold: [], from_sources: '', owned_element: d.owned_element, powers: d.powers.split(',').map((p) => p.trim()).filter(Boolean), ownership_lock: d.ownership_lock };
		return item.entry.kind === 'character' ? { ...base, identity: d.identity, owned_colour: { name: d.colour_name, hex: d.colour_hex } } : base;
	};
	/** Write the prompt: the facts as typed are saved first, so the writer reads what is on screen. */
	async function writePrompt(item: View) {
		const key = item.entry.key;
		if (item.state.workflow?.stage === 'sheet') { await call(key, 'Filling the fixed template…', { action: 'write_prompt', key }); return; }
		if (drafts[key] && drafts[key].from !== JSON.stringify(specOf(item)) && !(await call(key, 'Saving…', { action: 'save_spec', key, spec: specOf(item), approve: false }))) return;
		await call(key, 'The Agent is looking at the images and writing…', { action: 'write_prompt', key });
	}
	async function quote(key: string) {
		delete approvals[key];
		const body = await call(key, 'Pricing…', { action: 'quote', key });
		if (body?.approval) approvals[key] = body.approval as StillApproval;
	}
	async function changeModel(key: string, model: ImageModelId) {
		delete approvals[key];
		await call(key, 'Saving model…', { action: 'set_image_model', key, model });
	}
	async function compare(item: View, sourceUrl: string) {
		const key = item.entry.key;
		delete comparisonErrors[key];
		const body = await call(key, 'Preparing original comparison…', { action: 'scale_check', key, source_url: sourceUrl });
		if (!body) {
			comparisonErrors[key] = error ?? 'The comparison could not be prepared. Try a front full-body source on a plain background.';
			return;
		}
		const scale = items.find((entry) => entry.entry.key === key)?.state.result?.scale;
		if (scale?.method === 'original-front-v1') zoom = { src: scale.overlay_url, alt: `${item.entry.name}: original cutout, generated front, and original at 50% opacity. Same body width; feet aligned; uniform scaling only.` };
	}
	/** One sheet's trip to Higgsfield, shown until it comes back (the busy label only covers a single request). */
	type JobStatus = { phase: 'sending' | 'making' | 'returned' | 'failed'; job_id?: string; since: number; checked?: number; message?: string };
	let jobs = $state<Record<string, JobStatus>>({});
	let now = $state(Date.now());
	$effect(() => { const tick = setInterval(() => (now = Date.now()), 1000); return () => clearInterval(tick); });
	const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

	async function make(key: string, approval: StillApproval) {
		// The card goes away at once so a second press can never send twice; a failed send asks for a fresh price.
		delete approvals[key];
		jobs[key] = { phase: 'sending', since: Date.now() };
		const sent = await call(key, 'Sending to Higgsfield…', { action: 'send', key, approval_key: approval.approval_key, confirmed_credits: approval.credits ?? 0 });
		if (!sent) { jobs[key] = { phase: 'failed', since: Date.now(), message: error ?? 'The send did not go through' }; return; }
		jobs[key] = { phase: 'making', job_id: sent.job_id, since: Date.now() };
		await watch(key);
	}
	/** Check a sent sheet every 10 s until it lands (also picks up a job still making after a reload). */
	const watching = new Set<string>();
	async function watch(key: string) {
		if (watching.has(key)) return;
		watching.add(key);
		try { await poll(key); } finally { watching.delete(key); }
	}
	/** False once Prep closes: its checks stop (the job's state is read again when Prep opens). */
	let alive = true;
	$effect(() => () => { alive = false; });
	async function poll(key: string) {
		const item = items.find((entry) => entry.entry.key === key);
		if (!jobs[key] || jobs[key].phase !== 'making') jobs[key] = { phase: 'making', job_id: item?.state.job?.job_id, since: item?.state.job ? Date.parse(item.state.job.sent_at) : Date.now() };
		// The checks belong to this project: after a switch they stop rather than ask the next project's Prep.
		const projectId = project.project_id;
		for (let tries = 0; tries < 90; tries++) {
			await new Promise((done) => setTimeout(done, 10_000));
			if (!alive || project.project_id !== projectId) return;
			const settled = await call(key, 'Checking Higgsfield…', { action: 'settle', key });
			if (!settled) { jobs[key] = { ...jobs[key], phase: 'failed', message: error ?? 'Higgsfield did not return the sheet' }; return; }
			if (!settled.pending) { jobs[key] = { ...jobs[key], phase: 'returned', since: Date.now() }; return; }
			jobs[key] = { ...jobs[key], checked: Date.now() };
		}
		jobs[key] = { ...jobs[key], phase: 'failed', message: 'Still not back after 15 minutes; reload the page to keep checking' };
	}
	const stageLabel: Record<ReturnType<typeof prepStage>, string> = { sources: 'Needs facts', spec: 'Write the prompt', prompt: 'Ready to price', sent: 'Making', made: 'Made' };
</script>

<svelte:window onkeydown={(event) => { if (event.key !== 'Escape') return; if (zoom) zoom = null; else if (workKey) workKey = null; else if (list.openKey) list.openKey = null; }} />
{#snippet card(item: View)}
	{#if blockKey === item.entry.key}
		{@const key = item.entry.key}
		<OpenReference entry={item.entry} prep={item.state} versions={item.versions} facts={cardFacts(item)} span={blockSpan} rows={blockRows} {pictureWidth} {stacked} busy={busy[key]}
			onclose={() => (list.openKey = null)}
			onuse={(id) => void call(key, 'Using it…', { action: 'use_version', key, version_id: id })}
			onaside={(id, aside) => void call(key, aside ? 'Setting aside…' : 'Restoring…', { action: 'set_version_removed', key, version_id: id, removed: aside })}
			onupload={(files) => void addVersions(key, files)}
			onwork={() => (workKey = key)}
			onremove={() => void removeEntry(key)}
			onzoom={(src, alt) => (zoom = { src, alt })} />
	{:else}
	<PrepCard facts={cardFacts(item)} selected={list.selectedKey === item.entry.key} dropTarget={dropKey === item.entry.key} onselect={() => (list.selectedKey = item.entry.key)} onopen={() => { list.selectedKey = item.entry.key; list.openKey = list.openKey === item.entry.key ? null : item.entry.key; }} />
	{/if}
{/snippet}
{#if zoom}
	<button type="button" class="zoom" onclick={() => (zoom = null)} aria-label="Close the big picture">
		<img src={zoom.src} alt={zoom.alt} />
		<span class="zoom-cap">{zoom.alt} · click or Esc to close</span>
	</button>
{/if}
<section class="prep" data-sizing={sizing ? '' : undefined} aria-label="Prep">
{#if !workItem}
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div class="work" ondragover={workDragOver} ondragleave={(event) => { if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) { dropHint = null; dropKey = null; } }} ondrop={workDrop}>
		<!-- The work bar: one quiet line. Dropping pictures anywhere on the page takes them in for sorting. -->
		<div class="workbar">
			{#if list.scope === 'kind'}
				<button type="button" class="kindpick" bind:this={kindButton} aria-haspopup="menu" aria-expanded={kindOpen} onclick={() => (kindOpen = !kindOpen)} title="Show another kind">
					<span class="sc">{kindInfo(list.kind).code}</span><span class="ttl">{kindInfo(list.kind).label}</span><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 4l2.5 2.5L7.5 4" /></svg>
				</button>
				<JoinedDropdown bind:open={kindOpen} trigger={kindButton} width={200} label="Kind">
					<div class="jm">
						{#each PREP_KINDS as one (one.kind)}
							<button type="button" class="jm-item" role="menuitemradio" aria-checked={one.kind === list.kind} onclick={() => { list.kind = one.kind; kindOpen = false; }}><span class="kc">{one.code}</span><span>{one.label}</span><span class="kn">{ofKind(one.kind).length}</span></button>
						{/each}
					</div>
				</JoinedDropdown>
				<span class="ct">{kindCount(ofKind(list.kind))}</span>
			{:else}
				<span class="sc">All references</span><span class="ct">{kindCount(items)}</span>
			{/if}
			<span class="grow"></span>
			{#if unsent.length}
				<button type="button" class="tg unsent" bind:this={unsentButton} aria-haspopup="menu" aria-expanded={unsentOpen} onclick={() => (unsentOpen = !unsentOpen)} title="Sheets made here that are not in Review Room"><span class="wide">{unsent.length} {unsent.length === 1 ? 'sheet' : 'sheets'} not in Review Room</span><span class="narrow">{unsent.length} not in RR</span></button>
				<JoinedDropdown bind:open={unsentOpen} trigger={unsentButton} width={300} align="end" label="Not in Review Room">
					<div class="jm">
						<p class="jm-head cp">Not in Review Room · {unsent.length}</p>
						{#each unsent as sheet (sheet.key)}
							<div class="unsent-row">
								<button type="button" class="jm-item" role="menuitem" onclick={() => { list.scope = 'all'; list.selectedKey = sheet.key; list.openKey = sheet.key; unsentOpen = false; }}><span class="kc">{kindInfo(sheet.kind).code}</span><span>{sheet.name}</span><span class="kn">{sheet.reason === 'not_sent' ? 'not sent' : 'gone there'}</span></button>
								<button type="button" class="tg" disabled={!!busy[`unsent:${sheet.key}`]} onclick={() => void call(`unsent:${sheet.key}`, 'Sending…', { action: 'send_sheet', key: sheet.key })}>{busy[`unsent:${sheet.key}`] ? 'Sending…' : 'Send'}</button>
							</div>
						{/each}
						<p class="jm-note">Send puts the sheet made here in Review Room as it is; nothing is rendered. A sheet under 2K is remade instead.</p>
					</div>
				</JoinedDropdown>
			{/if}
			<div class="seg" role="group" aria-label="Show">
				<button type="button" class="tg" aria-pressed={list.scope === 'kind'} onclick={() => (list.scope = 'kind')}>Kind</button>
				<button type="button" class="tg" aria-pressed={list.scope === 'all'} onclick={() => (list.scope = 'all')}>All</button>
			</div>
			<button type="button" class="tg add" bind:this={addButton} aria-haspopup="menu" aria-expanded={addOpen} onclick={() => { addOpen = !addOpen; adding = null; }}><span aria-hidden="true">+</span><span class="lbl">Add reference</span><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 4l2.5 2.5L7.5 4" /></svg></button>
			<JoinedDropdown bind:open={addOpen} trigger={addButton} width={260} align="end" label="Add reference">
				<div class="jm">
					{#if adding}
						<p class="jm-head cp">New {kindInfo(adding).singular.toLowerCase()}</p>
						<form class="name-row" onsubmit={(event) => { event.preventDefault(); void addNamed(); }}>
							<!-- svelte-ignore a11y_autofocus -->
							<input bind:value={addName} placeholder="Its exact name" aria-label={`New ${kindInfo(adding).singular.toLowerCase()} name`} maxlength="200" autofocus />
							<button type="submit" class="key go" disabled={!addName.trim() || !!busy['add-reference']}>Add</button>
						</form>
						<p class="jm-note">Goes to Notion's References first, then gets its code and a "Needs a sheet" card.</p>
					{:else}
						<p class="jm-head cp">Add a reference</p>
						{#each PREP_KINDS as one (one.kind)}
							<button type="button" class="jm-item" role="menuitem" onclick={() => { adding = one.kind; addName = ''; }}><span>{one.singular}…</span></button>
						{/each}
						<p class="jm-note">Or drop sheets anywhere on this page; the Agent sorts them by kind. New references go to Notion first.</p>
					{/if}
				</div>
			</JoinedDropdown>
		</div>
		{#if intake.found.length}
			<!-- Found in the story: one line at any width; the items scroll sideways inside it, the label never wraps. -->
			<div class="found" aria-label="Found in the story">
				<span class="found-lab cp">Found<span class="long">{' in the story'}</span> · {intake.found.length}</span>
				<div class="found-items">
					{#each intake.found as one (`${one.kind}:${one.name}`)}
						<button type="button" class="found-item" aria-haspopup="menu" aria-expanded={foundOpen && foundPick !== 'all' && foundPick?.kind === one.kind && foundPick?.name === one.name} title={one.scene ? `${one.name} · first named in ${one.scene}` : one.name} disabled={!!busy.found} onclick={(event) => pickFound(one, event.currentTarget)}><span class="kc">{kindInfo(one.kind).code}</span>{one.name}</button>
					{/each}
				</div>
				{#if busy.found}<span class="cp found-busy">{busy.found}</span>{/if}
				<button type="button" class="tg found-all" aria-haspopup="menu" aria-expanded={foundOpen && foundPick === 'all'} disabled={!!busy.found} onclick={(event) => pickFound('all', event.currentTarget)}>Add all</button>
				<JoinedDropdown bind:open={foundOpen} trigger={foundTrigger} width={260} align={foundPick === 'all' ? 'end' : 'start'} label="Add from the story">
					<div class="jm">
						{#if foundPick === 'all'}
							<p class="jm-head cp">All {intake.found.length} found in the story</p>
							<button type="button" class="jm-item" role="menuitem" disabled={!!busy.found} onclick={() => void addFound()}><span>Add {intake.found.length} to Notion and Prep</span></button>
						{:else if foundPick}
							<p class="jm-head cp">{kindInfo(foundPick.kind).code} · {foundPick.name}</p>
							<button type="button" class="jm-item" role="menuitem" disabled={!!busy.found} onclick={() => void addFound()}><span>Add to Notion and Prep</span></button>
						{/if}
						<p class="jm-note">Goes to Notion's References first, then gets its code at once and a "Needs a sheet" card.</p>
					</div>
				</JoinedDropdown>
			</div>
		{/if}
		{#if intake.images.length}
			<p class="notice">
				<span class="grow">{intake.counts.total} dropped · {intake.counts.sorted} sorted{#if intake.counts.unplaced}{' · '}<span class="amber">{intake.counts.unplaced} not sorted</span>{/if}</span>
				{#if intake.counts.unplaced}<button type="button" class="tg" disabled={!!busy.intake} onclick={() => void call('intake', 'The Agent is sorting…', { action: 'sort_intake' })}>Sort with the Agent</button>{/if}
				{#if intake.counts.sorted}<button type="button" class="tg" disabled={!!busy.intake} onclick={() => void call('intake', 'Accepting…', { action: 'accept_intake' })}>Accept {intake.counts.sorted}</button>{/if}
				{#if busy.intake}<span class="cp">{busy.intake}</span>{/if}
			</p>
		{/if}
		{#if error}<p class="notice bad" role="alert"><span class="grow">{error}</span><button type="button" class="tg" onclick={() => (error = null)}>Dismiss</button></p>{/if}
		<!-- Each section's cards are a grid of their own, so an open reference's neighbours fill in around it (dense) without crossing a heading. -->
		<div class="grid-scroll" bind:this={gridBox} bind:clientWidth={gridWidth} bind:clientHeight={gridHeight}>
			<div class="ref-grid">
				{#if intake.images.length}
					<h3 class="sech"><span class="sc">IN</span><span class="ttl">Waiting to be accepted</span><span class="ct">{intake.images.length}</span></h3>
					<div class="run">
						{#each intake.images as image (image.id)}
							<PrepCard facts={waitingFacts(image)} drag={{ type: INTAKE_DRAG, id: image.id }} selected={list.selectedKey === image.id} onselect={() => (list.selectedKey = image.id)} onopen={() => (zoom = { src: image.url, alt: image.name })} />
						{/each}
					</div>
				{/if}
				{#if list.scope === 'kind'}
					<div class="run">{#each ofKind(list.kind) as item (item.entry.key)}{@render card(item)}{/each}</div>
				{:else}
					{#each PREP_KINDS as one (one.kind)}
						<h3 class="sech"><button type="button" class="sech-go" title={`Show only ${one.label.toLowerCase()}`} onclick={() => { list.kind = one.kind; list.scope = 'kind'; }}><span class="sc">{one.code}</span><span class="ttl">{one.label}</span></button><span class="ct">{kindCount(ofKind(one.kind))}</span></h3>
						<div class="run">{#each ofKind(one.kind) as item (item.entry.key)}{@render card(item)}{/each}</div>
					{/each}
				{/if}
			</div>
			{#if loading}<p class="cp nothing">Loading references…</p>
			{:else if list.scope === 'kind' && !ofKind(list.kind).length}<p class="cp nothing">No {kindInfo(list.kind).label.toLowerCase()} yet · Add reference, or drop sheets here</p>{/if}
		</div>
		{#if dropHint}<div class="drop-hint cp" aria-hidden="true">{dropHint}</div>{/if}
	</div>
{:else}
	<!-- A reference's sheet page, opened from its block ("Sheet page", a change of clothes, a new look from a prompt). -->
	<div class="page">
	<p class="back"><button type="button" class="tg" onclick={() => (workKey = null)}>← References</button><span class="cp">{cardCode(workItem.entry.kind, workItem.entry.name)}</span></p>

	<header class="top">
		<div>
			<div class="cap accent">PREP · REFERENCES</div>
			<h2 class="title">What {project.series?.episode_title ?? project.title} needs</h2>
			<p class="lede">Add characters, locations and props. Attach images to show who and what you mean, then develop the reference before making shots.</p>
			{#if project.production.story_plan}
				<div class="reference-project">
					<span class="cap">Reference project</span>
					{#if choosingReference}
						<span class="reference-pick"><Pick label="Reference project" value={project.production.story_plan.prep_source_project_id ?? NO_REFERENCE} options={referenceOptions} wide disabled={referenceBusy} onchange={(id) => void setReferenceProject(id)} /></span>
						<button type="button" class="link" onclick={() => (choosingReference = false)}>done</button>
					{:else}
						<b>{referenceProject?.title ?? (project.production.story_plan.prep_source_project_id ? 'Unavailable project' : 'None')}</b>
						<button type="button" class="link" onclick={() => void openReferenceChoice()}>change</button>
					{/if}
				</div>
				{#if referenceProject}<p class="lede">Every reference from {referenceProject.title} is listed below, read from that project in place (nothing is copied). Use one as a source to refresh it for this project; {referenceProject.title} stays intact.</p>{/if}
			{/if}
			{#if standing}<p class="standings" aria-label="Where the references stand"><span>{standingCount('in_review_room')} in Review Room</span><span>{standingCount('waiting_for_picture')} waiting for a picture</span><span class={standing.only_here ? 'missing_from_notion' : ''}>{standing.only_here} only in this project</span>{#if !standing.review_room_read}<span>Review Room not read here</span>{/if}</p>{/if}
		</div>
		<div><span class="mono">project spend {spent} cr</span>{#if onContinue}<button type="button" class="key" onclick={onContinue}>Continue to shot plan</button>{/if}</div>
	</header>
	{#if error}<p class="error" role="alert">{error}</p>{/if}
	{#each [workItem] as item (item.entry.key)}
			{@const key = item.entry.key}
			{@const stage = prepStage(item.state)}
			<article class={['entry', stage === 'made' && 'made']} aria-label={item.entry.name}>
				<div class="entry-head">
					<b class="name">{item.entry.name}</b>
					{#if standingOf.get(item.entry.key)}{@const at = standingOf.get(item.entry.key)!}<span class={['standing', at]}>{STANDING[at]}</span>{/if}
					<span class="chip">{item.state.result ? 'Reference made' : item.state.sources.length ? 'Images supplied' : item.current ? 'Existing reference available' : 'Needs image or design'}</span>
					{#if item.entry.role}<span class="role">{item.entry.role}</span>{/if}
					<span class={['chip', stage]}>{item.state.workflow?.stage === 'sheet' && stage === 'sources' ? (item.state.prompt ? 'Ready to price' : 'Template inputs') : stageLabel[stage]}</span>
					<span class="mono">{item.template}</span>
					{#if busy[key]}<span class="pulse" aria-hidden="true"></span><span class="mono">{busy[key]}</span>{/if}
				</div>
				<div class="graph">
					<!-- 1. source images -->
					<div class="node">
						<div class="node-cap">Source images · what you feed in</div>
						<div class="thumbs">
							{#each item.state.sources as source, i (source.url)}
								<figure><button type="button" class="remove" disabled={!!busy[key]} onclick={() => void call(key, 'Removing…', { action: 'remove_source', key, url: source.url })} title={`Remove ${source.name} (the prompt is rewritten without it)`} aria-label={`Remove ${source.name}`}>×</button><button type="button" class="pic" onclick={() => (zoom = { src: source.url, alt: source.name })} aria-label={`Show ${source.name} big`}><img src={referenceImageUrl(source.url, 'small')} alt={source.name} loading="lazy" /></button><figcaption>image {i + 1}</figcaption></figure>
							{:else}
								<p class="muted">None yet: {item.template === 'T1' || item.template === 'W3' ? 'made from the facts alone' : ''}</p>
							{/each}
						</div>
						<div class="row">
							<label class="key">Add images<input type="file" multiple disabled={!!busy[key]} accept="image/png,image/jpeg,image/webp" class="hidden-input" onchange={(event) => void upload(key, 'source', event.currentTarget)} /></label>
							{#if item.current}<button type="button" class="key" disabled={!!busy[key]} onclick={() => void call(key, 'Adding…', { action: 'use_current', key })}>Use existing reference</button><button type="button" class="key" onclick={() => zoom = { src: item.current!.url, alt: item.entry.name }}>Preview existing reference</button>{/if}
						</div>
						{#if item.entry.kind === 'character' && item.state.workflow?.stage !== 'sheet'}
							<label class="field"><span>Body reference</span><select class="key" aria-label={`Body reference for ${item.entry.name}`} value={item.state.body_source_url ?? ''} disabled={!!busy[key] || !!item.state.job} onchange={(event) => void call(key, 'Saving body reference…', { action: 'set_body_source', key, url: event.currentTarget.value || null })}>
								<option value="">No body reference · create from facts</option>
								{#each item.state.sources as source, i (source.url)}<option value={source.url}>Image {i + 1} · {source.name}</option>{/each}
							</select></label>
							<p class="muted">{item.state.body_source_url ? 'Match this original body exactly. Height and build are omitted from the prompt.' : 'Only a face or partial reference? Describe the body in the facts below.'}</p>
						{/if}
					</div>
					<span class="edge" aria-hidden="true"></span>
					<!-- 2. the facts, then the prompt (one pass: the skill, the images, the facts), then the price card -->
					<div class="node wide">
						<div class="node-cap">{item.state.workflow?.stage === 'sheet' ? 'Sheet template · fixed wording' : "Facts · what the pictures can't say"}</div>
						{#if item.state.workflow}
							<div class="node-cap">Joey’s {item.state.workflow.builder === 'castkit-v1' ? 'Castkit v1' : 'Scenecraft v1'}</div>
							<label class="field"><span>Creation step</span><select value={item.state.workflow.stage} aria-label={`Creation step for ${item.entry.name}`} disabled={!!busy[key] || !!item.state.job} onchange={(event) => void call(key, 'Changing workflow…', { action: 'set_workflow', key, stage: event.currentTarget.value })}>
							{#if item.entry.kind === 'character'}<option value="face_lock">Face lock · establish identity</option><option value="outfit">Outfit · requires approved face lock</option><option value="sheet">Three-panel sheet · fixed template from references</option>{:else}<option value="environment">Environment master · establish location</option><option value="coverage">Matching coverage · requires approved master</option>{/if}
							</select></label>
							{#if ['outfit', 'sheet', 'coverage'].includes(item.state.workflow.stage)}<label class="field"><span>{item.state.workflow.stage === 'sheet' ? 'Identity reference · first attachment' : 'Approved predecessor reference'}</span><select value={item.state.workflow.approved_source_url ?? ''} aria-label={`Approved predecessor for ${item.entry.name}`} onchange={(event) => void call(key, 'Selecting reference…', { action: 'set_workflow', key, approved_source_url: event.currentTarget.value || null })}><option value="">Choose an attached image you have approved</option>{#each item.state.sources as source (source.url)}<option value={source.url}>{source.name}</option>{/each}</select></label>{/if}
							<p class="muted">Workflow guidance: {item.entry.kind === 'character' ? 'Photoreal · flat 18% neutral gray · face and outfit: 3:4 · sheet: 16:9. Sheets use reviewed references and fixed template fields.' : 'Photoreal environment plate · motivated light · master geometry stays fixed for matching coverage.'}</p>
							{#if item.state.workflow.stage === 'sheet'}
								{#key JSON.stringify(item.state.sheet_inputs)}<SheetTemplateFields value={item.state.sheet_inputs} sources={item.state.sources} primary={item.state.workflow.approved_source_url} busy={!!busy[key] || !!item.state.job} ondirty={(dirty) => sheetDirty[key] = dirty} onsave={async (inputs) => !!(await call(key, 'Saving template fields…', { action:'set_sheet_inputs',key,inputs }))} />{/key}
							{/if}
						{/if}
						<div class="field"><span>Image model · Higgsfield</span><ImageModelPicker value={item.state.image_model} name={item.entry.name} disabled={!!busy[key] || !!item.state.job} onchange={(model) => void changeModel(key, model)} /></div>
						{#if item.entry.kind === 'character' && !item.state.workflow}<p class="muted">16:9 landscape sheet · both models</p>{/if}
						{#if jobs[key]}
							{@const job = jobs[key]}
							<div class={['job', job.phase]} role="status">
								{#if job.phase === 'sending'}<span class="pulse" aria-hidden="true"></span>Sending to Higgsfield…
								{:else if job.phase === 'making'}<span class="pulse" aria-hidden="true"></span>Making on Higgsfield · sent {clock(job.since)}
								{:else if job.phase === 'returned'}Returned at {clock(job.since)}: the new sheet replaced the one in the References drawer (every render is kept under prep/made).
									<button type="button" class="key" onclick={() => delete jobs[key]}>OK</button>
								{:else}Not made: {job.message} <button type="button" class="key" onclick={() => delete jobs[key]}>OK</button>{/if}
								{#if job.phase !== 'failed'}
									<!-- A sheet usually takes 1–2 minutes: the bar creeps to 95% while making and fills when it is back. -->
									<span class="bar" aria-hidden="true"><span style:width={job.phase === 'returned' ? '100%' : job.phase === 'sending' ? '4%' : `${Math.min(95, 5 + ((now - job.since) / 120_000) * 90)}%`}></span></span>
								{/if}
							</div>
						{/if}
						{#if busy[key] && !(jobs[key] && (jobs[key].phase === 'making' || jobs[key].phase === 'sending'))}<p class="working" role="status"><span class="pulse" aria-hidden="true"></span>{busy[key]}{#if factsStarted[key]} Waiting for the Agent · {Math.max(0, Math.floor((now - factsStarted[key]) / 1000))}s elapsed.{/if}</p>{/if}
						{#if entryErrors[key]}<p class="error" role="alert">{entryErrors[key]}</p>{/if}
						{#if factsStatus[key]}<p class="note" role="status">{factsStatus[key]}</p>{/if}
						{#if item.state.workflow?.stage !== 'sheet'}
						{#if drafts[key]}
							{#if item.entry.kind === 'character'}
								{@const id = drafts[key].identity}
								<div class="identity" aria-label="Identity">
									<label><span>Sex</span><input bind:value={id.sex} placeholder="Not set" /></label>
									<label><span>Age</span><input type="number" min="1" max="120" bind:value={id.age} placeholder="Not set" /></label>
									{#if !item.state.body_source_url}
										<label><span>Height (cm)</span><input type="number" min="50" max="250" bind:value={id.height_cm} placeholder="Not set" /></label>
										<label class="wide"><span>Build</span><input bind:value={id.build} placeholder="Not set" /></label>
									{/if}
									<label class="wide"><span>Face</span><input bind:value={id.face} placeholder="Not set" /></label>
									<label><span>Eyes</span><input bind:value={id.eyes} placeholder="Not set" /></label>
									<label class="wide"><span>Hair</span><input bind:value={id.hair} placeholder="Not set" /></label>
									<label class="wide"><span>Marks</span><input bind:value={id.marks} placeholder="Not set" /></label>
									<label class="wide"><span>Owned element</span><input bind:value={drafts[key].owned_element} placeholder="night-blood vampirism" /></label>
									<label><span>Owned colour</span><input bind:value={drafts[key].colour_name} placeholder="amber" /></label>
									<label><span>Hex</span><input bind:value={drafts[key].colour_hex} placeholder="#D98A2B" /></label>
									<label class="wide"><span>Powers (comma)</span><input bind:value={drafts[key].powers} placeholder="wall-run, blur-step" /></label>
									<label class="full"><span>Ownership lock</span><input bind:value={drafts[key].ownership_lock} placeholder="How it shows physically, never as…" /></label>
								</div>
								{#if item.state.spec?.description}<details><summary>Previously saved character description</summary><p class="muted">{item.state.spec.description}</p></details>{/if}
								{#if !item.state.workflow}<p class="handoff" title="The CHARACTER hand-off line (ONE SHOT): every sheet ends with it and every Ghost shot uses it">{handOffLine(specOf(item), !!item.state.body_source_url)}</p>
								{#if identityGaps(specOf(item), !!item.state.body_source_url).length}<p class="note">Still needs: {identityGaps(specOf(item), !!item.state.body_source_url).join(', ')}. <button type="button" class="key" disabled={!!busy[key]} onclick={() => void call(key, 'The Agent is filling the identity…', { action: 'fill_identity', key })}>Fill identity</button></p>{/if}{/if}
							{/if}
							<label class="field"><span>{item.entry.kind === 'character' ? 'Notes · only changes from the pictures (e.g. dry hair, teal plaid instead of the hoodie)' : 'Notes · what it is, its era, sizes in metres'}</span><textarea rows="3" bind:value={drafts[key].notes}></textarea></label>
							<div class="row">
								<button type="button" class="key" disabled={!!busy[key]} onclick={() => void call(key, 'Saving…', { action: 'save_spec', key, spec: specOf(item), approve: false })}>Save facts</button>
								<button type="button" class="key" disabled={!!busy[key]} onclick={() => void draftFacts(key)}>Redraft facts</button>
							</div>
						{:else}
							<button type="button" class="key on" disabled={!!busy[key]} onclick={() => void draftFacts(key)}>Draft facts</button>
						{/if}
						{/if}
						{#if drafts[key] || item.state.workflow?.stage === 'sheet'}
							<div class="node-cap sub">{item.state.workflow?.stage === 'sheet' ? 'Prompt · fixed template, literal field substitution' : 'Prompt · written from the skill, the images and the facts'}{item.state.prompt_edited ? ' · edited by hand' : ''}</div>
							{#if promptDrafts[key] !== undefined}
								<textarea class="prompt" rows="6" bind:value={promptDrafts[key]} readonly={item.state.workflow?.stage === 'sheet'} aria-label="Prompt"></textarea>
								<div class="row">
									{#if promptDrafts[key] !== item.state.prompt}<button type="button" class="key" disabled={!!busy[key]} onclick={() => void call(key, 'Saving…', { action: 'edit_prompt', key, prompt: promptDrafts[key] })}>Keep my edit</button>{/if}
									<button type="button" class="key" disabled={!!busy[key] || !!sheetDirty[key]} onclick={() => { delete promptDrafts[key]; void writePrompt(item); }}>{item.state.workflow?.stage === 'sheet' ? 'Rebuild from template' : 'Rewrite'}</button>
									<button type="button" class="key on" disabled={!!busy[key] || !!sheetDirty[key] || promptDrafts[key] !== item.state.prompt} onclick={() => void quote(key)}>Check and price</button>
								</div>
							{:else}
								{@const gaps = item.state.workflow ? (item.state.workflow.confirmed ? [] : ['the pre-prompt check']) : factsGaps(specOf(item), item.entry.kind, !!item.state.body_source_url)}
								{#if item.state.workflow && !item.state.workflow.confirmed}<p class="muted">Pre-prompt check: review the reference roles and saved inputs above. Confirm this combination before preparing the prompt.</p><button type="button" class="key" disabled={!!busy[key] || !!sheetDirty[key]} onclick={async () => { if (item.state.workflow?.stage !== 'sheet' && drafts[key] && drafts[key].from !== JSON.stringify(specOf(item)) && !(await call(key, 'Saving…', { action: 'save_spec', key, spec: specOf(item), approve: false }))) return; await call(key, 'Confirming…', { action: 'set_workflow', key, confirm: true }); }}>Confirm pre-prompt check</button>{/if}
								<button type="button" class="key on" disabled={!!busy[key] || !!sheetDirty[key] || gaps.length > 0} title={gaps.length ? `Fill in ${gaps.join(', ')} first` : item.state.workflow?.stage === 'sheet' ? 'Fill the fixed template without a model rewrite' : 'The Agent looks at the images, gives each one its job and writes the prompt'} onclick={() => void writePrompt(item)}>{item.state.workflow?.stage === 'sheet' ? 'Build prompt from template' : 'Write prompt'}</button>
							{/if}
							{#if approvals[key]}
								<StillApprovalCard projectId={project.project_id} title={`${item.entry.name} · ${item.template}`} approval={approvals[key]} busy={!!busy[key] || !!sheetDirty[key]} busyLabel={busy[key] ?? ''} onapprove={(approval) => void make(key, approval)} />
							{/if}
						{/if}
					</div>
					<span class="edge" aria-hidden="true"></span>
					<!-- 3. the reference -->
					<div class="node">
						<div class="node-cap">Reference · what comes back</div>
						{#if item.state.result}
							<button type="button" class="pic" onclick={() => (zoom = { src: item.state.result!.url, alt: `${item.entry.name} reference` })} aria-label={`Show ${item.entry.name}'s reference big`}><img class="sheet" src={referenceImageUrl(item.state.result.url)} alt={`${item.entry.name} reference`} loading="lazy" /></button>
							{@const madeAt = Date.parse(item.state.result.made_at)}
							<p class="muted">{#if now - madeAt < 15 * 60_000}<span class="new">New</span> {/if}Made {clock(madeAt)}{item.state.result.uploaded ? ' · in the References drawer' : ''}{item.state.result.outside ? ' · made outside' : ''}</p>
							{#if item.state.result.note}<p class="note">{item.state.result.note}</p>{/if}
							{#if item.entry.kind === 'character'}
								{@const scale = item.state.result.scale}
								<div class="node-cap sub">Proportions · original vs generated front</div>
								{#if busy[key] === 'Preparing original comparison…'}<p class="working" role="status">Preparing original comparison…</p>{/if}
								{#if comparisonErrors[key]}<p class="error" role="alert">{comparisonErrors[key]}</p>{/if}
								{#if scale?.method === 'original-front-v1'}
									<button type="button" class="pic" onclick={() => (zoom = { src: scale.overlay_url, alt: `${item.entry.name}: original cutout, generated front, and original at 50% opacity over generated. Opacity means transparency, not enlargement. Same body width; feet aligned; uniform scaling only.` })} aria-label={`Show ${item.entry.name}'s original comparison big`}><img class="overlay" src={referenceImageUrl(scale.overlay_url)} alt={`${item.entry.name}: original and generated front comparison`} loading="lazy" /></button>
									<p class="muted">{scale.verdict}</p>
									<p class="muted">The overlay shows the original at 50% opacity so both images are visible. This is not a size measurement.</p>
								{:else}
									<p class="muted">Choose the original front full-body source below. Bigger is expected: compare proportions after uniform scaling. Old rear-panel verdicts are retired.</p>
								{/if}
								<div class="row">
									{#each item.state.sources as source, i (source.url)}
										<button type="button" class="key" disabled={!!busy[key]} onclick={() => void compare(item, source.url)} title={`Compare the front full-body view in ${source.name} with the generated front. Uniform scaling; matched body width and aligned feet.`}>Compare original image {i + 1}</button>
									{/each}
									{#if !item.state.sources.length}<p class="muted">Add an original full-body source to compare.</p>{/if}
								</div>
							{/if}
						{:else if item.current}
							<button type="button" class="pic" onclick={() => (zoom = { src: item.current!.url, alt: `${item.entry.name}, current sheet` })} aria-label={`Show ${item.entry.name}'s current sheet big`}><img class="sheet old" src={referenceImageUrl(item.current.url)} alt={`${item.entry.name}, current sheet`} loading="lazy" /></button>
							<p class="muted">Existing reference · available to reuse</p>
						{:else}
							<p class="muted">Not made yet</p>
						{/if}
							{#if item.versions.length}
								<details class="versions">
									<summary>Attached images & saved versions ({item.versions.filter(version => !version.removed).length})</summary>
									<p class="muted">All images stay here. Choose which one is the current reference.</p>
									{#each item.versions.filter(version => !version.removed) as version (version.id)}
										<div class="version">
											<p class="muted">{version.name ?? version.id}</p>
											<button type="button" class="pic" aria-label={`Preview ${item.entry.name} version ${version.id}`} onclick={() => (zoom = { src: version.url, alt: `${item.entry.name} · saved version · ${new Date(version.made_at).toLocaleString()}` })}><img class="sheet" src={referenceImageUrl(version.url, 'small')} alt={`${item.entry.name} saved version`} loading="lazy" /></button>
											<p class="muted">{new Date(version.made_at).toLocaleString()}{version.outside ? ' · uploaded' : ' · generated'}{version.current ? ' · current' : ''}</p>
											<div class="version-actions">
												<button type="button" class="key" aria-label={version.current ? 'Current version' : 'Use this version'} disabled={!!busy[key] || !!item.state.job || version.current} onclick={() => void call(key, 'Switching saved version…', { action: 'use_version', key, version_id: version.id })}>{version.current ? 'Current' : 'Use'}</button>
												<button type="button" class="key" aria-label="Remove version" disabled={!!busy[key] || !!item.state.job} title="Remove from this Prep entry; recover it under Removed versions" onclick={() => void call(key, 'Removing version…', { action: 'set_version_removed', key, version_id: version.id, removed: true })}>Remove</button>
											</div>
										</div>
									{/each}
									{#if item.versions.some(version => version.removed)}
										<details><summary>Removed versions ({item.versions.filter(version => version.removed).length})</summary>
											{#each item.versions.filter(version => version.removed) as version (version.id)}
												<div class="version"><p class="muted">{version.name ?? version.id}</p><button type="button" class="key" disabled={!!busy[key] || !!item.state.job} onclick={() => void call(key, 'Restoring version…', { action: 'set_version_removed', key, version_id: version.id, removed: false })}>Restore version</button></div>
											{/each}
										</details>
									{/if}
									</details>
							{/if}
						<label class="key">Attach sheets made outside<input type="file" multiple disabled={!!busy[key] || !!item.state.job} accept="image/png,image/jpeg,image/webp" class="hidden-input" onchange={(event) => void upload(key, 'attach', event.currentTarget)} /></label>
					</div>
					<span class="edge" aria-hidden="true"></span>
					<!-- 4. scenes -->
					<div class="node narrow">
						<div class="node-cap">Used in</div>
						<div class="scenes">
							{#each item.entry.scenes as scene (scene.page_id)}<span class="scene-chip">{scene.title}</span>{:else}<span class="muted">No scene yet</span>{/each}
						</div>
					</div>
				</div>
			</article>
	{/each}
	</div>
{/if}
</section>

<style>
	/* Prep (Prep look 2): the work bar, then the cards, which scroll on their own; the Shots grid's shape. */
	.prep { position: relative; display: flex; height: 100%; min-height: 0; min-width: 0; flex-direction: column; }
	/* While a reference opens or closes, the shell's columns (the folding list) snap, so the cards' own slide is the only motion. */
	:global(.work-area:has(.prep[data-sizing])) { transition: none !important; }
	.work { position: relative; display: flex; min-height: 0; min-width: 0; flex: 1; flex-direction: column; }
	.workbar { position: relative; z-index: 20; display: flex; height: 40px; flex: none; align-items: center; gap: 10px; min-width: 0; padding: 0 10px 0 14px; white-space: nowrap; }
	.workbar .sc, .sech .sc { flex: none; color: var(--color-ink); font: 12px var(--font-mono); }
	.sech .sc { color: var(--color-teal); }
	.workbar .ttl, .sech .ttl { min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--color-ink); }
	.workbar .ct, .sech .ct { min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--color-ink-3); font: 10.5px var(--font-mono); }
	.kindpick { display: flex; min-width: 0; flex: none; align-items: baseline; gap: 10px; border: 0; border-radius: 5px; background: none; padding: 2px 6px; margin-left: -6px; font: inherit; font-size: 12.5px; cursor: pointer; }
	.kindpick:hover, .kindpick[aria-expanded='true'] { background: oklch(.2 .0036 70 / .7); }
	.kindpick svg, .add svg { width: 10px; height: 10px; flex: none; align-self: center; fill: none; stroke: var(--color-ink-3); stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round; }
	.jm-item .kc { width: 34px; flex: none; color: var(--color-ink-3); font: 10.5px var(--font-mono); }
	.jm-item .kn { margin-left: auto; color: var(--color-ink-3); font: 10.5px var(--font-mono); }
	.jm-note { margin: 4px 0 2px; padding: 6px 8px 2px; color: var(--color-ink-3); font-size: 11.5px; line-height: 1.5; white-space: normal; }
	.name-row { display: flex; gap: 6px; padding: 0 2px; }
	.name-row input { min-width: 0; flex: 1; height: 24px; border: 0; border-radius: 5px; background: var(--color-raised); padding: 0 8px; color: var(--color-ink); font: 12.5px var(--font-sans); outline: none; }
	.name-row input:focus-visible { background: var(--color-control); }
	.name-row .key { height: 24px; }
	.grow { flex: 1; }
	.seg { display: flex; flex: none; gap: 2px; }
	.workbar .tg[aria-pressed='true'] { color: var(--color-ink); }
	.add { gap: 6px; }
	.add[aria-expanded='true'] { color: var(--color-ink); }
	/* Found in the story (Prep look 5): label, items that scroll inside the row (faded at the right edge), Add all. */
	.found { position: relative; z-index: 19; display: flex; height: 28px; flex: none; align-items: center; gap: 6px; min-width: 0; padding: 0 10px 4px 14px; white-space: nowrap; }
	.found-lab { flex: none; color: var(--color-ink-3); }
	.found-items { display: flex; min-width: 0; flex: 1; gap: 2px; overflow-x: auto; scrollbar-width: none; mask-image: linear-gradient(90deg, #000 calc(100% - 24px), transparent); }
	.found-items::-webkit-scrollbar { display: none; }
	.found-item { display: inline-flex; flex: none; align-items: center; height: 22px; border: 0; border-radius: 5px; background: none; padding: 0 8px; color: var(--color-ink-2); font: 12px var(--font-sans); white-space: nowrap; cursor: pointer; transition: background-color 110ms ease-out, color 110ms ease-out; }
	.found-item:hover:not(:disabled), .found-item[aria-expanded='true'] { background: oklch(.2 .0036 70 / .7); color: var(--color-ink); }
	.found-item:focus-visible { outline: 2px solid var(--color-teal); outline-offset: -2px; }
	.found-item:disabled { opacity: 0.5; cursor: default; }
	.found-item .kc { margin-right: 6px; color: var(--color-amber); font: 10px var(--font-mono); }
	.found-busy { flex: none; color: var(--color-ink-3); }
	.found-all[aria-expanded='true'] { color: var(--color-ink); }
	.notice { display: flex; flex: none; align-items: center; gap: 6px; min-width: 0; margin: 0; padding: 0 10px 6px 14px; color: var(--color-ink-2); font-size: 12px; white-space: nowrap; }
	.notice .grow { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
	.notice.bad .grow { color: #ff7a6b; }
	.amber { color: var(--color-amber); }
	.unsent { color: var(--color-amber); }
	.unsent .narrow { display: none; }
	@media (max-width: 760px) { .unsent .wide { display: none; } .unsent .narrow { display: inline; } }
	.unsent-row { display: flex; align-items: center; gap: 4px; }
	.unsent-row .jm-item { flex: 1; min-width: 0; }
	.grid-scroll { position: relative; min-height: 0; flex: 1; overflow-y: auto; padding: 2px 8px 16px; }
	.ref-grid { display: flex; flex-direction: column; gap: 6px; }
	.run { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(220px, 100%), 1fr)); grid-auto-flow: dense; gap: 6px; align-items: start; }
	.sech { position: sticky; top: 0; z-index: 4; display: flex; align-items: baseline; gap: 10px; min-width: 0; margin: 0; padding: 14px 6px 4px; white-space: nowrap; font-size: 12.5px; font-weight: 400; background: linear-gradient(oklch(.15 .005 65 / .85) 60%, transparent); backdrop-filter: blur(8px); }
	.sech-go { display: flex; min-width: 0; align-items: baseline; gap: 10px; border: 0; background: none; padding: 0; font: inherit; cursor: pointer; }
	.sech-go:hover .ttl { color: var(--color-ink); }
	.nothing { margin: 0; padding: 18px 6px; color: var(--color-ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
	/* What letting go will do, said in one line; the card under the pointer is tinted by its card. */
	.drop-hint { position: absolute; left: 50%; bottom: 24px; transform: translateX(-50%); z-index: 6; width: fit-content; border-radius: 6px; background: var(--color-selected); padding: 5px 10px; color: var(--color-teal-ink); pointer-events: none; }
	@media (max-width: 760px) { .workbar .ct, .add .lbl, .found-lab .long { display: none; } .found { padding-left: 10px; } }
	/* The open reference's old page (until Prep look 4). */
	.page { min-height: 0; flex: 1; overflow-y: auto; margin: 0 auto; width: 100%; max-width: 1280px; padding: 12px 20px 20px; display: grid; align-content: start; gap: 12px; }
	.back { display: flex; align-items: center; gap: 10px; margin: 0; }
	.back .cp { color: var(--color-ink-3); }
	.top { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
	.cap { color: var(--color-nr-dim); font: 10px var(--font-mono); letter-spacing: 0.1em; text-transform: uppercase; }
	.cap.accent { color: var(--color-ink-2); }
	.title { margin-top: 4px; color: var(--color-nr-mark); font-size: 18px; font-weight: 400; }
	.lede { margin-top: 4px; max-width: 720px; color: var(--color-nr-muted); font-size: 12.5px; line-height: 1.6; }
	.reference-project { display: flex; align-items: center; gap: 10px; margin-top: 8px; font-size: 12px; color: var(--color-nr-text); } .reference-project b { font-weight: 400; } .reference-pick { width: 280px; } .reference-project .link { border: 0; background: none; padding: 0; color: var(--color-nr-accent); font-size: 11.5px; cursor: pointer; text-decoration: underline; text-underline-offset: 3px; }
	.mono { color: var(--color-nr-muted); font: 11px var(--font-mono); white-space: nowrap; }
	.muted { color: var(--color-nr-muted); font-size: 11.5px; }
	.error { border: 0; border-radius: 6px; background: var(--color-nr-danger-bg); padding: 8px 10px; color: var(--color-nr-danger-text); font-size: 12px; }
	.entry { display: grid; gap: 8px; border: 0; border-radius: 6px; background: var(--color-panel); padding: 10px; }
	.entry.made { background: var(--color-graphite-600); }
	.entry-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; }
	.name { color: var(--color-nr-ink); font-size: 13.5px; font-weight: 400; }
	.role { color: var(--color-nr-muted); font-size: 12px; }
	/* Drift 09: where a reference stands, as coloured text with the word; no box, one line. */
	.standing { color: var(--color-ink-3); font: 9.5px/1 var(--font-mono); letter-spacing: 0.11em; text-transform: uppercase; white-space: nowrap; }
	.standing.in_review_room { color: var(--color-teal); }
	.standing.waiting_for_picture { color: var(--color-amber); }
	.standing.missing_from_notion, .standings .missing_from_notion { color: #ff7a6b; }
	.standings { display: flex; gap: 0 14px; overflow: hidden; text-overflow: ellipsis; margin-top: 6px; color: var(--color-ink-3); font: 9.5px/1.6 var(--font-mono); letter-spacing: 0.11em; text-transform: uppercase; white-space: nowrap; }
	.chip { border: 0; border-radius: 3px; background: var(--color-raised); padding: 0 6px; color: var(--color-nr-dim); font: 10px/16px var(--font-mono); }
	.chip.spec, .chip.approved, .chip.prompt { color: var(--color-ink-2); }
	.chip.approved { color: var(--color-teal); }
	.chip.sent { color: #a99ff2; }
	.chip.made { color: var(--color-nr-accent); }
	.graph { display: grid; grid-template-columns: minmax(180px, 1fr) 18px minmax(280px, 2fr) 18px minmax(180px, 1fr) 18px minmax(120px, 0.7fr); align-items: start; }
	.edge { align-self: center; height: 2px; background: linear-gradient(90deg, var(--color-graphite-600), var(--color-graphite-400)); opacity: 0.6; }
	.node { display: grid; gap: 6px; border: 0; border-radius: 5px; background: var(--color-nr-deep); padding: 8px; min-width: 0; }
	.node-cap { color: var(--color-nr-dim); font: 9px var(--font-mono); letter-spacing: 0.1em; text-transform: uppercase; }
	.node-cap.sub { margin-top: 6px; }
	.thumbs { display: flex; flex-wrap: wrap; gap: 6px; }
	.thumbs figure { position: relative; margin: 0; display: grid; gap: 2px; }
	.thumbs img { width: 72px; height: 54px; border: 0; border-radius: 3px; object-fit: cover; }
	.thumbs figcaption { color: var(--color-ink-3); font: 9px var(--font-mono); letter-spacing: 0.1em; text-transform: uppercase; }
	/* A small x on the picture's top-right corner. */
	.remove { z-index: 1; position: absolute; top: 3px; right: 3px; display: grid; place-items: center; width: 16px; height: 16px; border: 0; border-radius: 2px; background: rgb(5 7 10 / 0.8); padding: 0; color: var(--color-nr-ink); font: 11px/1 var(--font-sans); cursor: pointer; }
	.remove:hover:not(:disabled) { background: var(--color-nr-danger-bg); color: var(--color-nr-danger-text); }
	.remove:disabled { opacity: 0.4; cursor: default; }
	.sheet { width: 100%; border: 0; border-radius: 2px; object-fit: contain; background: #000; }
	.sheet.old { opacity: 0.55; }
	.versions { min-width: 0;  padding-top: 6px; }
	.versions summary { cursor: pointer; color: var(--color-nr-accent); font-size: 11px; }
	.version { display: grid; gap: 4px; margin-top: 8px; padding-bottom: 8px;  }
	.version-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
	.version-actions .key { min-width: 0; padding: 4px 6px; font-size: 10px; line-height: 1.2; white-space: nowrap; }
	.pic { display: block; border: 0; background: transparent; padding: 0; cursor: zoom-in; }
	.pic:hover img { filter: brightness(1.08); }
	.zoom { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; gap: 8px; border: 0; background: rgb(5 7 10 / 0.92); padding: 24px; cursor: zoom-out; }
	.zoom img { max-width: 100%; max-height: calc(100vh - 80px); object-fit: contain; border: 0; border-radius: 2px; }
	.zoom-cap { color: var(--color-nr-muted); font: 11px var(--font-mono); }
	.note { color: #a99ff2; font-size: 11px; }
	.overlay { width: 100%; max-height: 220px; border: 0; border-radius: 2px; object-fit: contain; background: #fff; }
	.scale { font-size: 11px; }
	.scale.ok { color: var(--color-teal); }
	.scale.off { color: var(--color-nr-danger-text); }
	.identity { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; }
	.identity label { display: grid; gap: 2px; min-width: 0; }
	.identity label.wide { grid-column: span 2; }
	.identity label.full { grid-column: 1 / -1; }
	.identity span { color: var(--color-nr-dim); font-size: 10.5px; }
	.identity input { min-width: 0; border: 0; border-radius: 4px; background: var(--color-raised); padding: 3px 6px; color: var(--color-nr-ink); font: 12px var(--font-sans); outline: none; }
	.identity input:focus-visible { outline: 2px solid var(--color-teal); outline-offset: -1px; }
	.handoff { border: 0; border-radius: 5px; background: var(--color-raised); padding: 6px 8px; color: var(--color-nr-text); font: 11px/1.5 var(--font-mono); }
	.job { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; border: 0; border-radius: 6px; background: var(--color-panel); padding: 6px 8px; color: #a99ff2; font-size: 12px; }
	.job.returned { color: var(--color-teal); }
	.bar { flex-basis: 100%; height: 3px; border-radius: 2px; background: var(--color-nr-line-soft); overflow: hidden; }
	.bar span { display: block; height: 100%; background: linear-gradient(90deg, var(--color-graphite-600), var(--color-graphite-400)); transition: width 900ms linear; }
	.new { border: 0; border-radius: 3px; background: var(--color-raised); padding: 0 5px; color: var(--color-teal); font: 9px/15px var(--font-mono); letter-spacing: 0.1em; text-transform: uppercase; }
	.job.failed { background: var(--color-nr-danger-bg); color: var(--color-nr-danger-text); }
	.working { display: flex; align-items: center; gap: 8px; border: 0; border-radius: 6px; background: var(--color-panel); padding: 6px 8px; color: var(--color-amber); font-size: 12px; }
	.row { display: flex; flex-wrap: wrap; gap: 6px; }
	.field { display: grid; gap: 3px; min-width: 0; }
	.field select { width: 100%; max-width: 100%; min-width: 0; box-sizing: border-box; overflow: hidden; text-overflow: ellipsis; height: 28px; background: var(--color-nr-deep); }
	.field select option { background: var(--color-nr-deep); color: var(--color-nr-ink); }
	.node p { overflow-wrap: anywhere; }
	.field span { color: var(--color-nr-dim); font-size: 10.5px; }
	textarea { width: 100%; resize: vertical; border: 0; border-radius: 5px; background: var(--color-raised); padding: 6px 8px; color: var(--color-nr-ink); font: 12px/1.5 var(--font-sans); outline: none; }
	textarea:focus-visible { outline: 2px solid var(--color-teal); outline-offset: -1px; }
	textarea.prompt { font: 11px/1.55 var(--font-mono); }
	.scenes { display: flex; flex-wrap: wrap; gap: 4px; }
	.scene-chip { border: 0; border-radius: 3px; background: var(--color-raised); padding: 0 6px; color: var(--color-nr-text); font: 10.5px/18px var(--font-sans); }
	.key { position: relative; display: inline-flex; align-items: center; border: 0; border-radius: 4px; background: var(--color-control); padding: 0 9px; color: var(--color-ink-2); font: 9.5px/22px var(--font-mono); letter-spacing: 0.1em; text-transform: uppercase; cursor: pointer; transition: background-color 140ms ease, color 140ms ease; }
	.key:hover:not(:disabled) { background: oklch(.26 .0039 70); color: var(--color-ink); }
	.key.on { background: var(--color-selected); color: var(--color-ink); }
	.key:disabled { opacity: 0.5; cursor: default; }
	.hidden-input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
	.pulse { width: 6px; height: 6px; border-radius: 1px; background: var(--color-ink-2); animation: pulse 1.2s ease-in-out infinite; }
	@keyframes pulse { 50% { opacity: 0.25; } }
	@media (max-width: 900px) { .graph { grid-template-columns: 1fr; gap: 8px; } .edge { display: none; } }
	@media (prefers-reduced-motion: reduce) { .pulse { animation: none; } }
</style>

<script lang="ts">
	import { screenNow } from '$lib/ui/screen-now.svelte';
	import { liveSteering } from '$lib/ui/live-steering.svelte';
	import { boxesOf, bringIntoView, slideFrom } from './grow-in-place';
	import { tick, untrack, type Snippet } from 'svelte';
	import { loadClipMetadata, proxyUrl } from '$lib/media/gpu/clipBanks';
	import ClipHoverPlayer from '$lib/ui/ClipHoverPlayer.svelte';
	import type { Project, ProductionAsset, ProductionState, StoryCard } from '$lib/domain/schemas';
	import { pickFor } from '$lib/domain/takes';
	import { cutLength } from '$lib/domain/cuts';
	import SequencePlayer from '$lib/ui/SequencePlayer.svelte';
	import CutStage from '$lib/ui/cut/CutStage.svelte';
	import { cutView } from '$lib/ui/cut/cut-view.svelte';
	import BriefSheet from '$lib/ui/story/BriefSheet.svelte';
	import Pitch from '$lib/ui/story/Pitch.svelte';
	import EpisodeOutline from '$lib/ui/EpisodeOutline.svelte';
	import PrepWorkspace from '$lib/ui/PrepWorkspace.svelte';
	import SeasonStructure from '$lib/ui/SeasonStructure.svelte';
	import StageGatePanel from '$lib/ui/StageGatePanel.svelte';
	import { droppedFiles, pickedFiles } from '$lib/ui/dropped-files';
	import HiggsfieldImport from '$lib/ui/HiggsfieldImport.svelte';
	import TakeReview from '$lib/ui/TakeReview.svelte';
	import { filingStatusOf, loadFilingStatus, refreshFilingStatus } from '$lib/ui/higgsfield-status.svelte';
	import StoryPlan from '$lib/ui/StoryPlan.svelte';
	import LiveStory from '$lib/ui/story/LiveStory.svelte';
	import ShotCard from '$lib/ui/shots/ShotCard.svelte';
	import TakesBand from '$lib/ui/shots/TakesBand.svelte';
	import SceneStrip from '$lib/ui/shots/SceneStrip.svelte';
	import { roomState } from '$lib/ui/review-room-state.svelte';
	import { page } from '$app/state';
	import { shotRoomLink } from '$lib/domain/review-room-links';
	import { mergeProduction } from '$lib/domain/merge-production';
	import PromptSections from '$lib/ui/shots/PromptSections.svelte';
	import Rerender from '$lib/ui/shots/Rerender.svelte';
	import { openRerenderFor, renderState, requestSource, type Render } from '$lib/domain/render-queue';
	import type { RenderProviderId } from '$lib/domain/schemas';
	import MakeTake from '$lib/ui/shots/MakeTake.svelte';
	import { ghostSections, imageSections, withGhostSection, withImageSection, type PromptSection } from '$lib/domain/prompt-sections';
	import { SIZE_WORDS } from '$lib/domain/shot-spec';
	import { reviewSequence } from '$lib/ui/review-sequence.svelte';
	import { selectionEntries } from '$lib/domain/selection';
	import { bandPush, pickByKey, pushedLine } from '$lib/domain/band';
	import { playItemFor } from '$lib/domain/slate';
	import { nextCutName } from '$lib/domain/cuts';
	import { dropLabel, dropMeaning, type DropContext, type DropTarget } from '$lib/domain/drops';
	import { groupOf, MAIN_GROUP, nextGroupName } from '$lib/domain/groups';
	import { openSection, shotSections, shotsLine } from '$lib/domain/shot-sections';
	import JoinedDropdown from '$lib/ui/shell/JoinedDropdown.svelte';
	import { mediaKind } from '$lib/domain/media';
	import Viewer from '$lib/ui/shots/Viewer.svelte';
	import { step, type ReviewStatus } from '$lib/domain/viewer-keys';
	import { shotCardFacts, shotCode } from '$lib/domain/shot-card';
	import { fixesForTake, needsNewTake } from '$lib/domain/new-take';
	import { takesFor } from '$lib/domain/takes';

	export type ProductionTab = 'story' | 'prep' | 'beats' | 'cuts' | 'editor' | 'sound' | 'deliver';
	let { project, onUpdated, onAddFiles, onImportRenders, onOpenBoard, tab = $bindable('story'), detailsHost = null, onOpenDetails, onOpenAgent, onGrown, openGroupId = MAIN_GROUP }: {
		project: Project; onUpdated: (project: Project) => void;
		/** Files dropped or picked on the Shots tab: each becomes a new shot (off the spine, not benched), in `groupId` when given. */
		onAddFiles?: (files: File[], place?: { cardId?: string; groupId?: string }) => void;
		/** The scene open in the outline: Shots' Scene view shows its shots, and Add shot adds to it. */
		openGroupId?: string;
		/** Higgsfield renders picked on the Shots tab (job ids, in the order to add): each becomes a new shot. */
		onImportRenders?: (jobIds: string[]) => void;
		onOpenBoard?: (groupId?: string) => void;
		tab?: ProductionTab;
		/** Where the selected shot's details are shown: the Details tab of the shell's dock. */
		detailsHost?: HTMLElement | null;
		/** Asked to bring the Details tab forward. */
		onOpenDetails?: () => void;
		/** Asked to bring the dock's Agent tab forward (Cut → Sound's effects pass answers there). */
		onOpenAgent?: () => void;
		/** A shot grew in place (true) or shrank back (false): the shell folds the scene list for the room. */
		onGrown?: (grown: boolean) => void;
	} = $props();
	// ADR 0013 (#71): the show's Higgsfield link and not-filed takes, known before any price card or take list shows.
	// Filing runs in the background after a take lands, so the status is read again a moment after the project changes.
	$effect(() => loadFilingStatus(project.project_id));
	let filingSeen = 0;
	$effect(() => { const version = project.version; if (filingSeen && version !== filingSeen) refreshFilingStatus(project.project_id); filingSeen = version; });
	const notFiled = $derived(new Set(filingStatusOf(project.project_id)?.not_filed ?? []));

	let higgsfieldOpen = $state(false);
	const importedJobs = $derived(new Set(project.production.assets.flatMap((asset) => (asset.job_id ? [asset.job_id] : []))));

	// --- Bench (keep it, but leave it out of plays and the Agent's cut) and remove (gone, with one undo).
	let shotBusy = $state<string | null>(null);
	let shotNotice = $state<{ text: string; undo?: { production: ProductionState; version: number } } | null>(null);

	async function boardCommand(body: Record<string, unknown>): Promise<Project> {
		const result = (await (await fetch(`/api/projects/${project.project_id}/board`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, expected_version: project.version }) })).json()) as ({ ok: true; data: Project } | { ok: false; error: { message: string } }) & Record<string, unknown>;
		if (!result.ok) throw new Error(result.error.message);
		roomState.keepPick(result);
		onUpdated(result.data);
		return result.data;
	}

	async function setBenched(card: StoryCard, benched: boolean) {
		shotBusy = card.card_id; shotNotice = null;
		try { await boardCommand({ command: benched ? 'bench_beat' : 'unbench_beat', card_id: card.card_id }); }
		catch (cause) { shotNotice = { text: cause instanceof Error ? cause.message : 'Benching failed' }; }
		finally { shotBusy = null; }
	}

	async function removeShot(card: StoryCard) {
		shotBusy = card.card_id; shotNotice = null;
		const before = cloneProduction(project.production);
		try {
			const after = await boardCommand({ command: 'remove_beats', card_ids: [card.card_id] });
			shotNotice = { text: `Removed ${card.title}.`, undo: { production: before, version: after.version } };
		} catch (cause) { shotNotice = { text: cause instanceof Error ? cause.message : 'Removing failed' }; }
		finally { shotBusy = null; }
	}

	/** Put the removed shot back: the production as it was, if nothing else changed since. */
	async function undoRemove() {
		const undo = shotNotice?.undo;
		if (!undo || undo.version !== project.version) { shotNotice = { text: 'The project changed since; the removal can no longer be undone here.' }; return; }
		shotBusy = 'undo';
		try { await request({ mode: 'save', expected_version: project.version, production: undo.production }); shotNotice = { text: 'Put back.' }; }
		catch (cause) { shotNotice = { text: cause instanceof Error ? cause.message : 'Undo failed' }; }
		finally { shotBusy = null; }
	}

	// --- The score: the song the first cut is made to, analysed by Essentia (beats, energy, sections).
	const score = $derived(project.production.score ?? null);
	let scoreBusy = $state<'upload' | 'remove' | 'cutting' | 'analysing' | null>(null);
	let scoreError = $state<string | null>(null);
	const clockOf = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

	async function uploadScore(file: File | undefined) {
		if (!file) return;
		scoreBusy = 'upload'; scoreError = null;
		try {
			const query = new URLSearchParams({ name: file.name, expected_version: String(project.version) });
			const body = (await (await fetch(`/api/projects/${project.project_id}/cuts/music?${query}`, { method: 'POST', headers: { 'content-type': file.type || 'audio/*' }, body: file })).json()) as { ok: true; data: Project } | { ok: false; error: { message: string } };
			if (!body.ok) throw new Error(body.error.message);
			onUpdated(body.data);
		} catch (cause) { scoreError = cause instanceof Error ? cause.message : 'Adding the score failed'; }
		finally { scoreBusy = null; }
	}

	async function removeScore() {
		scoreBusy = 'remove'; scoreError = null;
		try {
			const body = (await (await fetch(`/api/projects/${project.project_id}/cuts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ command: 'set_score', expected_version: project.version, music: null }) })).json()) as { ok: true; data: Project } | { ok: false; error: { message: string } };
			if (!body.ok) throw new Error(body.error.message);
			onUpdated(body.data);
		} catch (cause) { scoreError = cause instanceof Error ? cause.message : 'Removing the score failed'; }
		finally { scoreBusy = null; }
	}

	async function scoreCall(method: 'POST' | 'GET') {
		const body = (await (await fetch(`/api/projects/${project.project_id}/score/analysis`, { method })).json()) as { ok: true; data: Project; analysis?: NonNullable<Project['production']['score']>['analysis'] } | { ok: false; error: { message: string } };
		if (!body.ok) throw new Error(body.error.message);
		onUpdated(body.data);
		return body.analysis;
	}

	/** Send the score to Essentia, then check on it every few seconds until it is done or fails. */
	async function analyseScore() {
		scoreBusy = 'analysing'; scoreError = null;
		try {
			let analysis = await scoreCall('POST');
			while (analysis?.status === 'running') {
				await new Promise((done) => setTimeout(done, 4000));
				analysis = await scoreCall('GET');
			}
			if (analysis?.status === 'failed') scoreError = analysis.error ?? 'Essentia could not analyse the score';
		} catch (cause) { scoreError = cause instanceof Error ? cause.message : 'Essentia could not analyse the score'; }
		finally { scoreBusy = null; }
	}

	// --- Shot tags: each shot's pick captioned and its motion measured, one at a time.
	const untaggedPicks = $derived(project.production.cards.flatMap((card) => { const pick = pickFor(project.production, card); return pick && !pick.tags ? [pick.asset_id] : []; }));
	let tagging = $state<{ done: number; total: number; failed: number; stop: boolean } | null>(null);
	/** Set by the stop button; the workers check it between takes. */
	let stopTagging = false;

	/**
	 * Two takes in flight: while one is on the caption gateway's GPU (which takes one at a time), the next one's
	 * frames are being measured. Three failures in a row stop the run instead of grinding through every shot.
	 */
	async function tagShots() {
		const queue = [...untaggedPicks];
		const run = { done: 0, total: queue.length, failed: 0, stop: false };
		tagging = { ...run };
		stopTagging = false;
		let inARow = 0;
		const worker = async () => {
			for (let takeId = queue.shift(); takeId && !run.stop && !stopTagging; takeId = queue.shift()) {
				try {
					const body = (await (await fetch(`/api/projects/${project.project_id}/tags`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ take_id: takeId }) })).json()) as { ok: true; data: Project } | { ok: false; error: { message: string } };
					if (!body.ok) throw new Error(body.error.message);
					inARow = 0;
					onUpdated(body.data);
				} catch (cause) {
					run.failed += 1;
					scoreError = `Tagging: ${cause instanceof Error ? cause.message : 'failed'}`;
					if (++inARow >= 3) { run.stop = true; scoreError += ' (stopped after three failures in a row)'; }
				}
				run.done += 1;
				if (tagging) tagging = { ...run };
			}
		};
		await Promise.all([worker(), worker()]);
		tagging = null;
	}

	/** The title-card flag by hand, for when the caption missed it (or saw one that isn't). */
	async function setTitleCard(takeId: string, titleCard: boolean) {
		const take = project.production.assets.find((asset) => asset.asset_id === takeId);
		if (!take?.tags) return;
		shotBusy = takeId;
		try { await boardCommand({ command: 'set_take_tags', take_id: takeId, tags: { ...take.tags, title_card: titleCard } }); }
		catch (cause) { shotNotice = { text: cause instanceof Error ? cause.message : 'Saving the tag failed' }; }
		finally { shotBusy = null; }
	}

	/** The first cut to the score, planned in code from the tags and the score's sections: a new cut, opened in the Cuts tab. */
	async function cutToScore() {
		scoreBusy = 'cutting'; scoreError = null;
		try {
			const body = (await (await fetch(`/api/projects/${project.project_id}/cuts/assemble`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ expected_version: project.version }) })).json()) as { ok: true; data: Project; cut_id: string | null; notes: string[] } | { ok: false; error: { message: string } };
			if (!body.ok) throw new Error(body.error.message);
			onUpdated(body.data);
			const cut = body.data.production.cuts?.find((entry) => entry.cut_id === body.cut_id);
			cutNotice = cut ? [`"${cut.name}": ${cut.entries.length} entries, ${cutLength(cut).toFixed(1)}s.`, ...body.notes].join(' · ') : null;
			if (body.cut_id) cutView.open(body.cut_id);
			tab = 'cuts';
		} catch (cause) { scoreError = cause instanceof Error ? cause.message : 'The first cut failed'; }
		finally { scoreBusy = null; }
	}

	// Drops on the Shots grid go through the one resolver (domain/drops): files on a shot are new takes of it,
	// files on open space are new shots.
	const dropContext = $derived<DropContext>({
		groupOf: (cardId) => { const card = draft.cards.find((entry) => entry.card_id === cardId); return card ? groupOf(card) : null; }
	});
	/** What letting go would do while files are held over the grid (null when nothing is held), and the shot under them. */
	let dropHint = $state<string | null>(null);
	let dropCard = $state<string | null>(null);
	const dropping = $derived(dropHint !== null);
	const gridTarget = (event: DragEvent): DropTarget => {
		const cardId = (event.target as Element | null)?.closest('[data-shot]')?.getAttribute('data-shot');
		return cardId ? { kind: 'shot', cardId } : { kind: 'space', groupId: 'main' };
	};
	function shotsDragOver(event: DragEvent) {
		if (!onAddFiles || !event.dataTransfer?.types.includes('Files')) return;
		event.preventDefault();
		event.dataTransfer.dropEffect = 'copy';
		const target = gridTarget(event);
		dropCard = target.kind === 'shot' ? target.cardId : null;
		dropHint = dropLabel(dropMeaning({ kind: 'files' }, target, dropContext), { shot: draft.cards.find((card) => card.card_id === dropCard)?.title });
	}
	function shotsDrop(event: DragEvent) {
		const target = gridTarget(event);
		dropHint = null; dropCard = null;
		if (!onAddFiles || !event.dataTransfer?.types.includes('Files')) return;
		event.preventDefault();
		void droppedFiles(event.dataTransfer).then((files) => {
			const meaning = dropMeaning({ kind: 'files', media: files.map((file) => mediaKind(file.name) ?? 'other') }, target, dropContext);
			if (meaning.kind === 'new-take') onAddFiles?.(files, { cardId: meaning.cardId });
			else if (meaning.kind === 'new-shots') onAddFiles?.(files, addTo ? { groupId: addTo } : undefined);
			else if (meaning.kind === 'nothing') shotNotice = { text: meaning.why };
		});
	}
	function shotsPicked(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const files = pickedFiles(input.files);
		input.value = '';
		onAddFiles?.(files, addTo ? { groupId: addTo } : undefined);
	}

	let busy = $state(false);
	/** V1S-378: the cut whose Score prompt panel is open. */
	let saving = $state(false);
	let error = $state<string | null>(null);
	let draft = $state<ProductionState>({ status: 'empty', title: '', logline: '', premise: '', theme: '', cards: [], assets: [], updated_at: null });
	let loadedVersion = $state(-1);
	const unsaved = $derived(JSON.stringify(draft) !== JSON.stringify(project.production));
	const cloneProduction = (value: ProductionState): ProductionState => JSON.parse(JSON.stringify(value)) as ProductionState;

	/** The production the draft was last loaded from: what an unsaved edit is measured against. */
	let loadedProduction: ProductionState | null = null;
	$effect(() => {
		if (project.version !== loadedVersion || (draft.cards.length === 0 && project.production.cards.length > 0)) {
			const incoming = cloneProduction(project.production);
			// A change can arrive (from Review Room, every few seconds) while a shot is being edited: the edits are
			// kept and everything else is taken from what arrived (domain/merge-production).
			const sameProject = loadedProduction !== null && loadedVersion >= 0 && untrack(() => loadedProjectId) === project.project_id;
			draft = sameProject ? untrack(() => mergeProduction(loadedProduction!, draft, incoming)) : incoming;
			loadedVersion = project.version;
			loadedProduction = incoming;
			loadedProjectId = project.project_id;
		}
	});
	let loadedProjectId = '';

	// --- The work bar (Shots look 6): the open scene's code, title and length; Scene / All; Add shot.
	/** Scene shows the open scene's shots; All shows every scene under its own sticky heading. */
	let scope = $state<'scene' | 'all'>('scene');
	const sections = $derived(shotSections(project, draft));
	const shown = $derived(openSection(sections, openGroupId));
	/** Where Add shot puts a new shot: the scene on screen (nothing for Main, where new shots go anyway). */
	const addTo = $derived(scope === 'scene' && shown && shown.groupId !== MAIN_GROUP ? shown.groupId : null);
	let addOpen = $state(false);
	let addButton = $state<HTMLButtonElement>();
	let filesInput = $state<HTMLInputElement>();
	let folderInput = $state<HTMLInputElement>();
	function addItem(run: () => void) { addOpen = false; run(); }

	/** Empty shot: a new shot with no take yet, at the end of the scene on screen, selected so its details can be written. */
	async function addEmptyShot() {
		if (unsaved) { shotNotice = { text: 'Save the shot being edited first (Save in its details).' }; return; }
		const cardId = crypto.randomUUID();
		const card: StoryCard = {
			card_id: cardId,
			order: draft.cards.reduce((max, entry) => Math.max(max, entry.order + 1), 0),
			title: 'New shot',
			beat: 'Not written yet.',
			purpose: 'Added by hand on the Shots grid.',
			duration_ms: 3000,
			image_prompt: 'None yet (empty shot).',
			video_prompt: 'None yet (empty shot).',
			status: 'draft',
			...(addTo ? { group_id: addTo } : {})
		};
		saving = true; error = null;
		try { await request({ mode: 'save', expected_version: project.version, production: { ...draft, cards: [...draft.cards, card] } }); selectedShotId = cardId; onOpenDetails?.(); }
		catch (cause) { error = cause instanceof Error ? cause.message : 'Adding the shot failed'; }
		finally { saving = false; }
	}


	async function request(body: Record<string, unknown>) {
		const response = await fetch(`/api/projects/${project.project_id}/production`, {
			method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
		});
		const result = await response.json() as { ok: true; data: Project } | { ok: false; error: { message: string } };
		if (!result.ok) throw new Error(result.error.message);
		onUpdated(result.data);
		loadedVersion = result.data.version;
		draft = cloneProduction(result.data.production);
		return result.data;
	}

	async function generate() {
		if (project.production.story_plan) { error = 'Review the proposed story beats and draft their shots in the trailer plan above.'; return; }
		busy = true; error = null;
		try { const next = await request({ mode: 'generate', expected_version: project.version }); if (next.production.cards.length) tab = 'beats'; }
		catch (cause) { error = cause instanceof Error ? cause.message : 'Story build failed'; }
		finally { busy = false; }
	}

	/** Give a project from before the story plan an empty one, so it can be planned level by level. */
	async function beginPlan() {
		busy = true; error = null;
		try {
			const response = await fetch(`/api/projects/${project.project_id}/plan`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'begin', expected_version: project.version }) });
			const result = (await response.json()) as { ok: true; data: Project } | { ok: false; error: { message: string } };
			if (!result.ok) throw new Error(result.error.message);
			onUpdated(result.data);
		} catch (cause) { error = cause instanceof Error ? cause.message : 'The story plan could not be started'; }
		finally { busy = false; }
	}

	async function save() {
		saving = true; error = null;
		try { await request({ mode: 'save', expected_version: project.version, production: draft }); }
		catch (cause) { error = cause instanceof Error ? cause.message : 'Production save failed'; }
		finally { saving = false; }
	}
	// The selected shot: the grid marks it, the band shows its takes, the dock's Details tab edits it.
	let selectedShotId = $state('');
	let pickBusy = $state(false);
	const selectedShot = $derived(draft.cards.find((card) => card.card_id === selectedShotId) ?? null);
	/** Editor 9: shots whose pick has a technical or continuity marker on it, with the reasons (markers live on the saved cuts). */
	const newTakes = $derived(needsNewTake({ ...draft, cuts: project.production.cuts }));
	// What's on screen (Live chat 3): the grid's selected shot, while the grid is the view.
	$effect(() => { if (tab === 'beats') { screenNow.shotId = selectedShot?.card_id ?? null; screenNow.sceneId = null; } });
	const selectedPick = $derived(selectedShot ? pickFor(draft, selectedShot) : null);
	const selectedFacts = $derived(selectedShot ? shotCardFacts(selectedShot, draft.assets, selectedPick?.asset_id ?? null, shotCode(project, selectedShot)) : null);
	// The take being watched (Shots look 8): clicked in the band, shown by the shot, saved nowhere. Else the pick.
	let watching = $state<{ shot: string; take: string } | null>(null);
	const selectedTakes = $derived(selectedShot ? takesFor(draft, selectedShot.card_id, true) : []);
	const watchedTake = $derived(watching && watching.shot === selectedShotId ? (selectedTakes.find((take) => take.asset_id === watching?.take) ?? null) : null);
	const watchedId = $derived(watchedTake?.asset_id ?? selectedPick?.asset_id ?? '');
	/** The band's scene: the one on screen, or in All the selected shot's. */
	const bandScene = $derived(scope === 'scene' ? shown : (sections.find((section) => section.cards.some((card) => card.card_id === selectedShotId)) ?? shown));
	/** Play scene ran the scene as the selection; when it stops, the selection goes back to empty. */
	let sceneRun = false;
	$effect(() => { if (!reviewSequence.playing && sceneRun) { sceneRun = false; untrack(() => reviewSequence.clear()); } });
	function playScene() {
		pushNote = '';
		if (reviewSequence.items.length) { reviewSequence.playing = true; return; }
		const items = (bandScene?.cards ?? []).map((card) => playItemFor(live, card)).filter((item) => item !== null);
		if (!items.length) { pushNote = 'Nothing in this scene plays yet'; return; }
		sceneRun = true;
		reviewSequence.playThrough(items);
	}

	// Details: the selected shot's spec and prompts in the sections of the skill that wrote them.
	const specRows = $derived.by((): PromptSection[] => {
		const spec = selectedShot?.fit?.spec;
		if (!spec) return [];
		return [
			{ key: 'shot', label: 'Shot', text: `${SIZE_WORDS[spec.size]}, ${spec.angle}` },
			{ key: 'who', label: 'Who', text: spec.subjects.join(', ') },
			{ key: 'action', label: 'Action', text: spec.action },
			{ key: 'says', label: 'Says', text: spec.dialogue },
			{ key: 'where', label: 'Where', text: spec.location },
			{ key: 'light', label: 'Light', text: spec.light },
			{ key: 'camera', label: 'Camera', text: spec.camera_move },
			{ key: 'length', label: 'Length', text: `${spec.duration_s}s` }
		];
	});
	const videoRows = $derived(selectedShot ? (ghostSections(selectedShot.video_prompt) ?? [{ key: 'all', label: 'Prompt', text: selectedShot.video_prompt }]) : []);
	const imageRows = $derived(selectedShot ? (imageSections(selectedShot.image_prompt) ?? [{ key: 'all', label: 'Prompt', text: selectedShot.image_prompt }]) : []);
	/** Ghost's check on the video prompt as last written; an edit since then is checked again when the shot is sent. */
	const videoCheck = $derived.by(() => {
		const card = selectedShot;
		if (!card) return null;
		if (!ghostSections(card.video_prompt)) return { label: "Not in Ghost's sections", tone: 'note' as const };
		const saved = project.production.cards.find((entry) => entry.card_id === card.card_id);
		if (saved && saved.video_prompt !== card.video_prompt) return { label: 'Edited · checked on send', tone: 'note' as const };
		const found = card.fit?.qc;
		if (!found) return { label: 'Checked on send', tone: 'note' as const };
		return found.length ? { label: `${found.length} to fix`, tone: 'fix' as const, lines: found } : { label: 'Check clean', tone: 'clean' as const };
	});
	function editVideoPrompt(card: StoryCard, key: string, text: string) {
		const next = key === 'all' ? text : withGhostSection(card.video_prompt, key, text);
		updateCard(card.card_id, { video_prompt: next, ...(card.fit ? { fit: { ...card.fit, prompt_edited: true } } : {}) });
	}
	function editImagePrompt(card: StoryCard, key: string, text: string) {
		updateCard(card.card_id, { image_prompt: key === 'all' ? text : withImageSection(card.image_prompt, key, text) });
	}

	/** The viewer is open over the grid (Space on a shot). */
	let viewerOpen = $state(false);
	// Selecting a shot fetches its pick's proxy, so the viewer has it by the time Space is pressed.
	$effect(() => { if (selectedPick?.kind === 'video') void fetch(proxyUrl(selectedPick.url)).catch(() => null); });

	/** True once the pick is saved. */
	async function makePick(cardId: string, takeId: string): Promise<boolean> {
		if (pickBusy) return false;
		pickBusy = true; error = null;
		try { await boardCommand({ command: 'set_pick', card_id: cardId, take_id: takeId }); return true; }
		catch (cause) { error = cause instanceof Error ? cause.message : 'Could not change the pick'; return false; }
		finally { pickBusy = false; }
	}

	/** A review decision made in the viewer: the shot's status, or excluding one take. Sent to Review Room at once. */
	async function reviewTake(take: ProductionAsset, change: { status?: ReviewStatus; excluded?: boolean }) {
		if (pickBusy || !take.card_id) return;
		pickBusy = true; error = null;
		// Sent at once; when Review Room cannot be reached it is kept, marked on the shot and tried again (ADR 0008).
		const result = await roomState.send(project, { take_id: take.asset_id, card_id: take.card_id, ...change });
		if (result.ok) onUpdated(result.project);
		else if (!result.kept) error = result.message;
		pickBusy = false;
	}

	// The selection (CONTEXT.md): shots gathered in the strip under the grid, played in order, pushed to a cut.
	/** The project as the grid shows it, unsaved edits included. */
	const live = $derived<Project>({ ...project, production: draft });
	let pushNote = $state('');
	/** Lengths read from the files, for takes that arrived before lengths were recorded (seconds by take id). */
	let readLengths = $state<Record<string, number>>({});
	$effect(() => {
		for (const item of reviewSequence.items) {
			const take = draft.assets.find((asset) => asset.asset_id === item.assetId);
			if (!take || take.out_s !== undefined || take.duration_s !== undefined || untrack(() => item.assetId in readLengths)) continue;
			void loadClipMetadata(take.url).then((clip) => { readLengths[item.assetId] = clip.duration; }).catch(() => null);
		}
	});

	/** Shift-click on a shot adds it to the selection, or takes it out. */
	function toggleInSelection(card: StoryCard) {
		const position = reviewSequence.position(card.card_id);
		const item = playItemFor(live, card);
		if (position) reviewSequence.remove(card.card_id);
		else if (item) reviewSequence.toggle(item);
		else pushNote = 'A still pick does not play in a selection';
	}

	// An entry follows its shot: a new pick replaces it unless a take is auditioned there; a benched or removed shot leaves.
	$effect(() => {
		const usable = new Set(draft.assets.filter((asset) => asset.kind === 'video' && !asset.rejected).map((asset) => asset.asset_id));
		const wanted = reviewSequence.items.map((item) => {
			const card = draft.cards.find((entry) => entry.card_id === item.id);
			return { id: item.id, item: card ? playItemFor(live, card) : null };
		});
		untrack(() => { for (const { id, item } of wanted) reviewSequence.sync(id, item, (assetId) => usable.has(assetId)); });
	});

	/** One button: the selection's order, takes, trims and ramps become a new cut named "Cut N". */
	async function pushSelection() {
		if (pickBusy) return;
		// The gathered shots, else the scene in order; shots that cannot play are left out and named (bandPush).
		const { items, left } = bandPush(live, bandScene?.cards ?? [], reviewSequence.items);
		if (!items.length) { pushNote = 'Nothing in this scene plays yet'; return; }
		const built = selectionEntries(project, items, readLengths);
		if (!built.ok) { pushNote = `Still reading ${built.unknown.length} ${built.unknown.length === 1 ? 'take' : 'takes'}; try again`; return; }
		pickBusy = true; error = null; pushNote = '';
		const name = nextCutName(project.production);
		try {
			const response = await fetch(`/api/projects/${project.project_id}/cuts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ command: 'push_cut', expected_version: project.version, name, entries: built.entries }) });
			const body = await response.json();
			if (!body.ok) throw new Error(body.error?.message ?? 'Push failed');
			onUpdated(body.data);
			pushNote = pushedLine(name, left);
		} catch (cause) { pushNote = cause instanceof Error ? cause.message : 'Push failed'; }
		finally { pickBusy = false; }
	}

	// The render queue up to approval (slice 8): "Queue re-render" in the viewer's review block.
	type RenderProviderInfo = { id: RenderProviderId; label: string; models: Array<{ id: string; label: string; kind: 'video' | 'still'; wired: boolean }>; resolutions: string[]; setup: { ready: true } | { ready: false; reason: string } };
	let renderProviders = $state<RenderProviderInfo[]>([]);
	let renderBusy = $state(false);
	$effect(() => {
		if (!viewerOpen || renderProviders.length) return;
		void fetch(`/api/projects/${project.project_id}/renders`).then((response) => response.json()).then((body: { providers?: RenderProviderInfo[] }) => { renderProviders = body.providers ?? []; }).catch(() => null);
	});
	async function renderAction(body: Record<string, unknown>): Promise<Render | null> {
		if (renderBusy) return null;
		renderBusy = true; error = null;
		try {
			const response = await fetch(`/api/projects/${project.project_id}/renders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, expected_version: project.version }) });
			const result = (await response.json().catch(() => null)) as { ok?: boolean; data?: Project; render?: Render | null; error?: { message?: string } } | null;
			if (!result?.ok || !result.data) { error = result?.error?.message ?? 'The render queue could not be changed'; return null; }
			onUpdated(result.data);
			return result.render ?? null;
		} finally { renderBusy = false; }
	}
	/** Queue, or ask again with other words; an entry that is drafting goes straight to the Agent. */
	async function askRerender(body: Record<string, unknown>) {
		const entry = await renderAction(body);
		if (!entry || renderState(entry) !== 'drafting') return;
		await tick();
		await renderAction({ action: 'draft', render_id: entry.request_id });
	}

	/** The notes reviewers left on a take's shot in Review Room; none when it is not stored there or cannot be read. */
	async function notesFor(take: { asset_id: string }) {
		const response = await fetch(`/api/projects/${project.project_id}/review-room`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'notes', take_id: take.asset_id }) });
		const body = (await response.json().catch(() => null)) as { ok?: boolean; notes?: import('$lib/domain/review-notes').ReviewNote[] } | null;
		return body?.ok ? (body.notes ?? []) : [];
	}

	// Live chat 8: the voice opens a shot in the viewer (or closes it) and sets a pick through here.
	$effect(() => {
		const off = [
			liveSteering.provide('shot', (cardId) => { if (cardId) openViewer(cardId); else viewerOpen = false; }),
			liveSteering.provide('viewer', () => viewerOpen && tab === 'beats'),
			liveSteering.provide('pick', (cardId, takeId) => makePick(cardId, takeId))
		];
		return () => off.forEach((undo) => undo());
	});

	function openViewer(cardId?: string) {
		const target = cardId ?? selectedShotId ?? draft.cards[0]?.card_id;
		if (!target) return;
		selectedShotId = target;
		viewerOpen = true;
		onOpenDetails?.();
	}

	// Growing a shot in place (Shots look 7, GitHub #53 / V1S-532): double-click or Enter grows the shot to span three
	// columns, playing its pick full-frame; the other cards move aside over 260ms. Esc, Enter or another double-click
	// shrinks it; up and down step to the next shot and the grown card moves with them.
	let grownId = $state('');
	let playing = $state(true);
	let muted = $state(false);
	let gridBox = $state<HTMLElement | null>(null);
	let gridWidth = $state(0);
	let gridHeight = $state(0);
	/** Set for the moment a grow lays out, so the shell's columns snap instead of sliding under the animation. */
	let sizing = $state(false);
	const GAP = 6;
	/** The room the frame under the pointer needs under the lanes (a 160px 16:9 frame and its timecode). */
	const PREVIEW = 116;
	/** Measured on the grown card: its height besides the picture, and its height under the lanes. */
	let around = $state({ rest: 172, below: 86 });
	let growRows = $state(1);
	const columns = $derived(Math.max(1, Math.floor((gridWidth - 16 + GAP) / (190 + GAP))));
	const growSpan = $derived(Math.min(3, columns));
	/** The grown picture's width: as wide as its columns, or as wide as fits the grid's height with room for the preview. */
	const playerWidth = $derived.by(() => {
		const column = (gridWidth - 16 - (columns - 1) * GAP) / columns;
		const card = growSpan * column + (growSpan - 1) * GAP - 12;
		const fit = gridHeight - 14 - (scope === 'all' ? 44 : 0) - around.rest - Math.max(0, PREVIEW - around.below);
		return Math.max(Math.min(card, 160), Math.min(card, (fit * 16) / 9));
	});
	/** The shots in the order the grid shows them, which up and down walk. */
	const gridCards = $derived(scope === 'scene' ? (shown?.cards ?? []) : sections.flatMap((section) => section.cards));

	const cardsOnGrid = () => [...(gridBox?.querySelectorAll<HTMLElement>('.shot[data-shot]') ?? [])];
	/** Measures the grown card and gives it the rows its height covers, so the cards beside it pack tight. */
	async function settleGrown() {
		await tick();
		const card = gridBox?.querySelector<HTMLElement>('.shot.grown');
		if (!card) return;
		const picture = card.querySelector<HTMLElement>('.picture');
		const lanes = card.querySelector<HTMLElement>('.scrub');
		const rest = card.offsetHeight - (picture?.offsetHeight ?? 0);
		// Boxes, scaled back by the card's own: it may be mid-slide (a transform), which offsets would not survive.
		const box = card.getBoundingClientRect();
		const below = lanes && box.height ? ((box.bottom - lanes.getBoundingClientRect().bottom) * card.offsetHeight) / box.height : around.below;
		if (Math.abs(rest - around.rest) > 1 || Math.abs(below - around.below) > 1) { around = { rest, below }; await tick(); }
		const other = gridBox?.querySelector<HTMLElement>('.shot[data-shot]:not(.grown)');
		growRows = other && columns > growSpan ? Math.max(1, Math.ceil((card.offsetHeight + GAP) / (other.offsetHeight + GAP))) : 1;
		await tick();
	}
	/** Changes the grid and slides every card from where it was to where it lands. */
	async function moveCards(change: () => void) {
		const keyOf = (card: HTMLElement) => card.dataset.shot;
		const before = boxesOf(cardsOnGrid(), keyOf);
		sizing = true;
		change();
		await settleGrown();
		slideFrom(before, cardsOnGrid(), keyOf);
		requestAnimationFrame(() => (sizing = false));
		const grownCard = gridBox?.querySelector<HTMLElement>('.shot.grown');
		if (grownCard && gridBox) {
			if (!grownCard.contains(document.activeElement)) grownCard.focus({ preventScroll: true });
			bringIntoView(gridBox, grownCard, scope === 'all' ? 44 : 8, Math.max(8, PREVIEW - around.below));
		}
	}
	/** Grows a shot in place, or shrinks it when it is the one grown. */
	function toggleGrown(cardId: string) {
		const growing = grownId !== cardId;
		void moveCards(() => {
			selectedShotId = cardId;
			if (growing) { playing = true; growRows = 1; }
			if (growing !== !!grownId) onGrown?.(growing);
			grownId = growing ? cardId : '';
		});
	}
	/** Up and down: the next or previous shot on the grid grows, and the one grown shrinks. */
	function stepGrown(by: -1 | 1) {
		const at = gridCards.findIndex((card) => card.card_id === grownId);
		const next = gridCards[step(gridCards.length, at, by)];
		if (!next || next.card_id === grownId) return;
		void moveCards(() => { selectedShotId = next.card_id; grownId = next.card_id; playing = true; growRows = 1; });
	}
	// A grown shot shrinks, without moving anything, when it leaves the grid (another scene, All, another stage).
	$effect(() => {
		if (!grownId) return;
		if (tab !== 'beats' || viewerOpen || !gridCards.some((card) => card.card_id === grownId)) untrack(() => { grownId = ''; onGrown?.(false); });
	});
	// The grid's size changes the grown picture's, so its rows are measured again.
	$effect(() => { void gridWidth; void gridHeight; void scope; if (grownId) untrack(() => void settleGrown()); });

	/** The Shots grid's keys: Space opens the viewer (or plays and pauses a grown shot), G groups, Enter grows, Esc shrinks, M mutes, up and down step. */
	function gridKey(event: KeyboardEvent) {
		if (tab !== 'beats' || viewerOpen || reviewSequence.playing || addOpen || higgsfieldOpen || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
		const target = event.target as HTMLElement | null;
		if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT|A)$/.test(target.tagName))) return;
		const onGrid = !target || target === document.body || !!target.closest('.shots');
		const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
		if (grownId && onGrid) {
			if (key === 'Escape') { event.preventDefault(); toggleGrown(grownId); return; }
			if (key === 'ArrowDown' || key === 'ArrowUp') { event.preventDefault(); stepGrown(key === 'ArrowDown' ? 1 : -1); return; }
			if (key === 'm') { event.preventDefault(); muted = !muted; return; }
			if (key === ' ' && target?.tagName !== 'BUTTON') { event.preventDefault(); playing = !playing; return; }
		}
		if (key === 'Enter' && onGrid && target?.tagName !== 'BUTTON' && (grownId || selectedShotId)) { event.preventDefault(); toggleGrown(grownId || selectedShotId); return; }
		if (key === 'g') { event.preventDefault(); void groupGathered(); return; }
		// P: the take being watched in the band becomes the pick (Shots look 8).
		if (key === 'p' && selectedShot) {
			// The same checks as the Make pick button: nothing while busy or unsaved, never an excluded take or the pick itself.
			const takeId = pickByKey({ busy: pickBusy || unsaved || shotBusy !== null, pickId: selectedPick?.asset_id ?? null, watched: watchedTake });
			if (takeId) { event.preventDefault(); void makePick(selectedShot.card_id, takeId); return; }
		}
		if (key !== ' ' || (target && target.tagName === 'BUTTON')) return;
		if (!selectedShotId && !draft.cards.length) return;
		event.preventDefault();
		openViewer(selectedShotId || draft.cards[0].card_id);
	}

	/** G: the gathered shots (the selection, else the selected shot) become a new group named "Group N", with no dialog. */
	async function groupGathered() {
		const ids = reviewSequence.items.length ? reviewSequence.items.map((item) => item.id) : selectedShotId ? [selectedShotId] : [];
		if (!ids.length || pickBusy) return;
		if (unsaved) { pushNote = 'Save the workspace before grouping'; return; }
		pickBusy = true; error = null;
		const name = nextGroupName(project.production);
		const groupId = crypto.randomUUID();
		try {
			await boardCommand({ command: 'create_group', group_id: groupId, name });
			await boardCommand({ command: 'move_beats', group_id: groupId, card_ids: ids });
			pushNote = `${ids.length === 1 ? '1 shot is' : `${ids.length} shots are`} now ${name}`;
		} catch (cause) { pushNote = cause instanceof Error ? cause.message : 'Grouping failed'; }
		finally { pickBusy = false; }
	}

	/** Shows a node inside another element of the page (the dock), keeping it part of this component. */
	function portal(node: HTMLElement, target: HTMLElement | null) {
		const place = (host: HTMLElement | null) => { if (host && node.parentNode !== host) host.appendChild(node); };
		place(target);
		return { update: place, destroy: () => node.remove() };
	}

	function updateCard(cardId: string, patch: Partial<StoryCard>) {
		draft.cards = draft.cards.map((card) => card.card_id === cardId ? { ...card, ...patch } : card);
	}

	function downloadManifest() {
		const payload = { schema: 'csp-production-manifest.v1', exported_at: new Date().toISOString(), project_id: project.project_id, project_version: project.version, production: draft };
		const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
		const anchor = document.createElement('a'); anchor.href = url; anchor.download = `${project.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-production.json`; anchor.click();
		URL.revokeObjectURL(url);
	}

	const totalDuration = $derived(draft.cards.reduce((sum, card) => sum + card.duration_ms, 0));

	// Cuts are stored state, read from the project (not the draft) and changed only by cut commands.
	/** What the first cut to the score did, said on the Cut stage. */
	let cutNotice = $state<string | null>(null);
	const onCutStage = $derived(tab === 'cuts' || tab === 'editor' || tab === 'sound' || tab === 'deliver');
</script>

<svelte:window onkeydown={gridKey} />

<!-- The score, its analysis, the shot tags and the first cut to it: one quiet line on the Cut stage's Picture step (moved from Shots, Shots look 6). -->
{#snippet scoreLine()}
	<div class="scoreline" aria-label="Score">
		<span class="cp label">Score</span>
		{#if score}
			<span class="name" title={score.name}>{score.name}</span>
			<span class="facts">{clockOf(score.duration_s)}{score.bpm ? ` · ${score.bpm} BPM` : ''} · {score.beats.length} beats</span>
			{#if score.analysis?.source === 'essentia' && score.analysis.status === 'done' && score.sections?.length}
				<span class="facts" title={score.sections.map((s) => `${clockOf(s.start)}–${clockOf(s.end)} ${s.label} (energy ${s.energy})`).join('\n')}>{score.sections.map((s) => s.label).join(' · ')}</span>
			{:else if score.analysis?.status === 'failed'}
				<span class="cp bad" title={score.analysis.error}>Essentia failed</span>
			{/if}
		{:else}
			<span class="hint">None yet; the first cut is made to it</span>
		{/if}
		<span class="grow"></span>
		{#if score}
			<button type="button" class="tg" onclick={() => void analyseScore()} disabled={scoreBusy !== null} title="Send the score to your Essentia service for its beats, energy and sections (verse, chorus…); the first cut follows them">{scoreBusy === 'analysing' ? 'Analysing…' : score.analysis?.status === 'done' ? 'Re-analyse' : 'Analyse'}</button>
			<label class={['tg', scoreBusy && 'busy']}>{scoreBusy === 'upload' ? 'Adding…' : 'Replace'}<input type="file" accept="audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg,.aif,.aiff" class="sr-only" disabled={scoreBusy !== null} onchange={(event) => { void uploadScore(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} /></label>
			<button type="button" class="tg" onclick={() => void removeScore()} disabled={scoreBusy !== null}>Remove</button>
		{:else}
			<label class={['key', scoreBusy && 'busy']}>{scoreBusy === 'upload' ? 'Adding…' : 'Add score…'}<input type="file" accept="audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg,.aif,.aiff" class="sr-only" disabled={scoreBusy !== null} onchange={(event) => { void uploadScore(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} /></label>
		{/if}
		{#if tagging}
			<span class="facts">Tagging {tagging.done + 1 > tagging.total ? tagging.total : tagging.done + 1} of {tagging.total}{tagging.failed ? ` · ${tagging.failed} failed` : ''}</span>
			<button type="button" class="tg" onclick={() => (stopTagging = true)}>Stop</button>
		{:else if untaggedPicks.length}
			<button type="button" class="key" onclick={() => void tagShots()} disabled={scoreBusy !== null} title="Caption each shot's pick (your caption gateway, else the Agent's model) and measure its motion, one shot at a time; the first cut is planned from these tags">Tag shots · {untaggedPicks.length}</button>
		{/if}
		<button type="button" class="key go" onclick={() => void cutToScore()} disabled={!score || scoreBusy !== null || tagging !== null || draft.cards.length === 0} title="Plan a first cut in code from the shots' tags and the score's sections: calm shots held in quiet parts, moving shots cut fast in loud ones, every cut on a beat, the whole score covered, ending on the title card. Shots and the board are not changed.">{scoreBusy === 'cutting' ? 'Cutting…' : 'First cut to score'}</button>
	</div>
	{#if scoreError}<p class="scoreline-error" role="alert">{scoreError}</p>{/if}
{/snippet}

<section class={['h-full', onCutStage || tab === 'beats' ? 'overflow-hidden' : 'overflow-y-auto']} aria-label="Production workspace">
	<!-- The story plan carries its own bar (levels, Save, Approve), Shots its work bar (Save is in a shot's details) and Prep its own grid (Prep look 2); every other view keeps the workspace strip. -->
	{#if !(tab === 'story' && project.production.story_plan) && !onCutStage && tab !== 'beats' && tab !== 'prep'}
	<div class="sticky top-0 z-10 flex min-w-max items-center justify-end gap-3 border-b border-[oklch(.312_.004_70)] bg-[oklch(.190_.004_70)]/95 px-4 py-2 backdrop-blur">
		<span class="meta-label text-[oklch(.589_.004_70)]">{draft.cards.length} shots · {(totalDuration / 1000).toFixed(0)}s</span>
		<button type="button" class="btn btn-accent" onclick={() => void save()} disabled={saving || busy}>{saving ? 'Saving…' : 'Save workspace'}</button>
	</div>
	{/if}

	{#if error}<div class="mx-4 mt-3 border border-gate-failed/50 bg-gate-failed/5 px-3 py-2 text-gate-failed" role="alert">{error}</div>{/if}

	{#if tab === 'story'}
		<!-- Live chat 11 (V1S-576): what the Agent proposes fills in here, wider than the column below on a computer. -->
		<div class="mx-auto max-w-[1240px] px-5 pt-5 empty:hidden"><LiveStory projectId={project.project_id} /></div>
		{#if project.production.story_plan}
			<!-- A project with a story plan: the plan is the whole Story stage (brief, acts, scenes, story beats, shot list). -->
			<StoryPlan {project} {onUpdated} />
		{:else}
		<!-- An episode imported from a series, or a project from before the story plan: its own outline and notes. -->
		<div class="mx-auto max-w-4xl p-5">
			{#if project.series}
				<SeasonStructure {project} />
			<div class="mb-12"><EpisodeOutline {project} cards={draft.cards} {onUpdated} /></div>
			{:else}
				<p class="mb-6 flex flex-wrap items-center gap-3 text-[12px] text-ink-3"><button type="button" class="key go" disabled={busy} onclick={() => void beginPlan()}>Start a story plan</button>Plan this project level by level: brief, acts, scenes, story beats, shot list. Nothing on the board changes.</p>
			{/if}
			{#if !project.series}<div class="mb-8"><Pitch {project} {onUpdated} /></div>{/if}
			<details open>
				<summary class="mb-5 cursor-pointer text-sm text-ink-2">Brief and working story notes</summary>
			<div class="mb-12">
				<BriefSheet {project} {onUpdated} />
				<details class="mt-4">
					<summary class="cursor-pointer font-mono text-[10px] uppercase tracking-[.14em] text-[oklch(.516_.004_70)]">Stage gate · {project.stage.id} (optional)</summary>
					<div class="mt-2 max-w-md"><StageGatePanel {project} {onUpdated} /></div>
				</details>
			</div>
			<div class="flex items-start gap-4">
				<div class="grow">
					<div class="meta-label text-ink-3">{project.production.story_plan ? 'WORKING STORY NOTES' : 'DRAFT STORY SPINE'}</div>
					<h2 class="mt-2 text-xl font-semibold text-[oklch(.922_.004_70)]">{draft.title || project.title}</h2>
					<p class="mt-2 max-w-3xl text-[13px] leading-6 text-ink-2">{draft.logline || 'Generate the first story draft from the seed, interview evidence, and selected creative voice.'}</p>
				</div>
				{#if !project.production.story_plan}<button type="button" class="btn btn-accent" onclick={() => void generate()} disabled={busy}>{busy ? 'The Agent is building…' : draft.cards.length ? 'Rebuild story' : 'Build story draft'}</button>{/if}
			</div>
			<div class="mt-5 grid gap-4 md:grid-cols-2">
				<label class="workspace-field"><span>Premise</span><textarea bind:value={draft.premise} rows="9" placeholder="The complete dramatic premise…"></textarea></label>
				<label class="workspace-field"><span>Theme / dramatic question</span><textarea bind:value={draft.theme} rows="9" placeholder="What the story is really testing…"></textarea></label>
			</div>
			</details>
		</div>
		{/if}
	{:else if tab === 'prep'}
		<PrepWorkspace {project} {onUpdated} onContinue={() => tab = 'story'} />
	{:else if tab === 'beats'}
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div class="shots" data-sizing={sizing ? '' : undefined} ondragover={shotsDragOver} ondragleave={(event) => { if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) { dropHint = null; dropCard = null; } }} ondrop={shotsDrop}>
		<!-- The work bar: one quiet line. Dropping files anywhere on the grid still adds them. -->
		<div class="workbar">
			{#if scope === 'scene' && shown}
				{#if shown.code}<span class="sc">{shown.code}</span>{/if}<span class="ttl">{shown.title}</span><span class="ct">{shotsLine(shown.cards)}</span>
			{:else}
				<span class="sc">All scenes</span><span class="ct">{shotsLine(draft.cards)}</span>
			{/if}
			<span class="grow"></span>
			<div class="seg" role="group" aria-label="Show">
				<button type="button" class="tg" aria-pressed={scope === 'scene'} onclick={() => (scope = 'scene')}>Scene</button>
				<button type="button" class="tg" aria-pressed={scope === 'all'} onclick={() => (scope = 'all')}>All</button>
			</div>
			{#if onAddFiles}
				<button type="button" class="tg add" bind:this={addButton} aria-haspopup="menu" aria-expanded={addOpen} onclick={() => (addOpen = !addOpen)}><span aria-hidden="true">+</span>Add shot<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 4l2.5 2.5L7.5 4" /></svg></button>
				<JoinedDropdown bind:open={addOpen} trigger={addButton} width={220} tab label="Add shot">
					<div class="jm">
						<p class="jm-head cp">Add to {addTo && shown?.code ? shown.code : 'the project'}</p>
						<button type="button" class="jm-item" role="menuitem" disabled={saving} onclick={() => addItem(() => void addEmptyShot())}><span>Empty shot</span></button>
						<button type="button" class="jm-item" role="menuitem" onclick={() => addItem(() => filesInput?.click())}><span>Files…</span></button>
						<button type="button" class="jm-item" role="menuitem" onclick={() => addItem(() => folderInput?.click())}><span>Folder…</span></button>
						{#if onImportRenders}<button type="button" class="jm-item" role="menuitem" onclick={() => addItem(() => (higgsfieldOpen = true))}><span>From Higgsfield…</span></button>{/if}
					</div>
				</JoinedDropdown>
				<input bind:this={filesInput} type="file" multiple accept="image/*,video/*" class="sr-only" tabindex="-1" aria-hidden="true" onchange={shotsPicked} />
				<input bind:this={folderInput} type="file" multiple webkitdirectory class="sr-only" tabindex="-1" aria-hidden="true" onchange={shotsPicked} />
			{/if}
		</div>
		{#if shotNotice}
			<p class="notice" role="status">
				<span class="grow">{shotNotice.text}</span>
				{#if shotNotice.undo && shotNotice.undo.version === project.version}<button type="button" class="tg" onclick={() => void undoRemove()} disabled={shotBusy !== null}>Undo</button>{/if}
				<button type="button" class="tg" onclick={() => (shotNotice = null)}>Dismiss</button>
			</p>
		{/if}
		{#if higgsfieldOpen && onImportRenders}<HiggsfieldImport have={importedJobs} onImport={onImportRenders} onclose={() => (higgsfieldOpen = false)} />{/if}
		{#snippet shotCard(card: StoryCard)}
			{@const pick = pickFor(draft, card)}
			<ShotCard {card} pick={card.card_id === selectedShotId && watchedTake ? watchedTake : pick} newTake={newTakes.get(card.card_id)?.map((fix) => fix.reason) ?? []} facts={shotCardFacts(card, draft.assets, pick?.asset_id ?? null, shotCode(project, card))} selected={card.card_id === selectedShotId} grown={card.card_id === grownId} span={card.card_id === grownId ? { columns: growSpan, rows: growRows } : null} {playerWidth} bind:playing bind:muted ongrow={() => toggleGrown(card.card_id)} dropTarget={card.card_id === dropCard} position={reviewSequence.position(card.card_id)} tag={roomState.waiting(card.card_id) ? { text: 'Not sent', tone: 'bad', title: `This review has not reached Review Room yet (${roomState.waiting(card.card_id)}); it is tried again every few seconds` } : roomState.marked(card.card_id) ? { text: 'Review Room', tone: 'warn', title: 'Changed in Review Room a moment ago' } : null} onselect={(gather) => { selectedShotId = card.card_id; if (gather) toggleInSelection(card); }} onopen={() => openViewer(card.card_id)} />
		{/snippet}
		<!-- Each scene's cards are one grid of their own, so a grown shot's neighbours fill in around it (dense) without crossing a heading. -->
		<!-- Grown, the grid keeps room past its last row for the frame shown under the lanes, so the card can always scroll clear of the bands. -->
		<div class="grid-scroll" style:padding-bottom={grownId ? `${12 + Math.max(0, PREVIEW - around.below)}px` : undefined} bind:this={gridBox} bind:clientWidth={gridWidth} bind:clientHeight={gridHeight}>
			<div class="shot-grid">
				{#if scope === 'scene'}
					<div class="run">{#each shown?.cards ?? [] as card (card.card_id)}{@render shotCard(card)}{/each}</div>
				{:else}
					{#each sections as section (section.groupId)}
						<h3 class="sech">{#if section.code}<span class="sc">{section.code}</span>{/if}<span class="ttl">{section.title}</span><span class="ct">{shotsLine(section.cards)}</span></h3>
						<div class="run">{#each section.cards as card (card.card_id)}{@render shotCard(card)}{/each}</div>
					{/each}
				{/if}
			</div>
			{#if draft.cards.length === 0}<button type="button" class="empty-action" onclick={() => void generate()} disabled={busy}>Build the story draft to create ordered cards</button>
			{:else if scope === 'scene' && !shown?.cards.length}<p class="cp nothing">No shots in this scene yet · Add shot, or drop files here</p>{/if}
		</div>
		{#if dropping}<div class="shots-drop-hint cp" aria-hidden="true">{dropHint}</div>{/if}
		<!-- The takes band stays put under the grid, so selecting a shot never moves the page. -->
		<div class="bands-area side-solid z-[5]"><div class="bands">
			<TakesBand facts={selectedFacts} takes={selectedTakes} {watchedId} busy={pickBusy || unsaved || shotBusy !== null} {notFiled} onwatch={(takeId) => (watching = { shot: selectedShotId, take: takeId })} onpick={(takeId) => selectedShot && void makePick(selectedShot.card_id, takeId)} />
			<SceneStrip project={live} code={bandScene?.code ?? ''} title={bandScene?.title ?? ''} cards={bandScene?.cards ?? []} pushable={bandPush(live, bandScene?.cards ?? [], reviewSequence.items).items.length > 0} selectedId={selectedShotId} gathered={reviewSequence.items.map((item) => item.id)} read={readLengths} busy={pickBusy || unsaved || shotBusy !== null} note={pushNote}
				onselect={(id) => { if (id.startsWith('+')) { const card = draft.cards.find((entry) => entry.card_id === id.slice(1)); selectedShotId = id.slice(1); if (card) toggleInSelection(card); } else selectedShotId = id; }}
				onplay={playScene} onpush={() => void pushSelection()} />
		</div></div>
		{#if reviewSequence.playing}<SequencePlayer {project} {onUpdated} />{/if}
		</div>
	{:else}
		<!-- The Cut stage: Picture, Editor, Sound and Deliver (slice 7, ADR 0015). -->
		<CutStage {project} bind:tab {detailsHost} {onUpdated} onAgent={onOpenAgent} onManifest={draft.cards.length ? downloadManifest : undefined} notice={cutNotice} score={scoreLine} />
	{/if}
	{#if viewerOpen && tab === 'beats'}
		<Viewer production={draft} cards={draft.cards} codeOf={(card) => shotCode(project, card)} {notesFor} notesStamp={roomState.marks[selectedShotId] ?? 0} roomHref={(cardId, take) => shotRoomLink(page.data.reviewRoomUrl, project, cardId, take)} bind:shotId={selectedShotId} busy={pickBusy || unsaved || shotBusy !== null} reviewHost={detailsHost} onclose={() => (viewerOpen = false)} onpick={(cardId, takeId) => void makePick(cardId, takeId)} onreview={(take, change) => void reviewTake(take, change)}>
			{#snippet rerender(take: ProductionAsset)}
				{@const entry = openRerenderFor(project.production.generations ?? [], take.asset_id) ?? null}
				{@const source = requestSource(take, project.production.generations ?? [])}
				{@const fixes = fixesForTake(project.production, take.asset_id).map((fix) => fix.reason)}
				{#if entry || take.review_status === 'needs_changes' || fixes.length}
					<Rerender render={entry} {fixes} blocked={source.kind === 'none' ? source.reason : null} providers={renderProviders} busy={renderBusy || unsaved}
						onqueue={(input) => void askRerender({ action: 'queue', take_id: take.asset_id, ...input })}
						onask={(words) => entry && void askRerender(words ? { action: 'redraft', render_id: entry.request_id, requested_change: words } : { action: 'draft', render_id: entry.request_id })}
						onedit={(prompt) => entry && void renderAction({ action: 'edit', render_id: entry.request_id, prompt })}
						onsettings={(settings) => entry && void renderAction({ action: 'settings', render_id: entry.request_id, ...settings })}
						onapprove={() => entry && void renderAction({ action: 'approve', render_id: entry.request_id })}
						onremove={() => entry && void renderAction({ action: 'remove', render_id: entry.request_id })} />
				{/if}
			{/snippet}
		</Viewer>
	{/if}
	{#if detailsHost && !onCutStage}
		<div class="shot-details" use:portal={detailsHost}>
			{#if tab !== 'beats' || !selectedShot || !selectedFacts}
				<p class="cp none">Select a shot in the Shots grid to see its details</p>
			{:else}
				{@const card = selectedShot}
				{@const tagged = selectedPick}
				{@const roomHref = shotRoomLink(page.data.reviewRoomUrl, project, card.card_id, selectedPick)}
				<p class="cp head"><b>{selectedFacts.code}</b><span data-status={selectedFacts.status}>{selectedFacts.statusLabel}</span><span>{selectedFacts.length}</span>{#if roomHref}<a class="room" href={roomHref} target="_blank" rel="noopener" title="Open this in Review Room, where clients review">Review Room</a>{/if}</p>
				{#if unsaved}<p class="save"><span class="cp">Edited, not saved</span><button type="button" class="key go" onclick={() => void save()} disabled={saving || busy}>{saving ? 'Saving…' : 'Save'}</button></p>{/if}
				<label class="cp" for="detail-title">Title</label>
				<input id="detail-title" value={card.title} oninput={(event) => updateCard(card.card_id, { title: event.currentTarget.value })} />
				<label class="cp" for="detail-beat">Story beat</label>
				<textarea id="detail-beat" value={card.beat} oninput={(event) => updateCard(card.card_id, { beat: event.currentTarget.value })} rows="4"></textarea>
				<p class="cp">Purpose</p>
				<p class="text">{card.purpose}</p>
				{#if tagged?.tags}
					<p class="cp">Seen in the pick</p>
					<p class="text" title={[tagged.tags.place && `Place: ${tagged.tags.place}`, tagged.tags.subjects.length ? `Who: ${tagged.tags.subjects.join(', ')}` : '', tagged.tags.shot_size && `Shot: ${tagged.tags.shot_size}`, `Motion ${tagged.tags.motion}${tagged.tags.cuts ? ` · ${tagged.tags.cuts} cuts inside` : ''}`, `Tagged by ${tagged.tags.source}`].filter(Boolean).join('\n')}>{tagged.tags.caption}{tagged.tags.cuts > 3 ? ' (already an edit)' : ''}</p>
				{/if}
				{#if specRows.length}<PromptSections title="Shot spec" skill="Ghost" sections={specRows} scope={card.card_id} readonly />{/if}
				<PromptSections title="Image prompt" skill="ONE SHOT" sections={imageRows} scope={card.card_id} onedit={(key, text) => editImagePrompt(card, key, text)} />
				<PromptSections title="Video prompt" skill="Ghost" sections={videoRows} scope={card.card_id} check={videoCheck} onedit={(key, text) => editVideoPrompt(card, key, text)} />
				<MakeTake {project} {card} pick={selectedPick} {unsaved} {onUpdated} />
				<div class="actions">
					<button type="button" class="key" onclick={() => updateCard(card.card_id, { status: card.status === 'approved' ? 'draft' : 'approved' })} title="Whether this shot's writing is approved">{card.status === 'approved' ? 'Approved' : 'Draft'}</button>
					{#if tagged?.tags}<button type="button" class={['key', tagged.tags.title_card && 'on']} onclick={() => void setTitleCard(tagged.asset_id, !tagged.tags?.title_card)} disabled={shotBusy !== null} title="The title card closes the first cut as its end tag, after the music">Title card</button>{/if}
					<button type="button" class="key" onclick={() => void setBenched(card, !card.benched)} disabled={shotBusy !== null} title={card.benched ? 'Use this shot again in plays and the Agent\'s cut' : 'Keep this shot, but leave it out of plays and the Agent\'s first cut'}>{card.benched ? 'Unbench' : 'Bench'}</button>
					<button type="button" class="key danger" onclick={() => void removeShot(card)} disabled={shotBusy !== null} title="Remove this shot and its takes from the project (you can undo right after; a shot a cut uses can't be removed)">{shotBusy === card.card_id ? '…' : 'Remove'}</button>
				</div>
				<TakeReview {project} cardId={card.card_id} {onUpdated} disabled={unsaved} />
			{/if}
		</div>
	{/if}
</section>

<style>
	/* Shots (Shots look 6): the work bar, then the grid, which scrolls on its own, then the bands, fixed under it. */
	.shots { position: relative; display: flex; height: 100%; min-height: 0; min-width: 0; flex-direction: column; }
	.workbar { position: relative; z-index: 20; display: flex; height: 40px; flex: none; align-items: center; gap: 10px; min-width: 0; padding: 0 10px 0 14px; white-space: nowrap; }
	.workbar .sc, .sech .sc { flex: none; color: var(--color-ink); font: 12px var(--font-mono); }
	.sech .sc { color: var(--color-teal); }
	.workbar .ttl, .sech .ttl { min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--color-ink); }
	.workbar .ct, .sech .ct { flex: none; color: var(--color-ink-3); font: 10.5px var(--font-mono); }
	.grow { flex: 1; }
	.seg { display: flex; flex: none; gap: 2px; }
	/* Pressed is the graphite fill with plain ink, like a selected shot: no green. */
	.workbar .tg[aria-pressed='true'] { color: var(--color-ink); }
	.add { gap: 6px; }
	.add[aria-expanded='true'] { color: var(--color-ink); }
	.add svg { width: 10px; height: 10px; fill: none; stroke: currentColor; stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round; }
	.grid-scroll { position: relative; min-height: 0; flex: 1; overflow-y: auto; padding: 2px 8px 12px; }
	.shot-grid { display: flex; flex-direction: column; gap: 6px; }
	.run { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(190px, 100%), 1fr)); grid-auto-flow: dense; gap: 6px; align-items: start; }
	/* While a shot grows, the shell's columns (the folding scene list) snap, so the cards' own slide is the only motion. */
	:global(.work-area:has(.shots[data-sizing])) { transition: none !important; }
	.sech { position: sticky; top: 0; z-index: 4; display: flex; align-items: baseline; gap: 10px; min-width: 0; margin: 0; padding: 14px 6px 4px; white-space: nowrap; font-size: 12.5px; font-weight: 400; background: linear-gradient(oklch(.15 .005 65 / .85) 60%, transparent); backdrop-filter: blur(8px); }
	.notice { display: flex; flex: none; align-items: center; gap: 6px; margin: 0; padding: 0 10px 6px 14px; color: var(--color-ink-2); font-size: 12px; }
	.notice .grow { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.nothing { margin: 0; padding: 18px 6px; color: var(--color-ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
	.shot-details .save { display: flex; align-items: center; gap: 10px; margin: 0; }
	.shot-details .save .cp { margin: 0; color: var(--color-amber); }
	.scoreline { display: flex; flex: none; align-items: center; gap: 8px; min-width: 0; overflow-x: auto; scrollbar-width: none; padding: 8px 14px 2px; color: var(--color-ink-2); white-space: nowrap; }
	.scoreline .label { color: var(--color-ink-3); }
	.scoreline .name { min-width: 0; max-width: 280px; overflow: hidden; text-overflow: ellipsis; color: var(--color-ink); }
	.scoreline .facts { flex: none; color: var(--color-ink-3); font: 10.5px var(--font-mono); }
	.scoreline .hint { color: var(--color-ink-3); }
	.scoreline .bad { color: #ff7a6b; }
	.scoreline .busy { opacity: 0.5; }
	.scoreline label { cursor: pointer; }
	.scoreline-error { margin: 0; padding: 2px 14px; color: #ff7a6b; font: 10.5px var(--font-mono); }
	/* Takes and the selection sit side by side when there is room and stack when there is not; neither depends on what is selected. */
	.bands-area { flex: none; container-type: inline-size; }
	/* Shots look 8 (#54), option B: the takes lead with two thirds and big frames, the scene strip a third beside them.
	   Narrow, they stack: the scene as a slim lane on top, the takes under it, both scrolling or fitting inside themselves. */
	.bands { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); gap: 10px 28px; padding: 10px 14px 12px; --take-h: 112px; --scene-h: 112px; }
	@container (max-width: 720px) { .bands { grid-template-columns: minmax(0, 1fr); padding: 8px 10px 10px; --take-h: 76px; --scene-h: 40px; } .bands > :global(:last-child) { order: -1; } }
	.bands > :global(*) { min-width: 0; }
	.shot-details { display: flex; flex-direction: column; gap: 6px; padding: 12px; color: var(--color-ink-2); font-size: 12.5px; }
	.shot-details .cp { margin: 6px 0 0; color: var(--color-ink-3); }
	.shot-details .none { margin: 0; white-space: normal; line-height: 1.6; }
	.shot-details .head { display: flex; gap: 10px; margin: 0; }
	.shot-details .head b { font-weight: 400; color: var(--color-teal); }
	.shot-details .head .room { margin-left: auto; color: var(--color-amber); }
	.shot-details .head .room:hover { color: var(--color-ink); }
	.shot-details .head [data-status='approved'] { color: var(--color-teal); }
	.shot-details .head [data-status='awaiting'] { color: var(--color-amber); }
	.shot-details .head [data-status='changes'] { color: #ff7a6b; }
	.shot-details .head [data-status='progress'] { color: var(--color-amber); }
	.shot-details input, .shot-details textarea { width: 100%; border: 0; border-radius: 6px; background: var(--color-raised); padding: 6px 8px; color: var(--color-ink); font: 12.5px/1.5 var(--font-sans); outline: none; resize: vertical; }
	.shot-details input:focus-visible, .shot-details textarea:focus-visible { background: var(--color-control); }
	.shot-details .text { margin: 0; color: oklch(.835 .004 70); line-height: 1.5; }
	.shot-details .actions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 8px; }
	.shot-details .key.on { background: var(--color-selected); color: var(--color-teal-ink); }
	.shot-details .key.danger { color: #ff7a6b; }
	.workspace-field { display: grid; gap: 7px; color: var(--color-ink-3); font: 10px var(--font-mono); letter-spacing: .08em; text-transform: uppercase; }
	.workspace-field textarea { width: 100%; border: 0; border-radius: 6px; background: var(--color-raised); color: var(--color-ink); padding: 10px; outline: none; font: 12px/1.6 var(--font-mono); }
	.workspace-field textarea:focus-visible { outline: 2px solid var(--color-teal); outline-offset: -1px; }
	.empty-action { min-height: 240px; border: 0; border-radius: 8px; background: var(--color-panel); color: var(--color-ink-3); }
	.empty-action:hover:not(:disabled) { background: var(--color-raised); color: var(--color-ink-2); }
	/* What letting go will do, said in one line above the bands; the shot under the pointer is tinted by its card. */
	.shots-drop-hint { position: absolute; left: 50%; bottom: 140px; transform: translateX(-50%); z-index: 6; width: fit-content; margin: 0 auto; border-radius: 6px; background: var(--color-selected); padding: 5px 10px; color: var(--color-teal-ink); pointer-events: none; }
</style>

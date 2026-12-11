import { applyEditorPass, editorReplySchema } from '$lib/domain/editor';
import { applyEditorNote } from '$lib/domain/editor-notes';
import { createHash } from 'node:crypto';
import type { ProjectStore } from '$lib/adapters/project-store';
import { RaycastBridge, RaycastBridgeError, matchAnswerToLabel } from '$lib/adapters/m3-bridge';
import {
	createProjectCommandSchema,
	updateSeedCommandSchema,
	saveCanvasLayoutCommandSchema,
	forceAdvanceStageCommandSchema,
	harvestCatalogCommandSchema,
	reshuffleRosterCommandSchema,
	startCreativeRoomCommandSchema,
	reconcileCreativeRoomCommandSchema,
	saveProductionCommandSchema,
	setProjectModelCommandSchema,
	lockProjectModelCommandSchema,
	recordInterviewRoundCommandSchema,
	saveBriefCommandSchema,
	lockBriefCommandSchema,
	setPickCommandSchema,
	pickPitchCommandSchema,
	rejectTakeCommandSchema,
	restoreTakeCommandSchema,
	benchBeatCommandSchema,
	setShotReferencesCommandSchema,
	rewireSpineCommandSchema,
	addTakeCommandSchema,
	addBeatCommandSchema,
	removeBeatsCommandSchema,
	setTakeTagsCommandSchema,
	setTakeTrimCommandSchema,
	linkDraftJobsCommandSchema
} from '$lib/domain/schemas';
import { applyForceAdvance, applyInterviewRound, evaluateInterviewRound, applyBriefLock, isCurrentBriefLocked, isInterviewStage } from '$lib/domain/gates';
import { applyProjectModelChoice, applyProjectModelLock } from '$lib/domain/model-provider';
import { uuid7ish, randomSeedHex } from '$lib/domain/ids';
import { DEFAULT_ROSTER_COUNT, selectRoster } from '$lib/domain/roster';
import { applySetPick, applyRejectTake, applyRestoreTake, type TakeResult } from '$lib/domain/takes';
import { applyBench } from '$lib/domain/bench';
import { applySetShotReferences } from '$lib/domain/shot-references';
import { applyRewire } from '$lib/domain/spine';
import { applyAddBeat, applyAddTake, applyRemoveBeats } from '$lib/domain/media';
import { applySetTakeTags } from '$lib/domain/shot-tags';
import { applySetTakeTrim } from '$lib/domain/takes';
import { applyRecordGeneration, applySettleGeneration } from '$lib/domain/animate';
import { applyLinkJobs } from '$lib/domain/job-links';
import type { Generation, ProductionAsset, StillSend, StoryCard, TrailerHouse } from '$lib/domain/schemas';
import { storyCardSchema, trailerHouseSchema } from '$lib/domain/schemas';
import { FIT_MAX_SHOTS, insertIntoGroup, removeFitted } from '$lib/domain/episode-fit';
import { CODE_PATTERN, fillEpisodeCodes } from '$lib/domain/shot-codes';
import { applyLevelApproval, keepFixedNames, LevelRefusal, lockViolations, planNames, STORY_LEVELS, type StoryLevel } from '$lib/domain/story-levels';
import { z } from 'zod';
import { applyPitchPick, applyTrailerHouse } from '$lib/domain/trailer-house';
import type { Project, ProjectSummary, CanvasLayout, Voice, LedgerEvent } from '$lib/domain/schemas';
import { pushCutCommandSchema, editCutCommandSchema, renameCutCommandSchema, duplicateCutCommandSchema, editorPassCommandSchema, editorNoteCommandSchema, lockCutCommandSchema, setCutMusicCommandSchema, setScoreCommandSchema, setScoreRequestCommandSchema, setSoundPlanCommandSchema, groupCommandSchema, addMarkerCommandSchema, editMarkerCommandSchema, removeMarkerCommandSchema } from '$lib/domain/schemas';
import { applyAddMarker, applyEditMarker, applyRemoveMarker } from '$lib/domain/markers';
import { applyCreateAssembly, applyCreateGroup, applyMoveBeats, applyRemoveAssembly, applyRemoveGroup, applyRenameGroup, applySplitIntoShots, applyUpdateAssembly, MAIN_GROUP } from '$lib/domain/groups';
import { applyPushCut, applyEditCut, applyRenameCut, applyDuplicateCut, applyLockCut, applyUnlockCut, applySetCutMusic, applySetScore, applySetScoreRequest, applySetSoundPlan, keepStoredCuts } from '$lib/domain/cuts';

type LedgerEventType = LedgerEvent['type'];

/**
 * Application layer (AD-3): the only mutation entry point. Typed commands
 * through one project command gateway.
 */

export interface CommandResult<T> {
	ok: true;
	data: T;
}

export interface CommandFailure {
	ok: false;
	error: { code: string; message: string; retryable: boolean; source: string };
}

export type CommandOutcome<T> = CommandResult<T> | CommandFailure;

const notFound = (message: string): CommandFailure => ({
	ok: false,
	error: { code: 'NOT_FOUND', message, retryable: false, source: 'project-store' }
});

const conflict = (message: string): CommandFailure => ({
	ok: false,
	error: { code: 'VERSION_CONFLICT', message, retryable: true, source: 'project-store' }
});

/** A series episode with any missing scene codes and shot numbers filled in (existing ones never change). */
function withCodes(project: Project): Project {
	if (!project.series) return project;
	const filled = fillEpisodeCodes(project.series.scenes, project.production.cards);
	return { ...project, series: { ...project.series, scenes: filled.scenes }, production: { ...project.production, cards: filled.cards } };
}

/** Marks a store error raised because a save would change a fixed name. */

const invalid = (message: string): CommandFailure => ({
	ok: false,
	error: { code: 'INVALID_COMMAND', message, retryable: false, source: 'application' }
});

const unavailable = (message: string): CommandFailure => ({
	ok: false,
	error: { code: 'CAPABILITY_UNAVAILABLE', message, retryable: false, source: 'm3-bridge' }
});

const bridgeFailure = (e: unknown): CommandFailure => {
	if (e instanceof RaycastBridgeError) {
		return { ok: false, error: { code: e.code, message: e.message, retryable: e.retryable, source: 'm3-bridge' } };
	}
	return {
		ok: false,
		error: {
			code: 'BRIDGE_ERROR',
			message: e instanceof Error ? e.message : 'Raycast bridge call failed',
			retryable: true,
			source: 'm3-bridge'
		}
	};
};

function sha256(text: string): string {
	return createHash('sha256').update(text, 'utf8').digest('hex');
}

function structuredString(value: unknown): string | null {
	return typeof value === 'string' && value.length > 0 ? value : null;
}

export class ProjectCommandGateway {
	/**
	 * Called after a take lands (a settled generation, an added take or beat), with the saved project. The server
	 * sets it to start Higgsfield filing in the background (ADR 0013, #70). It is never awaited, and nothing it does
	 * or throws can change the command's outcome.
	 */
	onTakeLanded: ((project: Project) => void) | null = null;

	constructor(
		private readonly store: ProjectStore,
		private readonly bridge: RaycastBridge | null = null
	) {}

	private landed(outcome: CommandOutcome<Project>): CommandOutcome<Project> {
		if (outcome.ok && this.onTakeLanded) { try { this.onTakeLanded(outcome.data); } catch { /* filing never touches the landing */ } }
		return outcome;
	}

	async handle(raw: unknown): Promise<CommandOutcome<Project | CanvasLayout | ProjectSummary[]>> {
		const command = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>).command : null;
		switch (command) {
			case 'create_project':
				return this.createProject(raw);
			case 'update_seed':
				return this.updateSeed(raw);
			case 'save_canvas_layout':
				return this.saveCanvasLayout(raw);
			case 'force_advance_stage':
				return this.forceAdvanceStage(raw);
			case 'record_interview_round':
				return this.recordInterviewRound(raw);
			case 'save_brief':
				return this.saveBrief(raw);
			case 'lock_brief':
				return this.lockBrief(raw);
			case 'harvest_catalog':
				return this.harvestCatalog(raw);
			case 'reshuffle_roster':
				return this.reshuffleRoster(raw);
			case 'start_creative_room':
				return this.startCreativeRoom(raw);
			case 'reconcile_creative_room':
				return this.reconcileCreativeRoom(raw);
			case 'save_production':
				return this.saveProduction(raw);
			case 'set_pick':
				return this.setPick(raw);
			case 'reject_take':
				return this.rejectTake(raw);
			case 'restore_take':
				return this.restoreTake(raw);
			case 'bench_beat':
			case 'unbench_beat':
				return this.benchBeat(raw);
			case 'rewire_spine':
				return this.rewireSpine(raw);
			case 'set_shot_references':
				return this.setShotReferences(raw);
			case 'add_take':
				return this.addTake(raw);
			case 'add_beat':
				return this.addBeat(raw);
			case 'remove_beats':
				return this.removeBeats(raw);
			case 'set_take_tags':
				return this.setTakeTags(raw);
			case 'set_take_trim':
				return this.setTakeTrim(raw);
			case 'set_project_model':
				return this.setProjectModel(raw);
			case 'lock_project_model':
				return this.lockProjectModel(raw);
			case 'push_cut':
				return this.pushCut(raw);
			case 'set_score':
				return this.setScore(raw);
			case 'set_score_request':
				return this.setScoreRequest(raw);
			case 'edit_cut':
				return this.editCut(raw);
			case 'rename_cut':
				return this.renameCut(raw);
			case 'duplicate_cut':
				return this.duplicateCut(raw);
			case 'add_editor_copy':
				return this.addEditorCopy(raw);
			case 'answer_editor_note':
				return this.answerEditorNote(raw);
			case 'lock_cut':
			case 'unlock_cut':
				return this.lockCut(raw);
			case 'create_group':
			case 'rename_group':
			case 'move_beats':
			case 'create_assembly':
			case 'update_assembly':
			case 'remove_assembly':
			case 'remove_group':
				return this.changeGroups(raw);
			case 'set_cut_music':
				return this.setCutMusic(raw);
			case 'set_sound_plan':
				return this.setSoundPlan(raw);
			case 'add_marker':
			case 'edit_marker':
			case 'remove_marker':
				return this.changeMarker(raw);
			default:
				return invalid(`Unknown command: ${String(command)}`);
		}
	}

	async createProject(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = createProjectCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		try {
			return { ok: true, data: await this.store.createProject(parsed.data) };
		} catch (e) {
			return notFound(e instanceof Error ? e.message : 'create failed');
		}
	}

	async updateSeed(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = updateSeedCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		try {
			const project = await this.store.updateProject(
				parsed.data.project_id,
				parsed.data.expected_version,
				(current) => ({
					...current,
					title: parsed.data.title ?? current.title,
					seed: {
						...current.seed,
						...(parsed.data.title !== undefined && { title: parsed.data.title }),
						...(parsed.data.brief !== undefined && { brief: parsed.data.brief }),
						...(parsed.data.creative_focus !== undefined && {
							creative_focus: parsed.data.creative_focus
						})
					}
				})
			);
			return { ok: true, data: project };
		} catch (e) {
			const message = e instanceof Error ? e.message : 'update failed';
			if (message.includes('Version conflict')) return conflict(message);
			if (message.includes('not found')) return notFound(message);
			return { ok: false, error: { code: 'STORE_ERROR', message, retryable: true, source: 'project-store' } };
		}
	}

	/**
	 * Operator-only force-advance (FR-004): the gate engine computes the
	 * transition and audit entry; the store appends it as its own event type.
	 */
	async forceAdvanceStage(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = forceAdvanceStageCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		try {
			const project = await this.store.updateProject(
				parsed.data.project_id,
				parsed.data.expected_version,
				(current) => {
					const result = applyForceAdvance(current, {
						reason: parsed.data.reason,
						operator: parsed.data.operator,
						now: new Date().toISOString()
					});
					if (!result.ok) throw new Error(result.message);
					return result.project;
				},
				'project.stage_forced.v1'
			);
			return { ok: true, data: project };
		} catch (e) {
			const message = e instanceof Error ? e.message : 'force-advance failed';
			if (message.includes('Version conflict')) return conflict(message);
			if (message.includes('not found')) return notFound(message);
			if (message.includes('no later stage') || message.includes('cannot be skipped')) return invalid(message);
			return { ok: false, error: { code: 'STORE_ERROR', message, retryable: true, source: 'project-store' } };
		}
	}

	async saveProduction(raw: unknown, syncedReviewRoom?: Project['review_room']): Promise<CommandOutcome<Project>> {
		const parsed = saveProductionCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'Invalid production workspace');
		let locked: string | null = null;
		try {
			const project = await this.store.updateProject(
				parsed.data.project_id,
				parsed.data.expected_version,
				// Cuts change only through cut commands: a whole-production save keeps the stored ones.
				// Names fixed by an approved story plan level hold too: one that is missing is put back, one that is changed is refused.
				(current) => {
					const next = { ...current, ...(syncedReviewRoom ? { review_room: syncedReviewRoom } : {}), production: { ...keepFixedNames(current.production, keepStoredCuts(parsed.data.production, current.production)), updated_at: new Date().toISOString() } };
					const broken = lockViolations(current.production.story_levels?.approved ?? {}, planNames(current), planNames(next));
					if (broken.length) { locked = broken[0]; throw new Error(`${locked} is fixed`); }
					return next;
				},
				'project.production_updated.v1'
			);
			return { ok: true, data: project };
		} catch (e) {
			return locked ? invalid(`${locked}: its level is approved, so only the title can change`) : this.storeError(e);
		}
	}

	/**
	 * Approve a story plan level (decision 22, ADR 0010): record it and give that level's things their codes, once.
	 * `syncedReviewRoom` carries the Review Room folders made for a connected trailer's new scenes and shots.
	 */
	async approveStoryLevel(projectId: string, expectedVersion: number, input: { level: StoryLevel; show_code?: string; project_code?: string }, syncedReviewRoom?: Project['review_room']): Promise<CommandOutcome<Project>> {
		if (!STORY_LEVELS.includes(input.level)) return invalid(`Unknown story plan level: ${String(input.level)}`);
		return this.updateRefusable(projectId, expectedVersion, 'project.story_level_approved.v1', (current, refuse) => {
			// Only the approval's own refusals are the operator's to fix; anything else it throws is a fault.
			try { return { ...applyLevelApproval(current, input.level, new Date().toISOString(), input), ...(syncedReviewRoom ? { review_room: syncedReviewRoom } : {}) }; }
			catch (cause) { if (cause instanceof LevelRefusal) refuse(cause.message); throw cause; }
		});
	}

	async setPick(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = setPickCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		const { card_id, take_id } = parsed.data;
		return this.updateBoard(parsed.data, (production) => applySetPick(production, card_id, take_id), 'project.take_picked.v1');
	}

	async rejectTake(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = rejectTakeCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		return this.updateBoard(parsed.data, (production) => applyRejectTake(production, parsed.data.take_id), 'project.take_rejected.v1');
	}

	async restoreTake(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = restoreTakeCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		return this.updateBoard(parsed.data, (production) => applyRestoreTake(production, parsed.data.take_id), 'project.take_restored.v1');
	}

	async benchBeat(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = benchBeatCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		const bench = parsed.data.command === 'bench_beat';
		return this.updateBoard(
			parsed.data,
			(production) => applyBench(production, parsed.data.card_id, bench),
			bench ? 'project.beat_benched.v1' : 'project.beat_unbenched.v1'
		);
	}

	async setShotReferences(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = setShotReferencesCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		return this.updateBoard(parsed.data, (production) => applySetShotReferences(production, parsed.data.card_id, parsed.data.references), 'project.shot_references_set.v1');
	}

	/** Record which Higgsfield job each existing take came from, so it can be re-rendered by reuse. */
	async linkDraftJobs(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = linkDraftJobsCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		return this.updateBoard(parsed.data, (production) => applyLinkJobs(production, parsed.data.links), 'project.take_drafts_linked.v1');
	}

	async recordGeneration(projectId: string, expectedVersion: number, generation: Generation): Promise<CommandOutcome<Project>> {
		return this.updateBoard({ project_id: projectId, expected_version: expectedVersion }, (production) => applyRecordGeneration(production, generation), 'project.generation_sent.v1');
	}

	/** V1S-373: an approved still was sent; it counts toward the episode's running total. */
	async recordStillSend(projectId: string, expectedVersion: number, send: StillSend): Promise<CommandOutcome<Project>> {
		return this.updateBoard({ project_id: projectId, expected_version: expectedVersion }, (production) => ({ ok: true, production: { ...production, still_sends: [...(production.still_sends ?? []), send].slice(-2000) } }), 'project.generation_sent.v1');
	}

	/** Animate: a generation's latest status; a completed one lands its video as a take. */
	async settleGeneration(
		projectId: string,
		expectedVersion: number,
		requestId: string,
		outcome: { status: Generation['status']; take?: Omit<ProductionAsset, 'card_id'>; error?: string }
	): Promise<CommandOutcome<Project>> {
		const settled = await this.updateBoard(
			{ project_id: projectId, expected_version: expectedVersion },
			(production) => applySettleGeneration(production, requestId, outcome, new Date().toISOString()),
			'project.generation_settled.v1'
		);
		return outcome.take ? this.landed(settled) : settled;
	}

	async addTake(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = addTakeCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		return this.landed(await this.updateBoard(parsed.data, (production) => applyAddTake(production, parsed.data.card_id, parsed.data.take), 'project.take_added.v1'));
	}

	async addBeat(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = addBeatCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		const { card_id, title, take, group_id, benched } = parsed.data;
		return this.landed(await this.updateBoard(parsed.data, (production) => {
			const added = applyAddBeat(production, card_id, title, take, benched ?? true);
			return added.ok && group_id && group_id !== MAIN_GROUP ? applyMoveBeats(added.production, [card_id], group_id) : added;
		}, 'project.beat_added.v1'));
	}

	async setTakeTags(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = setTakeTagsCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		return this.updateBoard(parsed.data, (production) => applySetTakeTags(production, parsed.data.take_id, parsed.data.tags), 'project.take_tagged.v1');
	}

	async setTakeTrim(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = setTakeTrimCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		return this.updateBoard(parsed.data, (production) => applySetTakeTrim(production, parsed.data.take_id, parsed.data.in_s, parsed.data.out_s), 'project.take_trimmed.v1');
	}

	async removeBeats(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = removeBeatsCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		return this.updateBoard(parsed.data, (production) => applyRemoveBeats(production, parsed.data.card_ids), 'project.beat_removed.v1');
	}

	/** Board groups (V1S-131): create, rename, move beats between them. */
	/**
	 * Import a Notion series episode onto a project's board: one group per scene, one beat per shot. Only an
	 * empty board takes an import (it never merges into or replaces work already on the board).
	 */
	async importEpisode(projectId: string, expectedVersion: number, input: { series: NonNullable<Project['series']>; groups: Array<{ group_id: string; name: string; created_at: string }>; cards: StoryCard[]; title: string; logline: string }): Promise<CommandOutcome<Project>> {
		try {
			const project = await this.store.updateProject(projectId, expectedVersion, (current) => {
				if (current.production.cards.length > 0) throw new Error('This project already has shots on its board; import into a new project');
				return withCodes({
					...current,
					series: input.series,
					production: { ...current.production, status: 'draft', title: input.title, logline: input.logline, cards: input.cards, groups: input.groups, updated_at: input.series.imported_at }
				});
			}, 'project.episode_imported.v1');
			return { ok: true, data: project };
		} catch (e) {
			const message = e instanceof Error ? e.message : 'Import failed';
			if (message.includes('already has shots')) return invalid(message);
			return this.storeError(e);
		}
	}

	/** Fit to length: the Agent's new beats for one scene, right after its last beat (the Agent call happens in the route). */
	async fitScene(projectId: string, expectedVersion: number, groupId: string, cards: StoryCard[]): Promise<CommandOutcome<Project>> {
		const parsed = z.array(storyCardSchema).min(1).max(FIT_MAX_SHOTS + 2).safeParse(cards);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'Invalid fitted shots');
		try {
			const project = await this.store.updateProject(projectId, expectedVersion, (current) => {
				if (!current.series) throw new Error('Only an episode imported from Notion can be fitted');
				if (!current.production.groups?.some((group) => group.group_id === groupId)) throw new Error('That scene is no longer on the board');
				return withCodes({ ...current, production: { ...insertIntoGroup(current.production, groupId, parsed.data), updated_at: new Date().toISOString() } });
			}, 'project.episode_fitted.v1');
			return { ok: true, data: project };
		} catch (e) {
			const message = e instanceof Error ? e.message : 'Fit failed';
			if (/fitted|no longer on the board/.test(message)) return invalid(message);
			return this.storeError(e);
		}
	}

	/**
	 * Shot codes (V1S-274): fill in any missing scene codes and shot numbers, and apply scene-code edits
	 * (group id → three letters). Edits are refused once the series' codes are locked; numbers never change.
	 */
	async setShotCodes(projectId: string, expectedVersion: number, input: { scene_codes?: Record<string, string>; locked: boolean }): Promise<CommandOutcome<Project>> {
		const edits = Object.entries(input.scene_codes ?? {});
		if (edits.length && input.locked) return invalid('The codes are locked; scene codes can no longer change');
		for (const [, code] of edits) if (!CODE_PATTERN.test(code)) return invalid(`"${code}" is not three capital letters`);
		try {
			const project = await this.store.updateProject(projectId, expectedVersion, (current) => {
				if (!current.series) throw new Error('Only an episode imported from a series has shot codes');
				const scenes = current.series.scenes.map((scene) => {
					const code = input.scene_codes?.[scene.group_id];
					return code ? { ...scene, code } : scene;
				});
				const seen = new Map<string, string>();
				for (const scene of scenes) {
					if (!scene.code) continue;
					const other = seen.get(scene.code);
					if (other) throw new Error(`Scene code ${scene.code} is used by both ${other} and ${scene.title}`);
					seen.set(scene.code, scene.title);
				}
				return withCodes({ ...current, series: { ...current.series, scenes } });
			}, 'project.shot_codes_set.v1');
			return { ok: true, data: project };
		} catch (e) {
			const message = e instanceof Error ? e.message : 'Saving codes failed';
			if (/Scene code|shot codes/.test(message)) return invalid(message);
			return this.storeError(e);
		}
	}

	/**
	 * Notion sync (V1S-325): link shots to their Notion pages, remember the plain fields as of this sync, and
	 * take the edits made in Notion since the last one (description, duration, dialogue line, refs).
	 */
	async applyNotionSync(projectId: string, expectedVersion: number, updates: Array<{ card_id: string; notion_page_id: string; scene_page_id: string; synced: { description: string; duration_s: number; dialogue: string; refs: string }; pulled: Partial<{ description: string; duration_s: number; dialogue: string; refs: string }> }>): Promise<CommandOutcome<Project>> {
		try {
			const byCard = new Map(updates.map((update) => [update.card_id, update]));
			const project = await this.store.updateProject(projectId, expectedVersion, (current) => {
				const cards = current.production.cards.map((card) => {
					const update = byCard.get(card.card_id);
					if (!update) return card;
					const { pulled } = update;
					const source = {
						...(card.source ?? {}), notion_page_id: update.notion_page_id, scene_page_id: update.scene_page_id,
						...(pulled.dialogue !== undefined ? { dialogue: pulled.dialogue.slice(0, 4000) } : {}),
						...(pulled.refs !== undefined ? { refs: pulled.refs.slice(0, 4000) } : {}),
						synced: update.synced
					};
					return {
						...card, source,
						...(pulled.description?.trim() ? { beat: pulled.description.slice(0, 4000) } : {}),
						...(pulled.duration_s !== undefined && pulled.duration_s > 0 ? { duration_ms: Math.round(Math.min(120, Math.max(0.5, pulled.duration_s)) * 1000) } : {})
					};
				});
				return { ...current, production: { ...current.production, cards } };
			}, 'project.notion_synced.v1');
			return { ok: true, data: project };
		} catch (e) {
			return this.storeError(e);
		}
	}

	/** Notion sync: a scene's text (Action, Dialogue, Summary, Location, Characters, story-beat and reference links) as Notion has it now. */
	async refreshSceneText(projectId: string, expectedVersion: number, refreshes: Array<{ page_id: string; text: { summary: string; story_beats: string; dialogue: string; location: string; characters: string[]; reference_ids: string[]; story_beat_ids: string[] } }>): Promise<CommandOutcome<Project>> {
		try {
			const byPage = new Map(refreshes.map((refresh) => [refresh.page_id, refresh.text]));
			const project = await this.store.updateProject(projectId, expectedVersion, (current) => {
				if (!current.series) throw new Error('Only an episode imported from a series has scenes to refresh');
				const scenes = current.series.scenes.map((scene) => { const text = byPage.get(scene.page_id); return text ? { ...scene, ...text } : scene; });
				return { ...current, series: { ...current.series, scenes } };
			}, 'project.scene_text_refreshed.v1');
			return { ok: true, data: project };
		} catch (e) {
			const message = e instanceof Error ? e.message : 'Refreshing the scenes failed';
			if (/scenes to refresh/.test(message)) return invalid(message);
			return this.storeError(e);
		}
	}

	/** A take now lives in Review Room (V1S-276): note its asset, version and code on the take. */
	async markTakeStored(projectId: string, expectedVersion: number, takeId: string, ref: { asset_id: string; version_id: string; version: number; code: string }): Promise<CommandOutcome<Project>> {
		try {
			const project = await this.store.updateProject(projectId, expectedVersion, (current) => {
				if (!current.production.assets.some((asset) => asset.asset_id === takeId)) throw new Error('That take is no longer on the board');
				return { ...current, production: { ...current.production, assets: current.production.assets.map((asset) => (asset.asset_id === takeId ? { ...asset, review_room: ref } : asset)) } };
			}, 'project.take_stored.v1');
			return { ok: true, data: project };
		} catch (e) {
			const message = e instanceof Error ? e.message : 'Saving the take failed';
			if (/no longer on the board/.test(message)) return invalid(message);
			return this.storeError(e);
		}
	}

	/** An episode's own target length in minutes (V1S-277); null goes back to the series format. */
	async setTargetLength(projectId: string, expectedVersion: number, minutes: number | null): Promise<CommandOutcome<Project>> {
		if (minutes !== null && (!Number.isInteger(minutes) || minutes < 1 || minutes > 120)) return invalid('The target length is 1 to 120 whole minutes');
		try {
			const project = await this.store.updateProject(projectId, expectedVersion, (current) => {
				if (!current.series) throw new Error('Only an episode imported from a series has a target length');
				return { ...current, series: { ...current.series, target_min: minutes } };
			}, 'project.target_length_set.v1');
			return { ok: true, data: project };
		} catch (e) {
			const message = e instanceof Error ? e.message : 'Saving the length failed';
			if (/target length/.test(message)) return invalid(message);
			return this.storeError(e);
		}
	}

	/** Take the fitted beats out again (all, or some scenes'); beats that already have takes stay. */
	async unfitEpisode(projectId: string, expectedVersion: number, groupIds?: string[]): Promise<CommandOutcome<Project>> {
		try {
			const project = await this.store.updateProject(projectId, expectedVersion, (current) => {
				const result = removeFitted(current.production, groupIds);
				if (result.removed === 0) throw new Error(result.kept ? 'Every fitted shot there already has a take; bench or delete those by hand' : 'No fitted shots to take out');
				return { ...current, production: { ...result.production, updated_at: new Date().toISOString() } };
			}, 'project.episode_unfitted.v1');
			return { ok: true, data: project };
		} catch (e) {
			const message = e instanceof Error ? e.message : 'Undo failed';
			if (/fitted shot/.test(message)) return invalid(message);
			return this.storeError(e);
		}
	}

	/** Trailer House: save the seeds, a round of loglines, the pick or its blueprint (the Agent call happens in the route). */
	async setTrailerHouse(projectId: string, expectedVersion: number, next: TrailerHouse): Promise<CommandOutcome<Project>> {
		const parsed = trailerHouseSchema.safeParse(next);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'Invalid Trailer House state');
		try {
			const project = await this.store.updateProject(projectId, expectedVersion, (current) => applyTrailerHouse(current, parsed.data, uuid7ish(), sha256), 'project.trailer_house_set.v1');
			return { ok: true, data: project };
		} catch (e) {
			return this.storeError(e);
		}
	}

	/** "Make this": pick one of the pitched loglines; it becomes the logline and what the brief is drafted from. */
	async pickPitch(projectId: string, expectedVersion: number, raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = pickPitchCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'Invalid pick');
		const { round, index } = parsed.data;
		return this.updateRefusable(projectId, expectedVersion, 'project.pitch_picked.v1', (current, refuse) => {
			if (!current.trailer_house?.rounds[round]?.pitches[index]) return refuse('That pitch is not on record');
			return applyPitchPick(current, round, index, new Date().toISOString());
		});
	}

	async changeGroups(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = groupCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		const command = parsed.data;
		return this.updateBoard(command, (production) => {
			if (command.command === 'create_group') return applyCreateGroup(production, command, new Date().toISOString());
			if (command.command === 'rename_group') return applyRenameGroup(production, command.group_id, command.name);
			if (command.command === 'create_assembly') return applyCreateAssembly(production, command, new Date().toISOString());
			if (command.command === 'update_assembly') return applyUpdateAssembly(production, command);
			if (command.command === 'remove_assembly') return applyRemoveAssembly(production, command.assembly_id);
			if (command.command === 'remove_group') return applyRemoveGroup(production, command.group_id);
			return applyMoveBeats(production, command.card_ids, command.group_id);
		}, 'project.group_changed.v1');
	}

	/** A take split into shots (server-internal, after the splitter returned and the clips were saved). */
	async splitIntoShots(projectId: string, expectedVersion: number, input: Parameters<typeof applySplitIntoShots>[1]): Promise<CommandOutcome<Project>> {
		return this.updateBoard({ project_id: projectId, expected_version: expectedVersion }, (production) => applySplitIntoShots(production, input, new Date().toISOString()), 'project.take_split.v1');
	}

	async rewireSpine(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = rewireSpineCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		return this.updateBoard(parsed.data, (production) => applyRewire(production, parsed.data.links), 'project.spine_rewired.v1');
	}

	/** Board edits to beats and takes: a pure production change, refused as INVALID_COMMAND when it doesn't apply. */
	private async updateBoard(
		command: { project_id: string; expected_version: number },
		apply: (production: Project['production']) => TakeResult,
		eventType: Extract<LedgerEventType, `project.take_${string}` | `project.beat_${string}` | 'project.spine_rewired.v1' | `project.generation_${string}` | 'project.group_changed.v1' | 'project.shot_references_set.v1'>
	): Promise<CommandOutcome<Project>> {
		return this.updateRefusable(command.project_id, command.expected_version, eventType, (current, refuse) => {
			const result = apply(current.production);
			if (!result.ok) return refuse(result.message);
			return { ...current, production: { ...result.production, updated_at: new Date().toISOString() } };
		});
	}

	/**
	 * One project change through the store. What the change refuses with `refuse` is the operator's to fix and comes
	 * back as INVALID_COMMAND; anything else it throws, or the store throws, is a fault.
	 */
	private async updateRefusable(
		projectId: string,
		expectedVersion: number,
		eventType: LedgerEventType,
		apply: (current: Project, refuse: (message: string) => never) => Project
	): Promise<CommandOutcome<Project>> {
		let refusal: string | null = null;
		const refuse = (message: string): never => { refusal = message; throw new Error(message); };
		try {
			const project = await this.store.updateProject(projectId, expectedVersion, (current) => apply(current, refuse), eventType);
			return { ok: true, data: project };
		} catch (e) {
			return refusal ? invalid(refusal) : this.storeError(e);
		}
	}

	async recordInterviewRound(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = recordInterviewRoundCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		try {
			const project = await this.store.updateProject(
				parsed.data.project_id,
				parsed.data.expected_version,
				(current) => {
					const questions = parsed.data.questions.map((item) => ({ question_id: uuid7ish(), prompt: item.prompt }));
					const scores = parsed.data.scores;
					const lowest = scores.reduce((best, score) => score.score < best.score ? score : best);
					const round = evaluateInterviewRound({
						round_id: uuid7ish(),
						round_number: current.interview.rounds.length + 1,
						questions,
						answers: questions.map((question, index) => ({ question_id: question.question_id, raw_text: parsed.data.questions[index].answer })),
						scores,
						overall: parsed.data.overall,
						lowest_dimension: lowest.dimension,
						lowest_score: lowest.score,
						resolutions: parsed.data.resolutions,
						created_at: new Date().toISOString()
					});
					return applyInterviewRound(current, round);
				},
				'project.interview_round_recorded.v1'
			);
			return { ok: true, data: project };
		} catch (e) {
			const message = e instanceof Error ? e.message : 'interview round failed';
			if (message.includes('illegal') || message.includes('STALLED') || message.includes('must be') || message.includes('Lock the current brief')) return invalid(message);
			return this.storeError(e);
		}
	}

	async saveBrief(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = saveBriefCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'Complete every S2 brief field');
		try {
			const project = await this.store.updateProject(
				parsed.data.project_id,
				parsed.data.expected_version,
				(current) => {
					// The brief is a story plan level now: it can be redrafted at any time, before or after the interview.
					// Only a version carrying the older owner lock, with interview evidence recorded against it, stays as it was.
					const preInterview = current.interview.rounds.length === 0 && isInterviewStage(current.stage.id);
					if (isCurrentBriefLocked(current) && !preInterview) {
						throw new Error('The locked brief is immutable');
					}
					const version = (current.brief_state.current_version ?? 0) + 1;
					const created_at = new Date().toISOString();
					const content_hash = sha256(JSON.stringify(parsed.data.brief));
					const brief = { ...parsed.data.brief, brief_id: uuid7ish(), version, content_hash, created_at };
					return {
						...current,
						stage: preInterview ? { id: 'S0', state: 'BLOCKED', confidence: null } : current.stage,
						brief_state: { versions: [...current.brief_state.versions, brief], current_version: version }
					};
				},
				'project.brief_versioned.v1'
			);
			return { ok: true, data: project };
		} catch (e) {
			const message = e instanceof Error ? e.message : 'brief save failed';
			if (message.includes('cannot change') || message.includes('immutable')) return invalid(message);
			return this.storeError(e);
		}
	}

	async lockBrief(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = lockBriefCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		try {
			const project = await this.store.updateProject(
				parsed.data.project_id,
				parsed.data.expected_version,
				(current) => applyBriefLock(current, {
					briefVersion: parsed.data.brief_version,
					briefHash: parsed.data.brief_hash,
					operator: parsed.data.operator,
					now: new Date().toISOString()
				}),
				'project.brief_locked.v1'
			);
			return { ok: true, data: project };
		} catch (e) {
			const message = e instanceof Error ? e.message : 'brief lock failed';
			if (message.includes('requires') || message.includes('required') || message.includes('stale') || message.includes('locked') || message.includes('unavailable')) return invalid(message);
			return this.storeError(e);
		}
	}

	async saveCanvasLayout(raw: unknown): Promise<CommandOutcome<CanvasLayout>> {
		const parsed = saveCanvasLayoutCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		const existing = await this.store.readProject(parsed.data.project_id);
		if (!existing) return notFound(`Project ${parsed.data.project_id} not found`);
		try {
			return { ok: true, data: await this.store.writeCanvasLayout(parsed.data.project_id, parsed.data.layout) };
		} catch (e) {
			return { ok: false, error: { code: 'STORE_ERROR', message: e instanceof Error ? e.message : 'layout write failed', retryable: true, source: 'project-store' } };
		}
	}

	async harvestCatalog(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = harvestCatalogCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		if (!this.bridge) {
			return unavailable('CSP_RAYCAST_BRIDGE_URL/TOKEN is not configured (legacy CSP_M3_* aliases are supported)');
		}
		let harvested;
		try {
			harvested = await this.bridge.getModelCatalog();
		} catch (e) {
			return bridgeFailure(e);
		}
		const requested = parsed.data.requested_count ?? DEFAULT_ROSTER_COUNT;
		try {
			const project = await this.store.updateProject(
				parsed.data.project_id,
				parsed.data.expected_version,
				(current) => {
					const pinned = current.catalog_snapshot?.selected.filter((slot) => slot.pinned).map((slot) => slot.label) ?? [];
					const seed = current.catalog_snapshot?.selection_seed ?? randomSeedHex();
					const roster = selectRoster(harvested.models, requested, seed, pinned);
					return {
						...current,
						catalog_snapshot: {
							bridge_version: harvested.bridge_version,
							harvested_at: harvested.harvested_at,
							catalog_hash: harvested.catalog_hash,
							source: harvested.source,
							models: harvested.models,
							requested_count: requested,
							selection_seed: seed,
							selected: roster.selected,
							shortfall: roster.shortfall
						}
					};
				},
				'project.catalog_harvested.v1'
			);
			return { ok: true, data: project };
		} catch (e) {
			return this.storeError(e);
		}
	}

	async reshuffleRoster(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = reshuffleRosterCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		try {
			const project = await this.store.updateProject(
				parsed.data.project_id,
				parsed.data.expected_version,
				(current) => {
					if (!current.catalog_snapshot) {
						throw new Error('Harvest a live catalog before reshuffling the roster');
					}
					const seed = randomSeedHex();
					const pinned = current.catalog_snapshot.selected.filter((slot) => slot.pinned).map((slot) => slot.label);
					const roster = selectRoster(
						current.catalog_snapshot.models,
						current.catalog_snapshot.requested_count,
						seed,
						pinned
					);
					return {
						...current,
						catalog_snapshot: {
							...current.catalog_snapshot,
							selection_seed: seed,
							selected: roster.selected,
							shortfall: roster.shortfall
						}
					};
				}
			);
			return { ok: true, data: project };
		} catch (e) {
			const message = e instanceof Error ? e.message : 'reshuffle failed';
			if (message.includes('Harvest a live catalog')) return invalid(message);
			return this.storeError(e);
		}
	}

	async startCreativeRoom(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = startCreativeRoomCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		if (!this.bridge) {
			return unavailable('CSP_RAYCAST_BRIDGE_URL/TOKEN is not configured (legacy CSP_M3_* aliases are supported)');
		}
		const current = await this.store.readProject(parsed.data.project_id);
		if (!current) return notFound(`Project ${parsed.data.project_id} not found`);
		if (current.version !== parsed.data.expected_version) {
			return conflict(`Version conflict: expected ${parsed.data.expected_version}, current ${current.version}`);
		}
		if (!current.catalog_snapshot || current.catalog_snapshot.selected.length === 0) {
			return invalid('Harvest a live catalog before running the Creative Room');
		}
		const brief = current.seed.brief.trim();
		if (brief.length < 20) {
			return invalid('Brief must be at least 20 characters before dispatch — the bridge will reject a shorter question');
		}
		if (current.creative_room && (current.creative_room.status === 'queued' || current.creative_room.status === 'running')) {
			return invalid(`Creative Room run ${current.creative_room.bridge_run_id} is still ${current.creative_room.status}; reconcile it instead of dispatching again`);
		}

		const promptHash = sha256(brief);
		const labels = current.catalog_snapshot.selected.map((slot) => slot.label);
		let created;
		try {
			created = await this.bridge.createComparisonRun({
				title: current.seed.title,
				question: brief,
				models_requested: labels
			});
		} catch (e) {
			return bridgeFailure(e);
		}

		const now = new Date().toISOString();
		const voices: Voice[] = current.catalog_snapshot.selected.map((slot) => ({
			voice_id: uuid7ish(),
			label: slot.label,
			raycast_agent: slot.raycast_agent,
			provider: slot.provider,
			job_status: 'queued',
			parse_status: 'pending',
			raw_text: null,
			parse_errors: [],
			content_hash: null,
			prompt_hash: promptHash,
			answer_id: null,
			title: null,
			logline: null,
			summary: null,
			error: null
		}));

		let captureMessage: string | null = null;
		let captureFailed = false;
		try {
			const prepared = await this.bridge.prepareConceptCapture(created.run_id);
			const directApi = current.catalog_snapshot.selected.every((slot) => slot.provider === 'kimi');
			captureMessage = directApi
				? prepared.message
				: `Prepared ${created.run_id} · ${current.catalog_snapshot.selected.map((slot) => `open ${slot.raycast_agent} for exact label ${slot.label}, then ${prepared.capture_commands.by_label?.[slot.label] ?? `Capture Directors Cut Answer with label ${slot.label}`}`).join(' · ')}`;
		} catch (e) {
			captureFailed = true;
			captureMessage = e instanceof Error ? e.message : 'capture dispatch failed';
		}

		try {
			const project = await this.store.updateProject(
				parsed.data.project_id,
				parsed.data.expected_version,
				(latest) => ({
					...latest,
					creative_room: {
						run_id: uuid7ish(),
						bridge_run_id: created.run_id,
						provider: current.catalog_snapshot!.selected[0]?.provider ?? 'raycast',
						catalog_hash: latest.catalog_snapshot?.catalog_hash ?? current.catalog_snapshot!.catalog_hash,
						prompt_hash: promptHash,
						status: captureFailed ? 'failed' : 'running',
						started_at: now,
						updated_at: now,
						message: captureMessage
					},
					voices: voices.map((voice) => ({
						...voice,
						job_status: captureFailed ? 'failed' : 'running',
						error: captureFailed ? captureMessage : null
					}))
				}),
				'project.creative_room_started.v1'
			);
			await this.ensureVoiceNodes(project);
			return { ok: true, data: project };
		} catch (e) {
			return this.storeError(e);
		}
	}

	async reconcileCreativeRoom(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = reconcileCreativeRoomCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		if (!this.bridge) {
			return unavailable('CSP_RAYCAST_BRIDGE_URL/TOKEN is not configured (legacy CSP_M3_* aliases are supported)');
		}
		const current = await this.store.readProject(parsed.data.project_id);
		if (!current) return notFound(`Project ${parsed.data.project_id} not found`);
		if (!current.creative_room) return invalid('No Creative Room run to reconcile');

		let status;
		let answers: Awaited<ReturnType<RaycastBridge['readConceptAnswers']>> | null = null;
		try {
			status = await this.bridge.getConceptCaptureStatus(current.creative_room.bridge_run_id);
			if (status.answers_count > 0) {
				answers = await this.bridge.readConceptAnswers(current.creative_room.bridge_run_id);
			}
		} catch (e) {
			return bridgeFailure(e);
		}

		try {
			const currentExpected = parsed.data.expected_version;
			const preview = applyReconcile(current, status, answers);
			if (!preview.changed) return { ok: true, data: current };
			const project = await this.store.updateProject(
				parsed.data.project_id,
				currentExpected,
				(latest) => applyReconcile(latest, status, answers).project,
				'project.creative_room_reconciled.v1'
			);
			await this.ensureVoiceNodes(project);
			return { ok: true, data: project };
		} catch (e) {
			return this.storeError(e);
		}
	}

	// --- Agent model provider (V1S-117): override, first-run lock, explicit switch.

	async setProjectModel(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = setProjectModelCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		let eventType: 'project.agent_model_set.v1' | 'project.agent_model_switched.v1' = 'project.agent_model_set.v1';
		try {
			const preview = await this.store.readProject(parsed.data.project_id);
			if (preview?.agent_model.locked_at) eventType = 'project.agent_model_switched.v1';
			const project = await this.store.updateProject(
				parsed.data.project_id,
				parsed.data.expected_version,
				(current) => {
					const result = applyProjectModelChoice(current.agent_model, {
						choice: parsed.data.choice,
						operator: parsed.data.operator,
						reason: parsed.data.reason,
						confirm_switch: parsed.data.confirm_switch,
						now: new Date().toISOString()
					});
					if ((result.event === 'switched') !== (eventType === 'project.agent_model_switched.v1')) {
						throw new Error('Version conflict: project model lock changed during the switch');
					}
					return { ...current, agent_model: result.state };
				},
				eventType
			);
			return { ok: true, data: project };
		} catch (e) {
			const message = e instanceof Error ? e.message : 'model change failed';
			if (message.includes('already uses') || message.includes('is locked')) return invalid(message);
			return this.storeError(e);
		}
	}

	async lockProjectModel(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = lockProjectModelCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		const now = new Date().toISOString();
		try {
			const current = await this.store.readProject(parsed.data.project_id);
			if (!current) return notFound(`Project ${parsed.data.project_id} not found`);
			const preview = applyProjectModelLock(current.agent_model, { choice: parsed.data.choice, operator: parsed.data.operator, now });
			if (!preview.changed) return { ok: true, data: current };
			const project = await this.store.updateProject(
				parsed.data.project_id,
				parsed.data.expected_version,
				(latest) => ({ ...latest, agent_model: applyProjectModelLock(latest.agent_model, { choice: parsed.data.choice, operator: parsed.data.operator, now }).state }),
				'project.agent_model_locked.v1'
			);
			return { ok: true, data: project };
		} catch (e) {
			const message = e instanceof Error ? e.message : 'model lock failed';
			if (message.includes('is locked') || message.includes('override is')) return invalid(message);
			return this.storeError(e);
		}
	}

	// --- Cuts (V1S-121): push a selection into a named cut; edits change the cut only, never takes or beats.

	async pushCut(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = pushCutCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		const { name, entries, music } = parsed.data;
		return this.updateCuts(parsed.data, (production, now) => applyPushCut(production, { cut_id: uuid7ish(), name, entries, music }, uuid7ish, now), 'project.cut_pushed.v1');
	}

	/** The project's score, the song the Agent's first cut is made to. */
	async setScore(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = setScoreCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		return this.updateCuts(parsed.data, (production) => applySetScore(production, parsed.data.music), 'project.cut_score_set.v1');
	}

	async setScoreRequest(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = setScoreRequestCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		const { request, history, cut_music } = parsed.data;
		return this.updateCuts(parsed.data, (production, now) => applySetScoreRequest(production, request, { history, cut_music, now }), 'project.cut_score_request_set.v1');
	}

	async editCut(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = editCutCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		const { cut_id, entries } = parsed.data;
		return this.updateCuts(parsed.data, (production, now) => applyEditCut(production, cut_id, entries, now), 'project.cut_edited.v1');
	}

	async renameCut(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = renameCutCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		const { cut_id, name } = parsed.data;
		return this.updateCuts(parsed.data, (production, now) => applyRenameCut(production, cut_id, name, now), 'project.cut_renamed.v1');
	}

	/** Duplicate cut (#107): copy one version of a cut into a new cut, "<name> · copy", unlocked at v1. */
	async duplicateCut(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = duplicateCutCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		const { cut_id, version } = parsed.data;
		return this.updateCuts(parsed.data, (production, now) => applyDuplicateCut(production, cut_id, version, uuid7ish(), now), 'project.cut_duplicated.v1');
	}

	/** An edit pass's copy (E5): the Editor's reply applied to a new cut made from one locked version, in one go. */
	async addEditorCopy(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = editorPassCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		const reply = editorReplySchema.safeParse(parsed.data.reply);
		if (!reply.success) return invalid(`The Editor's reply is not in the shape asked for: ${reply.error.issues[0]?.message ?? 'invalid'}`);
		const { cut_id, version, fps, watched, run } = parsed.data;
		return this.updateCuts(parsed.data, (production, now) => applyEditorPass(production, { cut_id, version, fps, watched, run, reply: reply.data, new_cut_id: uuid7ish() }, uuid7ish, now), 'project.cut_editor_copy_added.v1');
	}

	/** Keep, revert or deny an Editor's note, or undo that (E8): Keep changes the operator's cut, Revert the copy. */
	async answerEditorNote(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = editorNoteCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		const { cut_id, marker_id, action } = parsed.data;
		return this.updateCuts(parsed.data, (production, now) => applyEditorNote(production, cut_id, marker_id, action, uuid7ish, now), 'project.cut_editor_note_answered.v1');
	}

	/** Lock freezes a cut's current version; unlock opens the next version (V1S-125). */
	async lockCut(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = lockCutCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		const { cut_id, command } = parsed.data;
		return command === 'lock_cut'
			? this.updateCuts(parsed.data, (production, now) => applyLockCut(production, cut_id, now), 'project.cut_locked.v1')
			: this.updateCuts(parsed.data, (production, now) => applyUnlockCut(production, cut_id, now, uuid7ish), 'project.cut_unlocked.v1');
	}

	/** Attach a song to a cut, or remove it (V1S-126). */
	async setCutMusic(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = setCutMusicCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		const { cut_id, music } = parsed.data;
		return this.updateCuts(parsed.data, (production, now) => applySetCutMusic(production, cut_id, music, now), 'project.cut_music_set.v1');
	}

	/** Save a locked version's sound plan (V1S-128). */
	async setSoundPlan(raw: unknown): Promise<CommandOutcome<Project>> {
		const parsed = setSoundPlanCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		const { cut_id, version, plan } = parsed.data;
		return this.updateCuts(parsed.data, (production, now) => applySetSoundPlan(production, cut_id, version, plan, now), 'project.cut_sound_set.v1');
	}

	/** Markers on a cut version (Editor 2): add one at a frame, change it, or remove it. */
	async changeMarker(raw: unknown): Promise<CommandOutcome<Project>> {
		const command = (raw as Record<string, unknown>).command;
		if (command === 'add_marker') {
			const parsed = addMarkerCommandSchema.safeParse(raw);
			if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
			const { cut_id, marker_id, version, frame, fps, kind, author, note } = parsed.data;
			const input = { marker_id: marker_id ?? uuid7ish(), version, frame, fps, kind, author, note };
			return this.updateCuts(parsed.data, (production, now) => applyAddMarker(production, cut_id, input, now), 'project.cut_marker_added.v1');
		}
		if (command === 'edit_marker') {
			const parsed = editMarkerCommandSchema.safeParse(raw);
			if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
			const { cut_id, marker_id, frame, kind, note, state } = parsed.data;
			const patch = Object.fromEntries(Object.entries({ frame, kind, note, state }).filter(([, value]) => value !== undefined));
			return this.updateCuts(parsed.data, (production, now) => applyEditMarker(production, cut_id, marker_id, patch, now), 'project.cut_marker_edited.v1');
		}
		const parsed = removeMarkerCommandSchema.safeParse(raw);
		if (!parsed.success) return invalid(parsed.error.issues[0]?.message ?? 'invalid payload');
		return this.updateCuts(parsed.data, (production, now) => applyRemoveMarker(production, parsed.data.cut_id, parsed.data.marker_id, now), 'project.cut_marker_removed.v1');
	}

	/** A pure change to the project's cuts, refused as INVALID_COMMAND when it doesn't apply. */
	private async updateCuts(
		command: { project_id: string; expected_version: number },
		apply: (production: Project['production'], now: string) => TakeResult,
		eventType: Extract<LedgerEventType, `project.cut_${string}`>
	): Promise<CommandOutcome<Project>> {
		return this.updateRefusable(command.project_id, command.expected_version, eventType, (current, refuse) => {
			const now = new Date().toISOString();
			const result = apply(current.production, now);
			if (!result.ok) return refuse(result.message);
			return { ...current, production: { ...result.production, updated_at: now } };
		});
	}

	private storeError(e: unknown): CommandFailure {
		const message = e instanceof Error ? e.message : 'store failed';
		if (message.includes('Version conflict')) return conflict(message);
		if (message.includes('not found')) return notFound(message);
		return { ok: false, error: { code: 'STORE_ERROR', message, retryable: true, source: 'project-store' } };
	}

	private async ensureVoiceNodes(project: Project): Promise<void> {
		// One read-change-write under the layout lock, so a drop landing at the same time keeps its node.
		await this.store.updateCanvasLayout(project.project_id, (current) => {
			const layout = current ?? {
				schema_version: 1 as const,
				project_id: project.project_id,
				nodes: [],
				viewport: { x: 0, y: 0, zoom: 1 },
				updated_at: new Date().toISOString()
			};
			const existing = new Set(layout.nodes.map((node) => node.node_id));
			const additions = project.voices
				.filter((voice) => !existing.has(voice.voice_id))
				.map((voice, index) => ({
					node_id: voice.voice_id,
					type: 'voice' as const,
					lane: 'voices' as const,
					x: 380,
					y: index * 200,
					width: 320,
					height: 280
				}));
			return additions.length === 0 ? null : { ...layout, nodes: [...layout.nodes, ...additions] };
		});
	}
}

export function applyReconcile(
	latest: Project,
	status: Awaited<ReturnType<RaycastBridge['getConceptCaptureStatus']>>,
	answers: Awaited<ReturnType<RaycastBridge['readConceptAnswers']>> | null
): { project: Project; changed: boolean } {
	if (!latest.creative_room) return { project: latest, changed: false };
	const captureDone =
		status.ready_for_projects ||
		status.capture_job_status === 'complete' ||
		status.pending_count === 0;
	const nextVoices = latest.voices.map((voice) => {
		const lane = status.models.find((model) => model.label === voice.label);
		const raycastAgent = lane?.raycast_agent ?? voice.raycast_agent;
		const answer = answers?.answers.findLast(
			(row) => matchAnswerToLabel(row.model_name, [{ ...voice, model_class: 'raycast_ai' }])?.label === voice.label
		);
		if (!answer) {
			if (lane?.status === 'failed' && voice.job_status !== 'failed') {
				return {
					...voice,
					raycast_agent: raycastAgent,
					job_status: 'failed' as const,
					parse_status: 'unknown' as const,
					error: lane.error ?? 'Creative Room provider request failed.'
				};
			}
			if (lane?.status === 'invalid' && voice.parse_status !== 'invalid') {
				return { ...voice, raycast_agent: raycastAgent, job_status: 'failed' as const, parse_status: 'invalid' as const, error: 'Bridge returned an invalid structured capture.' };
			}
			if (
				captureDone &&
				lane?.status === 'pending' &&
				(voice.job_status === 'queued' || voice.job_status === 'running')
			) {
				return {
					...voice,
					raycast_agent: raycastAgent,
					job_status: 'failed' as const,
					parse_status: 'unknown' as const,
					error: 'Bridge capture finished without a verbatim reply for this voice.'
				};
			}
			return raycastAgent === voice.raycast_agent ? voice : { ...voice, raycast_agent: raycastAgent };
		}
		if (voice.answer_id === answer.answer_id && voice.raw_text === answer.answer_text) {
			return raycastAgent === voice.raycast_agent ? voice : { ...voice, raycast_agent: raycastAgent };
		}
		const structured = answer.structured_prompt ?? {};
		const valid = answer.structure_status === 'valid';
		return {
			...voice,
			raycast_agent: raycastAgent,
			job_status: valid ? ('succeeded' as const) : ('failed' as const),
			parse_status: valid ? ('valid' as const) : ('invalid' as const),
			raw_text: answer.answer_text,
			parse_errors: answer.structure_errors,
			content_hash: answer.content_sha256,
			prompt_hash: answer.prompt_sha256 ?? voice.prompt_hash,
			answer_id: answer.answer_id,
			title: structuredString(structured.title),
			logline: structuredString(structured.logline),
			summary: structuredString(structured.summary),
			error: valid ? null : `Invalid structured capture: ${answer.structure_errors.join('; ') || 'structure validation failed'}`
		};
	});
	const pending = nextVoices.filter((voice) => voice.job_status === 'queued' || voice.job_status === 'running').length;
	const failed = nextVoices.filter((voice) => voice.job_status === 'failed').length;
	const roomStatus =
		pending === 0 && (captureDone || failed > 0)
			? failed > 0
				? ('failed' as const)
				: ('succeeded' as const)
			: ('running' as const);
	const message = `${status.captured_valid_count} valid · ${status.invalid_count} invalid · ${status.pending_count} pending`;
	const voicesChanged = nextVoices.some((voice, i) => voice !== latest.voices[i]);
	const roomChanged = latest.creative_room.status !== roomStatus || latest.creative_room.message !== message;
	if (!voicesChanged && !roomChanged) return { project: latest, changed: false };
	return {
		changed: true,
		project: {
			...latest,
			creative_room: {
				...latest.creative_room,
				status: roomStatus,
				updated_at: new Date().toISOString(),
				message
			},
			voices: nextVoices
		}
	};
}

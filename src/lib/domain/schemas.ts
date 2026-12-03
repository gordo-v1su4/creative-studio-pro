import { z } from 'zod';
import { shotSpecSchema } from './shot-spec';
import { shotTagsSchema } from './shot-tags';
import { storyPlanSchema } from './story-plan';
import { storyLevelsSchema } from './story-levels';
import { identityTagsSchema } from './identity-tags';
import { modelChoiceSchema, projectAgentModelSchema } from '$lib/domain/model-provider';

/**
 * Domain boundary schemas. Every persisted record and API payload carries an
 * explicit schema_version; unknown versions fail closed (AD-4).
 *
 * Conventions (ARCHITECTURE-SPINE):
 * - IDs are UUIDv7 strings; never array position or display label.
 * - Time is UTC RFC3339; durations in integer milliseconds.
 */

export const idSchema = z.string().regex(/^[A-Za-z0-9_-]+$/, 'ID must contain only letters, numbers, underscore, or hyphen');
const nonBlank = (max: number) => z.string().min(1).max(max).refine((value) => value.trim().length > 0, 'Must not be blank');
export const rfc3339Schema = z.string();
export const sha256Schema = z.string().length(64);

export type EntityId = z.infer<typeof idSchema>;

export const errorSchema = z.object({
	code: z.string(),
	message: z.string(),
	retryable: z.boolean(),
	source: z.string(),
	details: z.string().optional()
});

export type DomainError = z.infer<typeof errorSchema>;

// ---------------------------------------------------------------------------
// Project (aggregate root, FR-001 / FR-003)
// ---------------------------------------------------------------------------

export const stageStateSchema = z.enum([
	'BLOCKED',
	'READY FOR REVIEW',
	'PASSED',
	'FORCED'
]);

export const stageIdSchema = z.string().regex(/^S([0-9]|10)$/);

export type StageId = z.infer<typeof stageIdSchema>;

export const stageSchema = z.object({
	/** super-seed2 stage id, S0..S10 */
	id: stageIdSchema,
	state: stageStateSchema,
	confidence: z.number().min(0).max(100).nullable()
});

/**
 * Gate audit entry (FR-004 / NFR-001): every force-advance records stage,
 * reason, prior confidence, operator, and timestamp. Append-only.
 */
export const gateHistoryEntrySchema = z.object({
	event: z.literal('force_advance'),
	from_stage: stageIdSchema,
	to_stage: stageIdSchema,
	reason: z.string().min(1).max(1000),
	prior_confidence: z.number().min(0).max(100).nullable(),
	operator: z.string().min(1),
	timestamp: rfc3339Schema
});

export type GateHistoryEntry = z.infer<typeof gateHistoryEntrySchema>;

export const confidenceDimensionSchema = z.enum([
	'goal_clarity', 'format_runtime', 'story_beats', 'visual_intent',
	'asset_coverage', 'continuity_plan', 'constraints', 'executable_next_step'
]);
export type ConfidenceDimension = z.infer<typeof confidenceDimensionSchema>;
export const CONFIDENCE_DIMENSIONS = confidenceDimensionSchema.options;

export const interviewQuestionSchema = z.object({
	question_id: idSchema,
	prompt: nonBlank(1000)
});
export const interviewAnswerSchema = z.object({
	question_id: idSchema,
	raw_text: nonBlank(10_000)
});
export const confidenceScoreSchema = z.object({
	dimension: confidenceDimensionSchema,
	score: z.number().int().min(0).max(100),
	notes: z.string().max(2000)
});
export const confidenceRoundSchema = z.object({
	round_id: idSchema,
	round_number: z.number().int().positive(),
	questions: z.array(interviewQuestionSchema).min(1).max(5),
	answers: z.array(interviewAnswerSchema).min(1).max(5),
	scores: z.array(confidenceScoreSchema).length(8),
	overall: z.number().int().min(0).max(100),
	lowest_dimension: confidenceDimensionSchema,
	lowest_score: z.number().int().min(0).max(100),
	resolutions: z.array(z.string().min(1).max(2000)),
	status: z.enum(['BLOCKED', 'PASSED', 'STALLED']),
	created_at: rfc3339Schema
}).superRefine((round, context) => {
	const dimensions = new Set(round.scores.map((score) => score.dimension));
	if (dimensions.size !== CONFIDENCE_DIMENSIONS.length) {
		context.addIssue({ code: 'custom', message: 'All eight confidence dimensions must be scored exactly once' });
	}
	const questionIds = new Set(round.questions.map((question) => question.question_id));
	if (round.answers.some((answer) => !questionIds.has(answer.question_id)) || new Set(round.answers.map((answer) => answer.question_id)).size !== round.questions.length) {
		context.addIssue({ code: 'custom', message: 'Every question must have exactly one answer' });
	}
	const actualLowest = Math.min(...round.scores.map((score) => score.score));
	const reported = round.scores.find((score) => score.dimension === round.lowest_dimension);
	if (!reported || reported.score !== actualLowest || round.lowest_score !== actualLowest) {
		context.addIssue({ code: 'custom', message: 'Lowest confidence dimension must match the scored minimum' });
	}
	if (round.status === 'STALLED' && round.scores.some((score) => score.score < 70 && score.notes.trim().length === 0)) {
		context.addIssue({ code: 'custom', message: 'STALLED rounds require blocker notes for every below-floor dimension' });
	}
});
export type ConfidenceRound = z.infer<typeof confidenceRoundSchema>;

export const interviewStateSchema = z.object({
	status: z.enum(['BLOCKED', 'PASSED', 'STALLED']),
	rounds: z.array(confidenceRoundSchema)
});
export const briefFormatSchema = z.object({
	type: nonBlank(200), runtime: nonBlank(200),
	aspect: nonBlank(100), platform: nonBlank(200)
});
export const briefVersionSchema = z.object({
	brief_id: idSchema,
	version: z.number().int().positive(),
	title: nonBlank(200),
	slug: nonBlank(200),
	logline: nonBlank(2000),
	format: briefFormatSchema,
	tone_visual_rules: nonBlank(5000),
	must_haves: z.array(nonBlank(1000)).min(1),
	must_nots: z.array(nonBlank(1000)).min(1),
	/** No longer asked for (V1S-132); kept readable on older versions. */
	continuity_model: z.string().max(2000).optional(),
	audio_approach: z.string().max(2000).optional(),
	success_criteria: z.array(nonBlank(1000)).min(1),
	content_hash: sha256Schema,
	created_at: rfc3339Schema
});
export type BriefVersion = z.infer<typeof briefVersionSchema>;
export const briefStateSchema = z.object({
	versions: z.array(briefVersionSchema),
	current_version: z.number().int().positive().nullable()
});
export const briefApprovalSchema = z.object({
	event: z.literal('brief_locked'),
	brief_id: idSchema,
	brief_version: z.number().int().positive(),
	brief_hash: sha256Schema,
	operator: z.string().min(1),
	timestamp: rfc3339Schema
});
export type BriefApproval = z.infer<typeof briefApprovalSchema>;

export const seedSchema = z.object({
	seed_id: idSchema,
	title: z.string().min(1).max(200),
	brief: z.string().max(5000),
	creative_focus: z.enum(['full room', 'image-grid', 'teaser', 'logline-summary']),
	created_by: z.string().min(1)
});

export type Seed = z.infer<typeof seedSchema>;

// ---------------------------------------------------------------------------
// Live Creative Room provider catalog (FR-005..012)
// ---------------------------------------------------------------------------

export const catalogModelSchema = z.object({
	label: z.string().min(1).max(100),
	/** Exact external model/agent identifier; legacy field name retained in v1 records. */
	raycast_agent: z.string().min(1).max(200),
	model_class: z.enum(['raycast_ai', 'kimi_api']),
	provider: z.enum(['raycast', 'kimi']).default('raycast')
});

export type CatalogModel = z.infer<typeof catalogModelSchema>;

export const rosterSlotSchema = catalogModelSchema.extend({
	pinned: z.boolean()
});

export type RosterSlot = z.infer<typeof rosterSlotSchema>;

export const catalogSnapshotSchema = z.object({
	bridge_version: z.string().min(1),
	harvested_at: rfc3339Schema,
	catalog_hash: sha256Schema,
	source: z.enum(['agents_file', 'built_in_defaults', 'kimi_config']),
	models: z.array(catalogModelSchema),
	requested_count: z.number().int().positive().max(20),
	selection_seed: z.string().min(1),
	selected: z.array(rosterSlotSchema),
	shortfall: z.number().int().nonnegative()
});

export type CatalogSnapshot = z.infer<typeof catalogSnapshotSchema>;

export const jobStatusSchema = z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled']);
export const voiceParseStatusSchema = z.enum(['pending', 'valid', 'invalid', 'unknown']);

export const voiceSchema = z.object({
	voice_id: idSchema,
	label: z.string().min(1),
	raycast_agent: z.string().min(1),
	provider: z.enum(['raycast', 'kimi']).default('raycast'),
	job_status: jobStatusSchema,
	parse_status: voiceParseStatusSchema,
	/** Verbatim model output. Null until the bridge returns a row (NFR-002). */
	raw_text: z.string().nullable(),
	parse_errors: z.array(z.string()),
	content_hash: z.string().nullable(),
	prompt_hash: z.string().nullable(),
	answer_id: z.string().nullable(),
	title: z.string().nullable(),
	logline: z.string().nullable(),
	summary: z.string().nullable(),
	error: z.string().nullable()
});

export type Voice = z.infer<typeof voiceSchema>;

// ---------------------------------------------------------------------------
// End-to-end production workspace (story -> cards -> media -> assembly)
// ---------------------------------------------------------------------------

/**
 * A reference attached to one shot: a series Reference (V1S-326, dragged from the drawer) or the last frame
 * of the previous shot's pick (V1S-328, taken from Review Room). Attached after the prompt's handles.
 */
export const shotReferenceSchema = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('series'), page_id: z.string().min(1).max(64) }),
	z.object({
		kind: z.literal('previous_frame'), from_card_id: idSchema, take_id: idSchema, url: z.string().min(1).max(2000),
		width: z.number().int().positive().optional(), height: z.number().int().positive().optional(),
		/** The frame's size before it was scaled up to 2K (a 1080p or 480p pick). */
		upscaled_from: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }).optional(),
		at: rfc3339Schema
	})
]);
export type ShotReference = z.infer<typeof shotReferenceSchema>;

export const storyCardSchema = z.object({
	identity_tags: identityTagsSchema.optional(),
	card_id: idSchema,
	order: z.number().int().nonnegative(),
	title: nonBlank(200),
	beat: nonBlank(4000),
	purpose: nonBlank(1000),
	duration_ms: z.number().int().positive().max(120_000),
	image_prompt: nonBlank(5000),
	video_prompt: nonBlank(5000),
	status: z.enum(['draft', 'approved']).default('draft'),
	/** The take chosen to represent this beat. Absent = newest live video, else newest live image. */
	pick_take_id: idSchema.optional(),
	/** Benched beats keep their place on the spine but are skipped wherever it is played or assembled. */
	benched: z.boolean().optional(),
	/** The board group the beat belongs to (V1S-131); absent = Main. */
	group_id: idSchema.optional(),
	/** In a series episode: the shot's number within its scene (0010, 0015…), part of its shot code; never changes once set (V1S-274). */
	shot_number: z.number().int().positive().max(9999).optional(),
	/** The scene code this shot was numbered under when the shot list was approved; with shot_number it is the shot's code, and it stays when the shot moves to another scene. */
	scene_code: z.string().regex(/^[A-Z]{3}$/).optional(),
	/** Imported from a Notion series: the shot it came from and the details the card has no field for. */
	source: z.object({
		notion_page_id: z.string().min(1).max(64), scene_page_id: z.string().min(1).max(64),
		dialogue: z.string().max(4000).optional(), audio: z.string().max(4000).optional(), refs: z.string().max(4000).optional(),
		shot_size: z.string().max(100).optional(), lens: z.string().max(100).optional(), camera: z.string().max(100).optional(), angle: z.string().max(100).optional(),
		characters: z.array(z.string().max(100)).max(40).optional(),
		/** V1S-325: the plain fields as of the last Notion sync, so an edit made in Notion since then wins over the board. */
		synced: z.object({ description: z.string().max(4000), duration_s: z.number().nonnegative(), dialogue: z.string().max(4000), refs: z.string().max(4000) }).optional()
	}).optional(),
	/** References attached to this shot by hand (chips on the card); the prompt's @handles add their own at send. */
	references: z.array(shotReferenceSchema).max(20).optional(),
	/** Written by "Fit to length" (not in Notion): the length it filled toward, its lint result and the shot details. */
	fit: z.object({
		target_min: z.number().int().positive().max(120),
		at: rfc3339Schema,
		lint: z.object({ rounds: z.number().int().nonnegative(), fixed: z.number().int().nonnegative(), remaining: z.number().int().nonnegative() }),
		dialogue: z.string().max(4000).optional(), audio: z.string().max(4000).optional(), refs: z.string().max(4000).optional(),
		characters: z.array(z.string().max(100)).max(40).optional(),
		/** V1S-375: the shot as Ghost proposed it; the prompts are written only after it is approved. */
		spec: shotSpecSchema.optional(),
		approved_at: rfc3339Schema.optional(),
		/** The video prompt was edited by hand after it was written; a rewrite keeps it. */
		prompt_edited: z.boolean().optional(),
		/** What the Ghost QC still finds in the video prompt (empty = clean). */
		qc: z.array(z.string().max(500)).max(40).optional(),
		/** V1S-377: titles of the fresh ideas already used for this shot, so a new pitch never repeats one. */
		ideas_used: z.array(z.string().max(120)).max(20).optional()
	}).optional()
});
export type StoryCard = z.infer<typeof storyCardSchema>;

export const productionAssetSchema = z.object({
	identity_tags: identityTagsSchema.optional(),
	asset_id: idSchema,
	card_id: idSchema,
	kind: z.enum(['image', 'video', 'audio']),
	name: nonBlank(500),
	mime_type: nonBlank(200),
	url: nonBlank(2000),
	/** Review trim for video takes: the usable span in seconds. Absent = whole clip. */
	in_s: z.number().nonnegative().optional(),
	out_s: z.number().positive().optional(),
	/** Speed ramp over the kept span (x 0..1), speed-up only. Absent = 1x. */
	speed: z.array(z.object({ x: z.number().min(0).max(1), rate: z.number().min(1).max(4) })).max(64).optional(),
	/** Rejected takes are kept but left out of cycling and selections. */
	rejected: z.boolean().optional(),
	/** Review Room's shot review status; exclusion is a separate decision on one take. */
	review_status: z.enum(['awaiting_review', 'in_progress', 'needs_changes', 'approved']).optional(),
	/** Probed on intake (dropped files); stills under 2K on the long edge are flagged. */
	width: z.number().int().positive().optional(),
	height: z.number().int().positive().optional(),
	duration_s: z.number().positive().optional(),
	/** A slice of another take (split into shots): which take, and where in it — so a finalized source can be re-split at the same points. */
	source_take: z.object({ asset_id: idSchema, in_s: z.number().nonnegative(), out_s: z.number().positive() }).optional(),
	/** A still cut from a grid (V1S-278): the grid image in the project folder and which panel this is (0-based, reading order). */
	grid: z.object({ url: z.string().max(2000), panel: z.number().int().nonnegative().max(23) }).optional(),
	/** Series takes stored in Review Room (V1S-276, ADR 0001): the shot's asset, this take's version, its v### and shot code. */
	review_room: z.object({ asset_id: z.string().max(64), version_id: z.string().max(64), version: z.number().int().positive(), code: z.string().max(40) }).optional(),
	/** An unstored take's file in the studio store (ADR 0016): its object key there. `url` stays the address the app plays it at. */
	store_key: z.string().regex(/^(tests\/)?media-uploads\/\d{4}\/\d{2}_\d{2}\/[0-9a-f]{64}\/original\.[a-z0-9]{1,8}$/).optional(),
	/** What the take shows and how much it moves (shot tags), for planning a cut. */
	tags: shotTagsSchema.optional(),
	/** Generated takes: the provider's job id and what was asked for (Finalize and source info read these). */
	job_id: z.string().min(1).max(200).optional(),
	generation: z.object({
		provider: z.string(), model: z.string(), resolution: z.string(), prompt: z.string().max(10_000),
		duration_s: z.number().positive().optional(), generate_audio: z.boolean().optional(),
		/** Draft mode and Finalize are gone (decision 33). These stay so stored takes load; `resolution` says what the take is. */
		draft: z.boolean().optional(),
		draft_created_at: rfc3339Schema.optional(),
		finalized_at: rfc3339Schema.optional(),
		finalize_job_id: z.string().min(1).max(200).optional(),
		draft_url: z.string().max(2000).optional()
	}).optional(),
	created_at: rfc3339Schema
});
export type ProductionAsset = z.infer<typeof productionAssetSchema>;

export const spineLinkSchema = z.object({ from: idSchema, to: idSchema });

// Cuts (CONTEXT.md: Cut, Push): a snapshot of a selection that owns its own trims, ramps and order.
export const cutEntrySchema = z.object({
	entry_id: idSchema,
	/** The beat and take this entry was pushed from; the take itself is never changed by the cut. */
	card_id: idSchema,
	asset_id: idSchema,
	in_s: z.number().nonnegative(),
	out_s: z.number().positive(),
	speed: z.array(z.object({ x: z.number().min(0).max(1), rate: z.number().min(1).max(4) })).max(64).optional()
});
export type CutEntry = z.infer<typeof cutEntrySchema>;

const layerSettingsSchema = z.object({
	/** Added on top of the automatic level, in dB. */
	gain_db: z.number().min(-60).max(24),
	mute: z.boolean()
});

/** A sound file placed on the added-effects layer at a time in the cut. */
export const placedEffectSchema = z.object({
	effect_id: idSchema,
	url: z.string().min(1).max(2000),
	name: nonBlank(300),
	at_s: z.number().nonnegative(),
	/** Start this far into the file (a riser longer than the time before its cut still ends on the cut). */
	from_s: z.number().nonnegative().optional(),
	gain_db: z.number().min(-60).max(24),
	/** Proposed by the Agent and not yet kept by the operator (V1S-129). */
	suggested: z.boolean().optional(),
	/** Why it's there (the Agent's reason, or "generated: <prompt>"). */
	note: z.string().max(400).optional()
});
export type PlacedEffect = z.infer<typeof placedEffectSchema>;

const qcStatusSchema = z.enum(['pass', 'warn', 'fail']);
/** QC report (V1S-505, CONTEXT.md): five checks of a rendered cut, each pass / warn / fail with timecodes. */
export const qcReportSchema = z.object({
	at: rfc3339Schema,
	file: z.string().max(2000),
	status: qcStatusSchema,
	duration_s: z.number().nonnegative(),
	sheet: z.string().max(2000).optional(),
	checks: z.array(z.object({
		id: z.enum(['picture', 'sound', 'song', 'lip_sync', 'length']),
		label: z.string().max(60),
		status: qcStatusSchema,
		summary: z.string().max(400),
		items: z.array(z.object({ status: qcStatusSchema, at_s: z.number().nonnegative().optional(), message: z.string().max(400) })).max(400)
	})).max(10)
});

/** The sound for one locked picture version: four layers, placed effects, and the auto-mix settings. */
export const soundPlanSchema = z.object({
	layers: z.object({ take: layerSettingsSchema, ambience: layerSettingsSchema, music: layerSettingsSchema, effects: layerSettingsSchema }),
	/** The ambience bed: one file looped under the whole cut. */
	ambience: z.object({ url: z.string().min(1).max(2000), name: nonBlank(300) }).optional(),
	effects: z.array(placedEffectSchema).max(500),
	/**
	 * How a song shorter than the cut keeps flowing: it plays from the top once, these bars repeat quietly
	 * (bed_db) for as long as the picture needs, and its own ending lands on the last frame. Shots are never
	 * trimmed to fit the song. Without it the middle half of the song loops at -6 dB.
	 */
	music_flow: z.object({ loop_from_s: z.number().nonnegative(), loop_to_s: z.number().positive(), bed_db: z.number().min(-24).max(0) }).optional(),
	/** Length of the crossfade at every cut, seconds. */
	crossfade_s: z.number().min(0).max(1),
	/** How far music drops under hits, dialogue and effects, dB (negative). */
	duck_db: z.number().min(-40).max(0),
	/** True-peak ceiling of the limiter, dBFS. */
	limiter_db: z.number().min(-12).max(0),
	/** The last built mix of this plan. */
	mix: z.object({ url: z.string().min(1).max(2000), built_at: rfc3339Schema, report: z.array(z.string().max(500)).max(500) }).optional(),
	/** The last export (V1S-130): the MP4, the Resolve timeline, the stems, and what was still draft. */
	export: z.object({
		built_at: rfc3339Schema,
		folder: z.string().max(2000),
		mp4: z.string().max(2000),
		fcpxml: z.string().max(2000),
		files: z.array(z.object({ name: z.string().max(300), url: z.string().max(2000) })).max(400),
		drafts: z.array(z.object({ title: z.string().max(300), name: z.string().max(300), why: z.string().max(300) })).max(400)
	}).optional(),
	/** The last QC report (V1S-505) of this version's render: run after every export, or on demand on any rendered cut. */
	qc: qcReportSchema.optional()
});
export type SoundPlan = z.infer<typeof soundPlanSchema>;

// Markers (CONTEXT.md: Marker, ADR 0015): a flag at one frame of a cut version's timeline, shared by the operator and the Editor.
export const MARKER_KINDS = ['note', 'change', 'technical', 'continuity'] as const;
export const MARKER_AUTHORS = ['operator', 'editor'] as const;
export const MARKER_STATES = ['open', 'kept', 'reverted', 'denied'] as const;
/**
 * One side of an Editor change (E8): some entries, sitting together just after the first of `after` that the cut still
 * has (`after` lists the entries before them, nearest first; empty means at the very start).
 */
const entryRunSchema = z.object({ entries: z.array(cutEntrySchema).max(4), after: z.array(idSchema).max(12) });
/** An Editor move as an entry patch: `from` becomes `to`. Keep plays it on the operator's cut; Revert plays it backwards in the copy. */
export const entryPatchSchema = z.object({ from: entryRunSchema, to: entryRunSchema });
export type EntryPatch = z.infer<typeof entryPatchSchema>;

export const markerSchema = z.object({
	marker_id: idSchema,
	/** The cut version it is pinned to. */
	version: z.number().int().positive(),
	/** The frame of the cut's program, from 0, counted at `fps`. */
	frame: z.number().int().nonnegative(),
	fps: z.number().positive().max(240),
	kind: z.enum(MARKER_KINDS),
	author: z.enum(MARKER_AUTHORS),
	note: z.string().max(400),
	state: z.enum(MARKER_STATES),
	/** An Editor change marker's move (E8), so Keep can apply it to the operator's cut and Revert undo it in the copy. */
	change: entryPatchSchema.optional(),
	/** Where Keep applied the change (the operator's cut and its working version), so the keep can be undone. */
	kept_in: z.object({ cut_id: idSchema, version: z.number().int().positive() }).optional(),
	created_at: rfc3339Schema,
	updated_at: rfc3339Schema
});
export type Marker = z.infer<typeof markerSchema>;
export type MarkerKind = Marker['kind'];
export type MarkerState = Marker['state'];
export type MarkerAuthor = Marker['author'];

/** A locked picture version of a cut, kept readable after the cut is unlocked into the next version. */
export const cutVersionSchema = z.object({
	version: z.number().int().positive(),
	entries: z.array(cutEntrySchema).min(1).max(200),
	locked_at: rfc3339Schema,
	/** Sound belongs to an exact locked picture. */
	sound: soundPlanSchema.optional()
});
export type CutVersion = z.infer<typeof cutVersionSchema>;

/** One Suno stem kept with a used score take (#160): the stem's own clip, and its file in the studio store once fetched. */
export const scoreStemSchema = z.object({ clip_id: z.string().min(1).max(200), url: z.string().min(1).max(2000).optional() });

/** A song attached to a cut: it plays from the cut's start, with its beat grid computed on attach. */
export const cutMusicSchema = z.object({
	url: z.string().min(1).max(2000),
	name: nonBlank(300),
	duration_s: z.number().positive(),
	bpm: z.number().nonnegative(),
	beats: z.array(z.number().nonnegative()).max(20_000),
	/** Labelled song sections from Essentia (intro, verse, chorus…), each with its energy 0..1. */
	sections: z.array(z.object({ start: z.number().nonnegative(), end: z.number().positive(), label: z.string().max(60), energy: z.number().min(0).max(1) })).max(200).optional(),
	/** Essentia's energy curve, thinned to at most 2000 points. */
	energy: z.object({ curve: z.array(z.number()).max(2000), sample_rate_hz: z.number().positive(), start_time_s: z.number().nonnegative() }).optional(),
	/** Where the beats came from: the app's own grid, or Essentia (running, done, or failed with why). */
	analysis: z.object({
		/** 'essentia-fast' was a CPU analysis made once on 2026-10-31; no longer made, still readable. */
		source: z.enum(['local', 'essentia', 'essentia-fast']),
		status: z.enum(['running', 'done', 'failed']),
		job_id: z.string().max(200).optional(),
		error: z.string().max(500).optional(),
		at: rfc3339Schema
	}).optional(),
	/**
	 * A score take used from Suno (#160): its clip, and Suno's vocals and instrumental stems ("two" mode) kept with the
	 * song. The Music lane still plays one file (the WAV); the stems are never lanes, the Music clip's mark plays them.
	 */
	suno: z.object({
		clip_id: z.string().min(1).max(200),
		request_id: idSchema,
		stems: z.object({
			status: z.enum(['pending', 'ready', 'partial', 'failed']),
			group_id: z.string().max(200).optional(),
			vocals: scoreStemSchema.optional(),
			instrumental: scoreStemSchema.optional(),
			error: z.string().max(500).optional()
		}).optional()
	}).optional()
});
export type CutMusic = z.infer<typeof cutMusicSchema>;

/**
 * One song Suno returned for a score request (a **score take**, ADR 0018). `making` until Suno finishes it and the app
 * has stored it; `ready` with the song stored and its beat grid; `failed` with why; `needs_download_credit` when Suno
 * asks a download credit for the file, which the operator approves on its own.
 */
export const scoreTakeSchema = z.object({
	clip_id: z.string().min(1).max(200),
	title: z.string().max(300).default(''),
	status: z.enum(['making', 'ready', 'failed', 'needs_download_credit']),
	/** The listening copy (Play, Play against the cut): an MP3 kept in the studio store, with its beat grid. */
	music: cutMusicSchema.optional(),
	error: z.string().max(500).optional(),
	/**
	 * Use this take (#160), after the operator's yes: `wav` while Suno's WAV is fetched, `stems` while the vocals and
	 * instrumental split runs, then `done` (the WAV on the cut's Music lane) or `failed`. `clear_asked` once the
	 * operator has answered the one offer to clear the other takes.
	 */
	use: z.object({
		cut_id: idSchema,
		status: z.enum(['wav', 'stems', 'done', 'failed']),
		at: rfc3339Schema,
		error: z.string().max(500).optional(),
		clear_asked: z.boolean().optional()
	}).optional()
});
export type ScoreTake = z.infer<typeof scoreTakeSchema>;

/** The latest score request to Suno (#131): what was asked, what the live schema could not take, and its two takes. */
export const scoreRequestSchema = z.object({
	request_id: idSchema,
	cut_id: idSchema,
	sent_at: rfc3339Schema,
	/** GHOSTSUNO's fields as the operator sent them. */
	fields: z.object({ title: z.string().max(300), styles: z.string().max(5000), lyrics: z.string().max(5000), exclude: z.string().max(5000) }),
	/** What went to `audio-create`, and what the live schema (or the plan) could not take, said plainly. */
	sent: z.array(z.string().max(200)).max(20),
	not_sent: z.array(z.string().max(300)).max(20),
	/** The price shown on the button the operator pressed, and the account's credits before and after. */
	price_credits: z.number().nonnegative(),
	credits_before: z.number().nullable(),
	credits_after: z.number().nullable().optional(),
	status: z.enum(['making', 'done', 'failed']),
	error: z.string().max(500).optional(),
	takes: z.array(scoreTakeSchema).max(12)
});
export type ScoreRequest = z.infer<typeof scoreRequestSchema>;

/** The edit pass that made an Editor's copy (ADR 0015): the model, its cost and tokens, and what it did. */
export const editPassSchema = z.object({
	model: z.string().min(1).max(100),
	usd: z.number().nonnegative(),
	input_tokens: z.number().int().nonnegative(),
	output_tokens: z.number().int().nonnegative(),
	seconds: z.number().nonnegative(),
	at: rfc3339Schema,
	summary: z.string().max(2000),
	applied: z.number().int().nonnegative(),
	skipped: z.number().int().nonnegative(),
	notes: z.number().int().nonnegative()
});
export type EditPass = z.infer<typeof editPassSchema>;

export const cutSchema = z.object({
	cut_id: idSchema,
	name: nonBlank(120),
	/** The picture version being worked on (or locked); unlocking moves to the next. */
	version: z.number().int().positive(),
	/** Locked cuts can no longer be trimmed, ramped, reordered, swapped or dropped. */
	locked: z.boolean(),
	locked_at: rfc3339Schema.optional(),
	/** Every version ever locked, oldest first, including the current one while it is locked. */
	versions: z.array(cutVersionSchema).max(500).optional(),
	/** The song the cut is matched and mixed to (not part of the picture, so it can change on a locked cut). */
	music: cutMusicSchema.optional(),
	/** The cut and version this one was copied from: by the operator (Duplicate cut) or by the Editor (an edit pass). */
	copied_from: z.object({ cut_id: idSchema, version: z.number().int().positive(), by: z.enum(['operator', 'editor']) }).optional(),
	entries: z.array(cutEntrySchema).min(1).max(200),
	/** Markers on any of the cut's versions (each says which); never part of the picture, so a locked version takes them too. */
	markers: z.array(markerSchema).max(2000).optional(),
	/** An Editor's copy (E5): the edit pass that made it, its cost and what it did. */
	edit_pass: editPassSchema.optional(),
	created_at: rfc3339Schema,
	updated_at: rfc3339Schema
});
export type Cut = z.infer<typeof cutSchema>;

/** Where a render is made (CONTEXT.md: Render provider). */
export const RENDER_PROVIDERS = ['higgsfield', 'fal', 'swarmui'] as const;
export type RenderProviderId = (typeof RENDER_PROVIDERS)[number];
/** A render's state, from waiting for its prompt change to done (slice 8, decision 35). */
export const RENDER_STATES = ['drafting', 'to_approve', 'approved', 'queued', 'rendering', 'done', 'failed', 'refused'] as const;
/** A still or reference a render attaches: a file in the project folder, or the provider's id of an earlier upload. */
export const renderMediaSchema = z.object({ url: z.string().max(2000).optional(), media_id: z.string().max(200).optional(), role: z.string().max(40).optional() });
/** A price in the render provider's own unit. Credits and dollars are never added. */
export const renderPriceSchema = z.object({
	amount: z.number().nonnegative(),
	unit: z.enum(['credits', 'usd']),
	/** The settings it was asked for (priceKey); a price for other settings does not open Confirm. */
	key: z.string().max(400),
	at: rfc3339Schema
});

/**
 * A render (CONTEXT.md: Render): one request to a render provider, from the
 * moment it is asked for until it lands as a take or fails. It grew out of the
 * record of a generation sent from a shot, so everything the render queue
 * added is optional and stored projects still load. `request_id` is the
 * render's own id; for records made before the queue it is the Higgsfield job id.
 */
export const generationSchema = z.object({
	/** Identity declaration at submission time, retained even if the shot is later edited. */
	identity_tags: identityTagsSchema.optional(),
	request_id: z.string().min(1).max(200),
	card_id: idSchema,
	provider: z.enum(RENDER_PROVIDERS),
	model: z.string().min(1),
	prompt: z.string().min(1).max(10_000),
	duration_s: z.number().positive(),
	resolution: z.string(),
	estimate_credits: z.number().nonnegative(),
	/** Draft mode is gone (decision 33); kept so stored projects load. Nothing sets it. */
	draft: z.boolean().default(false),
	status: z.enum(['queued', 'in_progress', 'completed', 'failed', 'nsfw']),
	submitted_at: rfc3339Schema,
	settled_at: rfc3339Schema.optional(),
	take_id: idSchema.optional(),
	/** Finalize is gone (decision 33); kept so stored projects load. Nothing sets it. */
	finalizes: idSchema.optional(),
	error: z.string().max(2000).optional(),
	/** Absent on records made before the render queue; `renderState` reads those from `status`. */
	state: z.enum(RENDER_STATES).optional(),
	/** A re-render: the take it answers. It is added beside that take and never replaces it. */
	answers_take_id: idSchema.optional(),
	/** The operator's own words on what must change. */
	requested_change: z.string().max(4000).optional(),
	/** "Render again unchanged": the earlier request with the earlier prompt. */
	unchanged: z.boolean().optional(),
	/** The reviewers' open notes it answered, as read from Review Room when it was queued. */
	notes: z.array(z.object({ text: z.string().max(4000), at_s: z.number().nonnegative().optional(), author: z.string().max(200).optional() })).max(100).optional(),
	/** Editor 9: the technical and continuity problems marked on the take (markers), each with its take frame, for the prompt to fix. */
	fixes: z.array(z.object({ reason: z.string().max(500), frame: z.number().int().positive(), at_s: z.number().nonnegative(), kind: z.enum(['technical', 'continuity']), by: z.enum(MARKER_AUTHORS) })).max(100).optional(),
	/** The prompt of the take it answers; `prompt` is the prompt as it will be (or was) sent. */
	prompt_before: z.string().max(10_000).optional(),
	/** What the skill's check still finds in `prompt` (empty = clean; absent = not checked). */
	check: z.array(z.string().max(500)).max(40).optional(),
	generate_audio: z.boolean().optional(),
	/** The still and references sent, so every later take can be re-rendered from the app's own record. */
	still: renderMediaSchema.optional(),
	references: z.array(renderMediaSchema).max(12).optional(),
	/** The earlier Higgsfield job whose request is read back and whose media is sent again by id. */
	reuse_job_id: z.string().min(1).max(200).optional(),
	price: renderPriceSchema.optional(),
	/** The render provider's job id, once sent. */
	job_id: z.string().min(1).max(200).optional(),
	/** The provider's answer: an HTTP status where it gives one, otherwise its status word. */
	answer_code: z.union([z.number().int(), z.string().max(40)]).optional(),
	/** The Trigger.dev run carrying it (ADR 0011); a report from any other run is out of date. */
	run_id: z.string().max(200).optional(),
	approved_at: rfc3339Schema.optional(),
	sent_at: rfc3339Schema.optional()
});
export type Generation = z.infer<typeof generationSchema>;

/** A still sent after the operator's approval (V1S-373): what it cost, for the episode's running total. */
export const stillSendSchema = z.object({
	job_id: z.string().min(1).max(200),
	purpose: z.enum(['grid', 'reference', 'keyframe']),
	model: z.string().min(1).max(100),
	resolution: z.string().max(20),
	credits: z.number().nonnegative(),
	prompt: z.string().min(1).max(20_000),
	/** Exact names of the attached references, in image order. */
	references: z.array(z.string().max(300)).max(16).default([]),
	/** The approval's fingerprint, so the same approved still is never sent twice by accident. */
	approval_key: z.string().max(64).optional(),
	sent_at: rfc3339Schema
});
export type StillSend = z.infer<typeof stillSendSchema>;

export const productionStateSchema = z.object({
	status: z.enum(['empty', 'draft', 'approved']).default('empty'),
	title: z.string().max(200).default(''),
	logline: z.string().max(2000).default(''),
	premise: z.string().max(8000).default(''),
	theme: z.string().max(2000).default(''),
	/** Reviewed deliverable outline, separate from the existing footage pool and episode imports. */
	story_plan: storyPlanSchema.optional(),
	/** Which story plan levels the operator has approved, and the codes the brief fixed. Written only by approving a level. */
	story_levels: storyLevelsSchema.optional(),
	cards: z.array(storyCardSchema).max(400).default([]),
	assets: z.array(productionAssetSchema).max(500).default([]),
	/** Spine links on the board (from 'seed' or a beat, to a beat). Absent = seed then beats in card order. */
	links: z.array(spineLinkSchema).max(400).optional(),
	/** Cuts pushed from selections; changed only by cut commands, never by board edits. */
	cuts: z.array(cutSchema).max(100).optional(),
	/** The project's score: the song the Agent cuts a first cut to (set and cleared only by set_score). */
	score: cutMusicSchema.optional(),
	/** The latest score request to Suno and its score takes (#131); set only by set_score_request. */
	score_request: scoreRequestSchema.optional(),
	/** Every earlier score request, oldest first, kept until the operator clears them (#160); set only by set_score_request. */
	score_history: z.array(scoreRequestSchema).max(200).optional(),
	/** Generations sent from beats; a completed one points at the take it became. */
	generations: z.array(generationSchema).max(1000).optional(),
	/** Stills sent after approval (V1S-373), newest last. */
	still_sends: z.array(stillSendSchema).max(2000).optional(),
	/** Board groups (V1S-131) besides Main, in creation order. */
	groups: z.array(z.object({ group_id: idSchema, name: nonBlank(120), created_at: rfc3339Schema })).max(100).optional(),
	/** Assemblies: scenes dropped on their own canvas as one node each; reading order of the nodes is the scene order. */
	assemblies: z.array(z.object({
		assembly_id: idSchema, name: nonBlank(120), created_at: rfc3339Schema,
		scenes: z.array(z.object({ group_id: idSchema, x: z.number(), y: z.number() })).max(100),
		/** Single shots placed by reference (never moved out of their scene). */
		shots: z.array(z.object({ card_id: idSchema, x: z.number(), y: z.number() })).max(300).optional()
	})).max(100).optional(),
	updated_at: rfc3339Schema.nullable().default(null)
});
export type ProductionState = z.infer<typeof productionStateSchema>;

export const creativeRoomRunSchema = z.object({
	run_id: idSchema,
	/** Exact bridge comparison-run id (external correlation). */
	bridge_run_id: z.string().min(1),
	provider: z.enum(['raycast', 'kimi']).default('raycast'),
	catalog_hash: sha256Schema,
	prompt_hash: sha256Schema,
	status: jobStatusSchema,
	started_at: rfc3339Schema,
	updated_at: rfc3339Schema,
	message: z.string().nullable()
});

export type CreativeRoomRun = z.infer<typeof creativeRoomRunSchema>;

/**
 * Trailer House (the start of a project): the operator's seeds, each round of
 * three loglines the Agent pitched, the one picked, and the blueprint it grew
 * into (title, logline, hook, time-coded Seedance prompt).
 */
/** A teaser render sent to Seedance from Trailer House; the finished clip comes back into the project files. */
export const teaserRenderSchema = z.object({
	request_id: z.string().min(1).max(200),
	job_type: z.enum(['seedance_2_5', 'seedance_2_0']),
	prompt: z.string().min(1).max(20_000),
	duration_s: z.number().int().positive(),
	resolution: z.enum(['480p', '720p', '1080p']),
	aspect: z.string().min(1).max(20),
	/** Draft mode is gone (decision 33); kept so stored projects load. Always false now. */
	draft: z.boolean(),
	estimate_credits: z.number().nonnegative(),
	status: z.enum(['queued', 'in_progress', 'completed', 'failed', 'nsfw']),
	submitted_at: rfc3339Schema,
	settled_at: rfc3339Schema.optional(),
	error: z.string().max(2000).optional(),
	video: z.object({ file: nonBlank(300), url: nonBlank(2000), width: z.number().int().positive().optional(), height: z.number().int().positive().optional(), duration_s: z.number().positive().optional() }).optional(),
	/** The beat it was added to on the board, once added. */
	card_id: idSchema.optional()
});
export type TeaserRender = z.infer<typeof teaserRenderSchema>;

const trailerHouseTextSchema = z.object({ text: nonBlank(20_000), model: z.string().max(200), created_at: rfc3339Schema });
export const trailerHouseSchema = z.object({
	target: z.object({ model: z.enum(['seedance-2.0', 'seedance-2.5']), seconds: z.number().int().min(4).max(30), aspect: z.string().min(1).max(20) }),
	seeds: z.string().max(5000),
	/** Optional: the operator's own main character, used in every phase when given. */
	character: z.string().max(3000).default(''),
	/** Optional reference image of the main character (at least 2K on the long edge), shown to the Agent in every step. */
	character_image: z.object({ file: nonBlank(300), name: nonBlank(300), url: nonBlank(2000), mime_type: nonBlank(100), width: z.number().int().positive(), height: z.number().int().positive() }).nullable().default(null),
	rounds: z.array(z.object({
		seeds: z.string().max(5000),
		pitches: z.array(z.object({ logline: nonBlank(2000), description: nonBlank(4000) })).length(3),
		model: z.string().max(200),
		created_at: rfc3339Schema
	})),
	picked: z.object({ round: z.number().int().nonnegative(), index: z.number().int().min(0).max(2) }).nullable(),
	blueprint: z.object({
		title: nonBlank(300), logline: nonBlank(2000), hook: nonBlank(6000), seedance_prompt: nonBlank(12_000),
		raw: z.string().max(30_000), model: z.string().max(200), created_at: rfc3339Schema,
		/** The prompt linter's pass over the Seedance prompt: rounds the Agent fixed, and anything left. */
		lint: z.object({
			rounds: z.number().int().nonnegative(),
			fixed: z.number().int().nonnegative(),
			remaining: z.array(z.object({ rule: z.string().max(60), severity: z.enum(['error', 'warning']), match: z.string().max(400), message: z.string().max(400) }))
		}).optional()
	}).nullable(),
	/** After the teaser, if the operator continues: main character and relationships, then a plot outline. */
	characters: trailerHouseTextSchema.nullable().default(null),
	outline: trailerHouseTextSchema.nullable().default(null),
	renders: z.array(teaserRenderSchema).default([]),
	updated_at: rfc3339Schema
});
export type TrailerHouse = z.infer<typeof trailerHouseSchema>;

export const projectSchema = z.object({
	schema_version: z.literal(1),
	project_id: idSchema,
	title: z.string().min(1).max(200),
	created_at: rfc3339Schema,
	updated_at: rfc3339Schema,
	/** Aggregate version precondition (AD-3). */
	version: z.number().int().nonnegative(),
	/** Set when the project is archived: hidden from the project list for everyone, kept whole, and restorable. */
	archived_at: rfc3339Schema.nullable().default(null),
	stage: stageSchema,
	/** Gate audit trail (FR-003): default [] keeps pre-existing v1 records valid. */
	gate_history: z.array(gateHistoryEntrySchema).default([]),
	interview: interviewStateSchema.default({ status: 'BLOCKED', rounds: [] }),
	brief_state: briefStateSchema.default({ versions: [], current_version: null }),
	approval_history: z.array(briefApprovalSchema).default([]),
	seed: seedSchema,
	catalog_snapshot: catalogSnapshotSchema.nullable().default(null),
	creative_room: creativeRoomRunSchema.nullable().default(null),
	voices: z.array(voiceSchema).default([]),
	trailer_house: trailerHouseSchema.nullable().default(null),
	/** Standalone trailer storage, independent of Notion episode imports. Codes remain stable on reorder. */
	review_room: z.object({
		project_id: idSchema, folder_id: idSchema, code: z.string().regex(/^TR\d{3}$/),
		show_code: z.string().regex(/^[A-Z]{3}$/), reference_series_id: idSchema.optional(),
		shots: z.record(z.string(), z.object({ code: z.string(), folder_id: idSchema })),
		/** Story sequences as scene folders (board group id → three-letter code + its folder); absent on flat SHT trailers. */
		scenes: z.record(z.string(), z.object({ code: z.string().regex(/^[A-Z]{3}$/), folder_id: idSchema })).optional(),
		/** The trailer's own _Deliverables folder: each cut sent there is the next version of BLR_TR110_TRL01. */
		deliverables_folder_id: idSchema.optional(),
		cursor: z.union([z.string(), z.number()]).optional(),
		/** The link back written into Review Room's locked folders: this app's address for the project, and how many folders carry it. */
		link: z.object({ url: z.string().max(500), folders: z.number().int().nonnegative() }).optional()
	}).optional(),
	/** An episode imported from a Notion series: which one, and its scene outline (one board group per scene). */
	series: z.object({
		series_id: z.string().min(1).max(64),
		episode_page_id: z.string().min(1).max(64),
		episode_number: z.number(),
		/** The episode's season (EP101 = season 1, episode 01); absent on episodes imported before V1S-274 = season 1. */
		season: z.number().int().positive().max(9).nullable().optional(),
		episode_title: z.string().max(300),
		/** This episode's target length in minutes (V1S-277); absent/null = the series format. */
		target_min: z.number().int().min(1).max(120).nullable().optional(),
		summary: z.string().max(8000),
		twist: z.string().max(4000),
		cliffhanger: z.string().max(4000),
		imported_at: rfc3339Schema,
		scenes: z.array(z.object({
			page_id: z.string().max(64), number: z.number(), title: z.string().max(300), act: z.string().max(40), summary: z.string().max(8000),
			story_beats: z.string().max(8000), timecode: z.string().max(200), location: z.string().max(400), characters: z.array(z.string().max(100)).max(40),
			group_id: idSchema, seconds: z.number().nonnegative(), shot_count: z.number().int().nonnegative(),
			/** The scene's three-letter code in shot codes (PAR); unique in the episode, fixed once the series' codes lock (V1S-274). */
			code: z.string().regex(/^[A-Z]{3}$/).optional(),
			/** Template v2 (V1S-272): the season story beats this scene carries (Story Beats page ids). */
			story_beat_ids: z.array(z.string().max(64)).max(40).optional(),
			/** Template v3 (V1S-325): the scene's Dialogue (spoken lines in order) and its References (page ids). */
			dialogue: z.string().max(8000).optional(),
			reference_ids: z.array(z.string().max(64)).max(40).optional()
		})).max(100),
		/** Template v3: the episode outline (main story points in order). */
		outline: z.string().max(8000).optional()
	}).nullable().default(null),
	production: productionStateSchema.default({
		status: 'empty', title: '', logline: '', premise: '', theme: '', cards: [], assets: [], updated_at: null
	}),
	/** Agent model provider override + lock (V1S-117). Never holds keys. */
	agent_model: projectAgentModelSchema.default({ override: null, locked_at: null, history: [] }),
	/**
	 * Files that once lived in this project's `files/` folder, and where their bytes are now (#119, ADR 0016): path
	 * under `files/` → a studio-store key, or `rr:<version id>` for bytes Review Room already holds. The media route
	 * reads them from there once the folder is gone. Absent on projects that never kept files on a computer.
	 */
	stored_files: z.record(z.string().max(1000), z.string().regex(/^(rr:[a-z0-9]{8,64}|(tests\/)?media-uploads\/\d{4}\/\d{2}_\d{2}\/[0-9a-f]{64}\/original\.[a-z0-9]{1,8})$/)).optional()
});

export const Project = {
	schema: projectSchema
};

export type Project = z.infer<typeof projectSchema>;

export const projectSummarySchema = z.object({
	schema_version: z.literal(1),
	project_id: idSchema,
	title: z.string(),
	stage_id: z.string(),
	stage_state: stageStateSchema,
	updated_at: rfc3339Schema,
	version: z.number().int().nonnegative(),
	archived_at: rfc3339Schema.nullable().default(null)
});

export type ProjectSummary = z.infer<typeof projectSummarySchema>;

// ---------------------------------------------------------------------------
// Canvas layout (FR-002 / AD-3): separate low-contention document,
// last-writer-wins, never contains canonical domain/audit records.
// ---------------------------------------------------------------------------

export const laneSchema = z.enum([
	'seeds',
	'voices',
	'sources',
	'storyboard',
	'trailer',
	'output'
]);

export type Lane = z.infer<typeof laneSchema>;

export const canvasNodeSchema = z.object({
	node_id: idSchema,
	type: z.enum(['seed', 'voice', 'story_card']),
	lane: laneSchema,
	x: z.number(),
	y: z.number(),
	width: z.number().positive(),
	height: z.number().positive()
});

export type CanvasNode = z.infer<typeof canvasNodeSchema>;

export const canvasLayoutSchema = z.object({
	schema_version: z.literal(1),
	project_id: idSchema,
	nodes: z.array(canvasNodeSchema),
	viewport: z.object({ x: z.number(), y: z.number(), zoom: z.number() }),
	updated_at: rfc3339Schema
});

export type CanvasLayout = z.infer<typeof canvasLayoutSchema>;

// ---------------------------------------------------------------------------
// Ledger events (NFR-001): append-only envelope.
// ---------------------------------------------------------------------------

export const ledgerEventSchema = z.discriminatedUnion('type', [
	z.object({
		type: z.literal('project.created.v1'),
		event_id: idSchema,
		project_id: idSchema,
		timestamp: rfc3339Schema,
		payload: projectSchema
	}),
	z.object({
		type: z.literal('project.updated.v1'),
		event_id: idSchema,
		project_id: idSchema,
		timestamp: rfc3339Schema,
		payload: projectSchema
	}),
	z.object({
		/** Force-advance audit moment (FR-004): payload carries the advanced
		 * project including its appended gate_history entry. */
		type: z.literal('project.stage_forced.v1'),
		event_id: idSchema,
		project_id: idSchema,
		timestamp: rfc3339Schema,
		payload: projectSchema
	}),
	z.object({
		type: z.literal('project.interview_round_recorded.v1'), event_id: idSchema,
		project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema
	}),
	z.object({
		type: z.literal('project.brief_versioned.v1'), event_id: idSchema,
		project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema
	}),
	z.object({
		type: z.literal('project.brief_locked.v1'), event_id: idSchema,
		project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema
	}),
	z.object({
		type: z.literal('project.catalog_harvested.v1'),
		event_id: idSchema,
		project_id: idSchema,
		timestamp: rfc3339Schema,
		payload: projectSchema
	}),
	z.object({
		type: z.literal('project.creative_room_started.v1'),
		event_id: idSchema,
		project_id: idSchema,
		timestamp: rfc3339Schema,
		payload: projectSchema
	}),
	z.object({
		type: z.literal('project.creative_room_reconciled.v1'),
		event_id: idSchema,
		project_id: idSchema,
		timestamp: rfc3339Schema,
		payload: projectSchema
	}),
	z.object({
		type: z.literal('project.production_updated.v1'),
		event_id: idSchema,
		project_id: idSchema,
		timestamp: rfc3339Schema,
		payload: projectSchema
	}),
	z.object({ type: z.literal('project.take_picked.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.take_rejected.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.take_restored.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.beat_benched.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.beat_unbenched.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.spine_rewired.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.take_added.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.beat_added.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.beat_removed.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.take_tagged.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.take_trimmed.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	// Agent model provider (V1S-117): override, first-run lock, explicit switch.
	z.object({
		type: z.literal('project.agent_model_set.v1'), event_id: idSchema,
		project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema
	}),
	z.object({
		type: z.literal('project.agent_model_locked.v1'), event_id: idSchema,
		project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema
	}),
	z.object({
		type: z.literal('project.agent_model_switched.v1'), event_id: idSchema,
		project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema
	}),
	// Cuts (V1S-121): push a selection, edit a cut's entries, rename it.
	z.object({ type: z.literal('project.cut_pushed.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.cut_edited.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.cut_renamed.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.cut_duplicated.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.cut_editor_copy_added.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.cut_editor_note_answered.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.cut_music_set.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.cut_score_set.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.cut_score_request_set.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.cut_sound_set.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.group_changed.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.take_split.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.cut_locked.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.cut_unlocked.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	// Markers (Editor 2): added, changed or removed on a cut version.
	z.object({ type: z.literal('project.cut_marker_added.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.cut_marker_edited.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.cut_marker_removed.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	// Animate (V1S-120): a generation sent, then settled (its video lands as a take, or it failed).
	z.object({ type: z.literal('project.generation_sent.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.generation_settled.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.take_drafts_linked.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.finalize_sent.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	// A Notion series episode imported onto the board.
	z.object({ type: z.literal('project.episode_imported.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	// Fit to length: the Agent's new shots added to a scene, or taken out again.
	z.object({ type: z.literal('project.episode_fitted.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.episode_unfitted.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.shot_codes_set.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	// V1S-325: shots linked to their Notion pages and edits made in Notion brought onto the board.
	z.object({ type: z.literal('project.notion_synced.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	// Sync: scene text (Action, Dialogue, links) copied from Notion into the episode after the import.
	z.object({ type: z.literal('project.scene_text_refreshed.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.target_length_set.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.take_stored.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	// #119: the project's old files/ folder moved off the computer; stored_files says where each file is now.
	z.object({ type: z.literal('project.files_stored.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	z.object({ type: z.literal('project.shot_references_set.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	// Trailer House: seeds, logline rounds, the pick and its blueprint.
	z.object({ type: z.literal('project.trailer_house_set.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	// "Make this": one pitched logline picked; it becomes the logline and the brief's source. Earlier picks were logged as trailer_house_set.
	z.object({ type: z.literal('project.pitch_picked.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema }),
	// A story plan level approved (brief, acts, scenes, story beats, shot list): its codes are fixed from here on.
	z.object({ type: z.literal('project.story_level_approved.v1'), event_id: idSchema, project_id: idSchema, timestamp: rfc3339Schema, payload: projectSchema })
]);

export type LedgerEvent = z.infer<typeof ledgerEventSchema>;

// ---------------------------------------------------------------------------
// Commands (verb-first Zod payloads, AD-3)
// ---------------------------------------------------------------------------

export const createProjectCommandSchema = z.object({
	command: z.literal('create_project'),
	title: z.string().min(1).max(200),
	brief: z.string().max(5000),
	creative_focus: seedSchema.shape.creative_focus,
	created_by: z.string().min(1).default('gordo')
});

export const updateSeedCommandSchema = z.object({
	command: z.literal('update_seed'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	title: z.string().min(1).max(200).optional(),
	brief: z.string().max(5000).optional(),
	creative_focus: seedSchema.shape.creative_focus.optional()
});

export const saveCanvasLayoutCommandSchema = z.object({
	command: z.literal('save_canvas_layout'),
	project_id: idSchema,
	layout: canvasLayoutSchema
});

export const forceAdvanceStageCommandSchema = z.object({
	command: z.literal('force_advance_stage'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	reason: z.string().min(5).max(1000),
	operator: z.string().min(1).default('gordo')
});

export const recordInterviewRoundCommandSchema = z.object({
	command: z.literal('record_interview_round'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	questions: z.array(z.object({
		prompt: nonBlank(1000),
		answer: nonBlank(10_000)
	})).min(1).max(5),
	scores: z.array(confidenceScoreSchema).length(8),
	overall: z.number().int().min(0).max(100),
	resolutions: z.array(z.string().min(1).max(2000)).default([])
});

export const saveBriefCommandSchema = z.object({
	command: z.literal('save_brief'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	brief: briefVersionSchema.omit({ brief_id: true, version: true, content_hash: true, created_at: true })
});

export const lockBriefCommandSchema = z.object({
	command: z.literal('lock_brief'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	brief_version: z.number().int().positive(),
	brief_hash: sha256Schema,
	operator: z.string().min(1)
});

export const harvestCatalogCommandSchema = z.object({
	command: z.literal('harvest_catalog'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	requested_count: z.number().int().positive().max(20).default(5)
});

export const reshuffleRosterCommandSchema = z.object({
	command: z.literal('reshuffle_roster'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative()
});

export const startCreativeRoomCommandSchema = z.object({
	command: z.literal('start_creative_room'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative()
});

export const reconcileCreativeRoomCommandSchema = z.object({
	command: z.literal('reconcile_creative_room'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative()
});

export const saveProductionCommandSchema = z.object({
	command: z.literal('save_production'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	production: productionStateSchema
});

// Takes on beats: the pick and rejection are per-take commands, never a whole-production save.
/** "Make this": which pitched logline, by its round and its place in that round. */
export const pickPitchCommandSchema = z.object({ round: z.number().int().nonnegative(), index: z.number().int().nonnegative() });

export const setPickCommandSchema = z.object({
	command: z.literal('set_pick'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	card_id: idSchema,
	take_id: idSchema
});

export const rejectTakeCommandSchema = z.object({
	command: z.literal('reject_take'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	take_id: idSchema
});

export const restoreTakeCommandSchema = z.object({
	command: z.literal('restore_take'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	take_id: idSchema
});

/** The shot's attached references, replaced as a whole (chips added or removed on the card). */
export const setShotReferencesCommandSchema = z.object({
	command: z.literal('set_shot_references'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	card_id: idSchema,
	references: z.array(shotReferenceSchema).max(20)
});

export const benchBeatCommandSchema = z.object({
	command: z.enum(['bench_beat', 'unbench_beat']),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	card_id: idSchema
});

/** A take as it arrives on the board (a dropped file), before it belongs to a beat. */
export const newTakeSchema = productionAssetSchema.omit({ card_id: true, rejected: true, in_s: true, out_s: true, speed: true }).extend({
	kind: z.enum(['image', 'video'])
});

/** A dropped file on a beat: a new take that becomes the pick. */
export const addTakeCommandSchema = z.object({
	command: z.literal('add_take'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	card_id: idSchema,
	take: newTakeSchema
});

/** A dropped file on empty canvas: a new benched beat, off the spine, holding that take. */
export const addBeatCommandSchema = z.object({
	command: z.literal('add_beat'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	card_id: idSchema,
	title: nonBlank(200),
	take: newTakeSchema,
	/** The group the board is showing; the new beat joins it. */
	group_id: idSchema.optional(),
	/** False for shots added on the Shots tab: off the spine but not benched, so the Agent's first cut uses them. */
	benched: z.boolean().optional()
});

/** Put shot tags on a take (or clear them with null). */
export const setTakeTagsCommandSchema = z.object({
	command: z.literal('set_take_tags'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	take_id: idSchema,
	tags: shotTagsSchema.nullable()
});

/** Set a video take's own trim (its in and out on the board), or clear either with null (the whole clip). A cut's
 * entries keep their own trims and are never changed by this (Live chat 13: a spoken trim). */
export const setTakeTrimCommandSchema = z.object({
	command: z.literal('set_take_trim'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	take_id: idSchema,
	in_s: z.number().nonnegative().nullable(),
	out_s: z.number().positive().nullable()
});

/** Take shots off the project with their takes; a shot a cut uses is refused. */
export const removeBeatsCommandSchema = z.object({
	command: z.literal('remove_beats'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	card_ids: z.array(idSchema).min(1).max(200)
});

/** Link existing takes to the Higgsfield jobs they came from (found by matching files), so they can be re-rendered by reuse. */
export const linkDraftJobsCommandSchema = z.object({
	command: z.literal('link_draft_jobs'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	links: z.array(z.object({
		take_id: idSchema,
		job_id: z.string().min(1).max(200),
		draft_created_at: rfc3339Schema,
		prompt: z.string().min(1).max(10_000),
		duration_s: z.number().positive(),
		generate_audio: z.boolean()
	})).min(1).max(500)
});

/** The board's full set of spine links after an unhook/rehook; the gateway derives and stores the new story order. */
export const rewireSpineCommandSchema = z.object({
	command: z.literal('rewire_spine'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	links: z.array(spineLinkSchema).max(400)
});

export type CreateProjectCommand = z.infer<typeof createProjectCommandSchema>;
export type UpdateSeedCommand = z.infer<typeof updateSeedCommandSchema>;
export type SaveCanvasLayoutCommand = z.infer<typeof saveCanvasLayoutCommandSchema>;
export type ForceAdvanceStageCommand = z.infer<typeof forceAdvanceStageCommandSchema>;
export type RecordInterviewRoundCommand = z.infer<typeof recordInterviewRoundCommandSchema>;
export type SaveBriefCommand = z.infer<typeof saveBriefCommandSchema>;
export type LockBriefCommand = z.infer<typeof lockBriefCommandSchema>;
export type HarvestCatalogCommand = z.infer<typeof harvestCatalogCommandSchema>;
export type ReshuffleRosterCommand = z.infer<typeof reshuffleRosterCommandSchema>;
export type StartCreativeRoomCommand = z.infer<typeof startCreativeRoomCommandSchema>;
export type ReconcileCreativeRoomCommand = z.infer<typeof reconcileCreativeRoomCommandSchema>;
export type SaveProductionCommand = z.infer<typeof saveProductionCommandSchema>;

// Agent model provider commands (V1S-117).
export const setProjectModelCommandSchema = z.object({
	command: z.literal('set_project_model'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	/** null = follow the app default (only before the project is locked). */
	choice: modelChoiceSchema.nullable(),
	operator: z.string().min(1),
	reason: z.string().trim().max(1000).nullable().default(null),
	confirm_switch: z.boolean().default(false)
});

export const lockProjectModelCommandSchema = z.object({
	command: z.literal('lock_project_model'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	choice: modelChoiceSchema,
	operator: z.string().min(1)
});

export type SetProjectModelCommand = z.infer<typeof setProjectModelCommandSchema>;
export type LockProjectModelCommand = z.infer<typeof lockProjectModelCommandSchema>;

// Cut commands (V1S-121). Entries carry their own trim and ramp; the gateway assigns ids on push.
const cutEntryInputSchema = cutEntrySchema.omit({ entry_id: true });

export const pushCutCommandSchema = z.object({
	command: z.literal('push_cut'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	name: nonBlank(120),
	entries: z.array(cutEntryInputSchema).min(1).max(200),
	/** A song the new cut starts with (the Agent's first cut to the score). */
	music: cutMusicSchema.optional()
});

/** A cut's whole entry list after an edit: order, trims, ramps, dropped entries. */
export const editCutCommandSchema = z.object({
	command: z.literal('edit_cut'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	cut_id: idSchema,
	entries: z.array(cutEntrySchema).min(1).max(200)
});

export const renameCutCommandSchema = z.object({
	command: z.literal('rename_cut'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	cut_id: idSchema,
	name: nonBlank(120)
});

/** Duplicate cut (#107): a new cut, unlocked at v1, copied from one version of another. */
export const duplicateCutCommandSchema = z.object({
	command: z.literal('duplicate_cut'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	cut_id: idSchema,
	version: z.number().int().positive()
});

/**
 * An edit pass's result (E5, ADR 0015): the Editor's reply to one locked version, applied by the gateway in one go as a
 * new cut (domain/editor applyEditorPass), so a failure leaves nothing half-made. The reply is checked again there.
 */
export const editorPassCommandSchema = z.object({
	command: z.literal('add_editor_copy'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	cut_id: idSchema,
	version: z.number().int().positive(),
	fps: z.number().positive().max(240),
	watched: z.array(z.object({ code: z.string().max(200), take: z.string().max(500), fps: z.number().positive().max(240), duration_s: z.number().positive().nullable(), slate: z.boolean() })).min(1).max(200),
	reply: z.unknown(),
	run: z.object({ model: z.string().min(1).max(100), usd: z.number().nonnegative(), input_tokens: z.number().int().nonnegative(), output_tokens: z.number().int().nonnegative(), seconds: z.number().nonnegative() })
});

/** Keep, revert or deny one Editor's note on its copy, or undo that answer (E8, domain/editor-notes). */
export const editorNoteCommandSchema = z.object({
	command: z.literal('answer_editor_note'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	/** The Editor's copy the note is on. */
	cut_id: idSchema,
	marker_id: idSchema,
	action: z.enum(['keep', 'revert', 'deny', 'undo'])
});

/** Lock freezes the cut's picture as its current version; unlock opens the next version from it. */
export const lockCutCommandSchema = z.object({
	command: z.enum(['lock_cut', 'unlock_cut']),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	cut_id: idSchema
});

/** Attach a song to a cut (or remove it with null). */
export const setCutMusicCommandSchema = z.object({
	command: z.literal('set_cut_music'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	cut_id: idSchema,
	music: cutMusicSchema.nullable()
});

/** Set the project's score (or clear it with null). */
export const setScoreCommandSchema = z.object({
	command: z.literal('set_score'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	music: cutMusicSchema.nullable()
});

/** Record the latest score request to Suno and its takes (or clear it with null). */
export const setScoreRequestCommandSchema = z.object({
	command: z.literal('set_score_request'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	request: scoreRequestSchema.nullable(),
	/** The earlier requests as they now stand (clearing takes, a used take's progress); kept as they are when absent. */
	history: z.array(scoreRequestSchema).max(200).optional(),
	/** A used take's song placed on (or updated on) a cut's Music lane in the same change (#160). */
	cut_music: z.object({ cut_id: idSchema, music: cutMusicSchema }).optional()
});

/** Markers on a cut version (Editor 2): add one at a frame, change it (kind, note, state, frame), or remove it. */
const markerTarget = { project_id: idSchema, expected_version: z.number().int().nonnegative(), cut_id: idSchema };
export const addMarkerCommandSchema = z.object({
	command: z.literal('add_marker'), ...markerTarget,
	/** Optional so the client can undo by id (the voice move); the gateway makes one otherwise. */
	marker_id: idSchema.optional(),
	version: z.number().int().positive(),
	frame: z.number().int().nonnegative(),
	fps: z.number().positive().max(240),
	kind: z.enum(MARKER_KINDS).default('note'),
	author: z.enum(MARKER_AUTHORS).default('operator'),
	note: z.string().max(400).default('')
});
export const editMarkerCommandSchema = z.object({
	command: z.literal('edit_marker'), ...markerTarget,
	marker_id: idSchema,
	frame: z.number().int().nonnegative().optional(),
	kind: z.enum(MARKER_KINDS).optional(),
	note: z.string().max(400).optional(),
	state: z.enum(MARKER_STATES).optional()
});
export const removeMarkerCommandSchema = z.object({ command: z.literal('remove_marker'), ...markerTarget, marker_id: idSchema });

/** Save the sound plan of a locked cut version. */
export const setSoundPlanCommandSchema = z.object({
	command: z.literal('set_sound_plan'),
	project_id: idSchema,
	expected_version: z.number().int().nonnegative(),
	cut_id: idSchema,
	version: z.number().int().positive(),
	plan: soundPlanSchema
});

/** Board groups (V1S-131). */
export const groupCommandSchema = z.discriminatedUnion('command', [
	z.object({ command: z.literal('create_group'), project_id: idSchema, expected_version: z.number().int().nonnegative(), group_id: idSchema, name: nonBlank(120) }),
	z.object({ command: z.literal('rename_group'), project_id: idSchema, expected_version: z.number().int().nonnegative(), group_id: idSchema, name: nonBlank(120) }),
	z.object({ command: z.literal('move_beats'), project_id: idSchema, expected_version: z.number().int().nonnegative(), group_id: idSchema, card_ids: z.array(idSchema).min(1).max(200) }),
	z.object({ command: z.literal('create_assembly'), project_id: idSchema, expected_version: z.number().int().nonnegative(), assembly_id: idSchema, name: nonBlank(120) }),
	z.object({ command: z.literal('update_assembly'), project_id: idSchema, expected_version: z.number().int().nonnegative(), assembly_id: idSchema, name: nonBlank(120).optional(),
		scenes: z.array(z.object({ group_id: idSchema, x: z.number(), y: z.number() })).max(100).optional(),
		shots: z.array(z.object({ card_id: idSchema, x: z.number(), y: z.number() })).max(300).optional() }),
	z.object({ command: z.literal('remove_assembly'), project_id: idSchema, expected_version: z.number().int().nonnegative(), assembly_id: idSchema }),
	z.object({ command: z.literal('remove_group'), project_id: idSchema, expected_version: z.number().int().nonnegative(), group_id: idSchema })
]);

export type PushCutCommand = z.infer<typeof pushCutCommandSchema>;
export type EditCutCommand = z.infer<typeof editCutCommandSchema>;
export type RenameCutCommand = z.infer<typeof renameCutCommandSchema>;

// ---------------------------------------------------------------------------
// Capability state (FR-032 / AR-06): real availability only, never fabricated.
// ---------------------------------------------------------------------------

export const capabilityStateSchema = z.enum([
	'available',
	'degraded',
	'offline',
	'planned',
	'not-configured',
	'not-checked'
]);

export type CapabilityState = z.infer<typeof capabilityStateSchema>;

export const capabilityReportSchema = z.object({
	id: z.string().min(1),
	name: z.string().min(1),
	kind: z.enum(['host', 'machine', 'service', 'provider']),
	state: capabilityStateSchema,
	/** Real observed detail (error text, HTTP status, config note). */
	detail: z.string(),
	/** Null until a real check has run (NFR-002). */
	last_checked: rfc3339Schema.nullable()
});

export type CapabilityReport = z.infer<typeof capabilityReportSchema>;

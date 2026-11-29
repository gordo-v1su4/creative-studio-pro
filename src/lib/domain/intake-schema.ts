import { z } from 'zod';

/** The stored shape of Prep intake (kept apart from `intake.ts` so `prep.ts` can hold it in the Prep file). */

/** The kinds of reference Prep holds; an intake image can also be not placed yet. */
export const FOUND_KINDS = ['character', 'location', 'prop'] as const;
export const INTAKE_KINDS = [...FOUND_KINDS, 'unplaced'] as const;
/** What sort of picture it is: one face, a finished multi-panel sheet, or anything else. */
export const INTAKE_FORMS = ['headshot', 'sheet', 'still'] as const;

export const intakePlacementSchema = z.object({
	kind: z.enum(INTAKE_KINDS),
	/** The reference it belongs to; null with a name proposes a new reference of that name. */
	key: z.string().max(300).nullable().default(null),
	name: z.string().max(200).default(''),
	form: z.enum(INTAKE_FORMS).default('still'),
	/** One plain line: why it went there, or why it could not be placed. */
	why: z.string().max(200).default(''),
	/** Who placed it: its file name, the Agent, or the operator (whose word is final). */
	by: z.enum(['name', 'agent', 'operator']).nullable().default(null)
});
export type IntakePlacement = z.infer<typeof intakePlacementSchema>;

export const intakeImageSchema = z.object({
	id: z.string().min(1).max(80),
	/** The file's own name, kept as it came. */
	name: z.string().min(1).max(300),
	file: z.string().min(1).max(1000),
	url: z.string().max(1000),
	width: z.number().int().positive().nullable().default(null),
	height: z.number().int().positive().nullable().default(null),
	added_at: z.string(),
	placement: intakePlacementSchema
});
export type IntakeImage = z.infer<typeof intakeImageSchema>;

export const foundSchema = z.object({ kind: z.enum(FOUND_KINDS), name: z.string().trim().min(1).max(200), scene: z.string().max(200).default('') });
export type Found = z.infer<typeof foundSchema>;

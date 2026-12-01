import { json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { idSchema } from '$lib/domain/schemas';
import { getPrepDeps, getReferenceFileDeps } from '$lib/server/config';
import { answerRename, checkDrift, deleteSheet } from '$lib/server/drift';
import { RENAME_CHOICES } from '$lib/domain/drift';
import { answerDrift } from '$lib/server/drift-batch';
import { linkSheet } from '$lib/server/drift-link';
import { deleteOlderReferenceVersions } from '$lib/server/reference-files';
import { mirrorPrep, prepContext } from '$lib/server/prep';
import { probeMedia } from '$lib/server/media-probe';

/**
 * The drift check (Drift 03, GitHub #32 / V1S-510; ADR 0012): GET compares Notion's References, every series
 * project's Prep and Review Room's reference folders, and returns what is out of step. It only reads. Its "add to
 * Notion" is the Prep add (`POST …/prep`, `add_entry`) on the project the item was found in.
 *
 * POST carries out one choice on one item, or answers several at once. One choice: "delete" (#120, replacing Drift 04's
 * "mark as old") deletes a stray Review Room sheet; Drift 06 (GitHub #35 / V1S-516) answers a rename in Notion
 * ("put the old name back" or "make it a new reference"). Several (`answers`, Drift 10, GitHub #38 / V1S-514): the first
 * write alone and checked, then the rest one at a time. It streams one JSON object per line: each `line` as a write
 * runs and ends, then `end` with what was done, what failed and what was left untouched.
 */
export const GET: RequestHandler = async ({ params }) => {
	const projectId = idSchema.safeParse(params.projectId);
	if (!projectId.success) return json({ ok: false, error: { message: 'Invalid project id' } }, { status: 400 });
	const deps = await getPrepDeps();
	const project = await deps.store.readProject(projectId.data);
	if (!project) return json({ ok: false, error: { message: 'Project not found' } }, { status: 404 });
	try {
		const checked = await checkDrift({ ...deps, client: getReferenceFileDeps()?.client ?? null, probe: probeMedia }, project);
		return checked.ok ? json({ ok: true, data: checked.report }) : json({ ok: false, error: { message: checked.message } }, { status: checked.status });
	} catch (cause) {
		return json({ ok: false, error: { message: cause instanceof Error ? cause.message : 'The drift check failed' } }, { status: 502 });
	}
};

const choiceSchema = z.discriminatedUnion('choice', [
	z.object({ choice: z.literal('delete'), asset_id: z.string().min(1).max(64) }),
	// #120: every reference keeps only its own sheet in Review Room; the series' other reference versions are deleted.
	z.object({ choice: z.literal('delete_old_versions') }),
	// #120: Review Room mirrors every sheet kept in this project's Prep (sent as versions; removed ones deleted).
	z.object({ choice: z.literal('sync_versions') }),
	z.object({ choice: z.literal('link'), page_id: z.string().min(1).max(64), asset_id: z.string().min(1).max(64).nullable().optional(), former_names: z.array(z.string().trim().min(1).max(200)).max(10).optional() }),
	// Drift 06: a rename in Notion, answered by putting the old name back or making a new reference. Never a rename.
	z.object({ choice: z.enum(RENAME_CHOICES), page_id: z.string().min(1).max(64) })
]);
const answerSchema = z.object({
	key: z.string().min(1).max(300),
	choice: z.enum(['add_to_notion', 'link', 'delete']),
	kind: z.enum(['character', 'location', 'prop']),
	name: z.string().max(200),
	project_id: idSchema,
	former_names: z.array(z.string().trim().min(1).max(200)).max(10).optional()
});
const bodySchema = z.object({ answers: z.array(answerSchema).min(1).max(60) });

/**
 * POST takes two bodies, told apart by their shape: `choice` (one choice on one item: "mark as old", Drift 04, or
 * "link", Drift 05: the stray sheet sent under the Notion name, then deleted, #120) and `answers` (several items at
 * once, Drift 10). A picture under 2K (Drift 08) has no POST here: its only choice is Remake, which opens Prep.
 */
export const POST: RequestHandler = async ({ params, request }) => {
	const projectId = idSchema.safeParse(params.projectId);
	if (!projectId.success) return json({ ok: false, error: { message: 'Invalid project id' } }, { status: 400 });
	const raw = await request.json().catch(() => null);
	if (raw && typeof raw === 'object' && 'choice' in raw) {
		const choice = choiceSchema.safeParse(raw);
		if (!choice.success) return json({ ok: false, error: { message: choice.error.issues[0]?.message ?? 'Invalid choice' } }, { status: 400 });
		const deps = await getPrepDeps();
		const project = await deps.store.readProject(projectId.data);
		if (!project) return json({ ok: false, error: { message: 'Project not found' } }, { status: 404 });
		const c = choice.data;
		const client = getReferenceFileDeps()?.client ?? null;
		try {
			if (c.choice === 'sync_versions') {
				const result = await mirrorPrep(deps, project);
				return result.ok ? json({ ok: true, data: result }) : json({ ok: false, error: { message: result.message } }, { status: result.status });
			}
			if (c.choice === 'delete_old_versions') {
				const references = getReferenceFileDeps();
				if (!references) return json({ ok: false, error: { message: 'Review Room is not configured here, so nothing was deleted' } }, { status: 503 });
				const { record } = await prepContext(deps, project);
				if (!record) return json({ ok: false, error: { message: 'This project is not part of a Notion series' } }, { status: 409 });
				const result = await deleteOlderReferenceVersions(references, record.series_id);
				return result.ok ? json({ ok: true, data: result }) : json({ ok: false, error: { message: result.message } }, { status: result.status });
			}
			const result = c.choice === 'link'
				? await linkSheet({ ...deps, references: getReferenceFileDeps() }, project, c)
				: c.choice === 'delete'
					? await deleteSheet({ ...deps, client }, project, c)
					: await answerRename({ ...deps, client }, project, c);
			return result.ok ? json({ ok: true, data: result }) : json({ ok: false, error: { message: result.message } }, { status: result.status });
		} catch (cause) {
			return json({ ok: false, error: { message: cause instanceof Error ? cause.message : c.choice === 'link' ? 'Linking failed' : c.choice === 'delete' ? 'Deleting the sheet failed' : 'That choice failed' } }, { status: 502 });
		}
	}
	const body = bodySchema.safeParse(raw);
	if (!body.success) return json({ ok: false, error: { message: 'Give the items to answer, each with its choice and name' } }, { status: 400 });
	const deps = await getPrepDeps();
	const project = await deps.store.readProject(projectId.data);
	if (!project) return json({ ok: false, error: { message: 'Project not found' } }, { status: 404 });

	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			const send = (event: Record<string, unknown>) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
			// What was written so far, so an error thrown part way still says it.
			const done: string[] = [];
			try {
				const result = await answerDrift({ ...deps, client: getReferenceFileDeps()?.client ?? null }, project, body.data.answers, (line) => {
					if (line.state === 'done' && !line.check) done.push(line.key);
					send({ type: 'line', ...line });
				});
				send({ type: 'end', ...result });
			} catch (cause) {
				send({ type: 'end', ok: false, status: 502, message: `Adding stopped: ${cause instanceof Error ? cause.message : 'unknown error'}`, done, untouched: body.data.answers.map((answer) => answer.key).filter((key) => !done.includes(key)) });
			} finally { controller.close(); }
		}
	});
	return new Response(stream, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' } });
};

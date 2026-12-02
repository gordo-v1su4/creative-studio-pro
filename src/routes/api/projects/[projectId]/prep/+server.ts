import { json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { idSchema } from '$lib/domain/schemas';
import { referenceSpecSchema } from '$lib/domain/prep';
import { setPrepWorkflow, setSheetInputs, setPrepVersionRemoved } from '$lib/server/prep';
import { addReference, removeReference } from '$lib/server/drift';
import { characterSheetInputsSchema } from '$lib/domain/character-sheet';
import { IMAGE_MODEL_IDS } from '$lib/domain/image-models';
import { episodeSpend } from '$lib/domain/stills';
import { getPrepDeps, fileTakesInBackground } from '$lib/server/config';
import { AgentRuleBreakError } from '$lib/server/model-provider';
import { acceptIntake, addFound, addIntake, findProps, intakeView, placeIntake, removeIntake, sortIntake } from '$lib/server/prep-intake';
import {
	addSource, attachOutside, draftSpec, editPrompt, fillIdentity, prepView, quotePrep, removeSource, rerunScaleCheck, saveSpec, sendPrep, setBodySource, setImageModel, settlePrep, prepUnsent, sendLandedSheet, useCurrentAsSource, usePrepVersion, writePrompt
} from '$lib/server/prep';

const fail = (status: number, message: string, reasons: string[] = []) => json({ ok: false, error: { code: status === 404 ? 'NOT_FOUND' : status === 422 ? 'GATE_BLOCKED' : 'INVALID_COMMAND', message, reasons, retryable: status >= 500, source: 'prep' } }, { status });
const key = z.string().min(1).max(300);
const ids = z.array(z.string().min(1).max(80)).min(1).max(200);
const refKind = z.enum(['character', 'location', 'prop']);
const bodySchema = z.discriminatedUnion('action', [
	z.object({ action: z.literal('sort_intake') }),
	z.object({ action: z.literal('place_intake'), ids, target: z.union([z.object({ key }), z.object({ kind: refKind, name: z.string().trim().max(200).optional() }), z.object({ kind: z.literal('unplaced') })]) }),
	z.object({ action: z.literal('remove_intake'), ids }),
	z.object({ action: z.literal('accept_intake'), ids: ids.optional() }),
	z.object({ action: z.literal('add_found'), items: z.array(z.object({ kind: refKind, name: z.string().trim().min(1).max(200) })).min(1).max(50) }),
	z.object({ action: z.literal('find_props') }),
	z.object({ action: z.literal('set_sheet_inputs'), key, inputs: characterSheetInputsSchema }),
	z.object({ action: z.literal('set_workflow'), key, stage: z.enum(['face_lock', 'outfit', 'sheet', 'environment', 'coverage']).optional(), approved_source_url: z.string().max(1000).nullable().optional(), confirm: z.boolean().optional() }),
	z.object({ action: z.literal('add_entry'), kind: z.enum(['character', 'location', 'prop']), name: z.string().trim().min(1).max(200), handle: z.string().trim().max(60).optional(), scene_ids: z.array(z.string().min(1).max(64)).max(50).optional(), former_names: z.array(z.string().trim().min(1).max(200)).max(10).optional() }),
	z.object({ action: z.literal('remove_entry'), key }),
	z.object({ action: z.literal('use_version'), key, version_id: z.string().min(1).max(300) }),
	z.object({ action: z.literal('set_version_removed'), key, version_id: z.string().min(1).max(300), removed: z.boolean() }),
	z.object({ action: z.literal('set_image_model'), key, model: z.enum(IMAGE_MODEL_IDS) }),
	z.object({ action: z.literal('set_body_source'), key, url: z.string().min(1).max(1000).nullable() }),
	z.object({ action: z.literal('add_prop'), name: z.string().trim().min(1).max(200), handle: z.string().trim().max(60).optional(), scene_ids: z.array(z.string().min(1).max(64)).max(50).optional() }),
	z.object({ action: z.literal('use_current'), key }),
	z.object({ action: z.literal('remove_source'), key, url: z.string().min(1).max(1000) }),
	z.object({ action: z.literal('draft_spec'), key }),
	z.object({ action: z.literal('fill_identity'), key }),
	z.object({ action: z.literal('save_spec'), key, spec: referenceSpecSchema, approve: z.boolean() }),
	z.object({ action: z.literal('write_prompt'), key }),
	z.object({ action: z.literal('edit_prompt'), key, prompt: z.string().min(1).max(20_000) }),
	z.object({ action: z.literal('quote'), key }),
	z.object({ action: z.literal('send'), key, approval_key: z.string().min(1).max(64), confirmed_credits: z.number().nonnegative() }),
	z.object({ action: z.literal('settle'), key }),
	// #125: send a landed sheet that never reached Review Room.
	z.object({ action: z.literal('send_sheet'), key }),
	z.object({ action: z.literal('scale_check'), key, source_url: z.string().min(1).max(1000).optional() })
]);

/** Prep (V1S-374): GET the list; POST json actions; POST multipart (action=source|attach, key, file; or action=intake, file) for images. */
export const GET: RequestHandler = async ({ params }) => {
	const deps = await getPrepDeps();
	const project = await deps.store.readProject(idSchema.parse(params.projectId));
	if (!project) return fail(404, 'Project not found');
	const view = await prepView(deps, project);
	return view.ok ? json({ ok: true, data: { items: view.items, props: view.props, reference_project: view.reference_project, episode_spent: episodeSpend(project.production), intake: await intakeView(deps, project), not_in_review_room: await prepUnsent(deps, project, view.items) } }) : fail(view.status, view.message);
};

export const POST: RequestHandler = async ({ params, request }) => {
	const projectId = idSchema.safeParse(params.projectId);
	if (!projectId.success) return fail(400, 'Invalid project id');
	const deps = await getPrepDeps();
	const project = await deps.store.readProject(projectId.data);
	if (!project) return fail(404, 'Project not found');
	const done = async (result: { ok: true } | { ok: false; status: number; message: string; reasons?: string[] }, extra: Record<string, unknown> = {}) => {
		if (!result.ok) return fail(result.status, result.message, result.reasons);
		const fresh = (await deps.store.readProject(projectId.data)) ?? project;
		const view = await prepView(deps, fresh);
		return json({ ok: true, ...extra, data: view.ok ? { items: view.items, props: view.props, reference_project: view.reference_project, episode_spent: episodeSpend(fresh.production), intake: await intakeView(deps, fresh), not_in_review_room: await prepUnsent(deps, fresh, view.items) } : null, project: fresh });
	};
	try {
		if ((request.headers.get('content-type') ?? '').includes('multipart/form-data')) {
			const form = await request.formData();
			const action = form.get('action'), entry = form.get('key'), file = form.get('file');
			if (!(file instanceof File)) return fail(400, 'Send the image file');
			const input = { file_name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
			if (action === 'intake') return done(await addIntake(deps, project, input));
			if (typeof entry !== 'string') return fail(400, 'Send key and the image file');
			if (action === 'source') return done(await addSource(deps, projectId.data, entry, input));
			if (action === 'attach') return done(await attachOutside(deps, project, entry, { ...input, use: form.get('use') !== '0' }));
			return fail(400, 'Unknown upload action');
		}
		const body = bodySchema.safeParse(await request.json().catch(() => null));
		if (!body.success) return fail(400, body.error.issues[0]?.message ?? 'Invalid Prep request');
		const b = body.data;
		switch (b.action) {
			case 'sort_intake': { const sorted = await sortIntake(deps, project); return sorted.ok ? done({ ok: true }, { asked: sorted.asked }) : done(sorted); }
			case 'place_intake': return done(await placeIntake(deps, project, b.ids, b.target));
			case 'remove_intake': return done(await removeIntake(deps, projectId.data, b.ids));
			case 'accept_intake': { const accepted = await acceptIntake(deps, project, b.ids); return accepted.ok ? done({ ok: true }, { accepted: accepted.accepted, left: accepted.left, failed: accepted.failed }) : done(accepted); }
			case 'add_found': return done(await addFound(deps, project, b.items));
			case 'find_props': { const read = await findProps(deps, project); return read.ok ? done({ ok: true }, { found: read.found }) : done(read); }
			case 'set_workflow': return done(await setPrepWorkflow(deps, project, b.key, b));
			case 'set_sheet_inputs': return done(await setSheetInputs(deps, project, b.key, b.inputs));
			// Drift 02 (ADR 0012): the Notion References page first, then the Prep entry; a refusal adds nothing.
			case 'add_entry': return done(await addReference(deps, project, b));
			// Prep look 4: Notion's References page to Notion's Trash first, then the series record and Prep.
			case 'remove_entry': return done(await removeReference(deps, project, b.key));
			case 'use_version': return done(await usePrepVersion(deps, project, b.key, b.version_id));
			case 'set_version_removed': return done(await setPrepVersionRemoved(deps, project, b.key, b.version_id, b.removed));
			case 'set_image_model': return done(await setImageModel(deps, project, b.key, b.model));
			case 'set_body_source': return done(await setBodySource(deps, projectId.data, b.key, b.url));
			case 'add_prop': return done(await addReference(deps, project, { ...b, kind: 'prop' }));
			case 'use_current': return done(await useCurrentAsSource(deps, project, b.key));
			case 'remove_source': return done(await removeSource(deps, projectId.data, b.key, b.url));
			case 'draft_spec': return done(await draftSpec(deps, project, b.key));
			case 'fill_identity': return done(await fillIdentity(deps, project, b.key));
			case 'save_spec': return done(await saveSpec(deps, project, b.key, { spec: b.spec, approve: b.approve }));
			case 'write_prompt': return done(await writePrompt(deps, project, b.key));
			case 'edit_prompt': await editPrompt(deps, projectId.data, b.key, b.prompt); return done({ ok: true });
			case 'quote': { const quoted = await quotePrep(deps, project, b.key); return quoted.ok ? done({ ok: true }, { approval: quoted.approval }) : done(quoted); }
			case 'send': { const sent = await sendPrep(deps, project, b.key, { approval_key: b.approval_key, confirmed_credits: b.confirmed_credits }); return sent.ok ? done({ ok: true }, { job_id: sent.job_id }) : done(sent); }
			case 'scale_check': return done(await rerunScaleCheck(deps, project, b.key, b.source_url));
			case 'send_sheet': return done(await sendLandedSheet(deps, project, b.key));
			case 'settle': {
				const settled = await settlePrep(deps, project, b.key);
				// ADR 0013 (#70): a landed sheet files the show's References in the background; never awaited.
				if (settled.ok && !settled.pending) fileTakesInBackground(project);
				return settled.ok ? done({ ok: true }, { pending: settled.pending }) : done(settled);
			}
		}
	} catch (cause) {
		if (cause instanceof AgentRuleBreakError) return fail(422, cause.message);
		return fail(502, cause instanceof Error ? cause.message : 'Prep failed');
	}
};

import { json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { idSchema, soundPlanSchema } from '$lib/domain/schemas';
import { uuid7ish } from '$lib/domain/ids';
import { safeFileName } from '$lib/domain/media';
import { getGateway, getProjectMedia, getProjectRoot, getProjectStore, getPushDeps, getSfxFolder, getSfxGenerator, resolveProjectModel } from '$lib/server/config';
import { pushDeliverable } from '$lib/server/review-room-takes';
import { createOpenAICompatibleClient } from '$lib/server/model-provider';
import { projectRules } from '$lib/server/animate';
import { generateEffect, proposeEffects, quoteEffect } from '$lib/server/effects';
import { commandStatus } from '$lib/server/http';
import { buildMix } from '$lib/server/sound';
import { exportCut } from '$lib/server/export';
import { qcCut } from '$lib/server/qc-cut';

const AUDIO = /\.(mp3|wav|m4a|aac|flac|ogg|opus|aif|aiff)$/i;
const fail = (status: number, message: string) => json({ ok: false, error: { code: status === 404 ? 'NOT_FOUND' : 'INVALID_COMMAND', message, retryable: status >= 500, source: 'sound' } }, { status });

const requestSchema = z.discriminatedUnion('action', [
	z.object({ action: z.literal('save'), cut_id: idSchema, version: z.number().int().positive(), expected_version: z.number().int().nonnegative(), plan: soundPlanSchema }),
	z.object({ action: z.literal('build'), cut_id: idSchema, version: z.number().int().positive() }),
	z.object({ action: z.literal('propose'), cut_id: idSchema, version: z.number().int().positive() }),
	z.object({ action: z.literal('export'), cut_id: idSchema, version: z.number().int().positive(),
		// Series episodes (V1S-280): also store the MP4 as a deliverable in Review Room's _Deliverables.
		deliverable: z.object({ kind: z.enum(['EPC', 'TSR', 'TRL']), index: z.number().int().min(1).max(99).optional(), scope: z.enum(['episode', 'series']) }).optional() }),
	// The QC report (V1S-505) again: on the export's MP4, or on any rendered cut that is a project file.
	z.object({ action: z.literal('qc'), cut_id: idSchema, version: z.number().int().positive(), url: z.string().min(1).max(2000).optional(), asr: z.boolean().optional() }),
	z.object({ action: z.literal('quote_effect'), prompt: z.string().min(3).max(300), duration_s: z.number().min(0.5).max(5) }),
	z.object({
		action: z.literal('generate_effect'), cut_id: idSchema, version: z.number().int().positive(), prompt: z.string().min(3).max(300),
		duration_s: z.number().min(0.5).max(5), at_s: z.number().nonnegative(), confirmed_credits: z.number().nonnegative()
	})
]);

/**
 * Sound stage (V1S-128). JSON: save a locked version's sound plan, or build
 * its mix. Raw body with ?name=: store a sound file (ambience or effect)
 * under files/sound/ and return its URL.
 */
export const POST: RequestHandler = async ({ params, request, url }) => {
	const projectId = idSchema.safeParse(params.projectId);
	if (!projectId.success) return fail(400, 'Invalid project id');

	const upload = url.searchParams.get('name');
	if (upload !== null) {
		if (!AUDIO.test(upload)) return fail(415, `${upload || 'That file'} is not a sound file (mp3, wav, m4a, aac, flac, ogg, aiff)`);
		if (!request.body) return fail(400, 'Empty upload');
		const fileName = `${uuid7ish().slice(-8)}-${safeFileName(upload)}`;
		let bytes: Uint8Array;
		try { bytes = new Uint8Array(await request.arrayBuffer()); } catch { return fail(400, 'Upload was interrupted'); }
		// Into the studio store at an address that carries its key (#124): nothing under files/.
		try {
			const kept = await getProjectMedia().keep(projectId.data, fileName, bytes);
			return json({ ok: true, data: { url: kept.url, name: upload } });
		} catch (cause) { return fail(503, cause instanceof Error ? cause.message : 'The studio store is not reachable'); }
	}

	let body: z.infer<typeof requestSchema>;
	try {
		const parsed = requestSchema.safeParse(await request.json());
		if (!parsed.success) return fail(400, parsed.error.issues[0]?.message ?? 'Invalid sound request');
		body = parsed.data;
	} catch {
		return fail(400, 'Request body is not JSON');
	}
	const gateway = getGateway();
	if (body.action === 'save') {
		const saved = await gateway.setSoundPlan({ command: 'set_sound_plan', project_id: projectId.data, expected_version: body.expected_version, cut_id: body.cut_id, version: body.version, plan: body.plan });
		return saved.ok ? json(saved) : json(saved, { status: commandStatus(saved.error) });
	}
	const deps = { gateway, store: getProjectStore(), projectRoot: getProjectRoot(), media: getProjectMedia() };
	if (body.action === 'propose') {
		const project = await deps.store.readProject(projectId.data);
		if (!project) return fail(404, 'Project not found');
		const resolved = await resolveProjectModel(project);
		if (!resolved.ok) return fail(503, `No Agent model: ${resolved.message}`);
		const proposed = await proposeEffects(deps, createOpenAICompatibleClient(resolved.connection), { projectId: projectId.data, cutId: body.cut_id, version: body.version, folder: await getSfxFolder(), rules: await projectRules(deps.media, projectId.data) });
		return proposed.ok ? json({ ok: true, data: proposed.project, offers: proposed.offers, dropped: proposed.dropped, moments: proposed.moments }) : fail(proposed.status, proposed.message);
	}
	if (body.action === 'export') {
		const exported = await exportCut(deps, projectId.data, body.cut_id, body.version);
		if (!exported.ok) return fail(exported.status, exported.message);
		// Series episodes (V1S-280) and connected trailers: the MP4 also becomes a deliverable in Review Room's _Deliverables.
		let deliverable: { code: string; version: number } | { error: string } | null = null;
		const push = body.deliverable && (exported.project.series || exported.project.review_room) ? await getPushDeps() : null;
		if (body.deliverable && push) {
			// The cut it came from goes into Review Room's fields, so any version traces back to its cut.
			const cutName = exported.project.production.cuts?.find((c) => c.cut_id === body.cut_id)?.name;
			const stored = await pushDeliverable(push, projectId.data, { file: exported.mp4, name: exported.mp4.split(/[\\/]/).pop()!, ...body.deliverable, qc: exported.qc, ...(cutName ? { cut: `${cutName} v${body.version}` } : {}) });
			deliverable = stored.ok ? { code: stored.code, version: stored.version } : { error: stored.message };
		}
		// Storing a trailer's first deliverable saves its folder id, so hand back the project as it is now.
		const project = deliverable ? (await getProjectStore().readProject(projectId.data)) ?? exported.project : exported.project;
		return json({ ok: true, data: project, folder: exported.folder, deliverable, qc: exported.qc });
	}
	if (body.action === 'qc') {
		const checked = await qcCut(deps, projectId.data, body.cut_id, body.version, { url: body.url, asr: body.asr });
		return checked.ok ? json({ ok: true, data: checked.project, qc: checked.report }) : fail(checked.status, checked.message);
	}
	if (body.action === 'quote_effect') {
		const quoted = await quoteEffect(getSfxGenerator(), body);
		return quoted.ok ? json({ ok: true, data: { credits: quoted.credits } }) : fail(quoted.status, quoted.message);
	}
	if (body.action === 'generate_effect') {
		const made = await generateEffect({ ...deps, generator: getSfxGenerator(), download: async (url) => { const r = await fetch(url, { signal: AbortSignal.timeout(120_000) }); if (!r.ok) throw new Error(`Download failed: ${r.status}`); return new Uint8Array(await r.arrayBuffer()); } }, { projectId: projectId.data, cutId: body.cut_id, version: body.version, prompt: body.prompt, duration_s: body.duration_s, at_s: body.at_s, confirmed_credits: body.confirmed_credits });
		return made.ok ? json({ ok: true, data: made.project }) : fail(made.status, made.message);
	}
	const built = await buildMix(deps, projectId.data, body.cut_id, body.version);
	return built.ok ? json({ ok: true, data: built.project }) : fail(built.status, built.message);
};

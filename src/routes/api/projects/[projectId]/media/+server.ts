import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { idSchema } from '$lib/domain/schemas';
import { isUnder2K, mediaKind, ACCEPTED_EXTENSIONS } from '$lib/domain/media';
import { getGateway, getProjectStore, getPushDeps, getStudioStore, isTestCopy, makeDerived } from '$lib/server/config';
import { commandStatus } from '$lib/server/http';
import { probeMedia } from '$lib/server/media-probe';
import { NoStudioStoreError, receiveDrop } from '$lib/server/take-intake';

const fail = (status: number, code: string, message: string) =>
	json({ ok: false, error: { code, message, retryable: false, source: 'application' } }, { status });

/**
 * Board intake (AD-1, AD-3, ADR 0016): a file dropped on the board. The raw body is the file (name in ?name=); it goes
 * to the studio store, never to the project folder, then becomes a take on ?card_id= (add_take) or, without a card,
 * a new benched beat placed at ?x=&y= on the canvas (add_beat; ?benched=0 for the Shots tab, which adds it unbenched).
 * A drop on a coded shot of a connected project is pushed on to Review Room.
 */
export const POST: RequestHandler = async ({ params, request, url }) => {
	const projectId = idSchema.safeParse(params.projectId);
	if (!projectId.success) return fail(400, 'INVALID_COMMAND', 'Invalid project id');
	const name = url.searchParams.get('name') ?? '';
	const kind = mediaKind(name);
	if (!kind) return fail(415, 'INVALID_COMMAND', `${name || 'That file'} is not an image or video the board can take (${ACCEPTED_EXTENSIONS.join(' ')})`);
	const expectedVersion = Number(url.searchParams.get('expected_version'));
	if (!Number.isInteger(expectedVersion) || expectedVersion < 0) return fail(400, 'INVALID_COMMAND', 'expected_version is required');
	const cardId = url.searchParams.get('card_id');
	if (cardId !== null && !idSchema.safeParse(cardId).success) return fail(400, 'INVALID_COMMAND', 'Invalid card_id');
	const groupId = url.searchParams.get('group_id');
	if (groupId !== null && !idSchema.safeParse(groupId).success) return fail(400, 'INVALID_COMMAND', 'Invalid group_id');
	if (!request.body) return fail(400, 'INVALID_COMMAND', 'Empty upload');

	let bytes: Uint8Array;
	try { bytes = new Uint8Array(await request.arrayBuffer()); } catch { return fail(400, 'INVALID_COMMAND', 'Upload was interrupted'); }
	if (!bytes.byteLength) return fail(400, 'INVALID_COMMAND', 'Empty upload');

	let dropped;
	try {
		dropped = await receiveDrop({ studio: getStudioStore(), test: isTestCopy(), probe: probeMedia, derive: makeDerived, gateway: getGateway(), push: await getPushDeps() }, {
			projectId: projectId.data, name, kind, type: request.headers.get('content-type') || `${kind}/*`, bytes, expectedVersion,
			cardId, groupId, benched: url.searchParams.get('benched') !== '0'
		});
	} catch (cause) {
		if (cause instanceof NoStudioStoreError) return fail(503, 'INVALID_COMMAND', cause.message);
		return fail(502, 'INVALID_COMMAND', `The studio store did not take ${name}: ${cause instanceof Error ? cause.message : 'error'}`);
	}
	if (!dropped.ok) return json(dropped.outcome, { status: commandStatus(dropped.outcome.error) });

	// A new beat lands where it was dropped (canvas layout is last-writer-wins, outside the ledger).
	if (!cardId) {
		const x = Number(url.searchParams.get('x')), y = Number(url.searchParams.get('y'));
		if (Number.isFinite(x) && Number.isFinite(y)) {
			const node = { node_id: dropped.beatId, type: 'story_card' as const, lane: 'storyboard' as const, x, y, width: 320, height: 400 };
			// One step per project, so a second drop at the same time never writes a layout that lost the first.
			try {
				await getProjectStore().updateCanvasLayout(projectId.data, (layout) => layout
					? { ...layout, nodes: [...layout.nodes, node] }
					: { schema_version: 1, project_id: projectId.data, nodes: [node], viewport: { x: 0, y: 0, zoom: 1 }, updated_at: new Date().toISOString() });
			} catch (cause) {
				// The take is already on the beat; only its place on the canvas was not saved.
				console.warn(`Canvas place for ${dropped.beatId} not saved: ${cause instanceof Error ? cause.message : cause}`);
			}
		}
	}
	return json({ ...dropped.outcome, take: { ...dropped.take, under_2k: isUnder2K(dropped.take) }, beat_id: dropped.beatId, stored: dropped.stored, store_message: dropped.storeMessage });
};

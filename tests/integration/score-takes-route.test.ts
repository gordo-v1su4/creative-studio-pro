import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import tools from '../fixtures/suno/tools.json';
import accountUsage from '../fixtures/suno/account-usage.json';
import created from '../fixtures/suno/score/audio-create.json';
import making from '../fixtures/suno/score/audio-retrieve-making.json';
import complete from '../fixtures/suno/score/audio-retrieve-complete.json';
import downloaded from '../fixtures/suno/score/audio-download.json';
import wav from '../fixtures/suno/score/audio-download-wav.json';
import stemsCreated from '../fixtures/suno/score/audio-stems-create.json';
import stemsComplete from '../fixtures/suno/score/audio-stems-retrieve-complete.json';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import type { Project, ProductionAsset, StoryCard } from '../../src/lib/domain/schemas';
import { advanceRoute, clearRoute, quoteRoute, sendRoute, useRoute, type ScoreRouteDeps } from '../../src/lib/server/score-routes';
import { testStudio } from '../helpers/media-copy';
import { NEEDS_SIGN_IN, SUNO_SCOPE, SunoError, type SunoSession, type SunoToolInfo } from '../../src/lib/server/suno';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

const beat = (id: string, order: number): StoryCard => ({ card_id: id, order, title: id, beat: `${id} happens`, purpose: 'Story', duration_ms: 5000, image_prompt: 'still', video_prompt: 'clip', status: 'draft' });
const take = (id: string, cardId: string): ProductionAsset => ({ asset_id: id, card_id: cardId, kind: 'video', name: id, mime_type: 'video/mp4', url: `/files/${id}`, created_at: '2026-10-01T07:00:00.000Z' });
const fields = { title: 'Cue', styles: 'dark cinematic score, 60 bpm', lyrics: '[Intro]\nlow strings', exclude: 'EDM' };
const REQUEST = '01a0fda5-0000-7000-8000-0000000000f1';

/** A project with an unlocked two-shot cut (20 s), a fake Suno that counts spends, and the routes' reach. */
async function setup() {
	const root = await mkdtemp(join(tmpdir(), 'csp-score-')); roots.push(root);
	const store = new ProjectStore({ root });
	const gateway = new ProjectCommandGateway(store);
	const made = await gateway.createProject({ command: 'create_project', title: 'Score', brief: '', creative_focus: 'full room', created_by: 'gordo' });
	if (!made.ok) throw new Error(made.error.message);
	const saved = await gateway.saveProduction({ command: 'save_production', project_id: made.data.project_id, expected_version: made.data.version, production: { status: 'draft', title: 'Score', logline: '', premise: '', theme: '', cards: [beat('a', 0), beat('b', 1)], assets: [take('a1', 'a'), take('b1', 'b')], updated_at: null } });
	if (!saved.ok) throw new Error(saved.error.message);
	const pushed = await gateway.handle({ command: 'push_cut', project_id: saved.data.project_id, expected_version: saved.data.version, name: 'Trailer', entries: [{ card_id: 'a', asset_id: 'a1', in_s: 0, out_s: 12 }, { card_id: 'b', asset_id: 'b1', in_s: 0, out_s: 8 }] });
	if (!pushed.ok) throw new Error(pushed.error.message);
	const project = pushed.data as Project;
	const spends: Array<Record<string, unknown>> = [];
	const dropped: string[] = [];
	let songs: Record<string, unknown> = making;
	let clips = created as Record<string, unknown>;
	const session: SunoSession = {
		scopes: SUNO_SCOPE.split(' '),
		listTools: async () => tools.tools as SunoToolInfo[],
		callReadTool: async (name, args = {}) => (name === 'account-usage' ? accountUsage : name === 'audio-stems-retrieve' ? stemsComplete : { ...songs, id: args.id, audio_url: `https://cdn1.suno.ai/${String(args.id)}.mp3` }),
		createAudio: async (args) => { spends.push(args); return clips; },
		downloadAudio: async (id, confirm, format) => { if (confirm) spends.push({ download: id, format }); return format === 'wav' ? wav : downloaded; },
		createStems: async (id, key) => { spends.push({ stems: id, key }); return stemsCreated; },
		close: async () => {}
	};
	const deps: ScoreRouteDeps = {
		readProject: (id) => store.readProject(id), gateway,
		score: () => ({ openSession: async () => session, keep: async (name) => ({ url: `/stored/${name}` }), drop: async (url) => { dropped.push(url); }, grid: async () => ({ duration_s: 20, bpm: 100, beats: [0.6] }), fetch: (async () => new Response(new Uint8Array([1]))) as unknown as typeof fetch, now: () => new Date() })
	};
	const post = (body: unknown) => new Request('http://x', { method: 'POST', body: JSON.stringify(body) });
	return {
		root, store, project, cutId: project.production.cuts![0].cut_id, deps, spends, dropped, post,
		finish: () => { songs = complete; },
		nextRequest: () => { songs = making; clips = { clip_ids: ['example-clip-3', 'example-clip-4'] }; }
	};
}

describe('score routes (#131)', () => {
	test('the quote prices the request and spends nothing; the cut need not be locked', async () => {
		const { project, cutId, deps, spends, post } = await setup();
		const response = await quoteRoute(deps, project.project_id, post({ cut_id: cutId, fields }));
		const body = await response.json();
		expect(body.data).toMatchObject({ price_credits: 10, credits: 1000, can_score: true });
		expect(body.data.sent).toContain('Length 20 s (exact)');
		expect(spends).toEqual([]);
	});

	test('one click sends one request with the price shown; both takes are followed, stored and kept on the project', async () => {
		const { root, store, project, cutId, deps, spends, post, finish } = await setup();
		const sent = await (await sendRoute(deps, project.project_id, post({ cut_id: cutId, request_id: REQUEST, fields, price_credits: 10 }))).json();
		expect(sent.ok).toBe(true);
		expect(spends).toHaveLength(1);
		expect(spends[0]).toMatchObject({ style: fields.styles, lyrics: '[Intro]\n[low strings]', instrumental: true, duration: 20, idempotency_key: REQUEST });

		// A second click while Suno is still making them is refused before anything is sent.
		const again = await sendRoute(deps, project.project_id, post({ cut_id: cutId, request_id: REQUEST, fields, price_credits: 10 }));
		expect(again.status).toBe(409);
		expect(spends).toHaveLength(1);

		const waiting = await (await advanceRoute(deps, project.project_id)).json();
		expect(waiting.request.status).toBe('making');
		finish();
		const done = await (await advanceRoute(deps, project.project_id)).json();
		expect(done.request.status).toBe('done');
		expect(done.request.takes.map((t: { music: { url: string } }) => t.music.url)).toEqual(['/stored/example--score-take-1.mp3', '/stored/example--score-take-2.mp3']);
		const reloaded = await store.readProject(project.project_id);
		expect(reloaded?.production.score_request?.takes).toHaveLength(2);
		const ledger = (await readFile(join(root, project.project_id, 'ledger.jsonl'), 'utf8')).trim().split('\n');
		expect(JSON.parse(ledger.at(-1)!).type).toBe('project.cut_score_request_set.v1');
		expect(spends).toHaveLength(1);
	});

	test('a missing price or an unknown cut sends nothing', async () => {
		const { project, cutId, deps, spends, post } = await setup();
		expect((await sendRoute(deps, project.project_id, post({ cut_id: cutId, request_id: REQUEST, fields }))).status).toBe(400);
		expect((await sendRoute(deps, project.project_id, post({ cut_id: REQUEST, request_id: REQUEST, fields, price_credits: 10 }))).status).toBe(404);
		expect(spends).toEqual([]);
	});

	test('score takes land in the studio store under the project, never in its local files/ folder', async () => {
		const { root, project, cutId, deps, post, finish } = await setup();
		const { media, objects } = testStudio(root);
		const real: ScoreRouteDeps = { ...deps, score: (id) => ({ ...deps.score(id), keep: (name, bytes) => media.keep(id, name, bytes, 'audio/mpeg'), fetch: (async () => new Response(new Uint8Array([7, 7, 7]))) as unknown as typeof fetch }) };
		await sendRoute(real, project.project_id, post({ cut_id: cutId, request_id: REQUEST, fields, price_credits: 10 }));
		finish();
		const done = await (await advanceRoute(real, project.project_id)).json();
		const takes = done.request.takes as Array<{ music: { url: string } }>;
		for (const take of takes) expect(take.music.url).toMatch(new RegExp(`^/api/projects/${project.project_id}/files/stored/tests/\\d{4}/\\d{2}_\\d{2}/[0-9a-f]{64}/`));
		expect([...objects.keys()].some((key) => /media-uploads\/\d{4}\/\d{2}_\d{2}\/[0-9a-f]{64}\/original\.mp3$/.test(key))).toBe(true);
		expect(await readdir(join(root, project.project_id))).not.toContain('files');
		const reloaded = await new ProjectStore({ root }).readProject(project.project_id);
		expect(reloaded?.production.score_request?.takes.map((take) => take.status)).toEqual(['ready', 'ready']);
		expect(reloaded?.stored_files).toBeUndefined();
	});

	test('takes stack across requests; Use brings the WAV onto the Music lane with its stems; clearing the rest drops only their files (#160)', async () => {
		const { store, project, cutId, deps, spends, dropped, post, finish, nextRequest } = await setup();
		await sendRoute(deps, project.project_id, post({ cut_id: cutId, request_id: REQUEST, fields, price_credits: 10 }));
		finish();
		await advanceRoute(deps, project.project_id);
		nextRequest();
		await sendRoute(deps, project.project_id, post({ cut_id: cutId, request_id: '01a0fda5-0000-7000-8000-0000000000f2', fields, price_credits: 10 }));
		finish();
		const done = await (await advanceRoute(deps, project.project_id)).json();
		expect(done.request.takes.map((t: { music: { url: string } }) => t.music.url)).toEqual(['/stored/example--score-take-3.mp3', '/stored/example--score-take-4.mp3']);
		let kept = (await store.readProject(project.project_id))!;
		expect(kept.production.score_history?.[0].takes.map((t) => t.clip_id)).toEqual(['example-clip-1', 'example-clip-2']);
		spends.length = 0;

		// The price shown must still be the price: nothing is spent otherwise.
		expect((await useRoute(deps, project.project_id, post({ cut_id: cutId, clip_id: 'example-clip-2', stem_credits: 4 }))).status).toBe(409);
		expect(spends).toEqual([]);

		const used = await (await useRoute(deps, project.project_id, post({ cut_id: cutId, clip_id: 'example-clip-2', stem_credits: 10 }))).json();
		expect(used.ok).toBe(true);
		expect(spends).toEqual([{ download: 'example-clip-2', format: 'wav' }]);
		kept = (await store.readProject(project.project_id))!;
		expect(kept.production.cuts![0].music).toMatchObject({ url: '/stored/example--score-take-2.wav', suno: { clip_id: 'example-clip-2', stems: { status: 'pending' } } });
		// Another Use while this one is coming in is refused.
		expect((await useRoute(deps, project.project_id, post({ cut_id: cutId, clip_id: 'example-clip-3', stem_credits: 10 }))).status).toBe(409);

		await advanceRoute(deps, project.project_id);
		kept = (await store.readProject(project.project_id))!;
		expect(spends.filter((spend) => 'stems' in spend)).toHaveLength(1);
		expect(kept.production.cuts![0].music?.suno?.stems).toMatchObject({ status: 'ready', vocals: { url: '/stored/example--score-take-2-vocals.mp3' }, instrumental: { url: '/stored/example--score-take-2-instrumental.mp3' } });
		expect(kept.production.cuts![0].music?.url).toBe('/stored/example--score-take-2.wav');
		// Nothing was deleted by the new request or by Use: all four takes are still there.
		expect([...(kept.production.score_history ?? []), kept.production.score_request!].flatMap((r) => r.takes).map((t) => t.status)).toEqual(['ready', 'ready', 'ready', 'ready']);
		expect(dropped).toEqual([]);

		const cleared = await (await clearRoute(deps, project.project_id, post({ keep_clip_id: 'example-clip-2', clear: true }))).json();
		expect(cleared.ok).toBe(true);
		expect(dropped).toEqual(['/stored/example--score-take-1.mp3', '/stored/example--score-take-3.mp3', '/stored/example--score-take-4.mp3']);
		kept = (await store.readProject(project.project_id))!;
		expect(kept.production.score_request?.takes.map((t) => t.clip_id)).toEqual(['example-clip-2']);
		expect(kept.production.score_history).toBeUndefined();
		expect(kept.production.cuts![0].music?.url).toBe('/stored/example--score-take-2.wav');
	});

	test('keeping the others answers the offer once and drops nothing', async () => {
		const { store, project, cutId, deps, dropped, post, finish } = await setup();
		await sendRoute(deps, project.project_id, post({ cut_id: cutId, request_id: REQUEST, fields, price_credits: 10 }));
		finish();
		await advanceRoute(deps, project.project_id);
		await useRoute(deps, project.project_id, post({ cut_id: cutId, clip_id: 'example-clip-1', stem_credits: 10 }));
		await advanceRoute(deps, project.project_id);
		await clearRoute(deps, project.project_id, post({ keep_clip_id: 'example-clip-1', clear: false }));
		const kept = (await store.readProject(project.project_id))!;
		expect(kept.production.score_request?.takes.map((t) => [t.clip_id, t.use?.clear_asked ?? null])).toEqual([['example-clip-1', true], ['example-clip-2', null]]);
		expect(dropped).toEqual([]);
	});

	test('Use with Suno signed out spends nothing and ends, so the page stops asking', async () => {
		const { store, project, cutId, deps, spends, post, finish } = await setup();
		await sendRoute(deps, project.project_id, post({ cut_id: cutId, request_id: REQUEST, fields, price_credits: 10 }));
		finish();
		await advanceRoute(deps, project.project_id);
		spends.length = 0;
		const signedOut: ScoreRouteDeps = { ...deps, score: (id) => ({ ...deps.score(id), openSession: async () => { throw new SunoError(NEEDS_SIGN_IN, true); } }) };
		const response = await useRoute(signedOut, project.project_id, post({ cut_id: cutId, clip_id: 'example-clip-1', stem_credits: 10 }));
		expect(response.status).toBe(401);
		expect(spends).toEqual([]);
		const kept = (await store.readProject(project.project_id))!;
		expect(kept.production.score_request?.takes[0].use).toMatchObject({ status: 'failed', error: NEEDS_SIGN_IN });
		expect(kept.production.cuts![0].music).toBeUndefined();
	});
});

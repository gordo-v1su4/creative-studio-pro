import { describe, expect, test } from 'bun:test';
import tools from '../fixtures/suno/tools.json';
import accountUsage from '../fixtures/suno/account-usage.json';
import created from '../fixtures/suno/score/audio-create.json';
import making from '../fixtures/suno/score/audio-retrieve-making.json';
import complete from '../fixtures/suno/score/audio-retrieve-complete.json';
import failed from '../fixtures/suno/score/audio-retrieve-error.json';
import downloaded from '../fixtures/suno/score/audio-download.json';
import requiresCredit from '../fixtures/suno/score/audio-download-requires-credit.json';
import wav from '../fixtures/suno/score/audio-download-wav.json';
import stemsCreated from '../fixtures/suno/score/audio-stems-create.json';
import stemsPending from '../fixtures/suno/score/audio-stems-retrieve-pending.json';
import stemsComplete from '../fixtures/suno/score/audio-stems-retrieve-complete.json';
import {
	advanceScore, advanceUse, clipIdsOf, downloadOf, instrumentalLyrics, splitNegatives, isSunoFile, mapScoreRequest, quoteScore, SCORE_REQUEST_CREDITS, ScoreRequestError, sendScore, stemsOf,
	type ScoreDeps, type ScoreFields
} from '$lib/server/score-takes';
import { NEEDS_SPEND_SIGN_IN, SUNO_SCOPE, SunoError, type SunoSession, type SunoToolInfo } from '$lib/server/suno';
import type { CutMusic, ScoreRequest, ScoreTake } from '$lib/domain/schemas';

const create = tools.tools.find((tool) => tool.name === 'audio-create') as SunoToolInfo;
const fields: ScoreFields = { title: 'Teaser cue, dread, 45 s', styles: 'dark cinematic score, D minor, 60 bpm, low strings', lyrics: '[Intro]\nlow strings\n[Drop]\nlow hit', exclude: 'techno, EDM, vocals' };
const REQUEST = '01a0fda5-0000-7000-8000-0000000000f1';
const CUT = '01a0fda5-0000-7000-8000-0000000000c1';

/** A Suno session answering with the captured fixtures; records every call, and which of them spent. */
function fakeSession(options: { scopes?: string[] | null; retrieve?: Record<string, unknown>; download?: Record<string, unknown>; usage?: unknown[]; stems?: unknown[]; stemsCreate?: () => unknown } = {}) {
	const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
	const usage = [...(options.usage ?? [accountUsage])];
	const stems = [...(options.stems ?? [stemsComplete])];
	const session: SunoSession = {
		scopes: options.scopes === undefined ? SUNO_SCOPE.split(' ') : options.scopes,
		listTools: async () => tools.tools as SunoToolInfo[],
		async callReadTool(name, args = {}) {
			calls.push({ name, args });
			if (name === 'account-usage') return usage.length > 1 ? usage.shift() : usage[0];
			if (name === 'audio-retrieve') return { ...(options.retrieve?.[String(args.id)] as object ?? complete), id: args.id, audio_url: `https://cdn1.suno.ai/${String(args.id)}.mp3` };
			if (name === 'audio-stems-retrieve') return stems.length > 1 ? stems.shift() : stems[0];
			throw new Error(`unexpected read ${name}`);
		},
		async createAudio(args) { calls.push({ name: 'audio-create', args }); return created; },
		async downloadAudio(id, confirm, format = 'mp3') { calls.push({ name: 'audio-download', args: format === 'wav' ? { id, confirm, format } : { id, confirm } }); return format === 'wav' ? wav : options.download?.[id] ?? downloaded; },
		async createStems(id, key) { calls.push({ name: 'audio-stems-create', args: { id, mode: 'two', key } }); return options.stemsCreate ? options.stemsCreate() : stemsCreated; },
		close: async () => {}
	};
	return { session, calls };
}

function deps(session: SunoSession, extra: Partial<ScoreDeps> = {}) {
	const kept: string[] = [];
	const types: Array<string | undefined> = [];
	const fetched: string[] = [];
	const d: ScoreDeps = {
		openSession: async () => session,
		keep: async (name, _bytes, type) => { kept.push(name); types.push(type); return { url: `/api/projects/p/stored/${name}` }; },
		drop: async () => {},
		grid: async () => ({ duration_s: 45.5, bpm: 120, beats: [0.5, 1, 1.5] }),
		fetch: (async (url: string) => { fetched.push(String(url)); return new Response(new Uint8Array([1, 2, 3])); }) as unknown as typeof fetch,
		now: () => new Date('2026-12-02T12:00:00Z'),
		...extra
	};
	return { deps: d, kept, fetched, types };
}

const making2 = (): ScoreRequest => ({
	request_id: REQUEST, cut_id: CUT, sent_at: '2026-12-02T12:00:00.000Z', fields, sent: ['Styles', 'Lyrics'], not_sent: [], price_credits: 10, credits_before: 1000,
	status: 'making', takes: [{ clip_id: 'example-clip-1', title: '', status: 'making' }, { clip_id: 'example-clip-2', title: '', status: 'making' }]
});

describe('the request on the live audio-create schema', () => {
	test('styles, lyrics (instrumental), exclude, the exact length and the title go, with the idempotency key', () => {
		const mapping = mapScoreRequest(create, fields, { length_s: 44.6, advanced_controls: true, key: REQUEST });
		expect(mapping.args).toEqual({ style: fields.styles, lyrics: '[Intro]\n[low strings]\n[Drop]\n[low hit]', instrumental: true, negative_style: fields.exclude, duration: 45, duration_strict: true, title: fields.title, idempotency_key: REQUEST });
		expect(mapping.sent).toEqual(['Styles', 'Lyrics', 'Exclude', 'Length 45 s (exact)', 'Title']);
		expect(mapping.not_sent).toEqual([]);
	});

	test('nothing reaches Suno outside brackets, since Suno sings every loose line (heard 2026-12-03)', () => {
		expect(instrumentalLyrics('[Intro]\n60 bpm; dry frame-drum pulse\n\n\n[Silence]\n[Drop]\nheavy percussion\n')).toBe('[Intro]\n[60 bpm; dry frame-drum pulse]\n\n[Silence]\n[Drop]\n[heavy percussion]');
		expect(instrumentalLyrics('a [bracketed] line\n[Outro]\n[tail]')).toBe('[a bracketed line]\n[Outro]\n[tail]');
	});

	test('negatives leave Styles for Exclude, once (operator, 2026-12-03)', () => {
		expect(splitNegatives('dark trailer score, 60 bpm; instrumental only, -techno, no voices, -EDM', 'techno, pop')).toEqual({ styles: 'dark trailer score, 60 bpm, instrumental only', exclude: 'techno, pop, voices, EDM' });
		expect(splitNegatives('dark trailer score, low strings', 'pop')).toEqual({ styles: 'dark trailer score, low strings', exclude: 'pop' });
		const mapping = mapScoreRequest(create, { ...fields, styles: 'dark score, -trap' }, { length_s: 44.6, advanced_controls: true, key: REQUEST });
		expect([mapping.args.style, mapping.args.negative_style]).toEqual(['dark score', 'techno, EDM, vocals, trap']);
	});

	test('a cut shorter than Suno takes asks for its shortest, and says so', () => {
		const mapping = mapScoreRequest(create, fields, { length_s: 7, advanced_controls: true, key: REQUEST });
		expect(mapping.args.duration).toBe(15);
		expect(mapping.sent).toContain('Length 15 s (the cut is 7.0 s; Suno takes 15–360 s)');
	});

	test('Exclude without the plan\'s advanced controls is not sent, and the line says why', () => {
		const mapping = mapScoreRequest(create, fields, { length_s: 45, advanced_controls: false, key: REQUEST });
		expect(mapping.args).not.toHaveProperty('negative_style');
		expect(mapping.not_sent).toEqual(['Exclude: the plan has no advanced controls, which it needs']);
	});

	test('a field the schema no longer has is named, not silently dropped', () => {
		const { negative_style: _n, duration: _d, ...rest } = (create.inputSchema as { properties: Record<string, unknown> }).properties;
		const older = { ...create, inputSchema: { type: 'object', properties: rest } };
		const mapping = mapScoreRequest(older, fields, { length_s: 45, advanced_controls: true, key: REQUEST });
		expect(mapping.not_sent).toEqual(["Exclude: Suno's audio-create has no field for it", "Length: Suno's audio-create has no length field, so Suno chooses"]);
	});

	test('styles longer than Suno takes is refused before anything is sent', () => {
		expect(() => mapScoreRequest(create, { ...fields, styles: 'x'.repeat(1001) }, { length_s: 45, advanced_controls: true, key: REQUEST })).toThrow(ScoreRequestError);
		expect(() => mapScoreRequest(create, { ...fields, lyrics: ' ' }, { length_s: 45, advanced_controls: true, key: REQUEST })).toThrow('Lyrics is empty');
	});
});

describe('price first', () => {
	test('the quote reads the credits and spends nothing', async () => {
		const { session, calls } = fakeSession();
		const quote = await quoteScore(deps(session).deps, fields, 45);
		expect(quote).toMatchObject({ price_credits: SCORE_REQUEST_CREDITS, credits: 1000, can_score: true, reason: null });
		expect(quote.sent).toContain('Exclude');
		expect(calls.map((call) => call.name)).toEqual(['account-usage']);
	});

	test('a sign-in made before Score 2 is asked to connect again, and nothing can be sent', async () => {
		const { session, calls } = fakeSession({ scopes: ['api:v0', 'profile:read', 'library:read', 'offline_access'] });
		expect((await quoteScore(deps(session).deps, fields, 45)).reason).toBe(NEEDS_SPEND_SIGN_IN);
		await expect(sendScore(deps(session).deps, { request_id: REQUEST, cut_id: CUT, fields, length_s: 45, price_credits: 10 })).rejects.toThrow(NEEDS_SPEND_SIGN_IN);
		expect(calls.some((call) => call.name === 'audio-create')).toBe(false);
	});

	test('too few credits says so on the quote', async () => {
		const { session } = fakeSession({ usage: [{ ...accountUsage, suno_account: { ...accountUsage.suno_account, credits_remaining: 4 } }] });
		expect((await quoteScore(deps(session).deps, fields, 45)).reason).toBe('Suno has 4 credits left; a score request costs 10');
	});

	test('a click on a price that is no longer the price sends nothing', async () => {
		const { session, calls } = fakeSession();
		await expect(sendScore(deps(session).deps, { request_id: REQUEST, cut_id: CUT, fields, length_s: 45, price_credits: 5 })).rejects.toThrow('nothing was sent');
		expect(calls).toEqual([]);
	});
});

describe('one request, two score takes', () => {
	test('one audio-create makes the request, with both takes waiting', async () => {
		const { session, calls } = fakeSession();
		const request = await sendScore(deps(session).deps, { request_id: REQUEST, cut_id: CUT, fields, length_s: 45, price_credits: 10 });
		expect(calls.filter((call) => call.name === 'audio-create')).toHaveLength(1);
		expect(request).toMatchObject({ status: 'making', credits_before: 1000, price_credits: 10, takes: [{ clip_id: 'example-clip-1', status: 'making' }, { clip_id: 'example-clip-2', status: 'making' }] });
	});

	test('a song still streaming stays waiting; nothing is downloaded', async () => {
		const { session, calls } = fakeSession({ retrieve: { 'example-clip-1': making, 'example-clip-2': making } });
		const next = await advanceScore(deps(session).deps, making2());
		expect(next.status).toBe('making');
		expect(next.takes.map((take) => [take.status, take.title])).toEqual([['making', 'Example title'], ['making', 'Example title']]);
		expect(calls.map((call) => call.name)).toEqual(['audio-retrieve', 'audio-retrieve']);
	});

	test('finished songs are downloaded without spending, stored with a beat grid, and the credits read again', async () => {
		const { session, calls } = fakeSession({ usage: [{ ...accountUsage, suno_account: { ...accountUsage.suno_account, credits_remaining: 990 } }] });
		const { deps: d, kept, fetched } = deps(session);
		const next = await advanceScore(d, making2());
		expect(next.status).toBe('done');
		expect(next.credits_after).toBe(990);
		expect(calls.filter((call) => call.name === 'audio-download').map((call) => call.args.confirm)).toEqual([false, false]);
		expect(fetched).toEqual([downloaded.url, downloaded.url]);
		expect(kept).toEqual(['example--score-take-1.mp3', 'example--score-take-2.mp3']);
		expect(next.takes[0].music).toEqual({ url: '/api/projects/p/stored/example--score-take-1.mp3', name: 'Example title · take 1', duration_s: 45.5, bpm: 120, beats: [0.5, 1, 1.5] });
	});

	test('Suno\'s "too many downloads at once" keeps the player copy instead; with none, the takes wait, not a failed read (2026-12-03)', async () => {
		const { session } = fakeSession({});
		const limited: SunoSession = { ...session, downloadAudio: async () => { throw new SunoError('Suno audio-download: {"code":"rate_limited","error":"Woah, too many downloads at once. Take a beat and try again."}'); } };
		const { deps: d, fetched } = deps(limited);
		const next = await advanceScore(d, making2());
		expect(next.takes.map((take) => take.status)).toEqual(['ready', 'ready']);
		expect(fetched).toEqual(['https://cdn1.suno.ai/example-clip-1.mp3', 'https://cdn1.suno.ai/example-clip-2.mp3']);
		const noStream: SunoSession = { ...limited, callReadTool: async (name, args) => { const reply = await session.callReadTool(name, args) as Record<string, unknown>; return name === 'audio-retrieve' ? { ...reply, audio_url: null } : reply; } };
		const waiting = await advanceScore(deps(noStream).deps, making2());
		expect(waiting.takes.map((take) => take.status)).toEqual(['making', 'making']);
	});

	test('a song Suno could not make is failed with why; the other is kept', async () => {
		const { session } = fakeSession({ retrieve: { 'example-clip-2': failed } });
		const next = await advanceScore(deps(session).deps, making2());
		expect(next.status).toBe('done');
		expect(next.takes.map((take) => take.status)).toEqual(['ready', 'failed']);
		expect(next.takes[1].error).toBe('Example failure');
	});

	test('a take Suno wants a download credit for is kept from the copy Suno streams to its player; no credit is spent', async () => {
		const { session, calls } = fakeSession({ download: { 'example-clip-2': requiresCredit } });
		const { deps: d, fetched } = deps(session);
		const next = await advanceScore(d, making2());
		// Take 1 downloaded free, take 2 from Suno's own player copy (#160): both play, both play against the cut.
		expect(next.takes.map((take) => take.status)).toEqual(['ready', 'ready']);
		expect(fetched).toEqual([downloaded.url, 'https://cdn1.suno.ai/example-clip-2.mp3']);
		expect(calls.filter((call) => call.args.confirm === true)).toEqual([]);
	});

	test('with no player copy either, the take waits for Use this take', async () => {
		const { session } = fakeSession({ download: { 'example-clip-2': requiresCredit } });
		const noStream: SunoSession = { ...session, callReadTool: async (name, args) => { const reply = await session.callReadTool(name, args) as Record<string, unknown>; return name === 'audio-retrieve' ? { ...reply, audio_url: null } : reply; } };
		const next = await advanceScore(deps(noStream).deps, making2());
		expect(next.takes.map((take) => take.status)).toEqual(['ready', 'needs_download_credit']);
	});

	test('the copies are named by their number across every request', async () => {
		const { session } = fakeSession();
		const { deps: d, kept } = deps(session);
		const next = await advanceScore(d, making2(), { first: 3 });
		expect(kept).toEqual(['example--score-take-3.mp3', 'example--score-take-4.mp3']);
		expect(next.takes[1].music?.name).toBe('Example title · take 4');
	});

	test('a download address off Suno is never fetched', async () => {
		const { session } = fakeSession({ download: { 'example-clip-1': { url: 'https://example.com/x.mp3' } } });
		const { deps: d, fetched } = deps(session);
		const next = await advanceScore(d, making2());
		expect(next.takes[0].status).toBe('failed');
		expect(fetched).toEqual([downloaded.url]);
	});

	test('a settled request asks Suno nothing', async () => {
		const { session, calls } = fakeSession();
		const done = await advanceScore(deps(session).deps, making2());
		await advanceScore(deps(session).deps, done);
		expect(calls.length).toBe(5); // two reads, two downloads, one credits read
	});
});

describe('reading the replies', () => {
	test('clip ids, download states and file hosts', () => {
		expect(clipIdsOf(created)).toEqual(['example-clip-1', 'example-clip-2']);
		expect(clipIdsOf({ id: 'one' })).toEqual(['one']);
		// Suno answered audio-create as JSON text on the live site (2026-12-02): the ids inside it are read the same way.
		expect(clipIdsOf(JSON.stringify({ clip_ids: ['a-1', 'a-2'], id: 'a-1', status: 'submitted' }))).toEqual(['a-1', 'a-2']);
		expect(downloadOf(JSON.stringify({ status: 'processing' }))).toEqual({ state: 'processing' });
		expect(downloadOf(downloaded)).toEqual({ state: 'url', url: downloaded.url });
		expect(downloadOf(requiresCredit)).toEqual({ state: 'requires_credit' });
		expect(downloadOf({ status: 'processing' })).toEqual({ state: 'processing' });
		expect(isSunoFile('https://cdn1.suno.ai/a.mp3')).toBe(true);
		expect(isSunoFile('http://cdn1.suno.ai/a.mp3')).toBe(false);
		// A paid download comes from Suno's S3 bucket (live, 2026-12-02); no other bucket on amazonaws.com.
		expect(isSunoFile('https://suno-data-uploads.s3.amazonaws.com/a_paid_wm.mp3')).toBe(true);
		expect(isSunoFile('https://other-bucket.s3.amazonaws.com/a.mp3')).toBe(false);
		expect(isSunoFile('http://suno-data-uploads.s3.amazonaws.com/a.mp3')).toBe(false);
		expect(isSunoFile('https://suno.ai.example.com/a.mp3')).toBe(false);
	});
});

const CUT_ID = '01a0fda5-0000-7000-8000-0000000000c1';
const readyTake = (use?: ScoreTake['use']): ScoreTake => ({ clip_id: 'example-clip-1', title: 'Example title', status: 'ready', music: { url: '/l.mp3', name: 'x', duration_s: 45, bpm: 120, beats: [] }, ...(use ? { use } : {}) });
const using = (status: 'wav' | 'stems') => readyTake({ cut_id: CUT_ID, status, at: '2026-12-02T12:00:00.000Z' });

describe('Use this take: the WAV, then the vocals and instrumental stems (#160)', () => {
	test('the WAV is downloaded with the yes (confirm), kept as a WAV and handed to the Music lane with the stems to come', async () => {
		const { session, calls } = fakeSession();
		const { deps: d, kept, types, fetched } = deps(session);
		const step = await advanceUse(d, { take: using('wav'), request_id: REQUEST, n: 3, music: null });
		expect(calls).toEqual([{ name: 'audio-download', args: { id: 'example-clip-1', confirm: true, format: 'wav' } }]);
		expect(fetched).toEqual([wav.url]);
		expect(kept).toEqual(['example--score-take-3.wav']);
		expect(types).toEqual(['audio/wav']);
		expect(step.take.use?.status).toBe('stems');
		expect(step.music).toMatchObject({ url: '/api/projects/p/stored/example--score-take-3.wav', bpm: 120, suno: { clip_id: 'example-clip-1', request_id: REQUEST, stems: { status: 'pending' } } });
	});

	test('a WAV still being prepared, or a call past the time limit, waits and spends nothing more', async () => {
		const { session } = fakeSession();
		const slow: SunoSession = { ...session, downloadAudio: async () => { throw new SunoError('Suno: The operation was aborted due to timeout'); } };
		const step = await advanceUse(deps(slow).deps, { take: using('wav'), request_id: REQUEST, n: 1, music: null });
		expect(step.take.use?.status).toBe('wav');
		expect(step.music).toBeUndefined();
		const processing: SunoSession = { ...session, downloadAudio: async () => ({ status: 'processing' }) };
		expect((await advanceUse(deps(processing).deps, { take: using('wav'), request_id: REQUEST, n: 1, music: null })).take.use?.status).toBe('wav');
	});

	test('the split is asked once with a key, read until it leaves pending, and take 1\'s vocals and instrumental are kept', async () => {
		const placed: CutMusic = { url: '/w.wav', name: 'w', duration_s: 45, bpm: 120, beats: [], suno: { clip_id: 'example-clip-1', request_id: REQUEST, stems: { status: 'pending' } } };
		const { session, calls } = fakeSession({ stems: [stemsPending, stemsComplete] });
		const { deps: d, kept } = deps(session);
		const first = await advanceUse(d, { take: using('stems'), request_id: REQUEST, n: 3, music: placed });
		expect(calls.filter((call) => call.name === 'audio-stems-create')).toEqual([{ name: 'audio-stems-create', args: { id: 'example-clip-1', mode: 'two', key: `${REQUEST}:example-clip-1:stems-two` } }]);
		expect(first.take.use?.status).toBe('stems');
		expect(first.music?.suno?.stems).toEqual({ status: 'pending', group_id: 'example-stem-group' });

		const second = await advanceUse(d, { take: first.take, request_id: REQUEST, n: 3, music: first.music! });
		// The group is known now: no second split (and no second charge).
		expect(calls.filter((call) => call.name === 'audio-stems-create')).toHaveLength(1);
		expect(second.take.use?.status).toBe('done');
		expect(second.music?.suno?.stems).toEqual({
			status: 'ready', group_id: 'example-stem-group',
			vocals: { clip_id: 'example-stem-vocals-1', url: '/api/projects/p/stored/example--score-take-3-vocals.mp3' },
			instrumental: { clip_id: 'example-stem-instrumental-1', url: '/api/projects/p/stored/example--score-take-3-instrumental.mp3' }
		});
		expect(kept).toEqual(['example--score-take-3-vocals.mp3', 'example--score-take-3-instrumental.mp3']);
		// The WAV stays the one song on the Music lane.
		expect(second.music?.url).toBe('/w.wav');
	});

	test('a split Suno refuses leaves the WAV in, said plainly', async () => {
		const placed: CutMusic = { url: '/w.wav', name: 'w', duration_s: 45, bpm: 120, beats: [], suno: { clip_id: 'example-clip-1', request_id: REQUEST } };
		const { session } = fakeSession({ stemsCreate: () => { throw new SunoError('Suno audio-stems-create: insufficient_credits'); } });
		const step = await advanceUse(deps(session).deps, { take: using('stems'), request_id: REQUEST, n: 1, music: placed });
		expect(step.take.use).toMatchObject({ status: 'done', error: 'Suno audio-stems-create: insufficient_credits' });
		expect(step.music).toMatchObject({ url: '/w.wav', suno: { stems: { status: 'failed' } } });
	});

	test('when the Music lane holds another song, no split is asked for', async () => {
		const { session, calls } = fakeSession();
		const other: CutMusic = { url: '/other.mp3', name: 'o', duration_s: 45, bpm: 90, beats: [] };
		const step = await advanceUse(deps(session).deps, { take: using('stems'), request_id: REQUEST, n: 1, music: other });
		expect(step.take.use?.status).toBe('done');
		expect(calls).toEqual([]);
	});

	test('a take not being used asks Suno nothing', async () => {
		const { session, calls } = fakeSession();
		expect((await advanceUse(deps(session).deps, { take: readyTake(), request_id: REQUEST, n: 1, music: null })).take).toEqual(readyTake());
		expect(calls).toEqual([]);
	});

	test('the stem group reply is read loosely: group id, status, each stem\'s clip, take and part', () => {
		expect(stemsOf(stemsComplete).stems.filter((stem) => stem.take === 1)).toEqual([{ audio_id: 'example-stem-vocals-1', take: 1, part: 'vocals' }, { audio_id: 'example-stem-instrumental-1', take: 1, part: 'instrumental' }]);
		expect(stemsOf(JSON.stringify(stemsCreated))).toMatchObject({ id: 'example-stem-group', status: 'pending' });
		expect(stemsOf({ id: 'g', status: 'complete', stems: [{ id: 's', take: '2', type: 'Instrumental' }] }).stems).toEqual([{ audio_id: 's', take: 2, part: 'instrumental' }]);
	});
});

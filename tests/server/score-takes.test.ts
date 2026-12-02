import { describe, expect, test } from 'bun:test';
import tools from '../fixtures/suno/tools.json';
import accountUsage from '../fixtures/suno/account-usage.json';
import created from '../fixtures/suno/score/audio-create.json';
import making from '../fixtures/suno/score/audio-retrieve-making.json';
import complete from '../fixtures/suno/score/audio-retrieve-complete.json';
import failed from '../fixtures/suno/score/audio-retrieve-error.json';
import downloaded from '../fixtures/suno/score/audio-download.json';
import requiresCredit from '../fixtures/suno/score/audio-download-requires-credit.json';
import {
	advanceScore, clipIdsOf, downloadOf, isSunoFile, mapScoreRequest, quoteScore, SCORE_REQUEST_CREDITS, ScoreRequestError, sendScore,
	type ScoreDeps, type ScoreFields
} from '$lib/server/score-takes';
import { NEEDS_SPEND_SIGN_IN, SUNO_SCOPE, type SunoSession, type SunoToolInfo } from '$lib/server/suno';
import type { ScoreRequest } from '$lib/domain/schemas';

const create = tools.tools.find((tool) => tool.name === 'audio-create') as SunoToolInfo;
const fields: ScoreFields = { title: 'Teaser cue, dread, 45 s', styles: 'dark cinematic score, D minor, 60 bpm, low strings', lyrics: '[Intro]\nlow strings\n[Drop]\nlow hit', exclude: 'techno, EDM, vocals' };
const REQUEST = '01a0fda5-0000-7000-8000-0000000000f1';
const CUT = '01a0fda5-0000-7000-8000-0000000000c1';

/** A Suno session answering with the captured fixtures; records every call, and which of them spent. */
function fakeSession(options: { scopes?: string[] | null; retrieve?: Record<string, unknown>; download?: Record<string, unknown>; usage?: unknown[] } = {}) {
	const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
	const usage = [...(options.usage ?? [accountUsage])];
	const session: SunoSession = {
		scopes: options.scopes === undefined ? SUNO_SCOPE.split(' ') : options.scopes,
		listTools: async () => tools.tools as SunoToolInfo[],
		async callReadTool(name, args = {}) {
			calls.push({ name, args });
			if (name === 'account-usage') return usage.length > 1 ? usage.shift() : usage[0];
			if (name === 'audio-retrieve') return { ...(options.retrieve?.[String(args.id)] as object ?? complete), id: args.id };
			throw new Error(`unexpected read ${name}`);
		},
		async createAudio(args) { calls.push({ name: 'audio-create', args }); return created; },
		async downloadAudio(id, confirm) { calls.push({ name: 'audio-download', args: { id, confirm } }); return options.download?.[id] ?? downloaded; },
		close: async () => {}
	};
	return { session, calls };
}

function deps(session: SunoSession, extra: Partial<ScoreDeps> = {}) {
	const kept: string[] = [];
	const fetched: string[] = [];
	const d: ScoreDeps = {
		openSession: async () => session,
		keep: async (name) => { kept.push(name); return { url: `/api/projects/p/stored/${name}` }; },
		grid: async () => ({ duration_s: 45.5, bpm: 120, beats: [0.5, 1, 1.5] }),
		fetch: (async (url: string) => { fetched.push(String(url)); return new Response(new Uint8Array([1, 2, 3])); }) as unknown as typeof fetch,
		now: () => new Date('2026-12-02T12:00:00Z'),
		...extra
	};
	return { deps: d, kept, fetched };
}

const making2 = (): ScoreRequest => ({
	request_id: REQUEST, cut_id: CUT, sent_at: '2026-12-02T12:00:00.000Z', fields, sent: ['Styles', 'Lyrics'], not_sent: [], price_credits: 10, credits_before: 1000,
	status: 'making', takes: [{ clip_id: 'example-clip-1', title: '', status: 'making' }, { clip_id: 'example-clip-2', title: '', status: 'making' }]
});

describe('the request on the live audio-create schema', () => {
	test('styles, lyrics (instrumental), exclude, a soft length and the title go, with the idempotency key', () => {
		const mapping = mapScoreRequest(create, fields, { length_s: 44.6, advanced_controls: true, key: REQUEST });
		expect(mapping.args).toEqual({ style: fields.styles, lyrics: fields.lyrics, instrumental: true, negative_style: fields.exclude, duration: 45, duration_strict: false, title: fields.title, idempotency_key: REQUEST });
		expect(mapping.sent).toEqual(['Styles', 'Lyrics', 'Exclude', 'Length 45 s (a target)', 'Title']);
		expect(mapping.not_sent).toEqual([]);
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

	test('a song Suno could not make is failed with why; the other is kept', async () => {
		const { session } = fakeSession({ retrieve: { 'example-clip-2': failed } });
		const next = await advanceScore(deps(session).deps, making2());
		expect(next.status).toBe('done');
		expect(next.takes.map((take) => take.status)).toEqual(['ready', 'failed']);
		expect(next.takes[1].error).toBe('Example failure');
	});

	test('a download credit is never spent on its own: the take waits for the operator, then one confirmed download', async () => {
		const { session, calls } = fakeSession({ download: { 'example-clip-2': requiresCredit } });
		const next = await advanceScore(deps(session).deps, making2());
		expect(next.takes.map((take) => take.status)).toEqual(['ready', 'needs_download_credit']);
		expect(next.status).toBe('done');
		expect(calls.filter((call) => call.args.confirm === true)).toEqual([]);

		const approved = fakeSession();
		const after = await advanceScore(deps(approved.session).deps, next, { confirm_download: 'example-clip-2' });
		expect(approved.calls.filter((call) => call.name === 'audio-download')).toEqual([{ name: 'audio-download', args: { id: 'example-clip-2', confirm: true } }]);
		expect(approved.calls.some((call) => call.name === 'audio-retrieve')).toBe(false);
		expect(after.takes.map((take) => take.status)).toEqual(['ready', 'ready']);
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

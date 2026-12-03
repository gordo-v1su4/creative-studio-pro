import { describe, expect, test } from 'bun:test';
import { applySetScoreRequest } from '$lib/domain/cuts';
import { clearOffer, clearOthers, scoreTakesOf, withTake } from '$lib/domain/score';
import type { ProductionState, ScoreRequest, ScoreTake } from '$lib/domain/schemas';

const CUT = '01a0fda5-0000-7000-8000-0000000000c1';
const id = (n: number) => `01a0fda5-0000-7000-8000-00000000000${n}`;
const take = (clip: string, extra: Partial<ScoreTake> = {}): ScoreTake => ({ clip_id: clip, title: clip, status: 'ready', music: { url: `/stored/${clip}.mp3`, name: clip, duration_s: 20, bpm: 100, beats: [] }, ...extra });
const request = (n: number, clips: string[], extra: Partial<ScoreRequest> = {}): ScoreRequest => ({
	request_id: id(n), cut_id: CUT, sent_at: `2026-12-02T1${n}:00:00.000Z`, fields: { title: '', styles: 's', lyrics: 'l', exclude: '' },
	sent: [], not_sent: [], price_credits: 10, credits_before: 100, status: 'done', takes: clips.map((clip) => take(clip)), ...extra
});
const base = { status: 'draft', title: 'T', logline: '', premise: '', theme: '', cards: [], assets: [], updated_at: null } as unknown as ProductionState;
const set = (production: ProductionState, r: ScoreRequest | null, change = {}) => { const out = applySetScoreRequest(production, r, change); if (!out.ok) throw new Error(out.message); return out.production; };

describe('take history (#160)', () => {
	test('a new request keeps the takes before it; following the same request does not copy it', () => {
		let p = set(base, request(1, ['a', 'b']));
		p = set(p, { ...request(1, ['a', 'b']), status: 'done' });
		expect(p.score_history).toBeUndefined();
		p = set(p, request(2, ['c', 'd'], { status: 'making' }));
		expect(p.score_history?.map((r) => r.request_id)).toEqual([id(1)]);
		expect(scoreTakesOf(p).map(({ n, take }) => `${n}:${take.clip_id}`)).toEqual(['1:a', '2:b', '3:c', '4:d']);
	});

	test('a take is changed wherever it sits', () => {
		let p = set(set(base, request(1, ['a', 'b'])), request(2, ['c', 'd']));
		const changed = withTake(p, 'a', (t) => ({ ...t, title: 'first' }));
		p = set(p, changed.request, { history: changed.history });
		expect(scoreTakesOf(p).map(({ take }) => take.title)).toEqual(['first', 'b', 'c', 'd']);
	});

	test('after Use the panel offers once to clear the others; on yes only their files go, and the kept take stays', () => {
		let p = set(set(base, request(1, ['a', 'b'])), request(2, ['c', 'd']));
		expect(clearOffer(p)).toBeNull();
		const used = withTake(p, 'b', (t) => ({ ...t, use: { cut_id: CUT, status: 'done', at: '2026-12-02T12:00:00.000Z' } }));
		p = set(p, used.request, { history: used.history });
		expect(clearOffer(p)).toMatchObject({ keep: { n: 2 }, others: 3 });
		const cleared = clearOthers(p, 'b')!;
		expect(cleared.drop).toEqual(['/stored/a.mp3', '/stored/c.mp3', '/stored/d.mp3']);
		p = set(p, cleared.request, { history: cleared.history });
		expect(scoreTakesOf(p).map(({ take }) => take.clip_id)).toEqual(['b']);
		expect(p.score_history).toBeUndefined();
		expect(clearOffer(p)).toBeNull();
	});

	test('a request still being made is never cleared', () => {
		const p = set(set(base, request(1, ['a', 'b'])), request(2, ['c', 'd'], { status: 'making', takes: [take('c', { status: 'making', music: undefined }), take('d', { status: 'making', music: undefined })] }));
		const cleared = clearOthers(p, 'a')!;
		expect(cleared.drop).toEqual(['/stored/b.mp3']);
		expect([cleared.request?.request_id, ...cleared.history.map((r) => r.request_id)]).toEqual([id(2), id(1)]);
	});

	test('a used take\'s song goes on the cut\'s Music lane in the same change', () => {
		const withCut = { ...base, cuts: [{ cut_id: CUT, name: 'Cut 1', entries: [], created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z' }] } as unknown as ProductionState;
		const music = { url: '/w.wav', name: 'w', duration_s: 20, bpm: 100, beats: [], suno: { clip_id: 'a', request_id: id(1), stems: { status: 'pending' as const } } };
		const p = set(withCut, request(1, ['a', 'b']), { cut_music: { cut_id: CUT, music }, now: '2026-12-02T12:00:00.000Z' });
		expect(p.cuts?.[0].music).toEqual(music);
		expect(applySetScoreRequest(withCut, request(1, ['a']), { cut_music: { cut_id: id(9), music } }).ok).toBe(false);
	});
});

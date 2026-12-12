import { describe, expect, test } from 'bun:test';
import {
	CLAUDE_OPUS_PRICE, GPT_SOL_PRICE, applyVotes, claudeCost, clampSpoken, councilEstimate, councilSeats, gptSolCost, mergeNotes, needsRound2,
	plainVerdict, readMemberReply, readVerdict, readVoteReply, seatCost, stillCount, type CouncilNote, type EntrySpan
} from '../../src/lib/domain/council';
import { EDITOR_MODEL, editorCost } from '../../src/lib/domain/editor';

/** The council (R&D, ADR 0019): its pure parts. */

const spans: EntrySpan[] = [
	{ entry: 1, code: 'DRP_0010', title: 'Door', start_s: 0, end_s: 4 },
	{ entry: 2, code: 'DRP_0020', title: 'Vial', start_s: 4, end_s: 9 },
	{ entry: 3, code: 'DRP_0030', title: 'Mirror', start_s: 9, end_s: 12 }
];
const note = (at_s: number, text: string, extra: Partial<CouncilNote> = {}): CouncilNote => ({ at_s, kind: 'note', note: text, severity: 2, ...extra });

describe('who sits', () => {
	test('Gemini on video, GPT and Claude on stills when every key is set', () => {
		const { seats, missing } = councilSeats({ gemini: true, openai: true, anthropic: true, agent: { ok: false, message: 'not asked' } });
		expect(seats.map((s) => [s.seat, s.sees])).toEqual([['gemini', 'video'], ['gpt', 'stills'], ['claude', 'stills']]);
		expect(seats[0].model).toBe(EDITOR_MODEL);
		expect(missing).toEqual([]);
	});

	test('no Claude key: the Agent model sits if it can take images; one that can’t is reported, not swapped', () => {
		expect(councilSeats({ gemini: true, openai: true, anthropic: false, agent: { ok: true, model: 'kimi-k3', vision: null } }).seats.map((s) => s.seat)).toEqual(['gemini', 'gpt', 'agent']);
		const blind = councilSeats({ gemini: true, openai: false, anthropic: false, agent: { ok: true, model: 'kimi-k3', vision: false } });
		expect(blind.seats.map((s) => s.seat)).toEqual(['gemini']);
		expect(blind.missing.map((m) => m.seat)).toEqual(['gpt', 'agent']);
		expect(blind.missing[1].why).toContain("can't take images");
	});
});

describe('reading a seat’s answer', () => {
	test('tolerates fences, prose, a bad note, a score as text or out of range', () => {
		const text = 'Here you go:\n```json\n{"notes":[{"at_s":"3.2","kind":"pacing","note":"Hold the door longer","severity":5},{"at_s":-4,"note":"bad"},{"note":""},{"at_s":7,"kind":"weird","note":"Vial reads late"}],"score":"12","summary":"  Solid,\\n tight. "}\n``` thanks';
		const read = readMemberReply(text);
		expect(read.ok).toBe(true);
		if (!read.ok) return;
		expect(read.reply.notes).toEqual([
			{ at_s: 3.2, kind: 'pacing', note: 'Hold the door longer', severity: 3 },
			{ at_s: 7, kind: 'note', note: 'Vial reads late', severity: 2 }
		]);
		expect(read.reply.score).toBe(10);
		expect(read.reply.summary).toBe('Solid, tight.');
	});

	test('junk is not an answer', () => {
		expect(readMemberReply('I think it is great').ok).toBe(false);
		expect(readMemberReply('').ok).toBe(false);
		expect(readMemberReply('{"foo":1}').ok).toBe(false);
		expect(readMemberReply('{"score":7}')).toEqual({ ok: true, reply: { notes: [], score: 7, summary: '' } });
	});

	test('votes and the chair’s verdict read leniently too', () => {
		expect(readVoteReply('{"votes":[{"id":"n1","agree":"true"},{"id":"n2","agree":false,"why":"It works"},{"agree":true}],"score":6.55}')).toEqual({
			ok: true, reply: { votes: [{ id: 'n1', agree: true, why: '' }, { id: 'n2', agree: false, why: 'It works' }], score: 6.6 }
		});
		const long = `${'The ending lands. '.repeat(30)}`;
		const verdict = readVerdict(JSON.stringify({ verdict: long, agreed: ['a', 3, ''], differ: 'x' }));
		expect(verdict.ok && verdict.verdict.verdict.length).toBeLessThanOrEqual(400);
		expect(verdict.ok && verdict.verdict.agreed).toEqual(['a']);
		expect(clampSpoken('One. Two.', 400)).toBe('One. Two.');
	});
});

describe('merging the notes', () => {
	test('within a second on the same entry they are one note; across an entry boundary they are not', () => {
		const merged = mergeNotes([
			{ seat: 'gemini', notes: [note(2.0, 'Door opens late', { kind: 'pacing' }), note(3.95, 'Cut before the turn')] },
			{ seat: 'gpt', notes: [note(2.6, 'The door beat drags', { kind: 'pacing', severity: 3 }), note(4.1, 'Hard cut jars')] },
			{ seat: 'claude', notes: [note(2.9, 'Trim the door', { kind: 'story' }), note(10, 'Mirror has six fingers', { kind: 'technical', severity: 3 })] }
		], spans, 12);
		expect(merged.map((n) => [n.id, n.at_s, n.code, n.members, n.agree])).toEqual([
			['n1', 2.5, 'DRP_0010', ['gemini', 'gpt', 'claude'], 3],
			['n2', 4, 'DRP_0010', ['gemini'], 1],
			['n3', 4.1, 'DRP_0020', ['gpt'], 1],
			['n4', 10, 'DRP_0030', ['claude'], 1]
		]);
		// The most severe wording leads; the commonest kind wins; severity is the highest.
		expect(merged[0]).toMatchObject({ note: 'The door beat drags', kind: 'pacing', severity: 3 });
		expect(merged[0].said).toHaveLength(3);
	});

	test('one seat’s two close notes stay two notes; a note past the end is dropped', () => {
		const merged = mergeNotes([{ seat: 'gemini', notes: [note(1, 'A'), note(1.5, 'B'), note(40, 'Past the end')] }], spans, 12);
		expect(merged.map((n) => n.note)).toEqual(['A', 'B']);
	});

	test('round 2: skipped when all agree; votes add and take away agreement', () => {
		const merged = mergeNotes([
			{ seat: 'gemini', notes: [note(1, 'A')] },
			{ seat: 'gpt', notes: [note(1.2, 'A too'), note(6, 'B')] }
		], spans, 12);
		expect(needsRound2(merged, 2)).toBe(true);
		expect(needsRound2(merged.slice(0, 1), 2)).toBe(false);
		expect(needsRound2(merged, 1)).toBe(false);
		const voted = applyVotes(merged, [
			{ seat: 'gemini', reply: { votes: [{ id: 'n1', agree: true, why: '' }, { id: 'n2', agree: true, why: '' }], score: 7 } },
			{ seat: 'gpt', reply: { votes: [{ id: 'n1', agree: false, why: 'Changed my mind' }], score: 6 } }
		]);
		expect(voted.map((n) => n.agree)).toEqual([1, 2]);
		expect(voted[0].against).toEqual([{ seat: 'gpt', why: 'Changed my mind' }]);
	});
});

describe('the verdict without a chair', () => {
	test('scores, what all agree on, where they differ, under 400 characters', () => {
		const merged = applyVotes(mergeNotes([
			{ seat: 'gemini', notes: [note(1, 'Trim the door', { severity: 3 })] },
			{ seat: 'gpt', notes: [note(1.2, 'Door drags'), note(6, 'Vial unclear')] }
		], spans, 12), []);
		const verdict = plainVerdict(merged, [
			{ seat: 'gemini', ok: true, score_round1: 8, score_round2: null },
			{ seat: 'gpt', ok: true, score_round1: 4, score_round2: 5 },
			{ seat: 'claude', ok: false, score_round1: null, score_round2: null }
		]);
		expect(verdict.verdict).toContain('2 seats answered, scoring it 6.5 out of 10');
		expect(verdict.verdict).toContain('First fix: DRP_0010, Trim the door');
		expect(verdict.verdict.length).toBeLessThanOrEqual(400);
		expect(verdict.agreed).toEqual(['0:01.1 DRP_0010: Trim the door (2 of 2)']);
		expect(verdict.differ).toEqual(['Scores range from 5 to 8', '0:06.0 DRP_0020: Vial unclear (1 of 2)']);
	});
});

describe('cost', () => {
	test('each seat by its own price, and the estimate adds them up', () => {
		const usage = { input_tokens: 100_000, output_tokens: 10_000, cached_tokens: 20_000 };
		expect(seatCost('gemini', usage)).toBeCloseTo(editorCost(usage), 12);
		expect(gptSolCost(usage)).toBeCloseTo((80_000 * GPT_SOL_PRICE.input + 20_000 * GPT_SOL_PRICE.cached + 10_000 * GPT_SOL_PRICE.output) / 1e6, 12);
		expect(claudeCost(usage)).toBeCloseTo((100_000 * CLAUDE_OPUS_PRICE.input + 20_000 * CLAUDE_OPUS_PRICE.cached + 10_000 * CLAUDE_OPUS_PRICE.output) / 1e6, 12);
		expect(seatCost('agent', usage)).toBe(0);
		const { seats } = councilSeats({ gemini: true, openai: true, anthropic: true, agent: { ok: false, message: '' } });
		const estimate = councilEstimate(seats, 60);
		expect(estimate.usd).toBeCloseTo(estimate.by_seat.reduce((sum, s) => sum + s.usd, 0), 12);
		expect(estimate.usd).toBeGreaterThan(0.1);
		expect(estimate.usd).toBeLessThan(1);
		expect([stillCount(5), stillCount(30), stillCount(300)]).toEqual([6, 12, 24]);
	});
});

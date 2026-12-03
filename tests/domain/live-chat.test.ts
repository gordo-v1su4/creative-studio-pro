import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LIVE_QUIET_MS, LiveTranscript, formatUsd, isQuiet, liveSessionCost, usageOf, usdTier } from '../../src/lib/domain/live-chat';

/** Live chat 6 (#93 / V1S-571): GPT-Live's published price, transcript turns and the quiet rule. */
const events = readFileSync(join(import.meta.dir, '../fixtures/openai-live/session-events.jsonl'), 'utf8')
	.trim().split('\n').map((line) => JSON.parse(line) as { dir: string; event: { type: string } });

describe('liveSessionCost: $0.05/min active, $0.02/min Standby, per second, 15 s start credited', () => {
	test('a minute of each', () => {
		expect(liveSessionCost({ active_seconds: 60, paused_seconds: 0 })).toBeCloseTo(0.05, 10);
		expect(liveSessionCost({ active_seconds: 0, paused_seconds: 60 })).toBeCloseTo(0.02, 10);
		expect(liveSessionCost({ active_seconds: 600, paused_seconds: 300 })).toBeCloseTo(0.5 + 0.1, 10);
	});
	test('billed per second', () => {
		expect(liveSessionCost({ active_seconds: 42, paused_seconds: 0 })).toBeCloseTo(0.035, 10);
		expect(liveSessionCost({ active_seconds: 61, paused_seconds: 1 })).toBeCloseTo((61 * 0.05 + 0.02) / 60, 10);
	});
	test('the 15 s start is the least a session costs, not an extra', () => {
		const start = (15 * 0.05) / 60;
		expect(liveSessionCost({ active_seconds: 0, paused_seconds: 0 })).toBeCloseTo(start, 10);
		expect(liveSessionCost(null)).toBeCloseTo(start, 10);
		expect(liveSessionCost({ active_seconds: 10, paused_seconds: 5 })).toBeCloseTo(start, 10);
		expect(liveSessionCost({ active_seconds: 16, paused_seconds: 0 })).toBeCloseTo((16 * 0.05) / 60, 10);
	});
	test('the captured call: 42 s active', () => {
		const closed = events.find((line) => line.event.type === 'session.closed')!.event;
		expect(usageOf(closed)).toEqual({ active_seconds: 42, paused_seconds: 0 });
		expect(formatUsd(liveSessionCost(usageOf(closed)))).toBe('$0.04');
	});
	test('formatUsd shows tenths of a cent under a cent', () => {
		expect(formatUsd(0.0042)).toBe('$0.004');
		expect(formatUsd(0.0125)).toBe('$0.01');
		expect(formatUsd(0)).toBe('$0.00');
		expect(formatUsd(1.234)).toBe('$1.23');
	});
});

describe('LiveTranscript', () => {
	test('folds the captured call into turns, in order', () => {
		const transcript = new LiveTranscript('live-s1');
		for (const line of events) if (line.dir === 'server') transcript.add(line.event);
		const turns = transcript.all();
		expect(turns.map((turn) => turn.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant', 'assistant', 'user', 'user']);
		expect(turns[2]).toMatchObject({ role: 'user', text: "What's going- what's going on?" });
		expect(turns[3].text).toBe("We’re sitting on D-R-P zero zero four zero in Shots. Nothing rolling. Wanna review the shot or jump elsewhere?");
		expect(turns.find((turn) => turn.text.includes('loglines') && turn.role === 'user')?.text).toBe('Can you give me um three logli- uh, three new ideas for three loglines');
		// "Mm-hmm" from the voice doesn't cut the operator's sentence in two.
		expect(turns[5]).toMatchObject({ role: 'assistant', text: 'Mm-hmm.' });
		expect(turns.at(-1)).toMatchObject({ role: 'user', text: 'Kinda' });
		expect(new Set(turns.map((turn) => turn.id)).size).toBe(turns.length);
	});
	test('only speech counts; a turn keeps its id as it grows', () => {
		const transcript = new LiveTranscript('live-s2');
		expect(transcript.add({ type: 'session.usage.updated', usage: { active_seconds: 1 } })).toBe(false);
		expect(transcript.add({ type: 'session.output_transcript.delta', delta: ' Hey,', start_ms: 0, end_ms: 200 })).toBe(true);
		const first = transcript.takeChanged();
		transcript.add({ type: 'session.output_transcript.delta', delta: " I'm here.", start_ms: 200, end_ms: 400 });
		const second = transcript.takeChanged();
		expect(second).toEqual([{ ...first[0], text: "Hey, I'm here.", end_ms: 400 }]);
		expect(transcript.takeChanged()).toEqual([]);
	});
	test('the other side speaking (more than a backchannel) starts a new turn', () => {
		const transcript = new LiveTranscript('live-s4');
		transcript.add({ type: 'session.output_transcript.delta', delta: 'So the cut', start_ms: 0, end_ms: 400 });
		transcript.add({ type: 'session.input_transcript.delta', delta: 'wait, go back to it', start_ms: 300, end_ms: 800 });
		transcript.add({ type: 'session.output_transcript.delta', delta: 'Sure.', start_ms: 900, end_ms: 1100 });
		expect(transcript.all().map((turn) => `${turn.role}: ${turn.text}`)).toEqual(['assistant: So the cut', 'user: wait, go back to it', 'assistant: Sure.']);
	});
	test('a long pause on one side starts a new turn', () => {
		const transcript = new LiveTranscript('live-s3');
		transcript.add({ type: 'session.input_transcript.delta', delta: 'One.', start_ms: 0, end_ms: 200 });
		transcript.add({ type: 'session.input_transcript.delta', delta: 'Two.', start_ms: 3000, end_ms: 3200 });
		expect(transcript.all().map((turn) => turn.text)).toEqual(['One.', 'Two.']);
	});
});

test('quiet for two minutes', () => {
	expect(LIVE_QUIET_MS).toBe(120_000);
	expect(isQuiet(0, 119_999)).toBe(false);
	expect(isQuiet(0, 120_000)).toBe(true);
});

describe('usdTier (operator, 2026-12-03)', () => {
	test('green under $5, yellow from $5, red from $10', () => {
		expect(usdTier(0.2)).toBe('green');
		expect(usdTier(4.99)).toBe('green');
		expect(usdTier(5)).toBe('yellow');
		expect(usdTier(9.99)).toBe('yellow');
		expect(usdTier(10)).toBe('red');
	});
});

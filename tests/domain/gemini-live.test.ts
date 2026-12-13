import { describe, expect, test } from 'bun:test';
import {
	GEMINI_LIVE_MODEL, GEMINI_LIVE_TOOLS, addUsage, durationMs, fromBase64, fromPcm16, geminiLiveCost, geminiSetup, maxTokens,
	noTokens, readServerMessage, toBase64, toPcm16, toolResponse
} from '../../src/lib/domain/gemini-live';

describe('Gemini Live: reading the server', () => {
	test('setup, audio, transcripts, interruption and the end of a turn come out in order', () => {
		const events = readServerMessage(JSON.stringify({
			serverContent: {
				inputTranscription: { text: 'look at this' },
				modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAAA' } }, { text: 'thought' }] },
				outputTranscription: { text: 'I see it' },
				interrupted: true,
				turnComplete: true
			}
		}));
		expect(events.map((e) => e.type)).toEqual(['heard', 'audio', 'said', 'interrupted', 'turn_complete']);
		expect(readServerMessage('{"setupComplete":{}}')).toEqual([{ type: 'ready' }]);
	});

	test('tool calls keep their ids and args; junk calls are dropped', () => {
		const [event] = readServerMessage(JSON.stringify({ toolCall: { functionCalls: [{ id: 'c1', name: 'app', args: { request: 'go to Sound' } }, { name: 'nope' }] } }));
		expect(event).toEqual({ type: 'tool_calls', calls: [{ id: 'c1', name: 'app', args: { request: 'go to Sound' } }] });
	});

	test('goAway, a resumption handle, a cancellation and usage are read; an unresumable handle is not', () => {
		const events = readServerMessage(JSON.stringify({ goAway: { timeLeft: '5s' }, sessionResumptionUpdate: { newHandle: 'h1', resumable: true }, toolCallCancellation: { ids: ['c1'] }, usageMetadata: { promptTokenCount: 3 } }));
		expect(events).toEqual([{ type: 'tool_cancel', ids: ['c1'] }, { type: 'go_away', time_left: '5s' }, { type: 'resume_handle', handle: 'h1' }, { type: 'usage', usage: { promptTokenCount: 3 } }]);
		expect(readServerMessage(JSON.stringify({ sessionResumptionUpdate: { newHandle: 'h2', resumable: false } }))).toEqual([]);
		expect(readServerMessage('not json')).toEqual([]);
		expect(durationMs('2.5s')).toBe(2500);
		expect(durationMs(null)).toBeNull();
	});
});

describe('Gemini Live: usage and price', () => {
	test('tokens split by modality; what the details leave out counts as text', () => {
		const totals = addUsage(noTokens(), {
			promptTokenCount: 1100, responseTokenCount: 600,
			promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 800 }, { modality: 'IMAGE', tokenCount: 200 }],
			responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 500 }]
		});
		expect(totals).toEqual({ text_in: 100, audio_in: 800, image_in: 200, text_out: 100, audio_out: 500 });
		expect(addUsage(totals, null)).toEqual(totals);
	});

	test('a minute of talking each way costs about the published per-minute rates', () => {
		// 25 tokens a second: a minute is 1500 tokens.
		const usd = geminiLiveCost({ audio_in: 1500, audio_out: 1500 });
		expect(usd).toBeCloseTo(0.0045 + 0.018, 4);
		expect(geminiLiveCost(null)).toBe(0);
	});

	test('totals only grow', () => {
		expect(maxTokens({ text_in: 5, audio_out: 1 }, { text_in: 3, audio_out: 9 })).toEqual({ text_in: 5, audio_in: 0, image_in: 0, text_out: 0, audio_out: 9 });
	});
});

describe('Gemini Live: messages and audio', () => {
	test('the setup locks the model, the tools, transcripts, compression and resumption', () => {
		const { setup } = geminiSetup({ instructions: 'Be brief.', handle: 'h1' });
		expect(setup.model).toBe(`models/${GEMINI_LIVE_MODEL}`);
		expect(setup.generationConfig.responseModalities).toEqual(['AUDIO']);
		expect(setup.systemInstruction.parts[0].text).toBe('Be brief.');
		expect(setup.sessionResumption).toEqual({ handle: 'h1' });
		expect(setup.contextWindowCompression).toEqual({ slidingWindow: {} });
		expect(GEMINI_LIVE_TOOLS[0].functionDeclarations.map((tool) => tool.name)).toEqual(['app', 'watch', 'ask_council']);
		expect(geminiSetup({ instructions: '' }).setup.sessionResumption).toEqual({});
	});

	test('a tool answer matches its call by id', () => {
		expect(toolResponse('c1', 'app', 'Done.')).toEqual({ toolResponse: { functionResponses: [{ id: 'c1', name: 'app', response: { result: 'Done.' }, scheduling: 'WHEN_IDLE' }] } });
	});

	test('48 kHz mic samples become 16 kHz PCM and come back near enough', () => {
		const samples = new Float32Array(480).map((_, i) => Math.sin(i / 20) * 0.5);
		const pcm = toPcm16(samples, 48_000);
		expect(pcm.length).toBe(160 * 2);
		const back = fromPcm16(fromBase64(toBase64(pcm)));
		expect(back.length).toBe(160);
		expect(Math.abs(back[50] - samples[151])).toBeLessThan(0.05);
		expect(toPcm16(new Float32Array([2, -2]), 16_000)).toEqual(new Uint8Array([0xff, 0x7f, 0x00, 0x80]));
	});
});

import { liveInstructions } from '../../src/lib/server/live-chat';
test('a prompt read with CRLF line ends (a Windows checkout) still drops its header', () => {
	const out = liveInstructions('# Head {{show}}\r\n\r\n---\r\n\r\nShow: {{show}}.\r\n', { show: 'BLR', project: 'TR130', stage: 'Cut', screen_context: '' });
	expect(out).toBe('Show: BLR.\n');
});

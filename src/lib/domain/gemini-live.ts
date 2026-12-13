/**
 * Gemini Live (R&D, 2026-12-11): the second voice a Live chat can use. The pure parts shared by the server and the
 * browser: the model and its price, the setup message, the three tools, reading the server's messages, the token
 * usage, and the PCM audio the socket carries.
 *
 * Why it exists: GPT-Live (ADR 0014) can't see, and every move or look goes through a hand-over to a second model.
 * Gemini Live takes the player's frames (up to one a second), calls tools itself while it keeps talking, and answers
 * in about 0.4 s (Google, 2026-12-02). The writing still goes to the Agent in the background through the `app` tool.
 *
 * Protocol (Gemini API Live reference, read 2026-12-11): one WebSocket; the first client message is `setup`; audio
 * goes up as 16 kHz 16-bit PCM in `realtimeInput.audio`, frames as JPEG in `realtimeInput.video`; audio comes back as
 * 24 kHz PCM in `serverContent.modelTurn.parts[].inlineData`; tool calls arrive as `toolCall.functionCalls` and are
 * answered with `toolResponse.functionResponses` matched by id. The browser connects with a short-lived token the
 * server mints (`v1beta/auth_tokens`), so the key never leaves the server.
 */

/** Gemini 4 Live: preview in the Live API since 2026-12-02. */
export const GEMINI_LIVE_MODEL = 'gemini-4-live';
/** One of Gemini's preset voices. */
export const GEMINI_LIVE_VOICE = 'Puck';
/** The constrained endpoint an ephemeral token opens (the token goes in `access_token`). */
export const GEMINI_LIVE_WS = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
export const GEMINI_INPUT_RATE = 16_000;
export const GEMINI_OUTPUT_RATE = 24_000;
/** Frames: at most one a second (Live API limit), no wider than this. */
export const GEMINI_FRAME_MS = 1000;
export const GEMINI_FRAME_WIDTH = 768;
/** A watch with no new word from either side stops by itself after this long, so frames never run on unheard. */
export const GEMINI_WATCH_MAX_MS = 60_000;

/** Paid-tier price, USD per million tokens (Gemini API pricing page, read 2026-12-11; same for 4 Live and 3.8 Live). */
export const GEMINI_LIVE_PRICE = { text_in: 0.75, audio_in: 3, image_in: 1, text_out: 4.5, audio_out: 12 } as const;
export const GEMINI_LIVE_PRICE_TEXT = 'Gemini Live costs about $0.005 a minute to listen, $0.018 a minute to talk and $0.002 a minute to watch';

export type GeminiTokens = { text_in: number; audio_in: number; image_in: number; text_out: number; audio_out: number };
export const noTokens = (): GeminiTokens => ({ text_in: 0, audio_in: 0, image_in: 0, text_out: 0, audio_out: 0 });

const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);

/** One session's cost from its token totals. */
export function geminiLiveCost(tokens: Partial<GeminiTokens> | null | undefined): number {
	if (!tokens) return 0;
	return (Object.keys(GEMINI_LIVE_PRICE) as Array<keyof GeminiTokens>).reduce((sum, key) => sum + count(tokens[key]) * GEMINI_LIVE_PRICE[key], 0) / 1_000_000;
}

type ModalityCount = { modality?: string; tokenCount?: number };

/**
 * Adds one message's `usageMetadata` to the running totals. Tokens are split by modality where the details say so;
 * whatever the details leave unexplained is counted as text (the cheapest rate, so a total is never overstated).
 */
export function addUsage(totals: GeminiTokens, usage: unknown): GeminiTokens {
	const meta = usage as { promptTokenCount?: number; responseTokenCount?: number; promptTokensDetails?: ModalityCount[]; responseTokensDetails?: ModalityCount[] } | null;
	if (!meta || typeof meta !== 'object') return totals;
	const next = { ...totals };
	const split = (details: ModalityCount[] | undefined, total: number, side: 'in' | 'out') => {
		let explained = 0;
		for (const detail of Array.isArray(details) ? details : []) {
			const tokens = count(detail?.tokenCount);
			explained += tokens;
			const modality = String(detail?.modality ?? '').toUpperCase();
			const key = side === 'in'
				? (modality === 'AUDIO' ? 'audio_in' : modality === 'IMAGE' || modality === 'VIDEO' ? 'image_in' : 'text_in')
				: (modality === 'AUDIO' ? 'audio_out' : 'text_out');
			next[key] += tokens;
		}
		next[side === 'in' ? 'text_in' : 'text_out'] += Math.max(0, count(total) - explained);
	};
	split(meta.promptTokensDetails, count(meta.promptTokenCount), 'in');
	split(meta.responseTokensDetails, count(meta.responseTokenCount), 'out');
	return next;
}

/** Each count only grows: the larger of two totals, key by key (a late or repeated report can't lower one). */
export function maxTokens(a: Partial<GeminiTokens>, b: Partial<GeminiTokens>): GeminiTokens {
	const out = noTokens();
	for (const key of Object.keys(out) as Array<keyof GeminiTokens>) out[key] = Math.max(count(a[key]), count(b[key]));
	return out;
}

// --- The tools --------------------------------------------------------------------------------------------------

export type GeminiToolName = 'app' | 'watch' | 'ask_council';

/** The three tools the voice has (see `prompts/gemini-live.md`). */
export const GEMINI_LIVE_TOOLS = [{
	functionDeclarations: [
		{
			name: 'app',
			description: 'Do anything in Creative Studio Pro: every move (play, pause, seek, go to a stage or a Cut step, open a shot by code, select a take, mark a pick, open Score takes or Build mix, undo) and every piece of work (pitch loglines, write story or shot prompts, write or revise a Suno score, answer about the Editor\'s notes, find a better cut point). Pass the operator\'s ask in their own words. Moves happen at once; writing runs in the background on the Agent. Answers what happened.',
			behavior: 'NON_BLOCKING',
			parameters: { type: 'OBJECT', properties: { request: { type: 'STRING', description: 'The operator\'s ask, in their own words.' } }, required: ['request'] }
		},
		{
			name: 'watch',
			description: 'Turn the player\'s picture on or off. On: a frame about once a second (with the shot code, frame number and any marks the operator draws). Turn it off when the look is done.',
			parameters: { type: 'OBJECT', properties: { on: { type: 'BOOLEAN' } }, required: ['on'] }
		},
		{
			name: 'ask_council',
			description: 'Have the council (Gemini Pro watching the locked cut, GPT and Claude from stills) judge the locked version of the cut on screen and agree a verdict. Takes a minute or two. Pass the operator\'s question in their words, or leave it empty for a general look.',
			behavior: 'NON_BLOCKING',
			parameters: { type: 'OBJECT', properties: { question: { type: 'STRING' } } }
		}
	]
}] as const;

/** The first message on the socket. `handle` resumes an earlier session after a reconnect. */
export function geminiSetup(input: { instructions: string; voice?: string; handle?: string | null; model?: string }) {
	return {
		setup: {
			model: `models/${input.model ?? GEMINI_LIVE_MODEL}`,
			generationConfig: {
				responseModalities: ['AUDIO'],
				speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: input.voice ?? GEMINI_LIVE_VOICE } } },
				// Gemini 4 Live runs non-blocking tools reliably only at the minimal thinking level (reports read 2026-12-11);
				// 3.8 Live takes no thinking level at all.
				...((input.model ?? GEMINI_LIVE_MODEL) === 'gemini-4-live' ? { thinkingConfig: { thinkingLevel: 'MINIMAL' } } : {})
			},
			systemInstruction: { parts: [{ text: input.instructions }] },
			tools: GEMINI_LIVE_TOOLS,
			inputAudioTranscription: {},
			outputAudioTranscription: {},
			// Sessions with video stop at 2 minutes and connections at about 10 without these: the window slides, and a
			// resumption handle lets the app reconnect to the same conversation.
			contextWindowCompression: { slidingWindow: {} },
			sessionResumption: input.handle ? { handle: input.handle } : {}
		}
	};
}

/** The answer to one tool call. `WHEN_IDLE` lets the voice finish its sentence before it speaks the result. */
export function toolResponse(id: string, name: string, result: string, scheduling: 'INTERRUPT' | 'WHEN_IDLE' | 'SILENT' = 'WHEN_IDLE') {
	return { toolResponse: { functionResponses: [{ id, name, response: { result }, scheduling }] } };
}

export const audioMessage = (base64: string) => ({ realtimeInput: { audio: { data: base64, mimeType: `audio/pcm;rate=${GEMINI_INPUT_RATE}` } } });
export const frameMessage = (base64: string) => ({ realtimeInput: { video: { data: base64, mimeType: 'image/jpeg' } } });
/** A line of text the voice reads as context (what's on screen now, an edit pass that ended). */
export const textMessage = (text: string) => ({ realtimeInput: { text } });

// --- Reading the server ------------------------------------------------------------------------------------------

export type GeminiCall = { id: string; name: string; args: Record<string, unknown> };
export type GeminiEvent =
	| { type: 'ready' }
	| { type: 'audio'; data: string }
	| { type: 'interrupted' }
	| { type: 'turn_complete' }
	| { type: 'heard'; text: string }
	| { type: 'said'; text: string }
	| { type: 'tool_calls'; calls: GeminiCall[] }
	| { type: 'tool_cancel'; ids: string[] }
	| { type: 'go_away'; time_left: string | null }
	| { type: 'resume_handle'; handle: string }
	| { type: 'usage'; usage: unknown }
	| { type: 'error'; message: string };

/** One server message (JSON text) as the events the app acts on, in order. Junk reads as nothing. */
export function readServerMessage(raw: string): GeminiEvent[] {
	let message: Record<string, any>;
	try { message = JSON.parse(raw); } catch { return []; }
	if (!message || typeof message !== 'object') return [];
	const events: GeminiEvent[] = [];
	if (message.setupComplete) events.push({ type: 'ready' });
	const content = message.serverContent;
	if (content && typeof content === 'object') {
		if (typeof content.inputTranscription?.text === 'string' && content.inputTranscription.text) events.push({ type: 'heard', text: content.inputTranscription.text });
		for (const part of Array.isArray(content.modelTurn?.parts) ? content.modelTurn.parts : []) {
			const inline = part?.inlineData;
			if (typeof inline?.data === 'string' && String(inline.mimeType ?? '').startsWith('audio/')) events.push({ type: 'audio', data: inline.data });
		}
		if (typeof content.outputTranscription?.text === 'string' && content.outputTranscription.text) events.push({ type: 'said', text: content.outputTranscription.text });
		if (content.interrupted) events.push({ type: 'interrupted' });
		if (content.turnComplete) events.push({ type: 'turn_complete' });
	}
	const calls = message.toolCall?.functionCalls;
	if (Array.isArray(calls)) {
		const read = calls.filter((call) => typeof call?.id === 'string' && typeof call?.name === 'string')
			.map((call): GeminiCall => ({ id: call.id, name: call.name, args: call.args && typeof call.args === 'object' ? call.args : {} }));
		if (read.length) events.push({ type: 'tool_calls', calls: read });
	}
	if (Array.isArray(message.toolCallCancellation?.ids)) events.push({ type: 'tool_cancel', ids: message.toolCallCancellation.ids.filter((id: unknown) => typeof id === 'string') });
	if (message.goAway) events.push({ type: 'go_away', time_left: typeof message.goAway.timeLeft === 'string' ? message.goAway.timeLeft : null });
	const update = message.sessionResumptionUpdate;
	if (update?.resumable && typeof update.newHandle === 'string' && update.newHandle) events.push({ type: 'resume_handle', handle: update.newHandle });
	if (message.usageMetadata) events.push({ type: 'usage', usage: message.usageMetadata });
	if (message.error) events.push({ type: 'error', message: String(message.error?.message ?? message.error) });
	return events;
}

// --- Audio ------------------------------------------------------------------------------------------------------

/** Microphone samples (any rate) down to 16 kHz 16-bit little-endian PCM, averaging each step so it doesn't alias. */
export function toPcm16(samples: Float32Array, fromRate: number, toRate = GEMINI_INPUT_RATE): Uint8Array {
	const ratio = fromRate / toRate;
	const length = Math.max(0, Math.floor(samples.length / ratio));
	const out = new DataView(new ArrayBuffer(length * 2));
	for (let i = 0; i < length; i++) {
		const start = Math.floor(i * ratio);
		const end = Math.max(start + 1, Math.min(samples.length, Math.floor((i + 1) * ratio)));
		let sum = 0;
		for (let j = start; j < end; j++) sum += samples[j];
		const value = Math.max(-1, Math.min(1, sum / (end - start)));
		out.setInt16(i * 2, value < 0 ? value * 0x8000 : value * 0x7fff, true);
	}
	return new Uint8Array(out.buffer);
}

/** 16-bit little-endian PCM bytes to samples from -1 to 1. */
export function fromPcm16(bytes: Uint8Array): Float32Array<ArrayBuffer> {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const out = new Float32Array(Math.floor(bytes.byteLength / 2));
	for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true) / 0x8000;
	return out;
}

export function toBase64(bytes: Uint8Array): string {
	let binary = '';
	for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binary);
}

export function fromBase64(text: string): Uint8Array {
	const binary = atob(text);
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
	return out;
}

/** "2.5s" → 2500 ms (goAway's timeLeft), or null. */
export function durationMs(text: string | null | undefined): number | null {
	const match = /^(\d+(?:\.\d+)?)s$/.exec(String(text ?? '').trim());
	return match ? Math.round(Number(match[1]) * 1000) : null;
}

/** A tool's answer when the app failed: plain words the voice can say. */
export const toolFailure = (what: string, why: string) => `The app couldn't ${what}: ${why}. Say so plainly in a line.`;

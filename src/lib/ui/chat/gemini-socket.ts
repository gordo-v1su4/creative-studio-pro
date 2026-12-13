import {
	GEMINI_OUTPUT_RATE, audioMessage, frameMessage, fromBase64, fromPcm16, geminiSetup, readServerMessage, textMessage,
	toBase64, toPcm16, toolResponse, type GeminiEvent
} from '$lib/domain/gemini-live';

/**
 * Gemini Live in the browser (R&D, 2026-12-11): the socket and the sound. One instance is one call.
 *
 * - **Socket.** `open` connects to Google's constrained endpoint with the server's short-lived token and sends the
 *   setup. Google ends each connection after about ten minutes (with `goAway` first); `resume` opens a new one with
 *   the last resumption handle, so the conversation carries on. The token stays valid for that.
 * - **Microphone.** An AudioWorklet hands the mic's samples over; they go up as 16 kHz 16-bit PCM every 100 ms.
 * - **Speaker.** The voice's 24 kHz PCM is queued back to back on an AudioContext; `interrupted` (the operator talked
 *   over it) drops what is queued, so it stops at once.
 *
 * Nothing here knows the app: events go to `onEvent`, and the caller answers tools and sends frames.
 */

const WORKLET = `
class CspMic extends AudioWorkletProcessor {
	process(inputs) {
		const channel = inputs[0] && inputs[0][0];
		if (channel && channel.length) this.port.postMessage(channel.slice(0));
		return true;
	}
}
registerProcessor('csp-mic', CspMic);
`;

/** How much mic audio is gathered before it goes up. */
const SEND_EVERY_MS = 100;

export type SocketHandlers = {
	onEvent: (event: GeminiEvent) => void;
	/** The socket closed. `planned`: we closed it (off, or a resume). */
	onClose: (info: { code: number; reason: string; planned: boolean }) => void;
};

export class GeminiSocket {
	private ws: WebSocket | null = null;
	private planned = false;
	private micContext: AudioContext | null = null;
	private micNode: AudioWorkletNode | null = null;
	private micSource: MediaStreamAudioSourceNode | null = null;
	private pending: Float32Array[] = [];
	private pendingLength = 0;
	private sendTimer: ReturnType<typeof setInterval> | null = null;
	private speaker: AudioContext | null = null;
	private playing = new Set<AudioBufferSourceNode>();
	private playAt = 0;
	/** The newest resumption handle Google gave. */
	handle: string | null = null;
	/** True while the voice's audio is still playing (so the call isn't quiet). */
	get speaking(): boolean { return this.playing.size > 0; }

	constructor(
		private readonly url: string,
		private readonly token: string,
		private readonly instructions: string,
		private readonly voice: string,
		private readonly model: string,
		private readonly handlers: SocketHandlers
	) {}

	/** Connects and sends the setup; resolves once Google says the setup is complete. */
	open(timeoutMs = 15_000): Promise<void> {
		return new Promise((resolve, reject) => {
			const ws = new WebSocket(`${this.url}?access_token=${encodeURIComponent(this.token)}`);
			this.ws = ws;
			this.planned = false;
			let ready = false;
			const timer = setTimeout(() => { if (!ready) { reject(new Error('Gemini Live did not answer in time')); this.planned = true; ws.close(); } }, timeoutMs);
			ws.addEventListener('open', () => ws.send(JSON.stringify(geminiSetup({ instructions: this.instructions, voice: this.voice, model: this.model, handle: this.handle }))));
			ws.addEventListener('message', async (message) => {
				const text = typeof message.data === 'string' ? message.data : await (message.data as Blob).text();
				for (const event of readServerMessage(text)) {
					if (event.type === 'ready' && !ready) { ready = true; clearTimeout(timer); resolve(); }
					if (event.type === 'resume_handle') this.handle = event.handle;
					if (event.type === 'audio') this.play(event.data);
					if (event.type === 'interrupted') this.hush();
					this.handlers.onEvent(event);
				}
			});
			ws.addEventListener('close', (event) => {
				clearTimeout(timer);
				if (this.ws !== ws) return;
				if (!ready) reject(new Error(event.reason || `Gemini Live closed the connection (${event.code})`));
				this.handlers.onClose({ code: event.code, reason: event.reason, planned: this.planned });
			});
		});
	}

	/** A new connection to the same conversation (after `goAway`, or a dropped socket). */
	async resume(): Promise<void> {
		const old = this.ws;
		this.planned = true;
		this.ws = null;
		old?.close();
		await this.open();
	}

	/** Starts sending the microphone. */
	async listen(mic: MediaStream): Promise<void> {
		const context = new AudioContext();
		const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
		try { await context.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
		const source = context.createMediaStreamSource(mic);
		const node = new AudioWorkletNode(context, 'csp-mic');
		node.port.onmessage = (message) => { const chunk = message.data as Float32Array; this.pending.push(chunk); this.pendingLength += chunk.length; };
		source.connect(node);
		this.micContext = context; this.micSource = source; this.micNode = node;
		this.sendTimer = setInterval(() => this.flushMic(), SEND_EVERY_MS);
	}

	private flushMic() {
		if (!this.pendingLength || !this.micContext) return;
		const joined = new Float32Array(this.pendingLength);
		let at = 0;
		for (const chunk of this.pending) { joined.set(chunk, at); at += chunk.length; }
		this.pending = []; this.pendingLength = 0;
		this.send(audioMessage(toBase64(toPcm16(joined, this.micContext.sampleRate))));
	}

	private play(base64: string) {
		const speaker = (this.speaker ??= new AudioContext({ sampleRate: GEMINI_OUTPUT_RATE }));
		void speaker.resume();
		const samples = fromPcm16(fromBase64(base64));
		if (!samples.length) return;
		const buffer = speaker.createBuffer(1, samples.length, GEMINI_OUTPUT_RATE);
		buffer.copyToChannel(samples, 0);
		const node = speaker.createBufferSource();
		node.buffer = buffer;
		node.connect(speaker.destination);
		const at = Math.max(speaker.currentTime + 0.02, this.playAt);
		node.start(at);
		this.playAt = at + buffer.duration;
		this.playing.add(node);
		node.onended = () => this.playing.delete(node);
	}

	/** Stops the voice mid-word (the operator talked over it). */
	hush() {
		for (const node of this.playing) { try { node.stop(); } catch { /* already ended */ } }
		this.playing.clear();
		this.playAt = 0;
	}

	send(message: object) {
		if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
	}
	sendFrame(base64Jpeg: string) { this.send(frameMessage(base64Jpeg)); }
	sendText(text: string) { this.send(textMessage(text)); }
	answer(id: string, name: string, result: string, scheduling?: 'INTERRUPT' | 'WHEN_IDLE' | 'SILENT') { this.send(toolResponse(id, name, result, scheduling)); }

	/** Ends the call: the socket, the microphone pipe and the speaker. The caller stops the mic's tracks. */
	close() {
		this.planned = true;
		if (this.sendTimer) clearInterval(this.sendTimer);
		this.sendTimer = null;
		this.micNode?.port.close();
		this.micSource?.disconnect();
		this.micNode?.disconnect();
		void this.micContext?.close().catch(() => {});
		this.hush();
		void this.speaker?.close().catch(() => {});
		this.micContext = this.speaker = null; this.micNode = null; this.micSource = null;
		const ws = this.ws;
		this.ws = null;
		ws?.close(1000);
	}
}

import { LiveTranscript, isQuiet, usageOf, type LiveUsage } from '$lib/domain/live-chat';
import { screenNow } from '$lib/ui/screen-now.svelte';

/**
 * Live chat in the browser (ADR 0014, ticket 6 #93 / V1S-571). One call at a time:
 *
 * on → microphone, RTCPeerConnection with the mic track and the `oai-events` data channel, the offer (after ICE
 * gathering) to our session route, OpenAI's answer back, then `session.started`. Audio goes straight between this
 * browser and OpenAI; the key stays on the server.
 *
 * off → `session.close`, wait for `session.closed` (up to 15 s), then the microphone and the connection are released.
 * The button, two quiet minutes, a failed connection or leaving the page all turn it off.
 *
 * While on: both sides' speech is saved into the project's conversation as spoken turns, and GPT-Live's usage goes
 * to the server's cost ledger, which answers "this chat" and "today".
 */
export type LiveState = 'off' | 'connecting' | 'on' | 'closing';
type Status = { available: boolean; today_usd: number; daily_warn_usd: number };

const CLOSE_WAIT_MS = 15_000;
const SAVE_AFTER_MS = 1500;
const QUIET_CHECK_MS = 5000;

class LiveChat {
	available = $state(false);
	state = $state<LiveState>('off');
	chatUsd = $state(0);
	todayUsd = $state(0);
	warnUsd = $state(2);
	error = $state<string | null>(null);
	/** Why the last call ended, shown until the next one starts. */
	ended = $state<string | null>(null);
	/** Goes up each time spoken turns are saved, so the open chat reloads its thread. */
	savedTurns = $state(0);
	projectId = $state<string | null>(null);

	private pc: RTCPeerConnection | null = null;
	private channel: RTCDataChannel | null = null;
	private mic: MediaStream | null = null;
	private audio: HTMLAudioElement | null = null;
	private sessionId: string | null = null;
	private threadId: string | null = null;
	private transcript: LiveTranscript | null = null;
	private lastSpeechAt = 0;
	private quietTimer: ReturnType<typeof setInterval> | null = null;
	private saveTimer: ReturnType<typeof setTimeout> | null = null;
	private closed: (() => void) | null = null;
	private loaded = false;

	get warning() { return this.todayUsd >= this.warnUsd && this.warnUsd > 0; }

	/** Whether Live chat is offered (the server has the key) and today's total. Read once; cheap. */
	async load(force = false) {
		if (this.loaded && !force) return;
		this.loaded = true;
		const result = await fetch('/api/live-chat').then((r) => r.json()).catch(() => null) as { ok: boolean; data?: Status } | null;
		if (!result?.ok || !result.data) return;
		this.available = result.data.available;
		this.todayUsd = result.data.today_usd;
		this.warnUsd = result.data.daily_warn_usd;
	}

	toggle(projectId: string) {
		if (this.state === 'off') void this.start(projectId);
		else if (this.state === 'on' || this.state === 'connecting') void this.stop('Turned off');
	}

	async start(projectId: string) {
		if (this.state !== 'off') return;
		this.state = 'connecting';
		this.error = null;
		this.ended = null;
		this.chatUsd = 0;
		this.projectId = projectId;
		try {
			this.mic = await navigator.mediaDevices.getUserMedia({ audio: true });
			const pc = (this.pc = new RTCPeerConnection());
			this.audio = new Audio();
			this.audio.autoplay = true;
			pc.addEventListener('track', (event) => { if (this.audio) { this.audio.srcObject = new MediaStream([event.track]); void this.audio.play().catch(() => {}); } });
			pc.addEventListener('connectionstatechange', () => {
				if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') void this.stop('The connection dropped');
			});
			for (const track of this.mic.getAudioTracks()) pc.addTrack(track, this.mic);
			const channel = (this.channel = pc.createDataChannel('oai-events'));
			channel.addEventListener('message', (message) => this.onEvent(message.data));
			channel.addEventListener('close', () => { if (this.state === 'on') void this.stop('The call ended'); });

			await pc.setLocalDescription(await pc.createOffer());
			await iceGathered(pc);
			const response = await fetch(`/api/projects/${projectId}/live-chat`, {
				method: 'POST', headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ sdp: pc.localDescription?.sdp, screen: screenNow.payload() })
			});
			const result = await response.json().catch(() => null) as { ok: boolean; data?: { session_id: string; sdp: string; thread_id: string; today_usd: number }; error?: { message: string } } | null;
			if (!result?.ok || !result.data) throw new Error(result?.error?.message ?? `Live chat could not start (${response.status})`);
			if (this.state !== 'connecting') return; // turned off while connecting
			this.sessionId = result.data.session_id;
			this.threadId = result.data.thread_id;
			this.todayUsd = result.data.today_usd;
			this.transcript = new LiveTranscript(`live-${result.data.session_id}`);
			await pc.setRemoteDescription({ type: 'answer', sdp: result.data.sdp });
		} catch (cause) {
			const message = cause instanceof Error ? cause.message : String(cause);
			this.error = (cause as { name?: string })?.name === 'NotAllowedError' ? 'Microphone permission was denied' : message;
			this.release();
		}
	}

	/** Ends the call: `session.close`, then up to 15 s for `session.closed`, then everything is released. */
	async stop(reason: string) {
		if (this.state === 'off' || this.state === 'closing') return;
		const wasOn = this.state === 'on';
		this.state = 'closing';
		this.ended = reason;
		if (wasOn && this.channel?.readyState === 'open') {
			await new Promise<void>((resolve) => {
				const timer = setTimeout(resolve, CLOSE_WAIT_MS);
				this.closed = () => { clearTimeout(timer); resolve(); };
				this.send({ type: 'session.close', event_id: `csp_close_${Date.now()}` });
			});
		}
		await this.saveTurns();
		this.release();
	}

	private release() {
		if (this.quietTimer) clearInterval(this.quietTimer);
		if (this.saveTimer) clearTimeout(this.saveTimer);
		this.quietTimer = this.saveTimer = null;
		this.closed = null;
		this.mic?.getTracks().forEach((track) => track.stop());
		this.channel?.close();
		this.pc?.close();
		if (this.audio) this.audio.srcObject = null;
		this.mic = this.pc = this.channel = this.audio = null;
		this.sessionId = this.threadId = null;
		this.transcript = null;
		this.state = 'off';
	}

	private send(event: Record<string, unknown>) {
		if (this.channel?.readyState === 'open') this.channel.send(JSON.stringify(event));
	}

	private onEvent(data: unknown) {
		let event: { type?: string; delegation?: { id?: string } };
		try { event = JSON.parse(String(data)); } catch { return; }
		switch (event.type) {
			case 'session.started':
				this.state = 'on';
				this.lastSpeechAt = Date.now();
				this.quietTimer = setInterval(() => { if (isQuiet(this.lastSpeechAt, Date.now())) void this.stop('Two quiet minutes'); }, QUIET_CHECK_MS);
				return;
			case 'session.delegation.created':
				// Ticket 7 hands this to the Agent. Until then the voice says, honestly, that it can't yet.
				if (event.delegation?.id) this.send({
					type: 'session.commentary.append', event_id: `csp_${Date.now()}`, delegation_id: event.delegation.id,
					content: "The Agent can't take work from Live chat yet; that is coming next. Nothing landed on screen. Tell the operator in a few words, and that they can type it to the Agent for now."
				});
				return;
			case 'session.usage.updated':
				void this.reportUsage(usageOf(event), false);
				return;
			case 'session.closed':
				void this.reportUsage(usageOf(event), true);
				this.closed?.();
				if (this.state === 'on') void this.stop('The call ended');
				return;
			case 'error':
				this.error = (event as { error?: { message?: string } }).error?.message ?? 'GPT-Live reported an error';
				return;
		}
		if (this.transcript?.add(event)) {
			this.lastSpeechAt = Date.now();
			if (!this.saveTimer) this.saveTimer = setTimeout(() => { this.saveTimer = null; void this.saveTurns(); }, SAVE_AFTER_MS);
		}
	}

	private async reportUsage(usage: LiveUsage | null, closed: boolean) {
		if (!usage || !this.sessionId) return;
		const result = await fetch('/api/live-chat/usage', {
			method: 'POST', headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ session_id: this.sessionId, usage, closed })
		}).then((r) => r.json()).catch(() => null) as { ok: boolean; data?: { chat_usd: number; today_usd: number } } | null;
		if (!result?.ok || !result.data) return;
		this.chatUsd = result.data.chat_usd;
		this.todayUsd = result.data.today_usd;
	}

	private async saveTurns() {
		const turns = this.transcript?.takeChanged() ?? [];
		if (!turns.length || !this.threadId || !this.projectId) return;
		const response = await fetch(`/api/projects/${this.projectId}/live-chat/turns`, {
			method: 'POST', headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ thread_id: this.threadId, turns: turns.map(({ id, role, text }) => ({ id, role, text })) })
		}).catch(() => null);
		if (response?.ok) this.savedTurns += 1;
		else this.error = 'Spoken turns could not be saved';
	}
}

/** Waits for ICE gathering to finish (the offer then carries every candidate), at most 10 s. */
function iceGathered(pc: RTCPeerConnection) {
	return new Promise<void>((resolve) => {
		if (pc.iceGatheringState === 'complete') return resolve();
		const done = () => { if (pc.iceGatheringState === 'complete') { pc.removeEventListener('icegatheringstatechange', done); resolve(); } };
		pc.addEventListener('icegatheringstatechange', done);
		setTimeout(resolve, 10_000);
	});
}

export const liveChat = new LiveChat();

if (typeof window !== 'undefined') window.addEventListener('pagehide', () => { void liveChat.stop('Left the page'); });

import { readFile, stat } from 'node:fs/promises';

/**
 * The Gemini API (ADR 0015), as the Editor uses it: one `generateContent` call with a video, JSON back. A small video
 * goes inline; a bigger one is uploaded through the Files API first and deleted after. Server-side only.
 */

const BASE = 'https://generativelanguage.googleapis.com';
/** Inline requests are capped near 20 MB; above this the video goes up through the Files API. */
const INLINE_MAX = 14 * 1024 * 1024;

export type GeminiRequest = {
	model: string;
	system: string;
	text: string;
	/** The cut, as one mp4 (inline, or through the Files API when big). None for a text-only question (E10). */
	video?: string;
	/** Short low-res clips, each after a text label (E7: the other takes of a flagged shot). Always inline. */
	clips?: Array<{ label: string; file: string }>;
	/** JSON back in this shape; absent: plain text back. */
	responseJsonSchema?: unknown;
	mediaResolution?: 'MEDIA_RESOLUTION_LOW' | 'MEDIA_RESOLUTION_MEDIUM' | 'MEDIA_RESOLUTION_HIGH';
};
export type GeminiUsage = { input_tokens: number; output_tokens: number; thought_tokens: number };
export type GeminiReply = { text: string; usage: GeminiUsage; finish: string | null; body: unknown };
export type GeminiClient = { generate: (request: GeminiRequest, signal?: AbortSignal) => Promise<GeminiReply> };

export class GeminiError extends Error {}

type Fetch = typeof fetch;

/** The body sent to `generateContent` (kept apart so the recording and the tests see exactly what goes). */
export function geminiBody(request: GeminiRequest, video: { inline: string } | { uri: string } | null, clips: Array<{ label: string; inline: string }> = []) {
	return {
		systemInstruction: { parts: [{ text: request.system }] },
		contents: [{
			role: 'user',
			parts: [
				...(video ? ['inline' in video ? { inlineData: { mimeType: 'video/mp4', data: video.inline } } : { fileData: { mimeType: 'video/mp4', fileUri: video.uri } }] : []),
				...clips.flatMap((clip) => [{ text: clip.label }, { inlineData: { mimeType: 'video/mp4', data: clip.inline } }]),
				{ text: request.text }
			]
		}],
		generationConfig: {
			...(request.responseJsonSchema ? { responseMimeType: 'application/json', responseJsonSchema: request.responseJsonSchema } : {}),
			mediaResolution: request.mediaResolution ?? 'MEDIA_RESOLUTION_HIGH',
			thinkingConfig: { thinkingLevel: 'high' }
		}
	};
}

/** Usage from a reply: everything sent counts as input; the answer and its thinking count as output. */
export function geminiUsage(body: { usageMetadata?: Record<string, number> }): GeminiUsage {
	const meta = body.usageMetadata ?? {};
	const thought = meta.thoughtsTokenCount ?? 0;
	return { input_tokens: meta.promptTokenCount ?? 0, output_tokens: (meta.candidatesTokenCount ?? 0) + thought, thought_tokens: thought };
}

export function createGeminiClient(apiKey: string, fetcher: Fetch = fetch): GeminiClient {
	const headers = { 'x-goog-api-key': apiKey };
	const failed = async (response: Response, what: string) => {
		const text = await response.text().catch(() => '');
		let message = text.slice(0, 300);
		try { message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? message; } catch { /* plain text */ }
		return new GeminiError(`${what} failed (${response.status}): ${message}`);
	};

	async function upload(file: string, size: number, signal?: AbortSignal): Promise<{ uri: string; name: string }> {
		const start = await fetcher(`${BASE}/upload/v1beta/files`, {
			method: 'POST', signal,
			headers: { ...headers, 'X-Goog-Upload-Protocol': 'resumable', 'X-Goog-Upload-Command': 'start', 'X-Goog-Upload-Header-Content-Length': String(size), 'X-Goog-Upload-Header-Content-Type': 'video/mp4', 'Content-Type': 'application/json' },
			body: JSON.stringify({ file: { display_name: 'edit-pass.mp4' } })
		});
		const url = start.headers.get('x-goog-upload-url');
		if (!start.ok || !url) throw await failed(start, 'Uploading the cut to Gemini');
		const done = await fetcher(url, { method: 'POST', signal, headers: { 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize', 'Content-Length': String(size) }, body: await readFile(file) });
		if (!done.ok) throw await failed(done, 'Uploading the cut to Gemini');
		let info = ((await done.json()) as { file: { uri: string; name: string; state?: string } }).file;
		for (let i = 0; info.state === 'PROCESSING' && i < 60; i += 1) {
			await new Promise((resolve) => setTimeout(resolve, 2_000));
			const poll = await fetcher(`${BASE}/v1beta/${info.name}`, { headers, signal });
			if (!poll.ok) throw await failed(poll, 'Waiting for Gemini to take the cut');
			info = (await poll.json()) as typeof info;
		}
		if (info.state && info.state !== 'ACTIVE') throw new GeminiError(`Gemini could not take the cut (${info.state})`);
		return info;
	}

	return {
		async generate(request, signal) {
			const size = request.video ? (await stat(request.video)).size : 0;
			const uploaded = request.video && size > INLINE_MAX ? await upload(request.video, size, signal) : null;
			try {
				const video = !request.video ? null : uploaded ? { uri: uploaded.uri } : { inline: (await readFile(request.video)).toString('base64') };
				const clips = await Promise.all((request.clips ?? []).map(async (clip) => ({ label: clip.label, inline: (await readFile(clip.file)).toString('base64') })));
				const response = await fetcher(`${BASE}/v1beta/models/${request.model}:generateContent`, {
					method: 'POST', signal, headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(geminiBody(request, video, clips))
				});
				if (!response.ok) throw await failed(response, 'The Editor (Gemini)');
				const body = (await response.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> }; finishReason?: string }>; usageMetadata?: Record<string, number> };
				const candidate = body.candidates?.[0];
				const text = (candidate?.content?.parts ?? []).filter((part) => !part.thought).map((part) => part.text ?? '').join('');
				return { text, usage: geminiUsage(body), finish: candidate?.finishReason ?? null, body };
			} finally {
				// Its own timeout: the ask's signal may already have fired, and a hung clean-up must not hold the reply.
				if (uploaded) await fetcher(`${BASE}/v1beta/${uploaded.name}`, { method: 'DELETE', headers, signal: AbortSignal.timeout(30_000) }).catch(() => undefined);
			}
		}
	};
}

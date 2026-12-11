import { fetchWithHeadersTimeout, MEDIA_HEADERS_TIMEOUT_MS } from './fetch-timeout';
/**
 * The studio store (ADR 0016): this app's own RustFS bucket, where a file not yet in Review Room waits, with its
 * poster, frame strip and playback copy beside it. It goes through the shared media gateway (CSP_MEDIA_GATEWAY_*),
 * which already writes this bucket; there is no app-scoped S3 key. Keys are content-addressed, so a file never moves
 * and an edge-cached copy of a deleted key is still the same bytes. `fetch` is injected so tests run offline.
 */
export interface StudioStoreConfig { gatewayUrl: string; token: string; bucket: string; fetch?: typeof fetch }

export interface StudioStore {
	put(key: string, bytes: Uint8Array, type: string): Promise<void>;
	/** The object, or one byte range of it (`bytes=a-b`); null when there is no such object. */
	read(key: string, range?: string | null): Promise<Response | null>;
	delete(key: string): Promise<void>;
}

export class StudioStoreError extends Error {
	constructor(readonly status: number, message: string) { super(message); }
}

/** `[tests/]media-uploads/YYYY/MM_DD/<sha256>/original.<ext>`; a local test copy writes under `tests/`. */
export function studioStoreKey(input: { sha256: string; ext: string; at: Date; test: boolean }): string {
	if (!/^[0-9a-f]{64}$/.test(input.sha256)) throw new Error('A studio store key needs a sha256 hex digest');
	const ext = input.ext.replace(/^\./, '').toLowerCase();
	if (!/^[a-z0-9]{1,8}$/.test(ext)) throw new Error(`Unusable file extension: ${input.ext}`);
	const pad = (value: number) => String(value).padStart(2, '0');
	const day = `${input.at.getUTCFullYear()}/${pad(input.at.getUTCMonth() + 1)}_${pad(input.at.getUTCDate())}`;
	return `${input.test ? 'tests/' : ''}media-uploads/${day}/${input.sha256}/original.${ext}`;
}

/** The poster, frame strip or playback copy kept beside an original. */
export const besideKey = (key: string, name: 'poster.jpg' | 'strip.jpg' | 'proxy.mp4') => key.slice(0, key.lastIndexOf('/') + 1) + name;

const encodeKey = (key: string) => key.split('/').map(encodeURIComponent).join('/');

export function createStudioStore(config: StudioStoreConfig): StudioStore {
	const call = config.fetch ?? fetch;
	const gateway = config.gatewayUrl.replace(/\/+$/, '');
	const auth = { authorization: `Bearer ${config.token}` };
	const object = (key: string) => `${encodeURIComponent(config.bucket)}/${encodeKey(key)}`;
	return {
		async put(key, bytes, type) {
			const slash = key.lastIndexOf('/');
			const form = new FormData();
			// The gateway keeps the file name as given (preserveFilename) under exactly this folder: the key.
			for (const [field, value] of Object.entries({ userId: 'creative-studio-pro', bucket: config.bucket, folder: key.slice(0, slash), preserveFilename: 'true' })) form.set(field, value);
			form.set('file', new Blob([bytes as BlobPart], { type }), key.slice(slash + 1));
			const response = await call(`${gateway}/upload`, { method: 'POST', headers: auth, body: form, signal: AbortSignal.timeout(300_000) });
			if (!response.ok) throw new StudioStoreError(response.status, `Studio store upload failed (${response.status})`);
			const reply = await response.json() as { objectKey?: string; bucket?: string };
			if (reply.objectKey !== key || reply.bucket !== config.bucket) throw new StudioStoreError(502, `Studio store upload landed at ${reply.bucket}/${reply.objectKey}, not ${config.bucket}/${key}`);
		},
		async read(key, range = null) {
			// The gateway answers 302 to the bucket's public address, which honours Range; fetch follows it.
			// A headers timeout only: the body may be a whole take streamed to a player.
			const response = await fetchWithHeadersTimeout(call, `${gateway}/files/${object(key)}`, { headers: range ? { range } : {} }, MEDIA_HEADERS_TIMEOUT_MS);
			if (response.status === 404 || response.status === 403) { await response.body?.cancel(); return null; }
			if (!response.ok && response.status !== 416) { await response.body?.cancel(); throw new StudioStoreError(response.status, `Studio store read failed (${response.status})`); }
			return response;
		},
		async delete(key) {
			const response = await call(`${gateway}/objects/${object(key)}`, { method: 'DELETE', headers: auth, signal: AbortSignal.timeout(30_000) });
			if (!response.ok) throw new StudioStoreError(response.status, `Studio store delete failed (${response.status})`);
		}
	};
}

import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { auth, UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';

/**
 * Suno through its MCP server (ADR 0018, #130): the app signs in once as an MCP client with the operator's Suno
 * account (OAuth 2.1: dynamic client registration, PKCE S256, refresh tokens) and keeps the sign-in in a private
 * file on the server, like the Higgsfield CLI sign-in (#127). On the App VM that file sits in a bind-mounted folder
 * (`/opt/creative-studio-pro/suno` → `/home/bun/.config/suno`, mode 700, file 600), never in git or the image.
 *
 * Score 1 read the account. Score 2 (#131) adds the spending scopes and exactly two spends, each behind its own method
 * so nothing else can reach them: `audio-create` (a score request, two songs, on the operator's click at the price
 * shown) and `audio-download` with `confirm: true` (a download credit, also on its own click). Reads are a short list.
 */

export const SUNO_MCP_URL = 'https://api.suno.com/mcp';
/** The read scopes, and Score 2's `credits:spend` and `download` (#131). `create:read` is not a Suno scope (2026-12-02). */
export const SUNO_SCOPE = 'api:v0 profile:read library:read offline_access credits:spend download';
/** What a score request needs on top of the read sign-in; a sign-in made before Score 2 lacks them. */
export const SUNO_SPEND_SCOPES = ['credits:spend', 'download'] as const;
/** Tools the app may read with. Anything else is refused before it is sent; the two spends have their own methods. */
export const SUNO_READ_TOOLS = new Set(['account-me', 'account-usage', 'audio-retrieve', 'audio-stems-retrieve', 'library-list']);
export const NEEDS_SPEND_SIGN_IN = 'Connect Suno again to allow score requests (the sign-in was made before they existed)';
export const NEEDS_SIGN_IN = 'Suno needs signing in again';
/** A sign-in not finished within this long is dropped; Connect starts a new one. */
export const SIGN_IN_TTL_MS = 15 * 60 * 1000;
/** How long one request to Suno may take before it is given up, so a hung request never blocks every later step. */
export const SUNO_FETCH_TIMEOUT_MS = 20_000;

/** `fetchFn` (or the global fetch) with every request given up after `ms`, alongside any signal the caller passed. */
export function withTimeout(fetchFn: typeof fetch = fetch, ms = SUNO_FETCH_TIMEOUT_MS): typeof fetch {
	return ((input: RequestInfo | URL, init?: RequestInit) => {
		const timeout = AbortSignal.timeout(ms);
		return fetchFn(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
	}) as typeof fetch;
}

/**
 * One Suno sign-in step at a time in this process. Suno may rotate refresh tokens, so two status reads refreshing
 * at once could spend the same refresh token twice and sign the app out; every read and write of the sign-in goes
 * through here (the app runs as one process).
 */
let queue: Promise<unknown> = Promise.resolve();
export function serially<T>(work: () => Promise<T>): Promise<T> {
	const run = queue.then(work, work);
	queue = run.catch(() => {});
	return run;
}

/** The sign-in folder: `~/.config/suno` (in the container, `/home/bun/.config/suno`, the bind mount). */
export const sunoDir = (): string => join(homedir(), '.config', 'suno');

/** Everything kept for the sign-in, in one file (`suno.json`, mode 600). */
export interface SunoAuthFile {
	/** The redirect the client was registered with; a client made for another origin is registered again. */
	redirect_url?: string;
	client?: OAuthClientInformationMixed;
	tokens?: OAuthTokens;
	/**
	 * A sign-in started and not finished yet. `return_to` is set only for a sign-in done in the app's own tab (the
	 * browser blocked the pop-up): the same-origin path the callback sends the browser back to.
	 */
	pending?: { state: string; verifier: string; started_at: string; return_to?: string };
	/** Why the last sign-in stopped working, when it did (a refresh the server refused). */
	signed_out?: { at: string; reason: string };
}

export class SunoAuthStore {
	readonly file: string;
	constructor(readonly dir: string = sunoDir()) {
		this.file = join(dir, 'suno.json');
	}

	async read(): Promise<SunoAuthFile> {
		try {
			return JSON.parse(await readFile(this.file, 'utf8')) as SunoAuthFile;
		} catch (cause) {
			if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return {};
			throw cause;
		}
	}

	/** Written whole through a temp file, so a crash never leaves half a sign-in; folder 700, file 600. */
	async update(change: (current: SunoAuthFile) => SunoAuthFile): Promise<SunoAuthFile> {
		const next = change(await this.read());
		await mkdir(this.dir, { recursive: true, mode: 0o700 });
		await chmod(this.dir, 0o700);
		const temp = `${this.file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
		try {
			await writeFile(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
			await chmod(temp, 0o600);
			await rename(temp, this.file);
		} catch (cause) {
			await rm(temp, { force: true });
			throw cause;
		}
		return next;
	}
}

/**
 * The SDK's OAuth seam, backed by the store. `connect` mode starts a sign-in: it keeps the PKCE verifier and the
 * state, and hands back the authorize URL. `use` mode only uses and refreshes tokens: if the refresh is refused it
 * records "signed out" and never starts a sign-in on its own.
 */
export class SunoOAuthProvider implements OAuthClientProvider {
	authorizeUrl: URL | null = null;
	/** Set when Suno refused the refresh (`invalid_grant`) while using the sign-in: the only case that signs the app out. */
	refreshRefused = false;
	private stateValue: string | null = null;

	constructor(
		private readonly store: SunoAuthStore,
		readonly redirectUrl: string,
		private readonly mode: 'connect' | 'use'
	) {}

	get clientMetadata(): OAuthClientMetadata {
		return {
			client_name: 'Creative Studio Pro',
			redirect_uris: [this.redirectUrl],
			grant_types: ['authorization_code', 'refresh_token'],
			response_types: ['code'],
			token_endpoint_auth_method: 'none',
			scope: SUNO_SCOPE
		};
	}

	state(): string {
		this.stateValue ??= randomBytes(16).toString('base64url');
		return this.stateValue;
	}

	async clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
		const saved = await this.store.read();
		// A client registered for another origin (localhost vs Hosted Studio) cannot use this redirect.
		return saved.redirect_url === this.redirectUrl ? saved.client : undefined;
	}

	async saveClientInformation(client: OAuthClientInformationMixed): Promise<void> {
		await this.store.update((current) => ({ ...current, client, redirect_url: this.redirectUrl }));
	}

	async tokens(): Promise<OAuthTokens | undefined> {
		// A sign-in being started or finished never refreshes: the working tokens stay until the new ones land.
		if (this.mode === 'connect') return undefined;
		return (await this.store.read()).tokens;
	}

	async saveTokens(tokens: OAuthTokens): Promise<void> {
		// Suno may not send a new refresh token on refresh; keep the one we have then.
		await this.store.update((current) => ({
			...current,
			tokens: { ...tokens, refresh_token: tokens.refresh_token ?? current.tokens?.refresh_token },
			pending: undefined,
			signed_out: undefined
		}));
	}

	async redirectToAuthorization(url: URL): Promise<void> {
		this.authorizeUrl = url;
	}

	async saveCodeVerifier(verifier: string): Promise<void> {
		if (this.mode !== 'connect') return;
		const state = this.state();
		await this.store.update((current) => ({ ...current, pending: { state, verifier, started_at: new Date().toISOString() } }));
	}

	async codeVerifier(): Promise<string> {
		const pending = (await this.store.read()).pending;
		if (!pending) throw new Error('No Suno sign-in is in progress');
		return pending.verifier;
	}

	async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): Promise<void> {
		await this.store.update((current) => {
			const next = { ...current };
			if (scope === 'all' || scope === 'client') { delete next.client; delete next.redirect_url; }
			// Only a refresh refused while using the sign-in drops it. In `connect` mode a refused code exchange keeps the
			// working sign-in: the old tokens stay until new ones land.
			if ((scope === 'all' || scope === 'tokens') && this.mode === 'use') {
				if (next.tokens) next.signed_out = { at: new Date().toISOString(), reason: 'Suno refused the refresh' };
				this.refreshRefused = true;
				delete next.tokens;
			}
			if (scope === 'all' || scope === 'verifier') delete next.pending;
			return next;
		});
	}
}

/** The callback on this origin that finishes the sign-in. */
export const sunoRedirect = (origin: string): string => `${origin.replace(/\/$/, '')}/api/suno/callback`;

export class SunoError extends Error {
	constructor(message: string, readonly needsSignIn = false) {
		super(message);
	}
}

/** Starts a sign-in: registers a client if needed and returns the Suno page to open. */
export function startSunoSignIn(store: SunoAuthStore, origin: string, fetchFn?: typeof fetch): Promise<{ url: string } | { connected: true }> {
	return serially(() => startSignIn(store, origin, withTimeout(fetchFn)));
}
async function startSignIn(store: SunoAuthStore, origin: string, fetchFn?: typeof fetch): Promise<{ url: string } | { connected: true }> {
	const provider = new SunoOAuthProvider(store, sunoRedirect(origin), 'connect');
	// A new Connect replaces any sign-in left unfinished; working tokens stay until the new ones land.
	await store.update((current) => ({ ...current, pending: undefined }));
	// The scope is passed explicitly: otherwise the SDK asks for every scope Suno advertises, spending ones included.
	const result = await auth(provider, { serverUrl: SUNO_MCP_URL, scope: SUNO_SCOPE, fetchFn });
	if (result === 'AUTHORIZED') return { connected: true };
	if (!provider.authorizeUrl) throw new SunoError('Suno gave no sign-in page');
	return { url: provider.authorizeUrl.toString() };
}

/**
 * Finishes a sign-in from the callback's code and state. Returns where to send the browser: the path kept by
 * `setSunoReturnPath` for a sign-in done in the app's own tab, or `null` for a pop-up (its page tells the opener).
 */
export function finishSunoSignIn(store: SunoAuthStore, origin: string, code: string, state: string, fetchFn?: typeof fetch): Promise<string | null> {
	return serially(() => finishSignIn(store, origin, code, state, withTimeout(fetchFn)));
}
async function finishSignIn(store: SunoAuthStore, origin: string, code: string, state: string, fetchFn?: typeof fetch): Promise<string | null> {
	const pending = (await store.read()).pending;
	if (!pending) throw new SunoError('No Suno sign-in is in progress: start it again from Connect Suno');
	if (Date.now() - Date.parse(pending.started_at) > SIGN_IN_TTL_MS) {
		await store.update((current) => ({ ...current, pending: undefined }));
		throw new SunoError('This Suno sign-in took too long: start it again from Connect Suno');
	}
	if (pending.state !== state) throw new SunoError('This Suno sign-in does not match the one started: start it again from Connect Suno');
	const provider = new SunoOAuthProvider(store, sunoRedirect(origin), 'connect');
	const result = await auth(provider, { serverUrl: SUNO_MCP_URL, scope: SUNO_SCOPE, authorizationCode: code, fetchFn });
	if (result !== 'AUTHORIZED') throw new SunoError('Suno did not finish the sign-in');
	return pending.return_to === undefined ? null : safeReturnPath(pending.return_to, origin);
}

/**
 * A path on this origin to send the browser back to, or `/`. Only a same-origin path is kept (path, query and
 * hash); an outside URL, a protocol-relative `//host`, a backslash trick or anything that is not a path becomes `/`.
 */
export function safeReturnPath(value: unknown, origin: string): string {
	if (typeof value !== 'string' || value.length > 2048 || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
	try {
		const base = new URL(origin);
		const target = new URL(value, base);
		return target.origin === base.origin ? `${target.pathname}${target.search}${target.hash}` : '/';
	} catch {
		return '/';
	}
}

/**
 * Marks the sign-in started with `state` as done in the app's own tab: the callback then sends the browser back to
 * `returnTo` (made safe by `safeReturnPath`) instead of showing the pop-up's page. Refused when that sign-in is not
 * the one in progress. Returns the path kept.
 */
export function setSunoReturnPath(store: SunoAuthStore, origin: string, state: string, returnTo: unknown): Promise<string> {
	return serially(async () => {
		const path = safeReturnPath(returnTo, origin);
		const pending = (await store.read()).pending;
		if (!pending || pending.state !== state) throw new SunoError('No Suno sign-in is in progress: start it again from Connect Suno');
		await store.update((current) => (current.pending?.state === state ? { ...current, pending: { ...current.pending, return_to: path } } : current));
		return path;
	});
}

/** Where the sign-in in progress goes back to, when it is done in the app's own tab; for the callback's error page. */
export async function sunoPendingReturnPath(store: SunoAuthStore, origin: string): Promise<string | null> {
	const pending = (await store.read()).pending;
	return pending?.return_to === undefined ? null : safeReturnPath(pending.return_to, origin);
}

export interface SunoToolInfo {
	name: string;
	description?: string;
	inputSchema: unknown;
}

/** A connected session. Reads go through `callReadTool`; the two spends each have their own method. */
export interface SunoSession {
	listTools(): Promise<SunoToolInfo[]>;
	callReadTool(name: string, args?: Record<string, unknown>): Promise<unknown>;
	/** `audio-create`: SPENDS credits (two songs). Call only from a click on the priced button. */
	createAudio(args: Record<string, unknown>): Promise<unknown>;
	/** `audio-download`. Without `confirm` it spends nothing and may answer `requires_credit`; with it, a download credit. */
	downloadAudio(id: string, confirm: boolean, format?: 'mp3' | 'wav'): Promise<unknown>;
	/**
	 * `audio-stems-create` in `two` mode (vocals and instrumental): SPENDS credits (10, Suno's description). Call only after
	 * the operator's yes to Use this take; `key` makes a retry return the first split instead of paying again.
	 */
	createStems(id: string, key: string): Promise<unknown>;
	/** The scopes the stored sign-in was granted, when Suno said; null when it did not. */
	readonly scopes: string[] | null;
	close(): Promise<void>;
}

/** The spending scopes a sign-in lacks; none when Suno never said which scopes it granted (a request will say). */
export function missingSpendScopes(scopes: string[] | null): string[] {
	if (!scopes) return [];
	return SUNO_SPEND_SCOPES.filter((scope) => !scopes.includes(scope));
}

/** Opens an MCP session with the stored sign-in, refreshing it when Suno says it has expired. */
export async function openSunoSession(store: SunoAuthStore, origin: string, fetchFn?: typeof fetch): Promise<SunoSession> {
	const saved = await store.read();
	if (!saved.tokens) throw new SunoError(saved.signed_out ? NEEDS_SIGN_IN : 'Suno is not connected', true);
	const tokens = saved.tokens;
	const provider = new SunoOAuthProvider(store, saved.redirect_url ?? sunoRedirect(origin), 'use');
	const transport = new StreamableHTTPClientTransport(new URL(SUNO_MCP_URL), { authProvider: provider, fetch: withTimeout(fetchFn) });
	const client = new Client({ name: 'creative-studio-pro', version: '1' });
	try {
		await client.connect(transport);
	} catch (cause) {
		await client.close().catch(() => {});
		throw toSunoError(cause, provider, tokens);
	}
	async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
		try {
			const result = (await client.callTool({ name, arguments: args })) as ToolResult & { isError?: boolean };
			if (result.isError) throw new SunoError(`Suno ${name}: ${toolText(result) || 'failed'}`);
			return toolPayload(result);
		} catch (cause) {
			throw toSunoError(cause, provider, tokens);
		}
	}
	return {
		async listTools() {
			const tools: SunoToolInfo[] = [];
			let cursor: string | undefined;
			do {
				const page = await client.listTools(cursor ? { cursor } : undefined);
				tools.push(...page.tools.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })));
				cursor = page.nextCursor;
			} while (cursor);
			return tools;
		},
		async callReadTool(name, args = {}) {
			if (!SUNO_READ_TOOLS.has(name)) throw new SunoError(`Suno: "${name}" is not a call the app may make`);
			return call(name, args);
		},
		createAudio: (args) => call('audio-create', args),
		downloadAudio: (id, confirm, format = 'mp3') => call('audio-download', confirm ? { id, format, confirm: true } : { id, format }),
		createStems: (id, key) => call('audio-stems-create', { id, mode: 'two', idempotency_key: key }),
		scopes: typeof tokens.scope === 'string' ? tokens.scope.split(/\s+/).filter(Boolean) : null,
		close: () => client.close()
	};
}

function toSunoError(cause: unknown, provider: SunoOAuthProvider, tokens: OAuthTokens): SunoError {
	if (cause instanceof SunoError) return cause;
	// Signed out only when Suno refused the refresh (invalid_grant), or the tokens were rejected with no refresh token
	// to try. A refresh that failed on the network, a 5xx or a 403 also ends in the SDK starting a new sign-in, but the
	// tokens may still be good: that is an error to retry, and the sign-in is kept.
	if (provider.refreshRefused) return new SunoError(NEEDS_SIGN_IN, true);
	if ((provider.authorizeUrl || cause instanceof UnauthorizedError) && !tokens.refresh_token) return new SunoError(NEEDS_SIGN_IN, true);
	if (provider.authorizeUrl || cause instanceof UnauthorizedError) return new SunoError('Suno could not refresh the sign-in just now; try again shortly');
	return new SunoError(`Suno: ${cause instanceof Error ? cause.message : String(cause)}`);
}

type ToolResult = { content?: unknown; structuredContent?: unknown };
const toolText = (result: ToolResult): string =>
	Array.isArray(result.content) ? result.content.filter((part): part is { type: 'text'; text: string } => part?.type === 'text').map((part) => part.text).join('\n') : '';

const json = (text: string): unknown => { try { return JSON.parse(text); } catch { return undefined; } };

/**
 * A tool's answer: its structured content, else its text parsed as JSON, else the first text part (or the leading
 * `{…}` of the text) that is JSON, else the text. 2026-12-03: audio-create answered its clip ids as JSON with a note
 * after it, so the whole text didn't parse and a paid request read as "no song".
 */
export function toolPayload(result: ToolResult): unknown {
	if (result.structuredContent !== undefined) return result.structuredContent;
	const text = toolText(result);
	const whole = json(text);
	if (whole !== undefined) return whole;
	const parts = Array.isArray(result.content) ? result.content.filter((part): part is { type: 'text'; text: string } => part?.type === 'text').map((part) => part.text) : [];
	for (const part of parts) { const value = json(part.trim()); if (value && typeof value === 'object') return value; }
	const start = text.indexOf('{');
	for (let end = text.lastIndexOf('}'); start >= 0 && end > start; end = text.lastIndexOf('}', end - 1)) {
		const value = json(text.slice(start, end + 1));
		if (value && typeof value === 'object') return value;
	}
	return text;
}

export interface SunoAccount {
	/** The suno.com handle, as `@handle`. */
	account: string | null;
	plan: string | null;
	/** Song-generation credits left. */
	credits: number | null;
	/** Credits a month on the plan, when Suno says. */
	monthly_limit: number | null;
	/** Download credits left this month (a take brought into the studio spends one), when Suno says. */
	download_credits: number | null;
	/** Whether the plan has advanced controls, which Exclude (`negative_style`) needs; null when Suno did not say. */
	advanced_controls: boolean | null;
}

const asRecord = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {});
const asNumber = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/**
 * The account line from `account-me` (`{ handle, display_name, ... }`) and `account-usage`
 * (`{ suno_account: { credits_remaining, download_credits_remaining, monthly_limit, plan: { name } } }`), as captured on 2026-12-02.
 */
export function readAccount(me: unknown, usage: unknown): SunoAccount {
	const profile = asRecord(me);
	const account = asRecord(asRecord(usage).suno_account);
	let handle: string | null = null;
	if (typeof profile.handle === 'string') handle = profile.handle;
	else if (typeof profile.display_name === 'string') handle = profile.display_name;
	const plan = asRecord(account.plan).name;
	return {
		account: handle ? `@${handle}` : null,
		plan: typeof plan === 'string' ? plan : null,
		credits: asNumber(account.credits_remaining),
		monthly_limit: asNumber(account.monthly_limit),
		download_credits: asNumber(account.download_credits_remaining),
		advanced_controls: Array.isArray(asRecord(usage).features) ? (asRecord(usage).features as unknown[]).includes('controls.advanced') : null
	};
}

export type SunoStatus =
	| { state: 'disconnected' }
	| { state: 'signed_out'; message: string }
	| { state: 'connected'; account: SunoAccount; /** Score requests need the spending scopes: a pre-Score-2 sign-in asks for Connect again. */ can_score: boolean }
	| { state: 'error'; message: string };

/** What the Score step shows: not connected, needs signing in again, or the account and its credits. */
export function sunoStatus(store: SunoAuthStore, origin: string, fetchFn?: typeof fetch): Promise<SunoStatus> {
	return serially(() => readStatus(store, origin, fetchFn));
}
async function readStatus(store: SunoAuthStore, origin: string, fetchFn?: typeof fetch): Promise<SunoStatus> {
	const saved = await store.read();
	if (!saved.tokens) return saved.signed_out ? { state: 'signed_out', message: NEEDS_SIGN_IN } : { state: 'disconnected' };
	let session: SunoSession | null = null;
	try {
		session = await openSunoSession(store, origin, fetchFn);
		const [me, usage] = await Promise.all([session.callReadTool('account-me'), session.callReadTool('account-usage')]);
		return { state: 'connected', account: readAccount(me, usage), can_score: missingSpendScopes(session.scopes).length === 0 };
	} catch (cause) {
		if (cause instanceof SunoError && cause.needsSignIn) {
			// Keep the signed-out mark even when the SDK dropped the tokens without saying why.
			await store.update((current) => ({ ...current, tokens: undefined, signed_out: current.signed_out ?? { at: new Date().toISOString(), reason: cause.message } }));
			return { state: 'signed_out', message: NEEDS_SIGN_IN };
		}
		return { state: 'error', message: cause instanceof Error ? cause.message : String(cause) };
	} finally {
		await session?.close().catch(() => {});
	}
}

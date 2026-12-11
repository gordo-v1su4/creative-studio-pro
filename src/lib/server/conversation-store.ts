import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { UIMessage } from 'ai';
import { idSchema } from '$lib/domain/schemas';

/**
 * One saved Agent conversation per project (Live chat 2, #89 / V1S-567, ADR 0014). A thread is the AI SDK's
 * UIMessage list as the Story chat shows it: user and Agent turns, tool calls and their results. Each turn may
 * carry `metadata.spoken`, so Live chat writes its spoken turns into the same thread as ordinary chat text.
 * "New chat" starts a fresh thread and keeps the old ones. Stored inside the project's folder:
 * `<project>/conversation/index.json` (the current thread and the list) and `threads/<id>.json`.
 */
/** `delegated`: an Agent turn Live chat handed over (its delegation id, ticket 7). */
/** `opening`: the Agent's first turn of a thread (summary + "What do you want to work on?"); `suggestions`: the next things offered on "I don't know". */
export type TurnMetadata = { spoken?: boolean; delegated?: string; at?: string; opening?: boolean; suggestions?: string[] };
export type Turn = UIMessage<TurnMetadata>;
export type ThreadSummary = { thread_id: string; started_at: string; turns: number };
export type Thread = { thread_id: string; started_at: string; turns: Turn[] };
type Index = { current: string; threads: { thread_id: string; started_at: string }[] };

/**
 * Saves to one thread file run one at a time, across every store instance (routes make a store per request): Live
 * chat saves spoken turns while a typed reply may be saving into the same thread.
 */
const saving = new Map<string, Promise<unknown>>();
function oneAtATime<T>(file: string, run: () => Promise<T>): Promise<T> {
	const next = (saving.get(file) ?? Promise.resolve()).then(run);
	const settled = next.catch(() => undefined);
	saving.set(file, settled);
	void settled.then(() => { if (saving.get(file) === settled) saving.delete(file); });
	return next;
}

export class ConversationStore {
	constructor(private readonly projectRoot: string, private readonly now: () => Date = () => new Date()) {}

	private dir(projectId: string) { return join(this.projectRoot, idSchema.parse(projectId), 'conversation'); }

	private async readIndex(projectId: string): Promise<Index | null> {
		const text = await readFile(join(this.dir(projectId), 'index.json'), 'utf8').catch(() => null);
		return text ? (JSON.parse(text) as Index) : null;
	}

	private async writeJson(file: string, value: unknown) {
		// A part file of its own per write, so two writes at once never rename each other's half-written file.
		const partial = `${file}.${randomUUID()}.tmp`;
		await writeFile(partial, JSON.stringify(value, null, '\t'));
		await rename(partial, file);
	}

	private indexFile(projectId: string) { return join(this.dir(projectId), 'index.json'); }

	/** The index, made (with a first thread) on first use; two first uses at once make one thread, not two. */
	private async index(projectId: string): Promise<Index> {
		return (await this.readIndex(projectId)) ?? oneAtATime(this.indexFile(projectId), async () => (await this.readIndex(projectId)) ?? (await this.newThreadIndex(projectId, null)));
	}

	private async newThreadIndex(projectId: string, existing: Index | null): Promise<Index> {
		const dir = this.dir(projectId);
		await mkdir(join(dir, 'threads'), { recursive: true });
		const thread = { thread_id: randomUUID(), started_at: this.now().toISOString() };
		await this.writeJson(join(dir, 'threads', `${thread.thread_id}.json`), { ...thread, turns: [] } satisfies Thread);
		const index: Index = { current: thread.thread_id, threads: [...(existing?.threads ?? []), thread] };
		await this.writeJson(this.indexFile(projectId), index);
		return index;
	}

	/** The project's current thread, made empty on first use. */
	async current(projectId: string): Promise<Thread> {
		return (await this.read(projectId, (await this.index(projectId)).current))!;
	}

	/** One thread by id, or null when the project has no such thread. */
	async read(projectId: string, threadId: string): Promise<Thread | null> {
		if (!idSchema.safeParse(threadId).success) return null;
		const text = await readFile(join(this.dir(projectId), 'threads', `${threadId}.json`), 'utf8').catch(() => null);
		return text ? (JSON.parse(text) as Thread) : null;
	}

	/** Every thread, oldest first. */
	async list(projectId: string): Promise<ThreadSummary[]> {
		const index = await this.readIndex(projectId);
		if (!index) return [];
		return Promise.all(index.threads.map(async (thread) => ({ ...thread, turns: (await this.read(projectId, thread.thread_id))?.turns.length ?? 0 })));
	}

	/** "New chat": a fresh, empty current thread. The old threads stay on disk. */
	async startThread(projectId: string): Promise<Thread> {
		const index = await oneAtATime(this.indexFile(projectId), async () => this.newThreadIndex(projectId, await this.readIndex(projectId)));
		return (await this.read(projectId, index.current))!;
	}

	/**
	 * Save turns into a thread: a turn whose id is already there is replaced in place (an Agent reply that grew),
	 * a new one goes on the end. Turns never sent again are kept, so a spoken turn saved by Live chat survives a
	 * typed chat that didn't have it yet. Each new turn is stamped with the time it was first saved.
	 */
	saveTurns(projectId: string, threadId: string, turns: Turn[]): Promise<Thread> {
		return oneAtATime(join(this.dir(projectId), 'threads', `${threadId}.json`), () => this.saveNow(projectId, threadId, turns));
	}

	private async saveNow(projectId: string, threadId: string, turns: Turn[]): Promise<Thread> {
		const thread = await this.read(projectId, threadId);
		if (!thread) throw new Error(`No conversation thread ${threadId} in project ${projectId}`);
		const at = this.now().toISOString();
		const saved = [...thread.turns];
		for (const turn of turns) {
			const i = saved.findIndex((existing) => existing.id === turn.id);
			if (i >= 0) saved[i] = { ...turn, metadata: { ...saved[i].metadata, ...turn.metadata } };
			else saved.push({ ...turn, metadata: { at, ...turn.metadata } });
		}
		const next = { ...thread, turns: saved };
		await this.writeJson(join(this.dir(projectId), 'threads', `${threadId}.json`), next);
		return next;
	}
}

/**
 * What the chat route needs to save a turn: the user's newest turn is saved before the model runs (so it survives
 * a failed reply), and the stream options save the Agent's reply, tool results included, when it ends.
 * `threadId` is the thread the browser shows; it falls back to the current one.
 */
export async function beginChatTurn(store: ConversationStore, projectId: string, messages: Turn[], threadId?: string | null) {
	const thread = (threadId ? await store.read(projectId, threadId) : null) ?? (await store.current(projectId));
	const last = messages.at(-1);
	if (last?.role === 'user') await store.saveTurns(projectId, thread.thread_id, [last]);
	return {
		thread_id: thread.thread_id,
		stream: {
			originalMessages: messages,
			generateMessageId: () => randomUUID(),
			onFinish: async ({ responseMessage }: { responseMessage: Turn }) => {
				await store.saveTurns(projectId, thread.thread_id, [responseMessage]).catch((cause) => {
					console.warn(`Agent chat turn not saved: ${cause instanceof Error ? cause.message : String(cause)}`);
				});
			}
		}
	};
}

/**
 * The thread route (`agent/chat/thread`): GET gives the current thread and the list, POST ("New chat") starts a
 * fresh one. `exists` checks the project before anything is written.
 */
export async function handleConversation(method: 'GET' | 'POST', projectId: string, deps: { store: ConversationStore; exists: (projectId: string) => Promise<boolean> }) {
	if (!idSchema.safeParse(projectId).success) return { status: 400, body: { ok: false, error: { message: 'Invalid project id' } } };
	if (!(await deps.exists(projectId))) return { status: 404, body: { ok: false, error: { message: 'Project not found' } } };
	const thread = method === 'POST' ? await deps.store.startThread(projectId) : await deps.store.current(projectId);
	return { status: 200, body: { ok: true, data: { thread, threads: await deps.store.list(projectId) } } };
}

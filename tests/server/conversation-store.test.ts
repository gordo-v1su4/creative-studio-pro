import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ConversationStore } from '../../src/lib/server/conversation-store';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
const PROJECT = '0192f5c0-0000-7000-8000-000000000001';

test('two first uses at once make one thread, and no part file is left', async () => {
	const root = await mkdtemp(join(tmpdir(), 'csp-conversation-')); roots.push(root);
	const [a, b] = await Promise.all([new ConversationStore(root).current(PROJECT), new ConversationStore(root).current(PROJECT)]);
	expect(a.thread_id).toBe(b.thread_id);
	expect(await new ConversationStore(root).list(PROJECT)).toHaveLength(1);
	const dir = join(root, PROJECT, 'conversation');
	expect([...(await readdir(dir)), ...(await readdir(join(dir, 'threads')))].filter((name) => name.endsWith('.tmp'))).toEqual([]);
});

test('two "New chat"s at once both land in the list', async () => {
	const root = await mkdtemp(join(tmpdir(), 'csp-conversation-')); roots.push(root);
	const store = new ConversationStore(root);
	await store.current(PROJECT);
	await Promise.all([store.startThread(PROJECT), store.startThread(PROJECT)]);
	expect(await store.list(PROJECT)).toHaveLength(3);
});

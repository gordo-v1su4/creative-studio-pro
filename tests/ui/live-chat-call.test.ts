import { afterEach, describe, expect, test } from 'bun:test';
import type { Project } from '../../src/lib/domain/schemas';

/**
 * Live chat in the browser (live-chat.svelte.ts): a call belongs to the project it started on, a call OpenAI already
 * closed releases at once, and spoken turns whose save failed go again with the next save. No WebRTC: the call's
 * insides are set by hand.
 */
const g = globalThis as unknown as Record<string, unknown>;
// Runes code outside the Svelte compiler: `$state(x)` is just x.
const state = (value: unknown) => value;
(state as unknown as { raw: unknown }).raw = state;
g.$state = state;
g.$derived = state;

const { liveChat, retryTurns } = await import('../../src/lib/ui/chat/live-chat.svelte');
const { liveSteering } = await import('../../src/lib/ui/live-steering.svelte');

type Inside = { state: string; projectId: string | null; ended: string | null; follow: unknown; channel: unknown; shownThread: string | null; followTick(): void };
const call = liveChat as unknown as Inside;
const project = (id: string) => ({ project_id: id }) as unknown as Project;

let unprovide: () => void = () => {};
afterEach(() => { unprovide(); call.state = 'off'; call.channel = null; });

describe('retryTurns', () => {
	const t = (id: string, text = id) => ({ id, text });
	test('without failed saves, the changed turns as they are', () => {
		expect(retryTurns([t('b')], [t('a'), t('b')], new Set())).toEqual([t('b')]);
	});
	test('a failed save goes again at its newest text, in transcript order', () => {
		expect(retryTurns([t('c')], [t('a'), t('b', 'b grown'), t('c')], new Set(['b']))).toEqual([t('b', 'b grown'), t('c')]);
	});
});

describe('the call and the open project', () => {
	test('opening another project mid-call ends the call', async () => {
		let open = project('p_a');
		unprovide = liveSteering.provide('project', () => open);
		call.state = 'on'; call.projectId = 'p_a'; call.follow = {}; call.ended = null;
		open = project('p_b');
		call.followTick();
		await Bun.sleep(0);
		expect(call.ended as string | null).toBe('Switched project');
		expect(call.state).toBe('off');
	});

	test('no project open (the front door) is not a switch', () => {
		unprovide = liveSteering.provide('project', () => null as unknown as Project);
		call.state = 'on'; call.projectId = 'p_a'; call.follow = null; call.ended = null;
		call.followTick();
		expect(call.state).toBe('on');
	});

	test("another project's Story chat never becomes the call's thread", () => {
		call.projectId = 'p_a';
		liveChat.showing('p_a', 'thread-a');
		liveChat.showing('p_b', 'thread-b');
		expect(call.shownThread).toBe('thread-a');
		liveChat.showing('p_b', null);
		expect(call.shownThread).toBe('thread-a');
		liveChat.showing('p_a', null);
		expect(call.shownThread).toBeNull();
	});
});

describe('ending a call', () => {
	test('after OpenAI closed the session, no close is sent and nothing waits', async () => {
		const sent: string[] = [];
		call.channel = { readyState: 'open', send: (data: string) => sent.push(data), close: () => {} };
		call.state = 'on'; call.projectId = null;
		const started = Date.now();
		await liveChat.stop('The call ended', false);
		expect(Date.now() - started).toBeLessThan(1000);
		expect(sent).toEqual([]);
		expect(call.state).toBe('off');
	});
});

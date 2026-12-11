import { beforeEach, describe, expect, test } from 'bun:test';
import type { ModelChoice } from '../../src/lib/domain/model-provider';
import { MODEL_LIST_TTL_MS, cachedProviderModels, clearModelListCache, generateStructured } from '../../src/lib/server/model-provider';
import type { AgentModelClient } from '../../src/lib/server/model-provider';

const choice: ModelChoice = { provider: 'hyper', model: 'deepseek-v4.1-flash', base_url: 'https://hyper.charm.land/v1' };
const parseGreeting = (value: unknown) => {
	if (typeof (value as { greeting?: unknown })?.greeting !== 'string') throw new Error('greeting must be a string');
	return value as { greeting: string };
};

describe('a structured call has one time budget, retry included', () => {
	test('the retry gets only what the first try left', async () => {
		const budgets: number[] = [];
		const answers = ['{"greeting":7}', '{"greeting":"fixed"}'];
		const client: AgentModelClient = {
			choice,
			async generate({ timeoutMs }) {
				budgets.push(timeoutMs ?? -1);
				await Bun.sleep(40);
				return answers[budgets.length - 1];
			}
		};
		const result = await generateStructured(client, { system: 's', prompt: 'p', timeoutMs: 1000 }, parseGreeting);
		expect(result.greeting).toBe('fixed');
		expect(budgets[0]).toBeLessThanOrEqual(1000);
		expect(budgets[1]).toBeLessThanOrEqual(1000 - 35);
	});

	test('no time left for the retry is a timeout, not a second model call', async () => {
		let calls = 0;
		const client: AgentModelClient = { choice, async generate() { calls += 1; await Bun.sleep(30); return 'not json'; } };
		const error = await generateStructured(client, { system: 's', prompt: 'p', timeoutMs: 20 }, parseGreeting).catch((cause) => cause);
		expect((error as Error).name).toBe('TimeoutError');
		expect(calls).toBe(1);
	});
});

describe("the provider's model listing is kept a few minutes", () => {
	beforeEach(() => clearModelListCache());
	const listing = () => new Response(JSON.stringify({ data: [{ id: 'kimi-k3', modalities: { input: ['text', 'image'] } }] }), { status: 200 });

	test('read once per endpoint and key within the time, again after it', async () => {
		let reads = 0;
		let clock = 0;
		const fetchImpl = async () => { reads += 1; return listing(); };
		await cachedProviderModels('https://a.example/v1', 'k1', fetchImpl, () => clock);
		await cachedProviderModels('https://a.example/v1/', 'k1', fetchImpl, () => clock);
		expect(reads).toBe(1);
		await cachedProviderModels('https://b.example/v1', 'k1', fetchImpl, () => clock);
		expect(reads).toBe(2);
		clock = MODEL_LIST_TTL_MS + 1;
		await cachedProviderModels('https://a.example/v1', 'k1', fetchImpl, () => clock);
		expect(reads).toBe(3);
	});

	test('a failed read is not kept', async () => {
		let reads = 0;
		const fetchImpl = async () => { reads += 1; return reads === 1 ? new Response('down', { status: 503 }) : listing(); };
		await expect(cachedProviderModels('https://a.example/v1', 'k1', fetchImpl)).rejects.toThrow('HTTP 503');
		await cachedProviderModels('https://a.example/v1', 'k1', fetchImpl);
		expect(reads).toBe(2);
	});
});

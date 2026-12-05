import { afterEach, describe, expect, test } from 'bun:test';
import { createOpenAICompatibleClient, providerConnection } from '../../src/lib/server/model-provider';

/** OpenAI as the Agent's provider (2026-12-04): gpt-6.1-sol at medium reasoning, with the app's OpenAI key. */
const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; });

describe('OpenAI provider', () => {
	test('a call goes to OpenAI with medium reasoning and max_completion_tokens', async () => {
		const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
		globalThis.fetch = (async (url: string, init: RequestInit) => {
			sent.push({ url: String(url), body: JSON.parse(String(init.body)) });
			return new Response(JSON.stringify({ id: 'x', object: 'chat.completion', created: 0, model: 'gpt-6.1-sol', choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }] }), { headers: { 'content-type': 'application/json' } });
		}) as unknown as typeof fetch;
		const client = createOpenAICompatibleClient({ choice: { provider: 'openai', model: 'gpt-6.1-sol', base_url: null }, baseURL: 'https://api.openai.com/v1', apiKey: 'test' } as never);
		expect(await client.generate({ system: 's', prompt: 'p' })).toBe('OK');
		expect(sent[0].url).toBe('https://api.openai.com/v1/chat/completions');
		expect(sent[0].body).toMatchObject({ model: 'gpt-6.1-sol', reasoning_effort: 'medium' });
		expect(sent[0].body.max_completion_tokens).toBeGreaterThan(0);
		expect(sent[0].body.max_tokens).toBeUndefined();
	});

	test('the connection uses CSP_OPENAI_API_KEY, and says so when it is missing', async () => {
		const settings = { hyper: { api_key: null }, custom: { base_url: null, api_key: null } } as never;
		expect(await providerConnection('openai', { settings, env: { CSP_OPENAI_API_KEY: 'k' }, raycast: null })).toEqual({ ok: true, baseURL: 'https://api.openai.com/v1', apiKey: 'k' });
		expect(await providerConnection('openai', { settings, env: {}, raycast: null })).toMatchObject({ ok: false, message: 'CSP_OPENAI_API_KEY is not configured.' });
	});
});

import { z } from 'zod';
import type { ChatCompletion, ChatCompletionCreateParamsNonStreaming } from 'openai/resources/chat/completions';
import { idSchema } from '$lib/domain/schemas';
import { TASK_MAX } from '$lib/domain/live-delegation';
import { CATALOG_MAX, INTENT_MODEL, INTENT_SCHEMA, intentCost, intentOf, intentSystem, type IntentUsage } from '$lib/domain/live-intent';
import type { LiveChatLedger } from './live-chat';

/**
 * Live chat 14 (#102 / V1S-579): the server end of the fast intent step. The browser sends what the operator said and
 * the compact list of what can be acted on (`intentCatalog`); the fast model answers moves or "the Agent's". The key
 * stays here. Each call goes to the Live chat cost ledger as its own line (`recordIntent`).
 *
 * It only reads: the moves it answers are applied, and checked, in the browser like any spoken move.
 */

/** The model gets this long; past it the ask goes to the Agent as before. */
export const INTENT_TIMEOUT_MS = 6000;

export type IntentDeps = {
	apiKey: string | null;
	/** `client.chat.completions.create` from the `openai` SDK, or a fake fed recorded replies in tests. */
	complete: (body: ChatCompletionCreateParamsNonStreaming, options: { signal: AbortSignal }) => Promise<ChatCompletion>;
	ledger: LiveChatLedger;
	exists: (projectId: string) => Promise<boolean>;
	/** The project's story brief (`story-brief.ts`), so a shot can be found by what happens in the story; '' when none. */
	story?: (projectId: string) => Promise<string>;
	now?: () => number;
	timeoutMs?: number;
};

const intentBody = z.object({ task: z.string().trim().min(1).max(TASK_MAX), catalog: z.string().min(1).max(CATALOG_MAX) });

type Result = { status: number; body: unknown };
const fail = (status: number, message: string): Result => ({ status, body: { ok: false, error: { message } } });

/** The request: the rules and moves, then the list and the words; strict JSON out, as little thinking as it allows. */
export function intentRequest(task: string, catalog: string, story = ''): ChatCompletionCreateParamsNonStreaming {
	return {
		model: INTENT_MODEL,
		reasoning_effort: 'none' as 'minimal',
		max_completion_tokens: 1200,
		response_format: { type: 'json_schema', json_schema: { name: 'moves', strict: true, schema: INTENT_SCHEMA as unknown as Record<string, unknown> } },
		messages: [
			{ role: 'system', content: intentSystem() },
			{ role: 'user', content: `${story ? `The story, for telling shots apart by what happens in them (a shot title often names the moment, not the props):\n\n${story}\n\n` : ''}What can be acted on:\n\n${catalog}\n\nThe operator said:\n"""${task}"""` }
		]
	};
}

/** Token counts from the reply's usage (cached input counted apart). */
export function usageOf(completion: ChatCompletion): IntentUsage {
	const usage = completion.usage;
	return { input_tokens: usage?.prompt_tokens ?? 0, cached_tokens: usage?.prompt_tokens_details?.cached_tokens ?? 0, output_tokens: usage?.completion_tokens ?? 0 };
}

/**
 * POST `/api/projects/[projectId]/live-chat/intent`: `{ task, catalog }`. Answers `{ agent, moves, ms, usd }`; a
 * failure (no key, a timeout, an error) answers non-ok and the browser hands the ask to the Agent as before.
 */
export async function handleLiveIntent(deps: IntentDeps, projectId: string, raw: unknown): Promise<Result> {
	if (!deps.apiKey) return fail(404, 'Live chat is off: CSP_OPENAI_API_KEY is not set');
	if (!idSchema.safeParse(projectId).success) return fail(400, 'Invalid project id');
	const body = intentBody.safeParse(raw);
	if (!body.success) return fail(400, 'Send { task, catalog }');
	if (!(await deps.exists(projectId))) return fail(404, 'Project not found');
	const story = deps.story ? await deps.story(projectId).catch(() => '') : '';
	const now = deps.now ?? (() => Date.now());
	const started = now();
	let completion: ChatCompletion;
	try {
		completion = await deps.complete(intentRequest(body.data.task, body.data.catalog, story), { signal: AbortSignal.timeout(deps.timeoutMs ?? INTENT_TIMEOUT_MS) });
	} catch (cause) {
		const message = cause instanceof Error ? cause.message : String(cause);
		return fail(502, `The fast model did not answer: ${message.replace(/sk-[A-Za-z0-9_-]+/g, 'sk-…')}`);
	}
	const ms = Math.round(now() - started);
	const usage = usageOf(completion);
	// A ledger write that fails mustn't throw away moves already answered (and paid for).
	await deps.ledger.recordIntent(completion.model || INTENT_MODEL, usage).catch((cause) => console.error('Live chat ledger: the fast model\'s line was not written', cause));
	const intent = intentOf(completion.choices[0]?.message?.content);
	return { status: 200, body: { ok: true, data: { ...intent, ms, usd: intentCost(usage) } } };
}

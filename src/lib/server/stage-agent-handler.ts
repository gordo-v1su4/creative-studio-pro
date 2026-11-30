import { z } from 'zod';
import type { ProjectStore } from '$lib/adapters/project-store';
import type { ProjectCommandGateway } from '$lib/application/gateway';
import type { Project } from '$lib/domain/schemas';
import type { StageAgent, StageAgentCast } from '$lib/server/stage-agent';
import { OPENING_QUESTION, fallbackQuestion, isPastBrief } from '$lib/server/stage-agent';
import { commandStatus } from '$lib/server/http';
import { describeModelChoice, matchesPinnedChoice, modelChoiceSchema } from '$lib/domain/model-provider';
import type { ModelChoice } from '$lib/domain/model-provider';
import { AgentRuleBreakError } from '$lib/server/model-provider';
import { readScreenState, screenContext } from '$lib/domain/screen-context';
import { SUGGESTION_PROMPT, isUnsure, suggestNext, suggestionQuestion } from '$lib/domain/brief-suggestions';

export type StageAgentResolution =
	| { ok: true; agent: StageAgent }
	| { ok: false; code: 'NOT_CONFIGURED' | 'MODEL_UNAVAILABLE'; message: string };

/** A fixed agent (tests), none, or a per-project resolver (app: lock → default → env). */
export type StageAgentSource = StageAgent | null | ((project: Project) => Promise<StageAgentResolution>);

function agentChoice(agent: StageAgent): ModelChoice | null {
	if (agent.choice) return agent.choice;
	const parsed = modelChoiceSchema.safeParse({ provider: agent.provider, model: agent.model, base_url: null });
	return parsed.success ? parsed.data : null;
}

export const stageAgentRequestSchema = z.discriminatedUnion('mode', [
	z.object({ mode: z.literal('start'), screen: z.unknown().optional() }),
	z.object({
		mode: z.literal('answer'),
		/** What's on screen (Live chat 3): read leniently, so a stale or malformed one never blocks a turn. */
		screen: z.unknown().optional(),
		expected_version: z.number().int().nonnegative(),
		question: z.string().trim().min(1).max(1000),
		answer: z.string().trim().min(1).max(10_000)
	})
]);

type Dependencies = {
	store: Pick<ProjectStore, 'readProject'>;
	gateway: Pick<ProjectCommandGateway, 'recordInterviewRound' | 'lockProjectModel'>;
	agent: StageAgentSource;
	/** Attributed on the first-run model lock. */
	operator?: string;
	/** The show's people and places by name (its References), for the opening summary and the questions. */
	readCast?: (project: Project) => Promise<StageAgentCast | null>;
};

const PASSED_MESSAGE = 'The interview is passed. Next, the story plan: acts, scenes, story beats, then the shot list.';
const STALLED_MESSAGE = 'The brief interview has stopped: three answers in a row left too much open. Look over what is still open before going on.';

export type StageAgentHttpResult = { status: number; body: Record<string, unknown> };

function error(status: number, code: string, message: string, retryable: boolean, source: string): StageAgentHttpResult {
	return { status, body: { ok: false, error: { code, message, retryable, source } } };
}

function completeState(project: Project): StageAgentHttpResult | null {
	if (project.interview.status === 'PASSED') {
		return { status: 200, body: { ok: true, data: { project, message: PASSED_MESSAGE, next_question: null } } };
	}
	if (project.interview.status === 'STALLED') {
		return { status: 200, body: { ok: true, data: { project, message: STALLED_MESSAGE, next_question: null } } };
	}
	if (project.stage.id !== 'S0' && project.stage.id !== 'S1') {
		return error(409, 'ILLEGAL_STAGE', `The Agent's interview is unavailable at ${project.stage.id}`, false, 'stage-agent');
	}
	return null;
}

/** The answer to the opening question on a settled brief: no brief questions, the Story chat takes it. */
function handOff(answer: string): string {
	const ask = answer.trim().replace(/\s+/g, ' ');
	const said = ask.length > 120 ? `${ask.slice(0, 117)}…` : ask;
	return `The brief's already settled, so no questions from me. “${said}” is one for the Story chat: it has the series and the scenes, and it can pitch, write and make cards.`;
}

export async function handleStageAgent(projectId: string, raw: unknown, dependencies: Dependencies): Promise<StageAgentHttpResult> {
	const parsed = stageAgentRequestSchema.safeParse(raw);
	if (!parsed.success) return error(400, 'INVALID_COMMAND', parsed.error.issues[0]?.message ?? 'Invalid Agent request', false, 'stage-agent');

	let project: Project | null;
	try { project = await dependencies.store.readProject(projectId); }
	catch (cause) { return error(500, 'STORE_ERROR', cause instanceof Error ? cause.message : 'Project read failed', true, 'project-store'); }
	if (!project) return error(404, 'NOT_FOUND', `Project ${projectId} not found`, false, 'project-store');

	// The opening (a summary, then "what do you want to work on?") comes up at any stage but a stalled interview,
	// and its answer on a settled brief hands off rather than starting the brief's questions.
	const opening = parsed.data.mode === 'start' && project.interview.status !== 'STALLED';
	const pastBrief = isPastBrief(project);
	// The suggestions are the opening question asked again with choices, so a pick is answered the same way.
	const answersOpening = parsed.data.mode === 'answer' && (parsed.data.question === OPENING_QUESTION || parsed.data.question.startsWith(SUGGESTION_PROMPT));
	// "I don't know": a few concrete next things from the project itself, no model call and nothing recorded.
	if (parsed.data.mode === 'answer' && answersOpening && isUnsure(parsed.data.answer)) {
		const lines = suggestNext(project, fallbackQuestion);
		return { status: 200, body: { ok: true, data: { project, message: 'No worries. Here are a few things on the table.', next_question: suggestionQuestion(lines) } } };
	}
	if (parsed.data.mode === 'answer' && pastBrief && answersOpening) {
		return { status: 200, body: { ok: true, data: { project, message: handOff(parsed.data.answer), next_question: null, handoff: 'story' } } };
	}
	const completed = opening ? null : completeState(project);
	if (completed) return completed;
	let agent: StageAgent;
	if (typeof dependencies.agent === 'function') {
		const resolved = await dependencies.agent(project);
		if (!resolved.ok) return error(resolved.code === 'NOT_CONFIGURED' ? 503 : 409, resolved.code, resolved.message, true, 'model-provider');
		agent = resolved.agent;
	} else if (dependencies.agent) {
		agent = dependencies.agent;
	} else {
		return error(503, 'NOT_CONFIGURED', 'No Agent model is configured. Pick one in Settings → Agent model (or set KIMI_API_KEY).', true, 'model-provider');
	}
	const choice = agentChoice(agent);
	const pinned = project.agent_model.override;
	if (project.agent_model.locked_at && pinned && (!choice || !matchesPinnedChoice(pinned, choice))) {
		return error(409, 'MODEL_LOCKED', `This project is locked to ${describeModelChoice(pinned)}; switch the project model explicitly before using ${agent.provider} · ${agent.model}.`, false, 'model-provider');
	}

	if (parsed.data.mode === 'answer' && project.version !== parsed.data.expected_version) {
		return error(409, 'VERSION_CONFLICT', `Version conflict: expected ${parsed.data.expected_version}, current ${project.version}`, true, 'project-store');
	}

	const screen = screenContext(project, readScreenState(parsed.data.screen));
	const cast = dependencies.readCast ? await dependencies.readCast(project).catch(() => null) : null;
	try {
		if (parsed.data.mode === 'start') {
			const turn = await agent.start(project, { cast, screen });
			return { status: 200, body: { ok: true, data: { project, ...turn, past_brief: pastBrief, provider: agent.provider, model: agent.model } } };
		}

		const evaluation = await agent.evaluate(project, parsed.data.question, parsed.data.answer, screen, { cast });
		// First real model run pins the model into the project (logged).
		let expectedVersion = parsed.data.expected_version;
		if (choice && !project.agent_model.locked_at) {
			const locked = await dependencies.gateway.lockProjectModel({
				command: 'lock_project_model', project_id: projectId, expected_version: expectedVersion,
				choice, operator: dependencies.operator ?? 'operator'
			});
			if (!locked.ok) return { status: commandStatus(locked.error), body: locked as unknown as Record<string, unknown> };
			expectedVersion = locked.data.version;
		}
		const outcome = await dependencies.gateway.recordInterviewRound({
			command: 'record_interview_round',
			project_id: projectId,
			expected_version: expectedVersion,
			questions: [{ prompt: parsed.data.question, answer: parsed.data.answer }],
			scores: evaluation.scores,
			overall: evaluation.overall,
			resolutions: evaluation.resolutions
		});
		if (!outcome.ok) return { status: commandStatus(outcome.error), body: outcome as unknown as Record<string, unknown> };

		const latest = outcome.data.interview.rounds.at(-1);
		if (!latest) return error(500, 'STORE_ERROR', 'Interview round was not persisted', true, 'project-store');
		const passed = latest.status === 'PASSED';
		const stalled = latest.status === 'STALLED';
		const nextQuestion = passed || stalled
			? null
			: evaluation.next_question ?? fallbackQuestion(latest.lowest_dimension);
		const suffix = passed ? `\n\n${PASSED_MESSAGE}` : stalled ? `\n\n${STALLED_MESSAGE}` : '';
		return {
			status: 200,
			body: {
				ok: true,
				data: {
					project: outcome.data,
					message: `${evaluation.message}${suffix}`,
					next_question: nextQuestion,
					provider: agent.provider,
					model: agent.model
				}
			}
		};
	} catch (cause) {
		if (cause instanceof AgentRuleBreakError) return error(422, 'AGENT_RULE_BREAK', cause.message, true, 'model-provider');
		const message = cause instanceof Error ? cause.message : 'Agent model request failed';
		return error(502, 'STAGE_AGENT_ERROR', message, true, agent.provider);
	}
}

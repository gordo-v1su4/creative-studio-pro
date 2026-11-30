import { afterAll, describe, expect, mock, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MockLanguageModelV4 } from 'ai/test';
import { simulateReadableStream } from 'ai';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import { CONFIDENCE_DIMENSIONS, type Project } from '../../src/lib/domain/schemas';
import type { AgentModelClient } from '../../src/lib/server/model-provider';
import { createStageAgent } from '../../src/lib/server/stage-agent';
import { handleStageAgent } from '../../src/lib/server/stage-agent-handler';

/**
 * Live chat 3: what's on screen reaches the Agent's model through both routes. The interview route runs the real
 * Stage Agent on a fake model client; the free chat route runs its real POST on a fake AI SDK model.
 */
const FAKE = 'http://fake-model.invalid/v1';
const root = await mkdtemp(join(tmpdir(), 'csp-screen-context-'));
afterAll(() => rm(root, { recursive: true, force: true }));
const store = new ProjectStore({ root });
const gateway = new ProjectCommandGateway(store);

async function lockedProject(): Promise<Project> {
	const created = await gateway.createProject({ command: 'create_project', title: 'Screen Project', brief: 'A crime trailer', creative_focus: 'full room', created_by: 'gordo' });
	if (!created.ok) throw new Error(created.error.message);
	const saved = await gateway.saveBrief({ command: 'save_brief', project_id: created.data.project_id, expected_version: created.data.version, brief: {
		title: 'Screen Project', slug: 'screen-project', logline: 'Nina must choose whether to destroy the formula.',
		format: { type: 'teaser', runtime: '60s', aspect: '16:9', platform: 'pitch' }, tone_visual_rules: 'Anamorphic realism',
		must_haves: ['Nina'], must_nots: ['No season ending'], continuity_model: 'Locked character sheets',
		audio_approach: 'Trailer House', success_criteria: ['Pilot-first story']
	} });
	if (!saved.ok) throw new Error(saved.error.message);
	const brief = saved.data.brief_state.versions.at(-1)!;
	const locked = await gateway.lockBrief({ command: 'lock_brief', project_id: saved.data.project_id, expected_version: saved.data.version, brief_version: brief.version, brief_hash: brief.content_hash, operator: 'gordo' });
	if (!locked.ok) throw new Error(locked.error.message);
	return locked.data;
}

describe('the interview route', () => {
	test('puts what is on screen in the system prompt the model gets', async () => {
		const project = await lockedProject();
		const systems: string[] = [];
		const client: AgentModelClient = {
			choice: { provider: 'kimi', model: 'k3', base_url: null },
			async generate({ system }) {
				systems.push(system);
				return JSON.stringify({ message: 'Recorded.', scores: CONFIDENCE_DIMENSIONS.map((dimension) => ({ dimension, score: 75, notes: 'Known' })), overall: 75, resolutions: ['Climax'], next_question: 'Which constraint is fixed?' });
			}
		};
		const result = await handleStageAgent(project.project_id, {
			mode: 'answer', expected_version: project.version, question: 'What is the climax?', answer: 'She burns it.',
			screen: { stage: 'story' }
		}, { store, gateway, agent: createStageAgent({ client }) });
		expect(result.status).toBe(200);
		expect(systems[0]).toContain('# On screen now');
		expect(systems[0]).toContain('- Stage: Story');
	});

	test('a malformed screen is left out, and the turn still runs', async () => {
		const project = await lockedProject();
		const systems: string[] = [];
		const client: AgentModelClient = {
			choice: { provider: 'kimi', model: 'k3', base_url: null },
			async generate({ system }) {
				systems.push(system);
				return JSON.stringify({ message: 'Recorded.', scores: CONFIDENCE_DIMENSIONS.map((dimension) => ({ dimension, score: 75, notes: 'Known' })), overall: 75, resolutions: ['Climax'], next_question: null });
			}
		};
		const result = await handleStageAgent(project.project_id, { mode: 'answer', expected_version: project.version, question: 'Q?', answer: 'A.', screen: { stage: 'elsewhere' } }, { store, gateway, agent: createStageAgent({ client }) });
		expect(result.status).toBe(200);
		expect(systems[0]).not.toContain('On screen now');
	});
});

describe('the free chat route', () => {
	test('puts what is on screen in the system prompt the model gets', async () => {
		const project = await lockedProject();
		const model = new MockLanguageModelV4({
			doStream: {
				stream: simulateReadableStream({ chunks: [
					{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'That shot.' }, { type: 'text-end', id: 't' },
					{ type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } } }
				] })
			}
		});
		const config = join(import.meta.dir, '../../src/lib/server/config.ts');
		mock.module(config, () => ({
			getProjectStore: () => store,
			getProjectRoot: () => root,
			getSeriesStore: () => ({ read: async () => null }),
			getSeriesParent: () => null,
			getNotionToken: async () => null,
			resolveProjectModel: async () => ({ ok: true, connection: { choice: { provider: 'kimi', model: 'k3', base_url: null }, baseURL: FAKE, apiKey: 'fake' } })
		}));
		// Only the fake endpoint gets the fake model: anything else in this test process keeps the real provider.
		const real = await import('@ai-sdk/openai-compatible');
		const realCreate = real.createOpenAICompatible;
		mock.module('@ai-sdk/openai-compatible', () => ({ ...real, createOpenAICompatible: (options: Parameters<typeof realCreate>[0]) => (options.baseURL === FAKE ? () => model : realCreate(options)) }));
		const { POST } = await import('../../src/routes/api/projects/[projectId]/agent/chat/+server');
		const request = new Request('http://app.test/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
			messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: "what's this shot?" }] }],
			screen: { stage: 'prep' }
		}) });
		const response = await POST({ params: { projectId: project.project_id }, request } as never);
		expect(response.status).toBe(200);
		await response.text();
		const prompt = model.doStreamCalls[0]?.prompt ?? [];
		const system = prompt.filter((message) => message.role === 'system').map((message) => message.content).join('\n');
		expect(system).toContain('# On screen now');
		expect(system).toContain('- Stage: Prep');
	});
});

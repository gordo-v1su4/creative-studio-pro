import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import { CONFIDENCE_DIMENSIONS, type Project } from '../../src/lib/domain/schemas';
import type { StageAgent, StageAgentEvaluation } from '../../src/lib/server/stage-agent';
import { handleStageAgent } from '../../src/lib/server/stage-agent-handler';
import { OPENING_QUESTION } from '../../src/lib/server/stage-agent';
import { SUGGESTION_PROMPT } from '../../src/lib/domain/brief-suggestions';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

function evaluation(score: number, nextQuestion: string | null = 'Which constraint is non-negotiable?'): StageAgentEvaluation {
	return {
		message: 'I recorded that decision.',
		scores: CONFIDENCE_DIMENSIONS.map((dimension) => ({ dimension, score, notes: score >= 70 ? 'Known from evidence' : `Resolve ${dimension}` })),
		overall: score,
		resolutions: ['Latest owner decision'],
		next_question: nextQuestion
	};
}

function fakeAgent(options: { score?: number; fail?: boolean; calls?: { starts: number; evaluations: number }; projects?: Project[] } = {}): StageAgent {
	return {
		provider: 'kimi', model: 'k3',
		async start(project) { if (options.calls) options.calls.starts += 1; options.projects?.push(project); return { message: 'Let us sharpen the brief.', next_question: 'What is the irreversible climax choice?' }; },
		async evaluate(project) { if (options.calls) options.calls.evaluations += 1; options.projects?.push(project); if (options.fail) throw new Error('provider unavailable'); return evaluation(options.score ?? 75); }
	};
}

async function setup(options: { lockBrief?: boolean } = {}) {
	const root = await mkdtemp(join(tmpdir(), 'csp-stage-agent-')); roots.push(root);
	const store = new ProjectStore({ root });
	const gateway = new ProjectCommandGateway(store);
	const created = await gateway.createProject({ command: 'create_project', title: 'Agent Project', brief: 'A neon crime trailer', creative_focus: 'full room', created_by: 'gordo' });
	if (!created.ok) throw new Error(created.error.message);
	if (options.lockBrief === false) return { root, store, gateway, project: created.data };
	const saved = await gateway.saveBrief({ command: 'save_brief', project_id: created.data.project_id, expected_version: created.data.version, brief: {
		title: 'Agent Project', slug: 'agent-project', logline: 'Nina must choose whether to destroy the formula.',
		format: { type: 'teaser', runtime: '60s', aspect: '16:9', platform: 'pitch' }, tone_visual_rules: 'Neon anamorphic realism',
		must_haves: ['Nina', 'Jess'], must_nots: ['No full season ending'], continuity_model: 'Locked character sheets',
		audio_approach: 'Trailer House', success_criteria: ['Pilot-first story']
	} });
	if (!saved.ok) throw new Error(saved.error.message);
	const brief = saved.data.brief_state.versions.at(-1)!;
	const locked = await gateway.lockBrief({ command: 'lock_brief', project_id: saved.data.project_id, expected_version: saved.data.version, brief_version: brief.version, brief_hash: brief.content_hash, operator: 'gordo' });
	if (!locked.ok) throw new Error(locked.error.message);
	return { root, store, gateway, project: locked.data };
}

describe('Stage Agent HTTP application boundary', () => {
	test('opens with one generated question without mutating the project', async () => {
		const { root, store, gateway, project } = await setup();
		const projects: Project[] = [];
		const result = await handleStageAgent(project.project_id, { mode: 'start' }, { store, gateway, agent: fakeAgent({ projects }) });
		expect(result.status).toBe(200);
		expect((result.body.data as { next_question: string }).next_question).toContain('climax');
		expect((await store.readProject(project.project_id))?.version).toBe(project.version);
		expect(projects[0]?.brief_state.current_version).toBe(1);
		expect(projects[0]?.approval_history[0]?.brief_hash).toBe(projects[0]?.brief_state.versions[0]?.content_hash);
	});

	test('starts and records an answer on a project whose brief was never locked, or never written', async () => {
		const { store, gateway, project } = await setup({ lockBrief: false });
		const calls = { starts: 0, evaluations: 0 };
		expect((await handleStageAgent(project.project_id, { mode: 'start' }, { store, gateway, agent: fakeAgent({ calls }) })).status).toBe(200);
		const answered = await handleStageAgent(project.project_id, { mode: 'answer', expected_version: project.version, question: 'Ready?', answer: 'Yes' }, { store, gateway, agent: fakeAgent({ calls }) });
		expect(answered.status).toBe(200);
		expect(calls).toEqual({ starts: 1, evaluations: 1 });
		expect((await store.readProject(project.project_id))?.interview.rounds).toHaveLength(1);
	});

	test('records an answered round, returns one next question, and reconstructs after restart', async () => {
		const { root, store, gateway, project } = await setup();
		const result = await handleStageAgent(project.project_id, { mode: 'answer', expected_version: project.version, question: 'Who makes the final choice?', answer: 'Nina destroys the formula live on camera.' }, { store, gateway, agent: fakeAgent({ score: 75 }) });
		expect(result.status).toBe(200);
		const data = result.body.data as { project: typeof project; next_question: string };
		expect(data.project.interview.rounds[0]?.answers[0]?.raw_text).toContain('destroys the formula');
		expect(data.next_question).toContain('constraint');
		const reopened = await new ProjectStore({ root }).readProject(project.project_id);
		expect(reopened?.interview.rounds).toHaveLength(1);
	});

	test('uses the gateway result to pass S1 and moves the canonical project to S2', async () => {
		const { store, gateway, project } = await setup();
		const result = await handleStageAgent(project.project_id, { mode: 'answer', expected_version: project.version, question: 'Is everything approved?', answer: 'Yes, all eight dimensions are explicitly locked.' }, { store, gateway, agent: fakeAgent({ score: 85 }) });
		const data = result.body.data as { project: typeof project; next_question: null; message: string };
		expect(data.project.stage.id).toBe('S2');
		expect(data.next_question).toBeNull();
		expect(data.message).toContain('The interview is passed');
	});

	test('provider failure and stale version append nothing and preserve retryability', async () => {
		const { store, gateway, project } = await setup();
		const failed = await handleStageAgent(project.project_id, { mode: 'answer', expected_version: project.version, question: 'Decision?', answer: 'Keep this editable for retry.' }, { store, gateway, agent: fakeAgent({ fail: true }) });
		expect(failed.status).toBe(502);
		expect((await store.readProject(project.project_id))?.version).toBe(project.version);

		const calls = { starts: 0, evaluations: 0 };
		const stale = await handleStageAgent(project.project_id, { mode: 'answer', expected_version: 9, question: 'Decision?', answer: 'Do not spend a provider call.' }, { store, gateway, agent: fakeAgent({ calls }) });
		expect(stale.status).toBe(409);
		expect(calls.evaluations).toBe(0);
		expect((await store.readProject(project.project_id))?.interview.rounds).toHaveLength(0);
	});

	test('reports unconfigured Kimi and missing projects explicitly', async () => {
		const { store, gateway, project } = await setup();
		expect((await handleStageAgent(project.project_id, { mode: 'start' }, { store, gateway, agent: null })).status).toBe(503);
		expect((await handleStageAgent('missing', { mode: 'start' }, { store, gateway, agent: fakeAgent() })).status).toBe(404);
	});

	test('a settled brief opens with the summary, then hands the answer to the Story chat without a round', async () => {
		const { store, gateway, project } = await setup();
		const calls = { starts: 0, evaluations: 0 };
		const opened = await handleStageAgent(project.project_id, { mode: 'start' }, { store, gateway, agent: fakeAgent({ calls }), readCast: async () => ({ characters: ['Nina'], places: [] }) });
		expect(opened.status).toBe(200);
		expect((opened.body.data as { past_brief: boolean }).past_brief).toBeTrue();

		const answered = await handleStageAgent(project.project_id, { mode: 'answer', expected_version: project.version, question: OPENING_QUESTION, answer: 'The party scene with Nina' }, { store, gateway, agent: fakeAgent({ calls }) });
		const data = answered.body.data as { message: string; next_question: string | null; handoff: string };
		expect(answered.status).toBe(200);
		expect(data.handoff).toBe('story');
		expect(data.next_question).toBeNull();
		expect(data.message).toContain('The party scene with Nina');
		expect(data.message).not.toMatch(/confidence|dimension|\/100|S1/);
		expect(calls).toEqual({ starts: 1, evaluations: 0 });
		expect((await store.readProject(project.project_id))?.interview.rounds).toHaveLength(0);
	});

	test('on an open brief, the answer to the opening question is the first recorded round and steers the next question', async () => {
		const { store, gateway, project } = await setup({ lockBrief: false });
		const seen: string[] = [];
		const agent: StageAgent = { ...fakeAgent(), async evaluate(_project, question, answer, _screen, context) { seen.push(question, answer, context?.cast?.characters.join(',') ?? ''); return evaluation(40, 'Should Nina reach the party before Jess?'); } };
		const result = await handleStageAgent(project.project_id, { mode: 'answer', expected_version: project.version, question: OPENING_QUESTION, answer: 'The party scene' }, { store, gateway, agent, readCast: async () => ({ characters: ['Nina', 'Jess'], places: [] }) });
		expect(result.status).toBe(200);
		expect(seen).toEqual([OPENING_QUESTION, 'The party scene', 'Nina,Jess']);
		expect((result.body.data as { next_question: string }).next_question).toBe('Should Nina reach the party before Jess?');
		const round = (await store.readProject(project.project_id))?.interview.rounds[0];
		expect(round?.questions[0]?.prompt).toBe(OPENING_QUESTION);
		expect(round?.answers[0]?.raw_text).toBe('The party scene');
	});

	test('a passed interview still opens with the summary instead of a closed door', async () => {
		const { store, gateway, project } = await setup();
		await handleStageAgent(project.project_id, { mode: 'answer', expected_version: project.version, question: 'Approved?', answer: 'Yes.' }, { store, gateway, agent: fakeAgent({ score: 85 }) });
		const opened = await handleStageAgent(project.project_id, { mode: 'start' }, { store, gateway, agent: fakeAgent() });
		expect(opened.status).toBe(200);
		expect((opened.body.data as { message: string }).message).toBe('Let us sharpen the brief.');
	});

	test('"I don’t know" gets two or three suggestions, no model call and no round; a pick then goes on as the answer', async () => {
		const { store, gateway, project } = await setup({ lockBrief: false });
		const calls = { starts: 0, evaluations: 0 };
		const unsure = await handleStageAgent(project.project_id, { mode: 'answer', expected_version: project.version, question: OPENING_QUESTION, answer: "I don't know, what's next?" }, { store, gateway, agent: fakeAgent({ calls }) });
		expect(unsure.status).toBe(200);
		const data = unsure.body.data as { message: string; next_question: string };
		const lines = data.next_question.split('\n');
		expect(lines[0]).toBe(SUGGESTION_PROMPT);
		expect(lines.slice(1).length).toBeGreaterThanOrEqual(2);
		expect(lines.slice(1).length).toBeLessThanOrEqual(3);
		expect(lines.slice(1).every((line) => /^[A-C]\. \S/.test(line))).toBeTrue();
		expect(`${data.message} ${data.next_question}`).not.toMatch(/confidence|dimension|\/100|score|S1/i);
		expect(calls.evaluations).toBe(0);
		expect((await store.readProject(project.project_id))?.interview.rounds).toHaveLength(0);

		// Picking one is the answer to the opening question: recorded as the first round, the model steered by it.
		const picked = await handleStageAgent(project.project_id, { mode: 'answer', expected_version: project.version, question: data.next_question, answer: lines[1] }, { store, gateway, agent: fakeAgent({ calls }) });
		expect(picked.status).toBe(200);
		expect(calls.evaluations).toBe(1);
		expect((await store.readProject(project.project_id))?.interview.rounds[0]?.answers[0]?.raw_text).toBe(lines[1]);
	});
});

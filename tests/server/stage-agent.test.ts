import { describe, expect, test } from 'bun:test';
import { CONFIDENCE_DIMENSIONS, projectSchema } from '../../src/lib/domain/schemas';
import { OPENING_QUESTION, buildStageAgentProjectEvidence, createStageAgent, extractJsonObject, fallbackQuestion, stageAgentEvaluationSchema, stageAgentStartSchema } from '../../src/lib/server/stage-agent';
import type { AgentModelClient } from '../../src/lib/server/model-provider';
import { readAgentVoice } from '../../src/lib/server/agent-voice';

describe('Stage Agent response contract', () => {
	test('accepts strict start and complete eight-dimension evaluation objects', () => {
		expect(stageAgentStartSchema.parse({ message: 'Let us resolve the story.', next_question: 'What changes at the climax?' }).next_question).toContain('climax');
		const parsed = stageAgentEvaluationSchema.parse({
			message: 'That establishes the climax.',
			scores: CONFIDENCE_DIMENSIONS.map((dimension) => ({ dimension, score: 80, notes: 'Supported by the owner answer' })),
			overall: 80,
			resolutions: ['Climax choice'],
			next_question: null
		});
		expect(parsed.scores).toHaveLength(8);
	});

	test('rejects duplicate dimensions and malformed provider text', () => {
		const duplicate = CONFIDENCE_DIMENSIONS.map(() => ({ dimension: 'goal_clarity' as const, score: 80, notes: 'Repeated' }));
		expect(stageAgentEvaluationSchema.safeParse({ message: 'No', scores: duplicate, overall: 80, resolutions: [], next_question: null }).success).toBeFalse();
		expect(() => extractJsonObject('not json')).toThrow('no JSON object');
	});

	test('extracts a fenced JSON response and supplies a deterministic gap question', () => {
		expect(extractJsonObject('```json\n{"message":"Hi","next_question":"Why?"}\n```')).toEqual({ message: 'Hi', next_question: 'Why?' });
		// Plain: one question, no lettered menu, no internal gap notes.
		const question = fallbackQuestion('story_beats');
		expect(question).not.toContain('story_beats');
		expect(question).not.toMatch(/\nA\./);
		expect(question.split('?').length - 1).toBeLessThanOrEqual(2);
	});

	test('serializes the exact owner-approved brief as locked interview evidence', () => {
		const hash = 'a'.repeat(64);
		const project = projectSchema.parse({ schema_version: 1, project_id: 'p', title: 'Pilot', created_at: 'now', updated_at: 'now', version: 2,
			stage: { id: 'S1', state: 'BLOCKED', confidence: null }, seed: { seed_id: 's', title: 'Old seed', brief: 'Historical only', creative_focus: 'full room', created_by: 'gordo' },
			brief_state: { current_version: 1, versions: [{ brief_id: 'b', version: 1, title: 'Locked pilot', slug: 'locked-pilot', logline: 'Exact logline', format: { type: 'teaser', runtime: '60s', aspect: '16:9', platform: 'pitch' }, tone_visual_rules: 'Teal night', must_haves: ['Nina'], must_nots: ['No season ending'], continuity_model: 'Locked faces', audio_approach: 'Trailer House', success_criteria: ['Pilot-first'], content_hash: hash, created_at: 'now' }] },
			approval_history: [{ event: 'brief_locked', brief_id: 'b', brief_version: 1, brief_hash: hash, operator: 'gordo', timestamp: 'now' }], catalog_snapshot: null, creative_room: null, voices: [] });
		const evidence = JSON.parse(buildStageAgentProjectEvidence(project));
		expect(evidence.brief.logline).toBe('Exact logline');
		expect(evidence.brief.content_hash).toBe(hash);
		expect(evidence.brief.approved).toBe(true);
		expect(evidence.brief.approval.operator).toBe('gordo');
	});

	test('opens with a plain summary in names, then asks what the owner wants to work on', async () => {
		const project = projectSchema.parse({ schema_version: 1, project_id: 'p', title: 'Pilot', created_at: 'now', updated_at: 'now', version: 2,
			stage: { id: 'S1', state: 'BLOCKED', confidence: null }, seed: { seed_id: 's', title: 'Pilot', brief: '', creative_focus: 'full room', created_by: 'gordo' }, catalog_snapshot: null, creative_room: null, voices: [] });
		const prompts: string[] = [];
		const client: AgentModelClient = { choice: { provider: 'kimi', model: 'k3', base_url: null }, async generate({ prompt }) { prompts.push(prompt); return '{"message":"Pilot follows Mara Voss and Kai. There is no brief yet."}'; } };
		const opening = await createStageAgent({ client }).start(project, { cast: { show: 'Blood Rush', characters: ['Mara Voss', 'Kai'], places: ['Video Haven'] } });
		expect(opening).toEqual({ message: 'Pilot follows Mara Voss and Kai. There is no brief yet.', next_question: OPENING_QUESTION });
		expect(prompts[0]).toContain('Mara Voss');
		// Only what three sentences need: the places stay for the questions, not the summary.
		expect(prompts[0]).not.toContain('Video Haven');

		// The model failing never blocks the opening: the same facts in plain sentences.
		const broken: AgentModelClient = { ...client, async generate() { throw new Error('offline'); } };
		const plain = await createStageAgent({ client: broken }).start(project, { cast: { characters: ['Mara Voss', 'Kai'], places: [] } });
		expect(plain.message).toBe('Pilot: there is no brief yet. It follows Mara Voss and Kai. There are no shots yet.');
		expect(plain.next_question).toBe(OPENING_QUESTION);
	});

	test('passes the model\'s plain question through instead of swapping in a menu', async () => {
		const project = projectSchema.parse({ schema_version: 1, project_id: 'p', title: 'Pilot', created_at: 'now', updated_at: 'now', version: 2,
			stage: { id: 'S1', state: 'BLOCKED', confidence: null }, seed: { seed_id: 's', title: 'Pilot', brief: '', creative_focus: 'full room', created_by: 'gordo' }, catalog_snapshot: null, creative_room: null, voices: [] });
		const answer = { message: 'Got it: the party scene.', scores: CONFIDENCE_DIMENSIONS.map((dimension) => ({ dimension, score: 40, notes: 'Open' })), overall: 40, resolutions: [], next_question: 'Should Amber arrive before Kai or after him?' };
		const client: AgentModelClient = { choice: { provider: 'kimi', model: 'k3', base_url: null }, async generate() { return JSON.stringify(answer); } };
		const evaluated = await createStageAgent({ client }).evaluate(project, OPENING_QUESTION, 'The party scene');
		expect(evaluated.next_question).toBe('Should Amber arrive before Kai or after him?');
	});

	test('speaks in the shared voice from prompts/agent-voice.md, in the opening and the questions', async () => {
		const project = projectSchema.parse({ schema_version: 1, project_id: 'p', title: 'Pilot', created_at: 'now', updated_at: 'now', version: 2,
			stage: { id: 'S1', state: 'BLOCKED', confidence: null }, seed: { seed_id: 's', title: 'Pilot', brief: '', creative_focus: 'full room', created_by: 'gordo' }, catalog_snapshot: null, creative_room: null, voices: [] });
		const systems: string[] = [];
		const evaluation = { message: 'Got it.', scores: CONFIDENCE_DIMENSIONS.map((dimension) => ({ dimension, score: 40, notes: 'Open' })), overall: 40, resolutions: [], next_question: 'Who throws the party?' };
		const client: AgentModelClient = { choice: { provider: 'kimi', model: 'k3', base_url: null }, async generate({ system }) { systems.push(system); return systems.length === 1 ? '{"message":"Pilot."}' : JSON.stringify(evaluation); } };
		const agent = createStageAgent({ client });
		await agent.start(project);
		await agent.evaluate(project, OPENING_QUESTION, 'The party');
		const voice = await readAgentVoice();
		expect(voice).toContain('creative partner');
		expect(voice).not.toContain('# The Agent');
		for (const system of systems) expect(system).toContain(voice);
	});
});

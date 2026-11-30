import { describe, expect, test } from 'bun:test';
import { EDITOR_MODEL, editorCost } from '../../src/lib/domain/editor';
import { EDITOR_ASK_SYSTEM } from '../../src/lib/domain/live-editor';
import type { Project } from '../../src/lib/domain/schemas';
import type { GeminiClient, GeminiRequest } from '../../src/lib/server/gemini';
import type { EditorRunLine } from '../../src/lib/server/editor';
import { handleEditorAsk, type EditorAskDeps } from '../../src/lib/server/editor-ask';
import { editorProject } from '../helpers/editor-copy';

/**
 * Editor 10 (#113 / V1S-590): a spoken question about the Editor's notes reaches the Editor with the pass's context.
 * The Gemini client is a fake that keeps what it was sent and answers a fixed reply; nothing calls Gemini.
 */

const USAGE = { input_tokens: 2400, output_tokens: 180, thought_tokens: 120 };

function setup(over: Partial<EditorAskDeps> = {}, reply: () => Promise<string> = async () => 'Entry 2, DRP_0050, stalled the run, so I dropped it.') {
	const sent: GeminiRequest[] = [];
	const lines: EditorRunLine[] = [];
	const gemini: GeminiClient = { async generate(request) { sent.push(request); return { text: await reply(), usage: USAGE, finish: 'STOP', body: {} }; } };
	const project = editorProject();
	const deps: EditorAskDeps = {
		gemini,
		readProject: async (id) => (id === project.project_id ? project : null),
		log: { append: async (line) => { lines.push(line); } },
		now: () => new Date('2026-11-30T10:00:00.000Z'),
		...over
	};
	return { deps, sent, lines, project };
}

describe('asking the Editor about its notes', () => {
	test('the question goes to Gemini Pro with the pass context, text only; the answer comes back and the cost is logged', async () => {
		const { deps, sent, lines } = setup();
		const result = await handleEditorAsk(deps, 'p1', { task: 'Why did you drop 49?', cut_id: 'copy', time_s: 2.1 });
		expect(result.status).toBe(200);
		expect(result.body).toEqual({ ok: true, data: { answer: 'Entry 2, DRP_0050, stalled the run, so I dropped it.', copy_cut_id: 'copy', copy_name: 'A1 v001 · Editor', usd: editorCost(USAGE) } });

		expect(sent).toHaveLength(1);
		const [request] = sent;
		expect(request.model).toBe(EDITOR_MODEL);
		expect(request.system).toBe(EDITOR_ASK_SYSTEM);
		expect(request.video).toBeUndefined();
		expect(request.clips).toBeUndefined();
		expect(request.responseJsonSchema).toBeUndefined();
		// The pass context reached it: the summary, the change marker and the note with their state, both entry lists.
		expect(request.text).toContain('Your summary: Tightened the drop: the middle beat stalls.');
		expect(request.text).toContain('change · open: Drop DRP_0050: it stalls the run');
		expect(request.text).toContain('continuity · open: The cup jumps hands');
		expect(request.text).toContain('2. DRP_0050 · hf_b1.mp4');
		expect(request.text).toContain('Your copy, A1 v001 · Editor, as it is now:\n1. DRP_0040');
		expect(request.text).toContain('playhead is at 0:02');
		expect(request.text).toEndWith('The director asks:\n"""Why did you drop 49?"""');

		expect(lines).toEqual([{
			at: '2026-11-30T10:00:00.000Z', project_id: 'p1', cut_id: 'orig', version: 1, model: EDITOR_MODEL, usd: editorCost(USAGE),
			input_tokens: 2400, output_tokens: 180, seconds: 0, ok: true, copy_cut_id: 'copy', message: 'Asked: Why did you drop 49?'
		}]);
	});

	test('from the operator\'s cut, the newest copy made from it is asked about, without a playhead', async () => {
		const { deps, sent } = setup();
		const result = await handleEditorAsk(deps, 'p1', { task: 'why that note?', cut_id: 'orig', time_s: 1 });
		expect(result.status).toBe(200);
		expect(sent[0].text).not.toContain('playhead');
	});

	test('no copy, no key, a bad body, or a failed call: refused, and a failed call is still logged', async () => {
		const bare = setup({ readProject: async () => { const project = editorProject(); return { ...project, production: { ...project.production, cuts: [] } } as Project; } });
		expect(await handleEditorAsk(bare.deps, 'p1', { task: 'why?' })).toMatchObject({ status: 404, body: { ok: false, error: { code: 'NO_COPY' } } });
		expect(bare.sent).toHaveLength(0);

		expect(await handleEditorAsk(setup({ gemini: null }).deps, 'p1', { task: 'why?' })).toMatchObject({ status: 503, body: { error: { code: 'NO_KEY' } } });
		expect(await handleEditorAsk(setup().deps, 'p1', { task: '' })).toMatchObject({ status: 400 });
		expect(await handleEditorAsk(setup().deps, 'nope', { task: 'why?' })).toMatchObject({ status: 404 });

		const broken = setup({}, async () => { throw new Error('quota'); });
		expect(await handleEditorAsk(broken.deps, 'p1', { task: 'why?' })).toMatchObject({ status: 502, body: { error: { message: 'The Editor could not answer: quota', code: 'GEMINI' } } });
		expect(broken.lines).toHaveLength(1);
		expect(broken.lines[0]).toMatchObject({ ok: false, message: 'Asked: why? (quota)' });
	});
});

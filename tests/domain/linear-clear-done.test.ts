import { describe, expect, test } from 'bun:test';
import closedFixture from '../fixtures/linear/closed-pages.json';
import activeFixture from '../fixtures/linear/active-page.json';
import { activeCount, clear, closedIssues, planClear, type ClosedIssue, type Post } from '../../scripts/linear-clear-done';

type Answer = { data: { issues: { nodes: ClosedIssue[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } };
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** Replays Linear's captured pages, checking each request asks for the page after the cursor the last one gave. */
function replay(pages: Answer[]) {
	const calls: Record<string, unknown>[] = [];
	const post: Post = async (_query, variables = {}) => {
		calls.push(variables);
		const index = calls.length - 1;
		const expected = index === 0 ? null : pages[index - 1].data.issues.pageInfo.endCursor;
		expect(variables.after).toBe(expected);
		if (index >= pages.length) throw new Error('asked for a page past the last one');
		return pages[index];
	};
	return { post, calls };
}

const capturedPages = () => {
	const pages = clone(closedFixture.pages) as Answer[];
	// The capture stopped after three pages; the last one stands in for the end of the list.
	pages[pages.length - 1].data.issues.pageInfo.hasNextPage = false;
	return pages;
};

const issue = (id: string, extra: Partial<ClosedIssue> = {}): ClosedIssue => ({
	id,
	identifier: `V1S-${id}`,
	title: `Example ${id}`,
	state: { name: 'Done', type: 'completed' },
	parent: null,
	children: { nodes: [] },
	...extra
});

describe('closedIssues', () => {
	test('follows every page of the captured answer, for team V1S', async () => {
		const pages = capturedPages();
		const { post, calls } = replay(pages);
		const issues = await closedIssues(post, 'V1S', 3);
		expect(calls).toHaveLength(pages.length);
		expect(calls.every((call) => call.team === 'V1S' && call.first === 3)).toBe(true);
		expect(issues.map((i) => i.identifier)).toEqual(pages.flatMap((page) => page.data.issues.nodes.map((n) => n.identifier)));
		expect(issues.every((i) => ['completed', 'canceled'].includes(i.state.type))).toBe(true);
	});

	test('drops an issue that is not Done or Canceled, even if Linear returned it', async () => {
		const pages = capturedPages();
		pages[0].data.issues.nodes[0].state = { name: 'In Progress', type: 'started' };
		const issues = await closedIssues(replay(pages).post, 'V1S', 3);
		expect(issues.map((i) => i.identifier)).not.toContain(pages[0].data.issues.nodes[0].identifier);
	});

	test("throws Linear's error instead of counting nothing", async () => {
		const post: Post = async () => ({ errors: [{ message: 'Authentication required' }] });
		await expect(closedIssues(post)).rejects.toThrow('Authentication required');
	});

	test('throws when a next page is promised without a cursor', async () => {
		const pages = capturedPages();
		pages[0].data.issues.pageInfo.endCursor = null;
		const post: Post = async () => pages[0];
		await expect(closedIssues(post, 'V1S', 3)).rejects.toThrow('no cursor');
	});
});

describe('activeCount', () => {
	test('counts the issues on every page', async () => {
		const first = clone(activeFixture.page) as unknown as Answer;
		const second = clone(first);
		second.data.issues.pageInfo = { hasNextPage: false, endCursor: null };
		const { post } = replay([first, second]);
		expect(await activeCount(post, 3)).toBe(first.data.issues.nodes.length * 2);
	});
});

describe('planClear', () => {
	test('keeps a closed issue with an open sub-issue, since clearing it would take the open one along', () => {
		const plan = planClear([issue('1', { children: { nodes: [{ id: 'open', state: { type: 'started' } }] } }), issue('2')]);
		expect(plan.kept.map((i) => i.id)).toEqual(['1']);
		expect(plan.clear.map((i) => i.id)).toEqual(['2']);
	});

	test('a closed sub-issue goes with its cleared parent or grandparent, not in a call of its own', () => {
		const plan = planClear([issue('p'), issue('c', { parent: { id: 'p' } }), issue('g', { parent: { id: 'c' } }), issue('o', { parent: { id: 'elsewhere' } })]);
		expect(plan.clear.map((i) => i.id)).toEqual(['p', 'o']);
		expect(plan.withParent.map((i) => i.id)).toEqual(['c', 'g']);
	});

	test('a closed sub-issue of a kept parent is cleared on its own', () => {
		const parent = issue('p', { children: { nodes: [{ id: 'c', state: { type: 'completed' } }, { id: 'x', state: { type: 'unstarted' } }] } });
		const plan = planClear([parent, issue('c', { parent: { id: 'p' } })]);
		expect(plan.kept.map((i) => i.id)).toEqual(['p']);
		expect(plan.clear.map((i) => i.id)).toEqual(['c']);
	});
});

describe('clear', () => {
	test('archives one issue per call and reports each failure with its reason', async () => {
		const sent: unknown[] = [];
		const post: Post = async (query, variables) => {
			sent.push({ archive: query.includes('issueArchive'), id: variables?.id });
			if (variables?.id === 'b') return { errors: [{ message: 'Entity not found' }] };
			if (variables?.id === 'c') return { data: { issueArchive: { success: false } } };
			return { data: { issueArchive: { success: true } } };
		};
		const failed = await clear(post, [issue('a'), issue('b'), issue('c')], 'archive', () => {});
		expect(sent).toEqual([{ archive: true, id: 'a' }, { archive: true, id: 'b' }, { archive: true, id: 'c' }]);
		expect(failed).toEqual(['V1S-b: Entity not found', 'V1S-c: Linear did not report success']);
	});

	test('delete sends issueDelete without permanentlyDelete, so issues land in the 30-day trash', async () => {
		let seen = '';
		const post: Post = async (query) => {
			seen = query;
			return { data: { issueDelete: { success: true } } };
		};
		expect(await clear(post, [issue('a')], 'delete', () => {})).toEqual([]);
		expect(seen).toContain('issueDelete');
		expect(seen).not.toContain('permanentlyDelete');
	});
});

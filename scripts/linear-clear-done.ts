// Clears the Done and Canceled issues in Linear team V1S, so the free workspace stays under its 250-issue limit (#126 / V1S-603).
//
//   bun --env-file=.env.local scripts/linear-clear-done.ts            dry run: counts and lists, writes nothing
//   bun --env-file=.env.local scripts/linear-clear-done.ts --archive  archives them (restorable; archived issues don't count toward the limit)
//   bun --env-file=.env.local scripts/linear-clear-done.ts --delete   moves them to Linear's trash (restorable for 30 days)
//
// A write is a real data change: run it only on the operator's word, each time. Reads CLAUDE_LINEAR_API_KEY (BWS hermes_keys);
// the key is sent only to api.linear.app and never printed. Linear's archive and delete both take an issue's sub-issues along,
// so a closed issue with an open sub-issue is kept, and a closed sub-issue whose parent is cleared goes with the parent.

export const TEAM = 'V1S';
export const FREE_LIMIT = 250;
const API = 'https://api.linear.app/graphql';
const TIMEOUT_MS = 20_000;
const CLOSED = ['completed', 'canceled'];

export type Post = (query: string, variables?: Record<string, unknown>) => Promise<unknown>;
export type ClosedIssue = {
	id: string;
	identifier: string;
	title: string;
	state: { name: string; type: string };
	parent: { id: string } | null;
	children: { nodes: { id: string; state: { type: string } }[] };
};
type Page<T> = { nodes: T[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };

export const CLOSED_QUERY = `query Closed($team: String!, $after: String, $first: Int!) {
  issues(first: $first, after: $after, filter: { team: { key: { eq: $team } }, state: { type: { in: ["completed", "canceled"] } } }) {
    nodes { id identifier title state { name type } parent { id } children(first: 50) { nodes { id state { type } } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

export const ACTIVE_QUERY = `query Active($after: String, $first: Int!) {
  issues(first: $first, after: $after) { nodes { id } pageInfo { hasNextPage endCursor } }
}`;

/** Reads `data.issues` from a GraphQL answer, or throws Linear's own error message. */
function issuesOf<T>(answer: unknown): Page<T> {
	const body = answer as { data?: { issues?: Page<T> }; errors?: { message: string }[] };
	if (body?.errors?.length) throw new Error(`Linear: ${body.errors.map((error) => error.message).join('; ')}`);
	if (!body?.data?.issues) throw new Error('Linear answered without data.issues');
	return body.data.issues;
}

/** Every page of a connection, following endCursor until hasNextPage is false. */
async function allPages<T>(post: Post, query: string, variables: Record<string, unknown>, first: number): Promise<T[]> {
	const out: T[] = [];
	let after: string | null = null;
	for (;;) {
		const page: Page<T> = issuesOf<T>(await post(query, { ...variables, after, first }));
		out.push(...page.nodes);
		if (!page.pageInfo.hasNextPage) return out;
		if (!page.pageInfo.endCursor) throw new Error('Linear said there is a next page but gave no cursor');
		after = page.pageInfo.endCursor;
	}
}

/** The Done and Canceled issues in the team, every page of them (Linear's lists already leave archived issues out). */
export async function closedIssues(post: Post, team = TEAM, first = 100): Promise<ClosedIssue[]> {
	const issues = await allPages<ClosedIssue>(post, CLOSED_QUERY, { team }, first);
	// The filter is Linear's; check it here as well, since a write follows.
	return issues.filter((issue) => CLOSED.includes(issue.state.type));
}

/** Issues in the whole workspace that count toward the free limit (not archived, not trashed). */
export async function activeCount(post: Post, first = 100): Promise<number> {
	return (await allPages<{ id: string }>(post, ACTIVE_QUERY, {}, first)).length;
}

export type Plan = {
	/** Cleared one by one. */
	clear: ClosedIssue[];
	/** Closed sub-issues that go with their parent, which is in `clear`. */
	withParent: ClosedIssue[];
	/** Closed issues kept because a sub-issue is still open: clearing them would take the open one along. */
	kept: ClosedIssue[];
};

export function planClear(issues: ClosedIssue[]): Plan {
	const kept = issues.filter((issue) => issue.children.nodes.some((child) => !CLOSED.includes(child.state.type)));
	const keptIds = new Set(kept.map((issue) => issue.id));
	const candidates = issues.filter((issue) => !keptIds.has(issue.id));
	const candidateIds = new Set(candidates.map((issue) => issue.id));
	// A sub-issue goes with its parent only when the parent is itself cleared; walk up, since a grandparent may carry it.
	const parentOf = new Map(issues.map((issue) => [issue.id, issue.parent?.id ?? null]));
	const carried = (issue: ClosedIssue) => {
		for (let parent = issue.parent?.id ?? null, hops = 0; parent && hops < 50; parent = parentOf.get(parent) ?? null, hops++)
			if (candidateIds.has(parent)) return true;
		return false;
	};
	return { clear: candidates.filter((issue) => !carried(issue)), withParent: candidates.filter(carried), kept };
}

export const ARCHIVE = `mutation Archive($id: String!) { issueArchive(id: $id) { success } }`;
export const DELETE = `mutation Delete($id: String!) { issueDelete(id: $id) { success } }`;

/** Archives or trashes each issue in turn; returns the identifiers that failed, with Linear's reason. */
export async function clear(post: Post, issues: ClosedIssue[], mode: 'archive' | 'delete', log = console.log) {
	const failed: string[] = [];
	for (const issue of issues) {
		const field = mode === 'archive' ? 'issueArchive' : 'issueDelete';
		try {
			const body = (await post(mode === 'archive' ? ARCHIVE : DELETE, { id: issue.id })) as {
				data?: Record<string, { success?: boolean } | null>;
				errors?: { message: string }[];
			};
			if (body?.errors?.length) throw new Error(body.errors.map((error) => error.message).join('; '));
			if (body?.data?.[field]?.success !== true) throw new Error('Linear did not report success');
			log(`  ${mode === 'archive' ? 'archived' : 'trashed'} ${issue.identifier}`);
		} catch (cause) {
			failed.push(`${issue.identifier}: ${cause instanceof Error ? cause.message : String(cause)}`);
		}
	}
	return failed;
}

export function linearPost(key: string): Post {
	return async (query, variables) => {
		const response = await fetch(API, {
			method: 'POST',
			headers: { 'content-type': 'application/json', authorization: key },
			body: JSON.stringify({ query, variables }),
			signal: AbortSignal.timeout(TIMEOUT_MS)
		});
		const text = await response.text();
		try {
			return JSON.parse(text);
		} catch {
			throw new Error(`Linear answered ${response.status} without JSON`);
		}
	};
}

async function main() {
	const args = process.argv.slice(2);
	const unknown = args.filter((arg) => arg !== '--archive' && arg !== '--delete');
	if (unknown.length || (args.includes('--archive') && args.includes('--delete'))) {
		console.error('usage: bun --env-file=.env.local scripts/linear-clear-done.ts [--archive | --delete]');
		process.exit(2);
	}
	const mode = args.includes('--archive') ? 'archive' : args.includes('--delete') ? 'delete' : null;
	const key = process.env.CLAUDE_LINEAR_API_KEY;
	if (!key) {
		console.error('CLAUDE_LINEAR_API_KEY is not set. Fetch it from BWS into .env.local (docs/agents/issue-tracker.md, "Clearing done issues").');
		process.exit(1);
	}
	const post = linearPost(key);

	const before = await activeCount(post);
	const issues = await closedIssues(post);
	const plan = planClear(issues);
	console.log(`Workspace: ${before} issues count toward the free limit of ${FREE_LIMIT}.`);
	console.log(`Team ${TEAM}: ${issues.length} Done or Canceled issues.`);
	for (const issue of plan.clear) console.log(`  ${issue.identifier}  [${issue.state.name}]  ${issue.title}`);
	if (plan.withParent.length) console.log(`${plan.withParent.length} closed sub-issues go with their parent: ${plan.withParent.map((i) => i.identifier).join(', ')}`);
	if (plan.kept.length) console.log(`Kept, a sub-issue is still open: ${plan.kept.map((i) => i.identifier).join(', ')}`);
	const total = plan.clear.length + plan.withParent.length;
	if (!mode) {
		console.log(`Dry run: ${total} would be cleared (${plan.clear.length} calls). Nothing was changed. Add --archive or --delete, on the operator's word.`);
		return;
	}

	console.log(`${mode === 'archive' ? 'Archiving' : 'Trashing'} ${total} issues…`);
	const failed = await clear(post, plan.clear, mode);
	const left = await closedIssues(post);
	const after = await activeCount(post);
	console.log(`Done. Team ${TEAM} now has ${left.length} Done or Canceled issues (${plan.kept.length} kept on purpose); the workspace counts ${after} of ${FREE_LIMIT}.`);
	if (failed.length) {
		console.error(`${failed.length} failed:`);
		for (const line of failed) console.error(`  ${line}`);
		process.exitCode = 1;
	}
}

if (import.meta.main) await main();

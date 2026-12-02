// Saves the first pages of Linear's real answer to the clear-done script's read queries into tests/fixtures/linear/,
// three issues a page so the test follows real cursors (#126). Reads only. Titles become "Example issue N"; ids,
// identifiers, states, parent links and cursors stay as Linear gave them.
//   bun --env-file=.env.local scripts/linear-capture-closed.ts
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ACTIVE_QUERY, CLOSED_QUERY, TEAM, linearPost } from './linear-clear-done';

const key = process.env.CLAUDE_LINEAR_API_KEY;
if (!key) {
	console.error('CLAUDE_LINEAR_API_KEY is not set (see docs/agents/issue-tracker.md, "Clearing done issues").');
	process.exit(1);
}
const post = linearPost(key);
const out = join(import.meta.dir, '..', 'tests', 'fixtures', 'linear');
await mkdir(out, { recursive: true });

let n = 0;
const pages: unknown[] = [];
let after: string | null = null;
for (let i = 0; i < 3; i++) {
	const answer = (await post(CLOSED_QUERY, { team: TEAM, after, first: 3 })) as {
		data: { issues: { nodes: { title: string }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } };
	};
	for (const issue of answer.data.issues.nodes) issue.title = `Example issue ${++n}`;
	pages.push(answer);
	if (!answer.data.issues.pageInfo.hasNextPage) break;
	after = answer.data.issues.pageInfo.endCursor;
}
const active = await post(ACTIVE_QUERY, { after: null, first: 3 });
await writeFile(join(out, 'closed-pages.json'), `${JSON.stringify({ captured_at: new Date().toISOString(), pages }, null, 2)}\n`);
await writeFile(join(out, 'active-page.json'), `${JSON.stringify({ captured_at: new Date().toISOString(), page: active }, null, 2)}\n`);
console.log(`saved ${pages.length} closed pages (${n} issues) and one active page`);

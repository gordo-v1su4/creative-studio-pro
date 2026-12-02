// Saves Suno's live tool list (each tool's name, description and input schema) into tests/fixtures/suno/tools.json,
// the read-only `account-me` answer (handle only) into account-me.json and `account-usage` into account-usage.json, with
// placeholders for the handle, plan, numbers and dates, with the stored sign-in (#130).
// Reads only: initialize, tools/list, account-me and account-usage. Run after Connect Suno: `bun scripts/suno-capture-tools.ts`.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openSunoSession, SunoAuthStore } from '../src/lib/server/suno';

const out = join(import.meta.dir, '..', 'tests', 'fixtures', 'suno');
const session = await openSunoSession(new SunoAuthStore(), 'http://localhost');
try {
	const tools = await session.listTools();
	await mkdir(out, { recursive: true });
	await writeFile(join(out, 'tools.json'), `${JSON.stringify({ captured_at: new Date().toISOString(), tools }, null, 2)}\n`);
	console.log(`tools: ${tools.map((tool) => tool.name).join(', ')}`);
	// The repo is public: the profile and usage are saved with their shape only. The handle becomes "example-handle",
	// every number a round made-up one, the plan "Example Plan" and every date 2030-01-01, so nothing of the account lands in git.
	const me = (await session.callReadTool('account-me')) as Record<string, unknown>;
	await writeFile(join(out, 'account-me.json'), `${JSON.stringify({ display_name: me.display_name === undefined ? undefined : 'example-handle', handle: me.handle === undefined ? undefined : 'example-handle' }, null, 2)}\n`);
	const usage = await session.callReadTool('account-usage');
	await writeFile(join(out, 'account-usage.json'), `${JSON.stringify(placeholders(usage), null, 2)}\n`);
	console.log('account-me and account-usage saved with placeholder values');
} finally {
	await session.close();
}

/** The usage answer with its account values replaced: numbers by 1000, dates by 2030-01-01, the plan name by "Example Plan". */
function placeholders(value: unknown, key = ''): unknown {
	if (Array.isArray(value)) return value.map((item) => placeholders(item));
	if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, placeholders(v, k)]));
	if (typeof value === 'number') return 1000;
	if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) return '2030-01-01T00:00:00Z';
	if (typeof value === 'string' && key === 'name') return 'Example Plan';
	return value;
}

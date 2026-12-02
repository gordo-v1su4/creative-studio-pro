// Saves Suno's live tool list (each tool's name, description and input schema) into tests/fixtures/suno/tools.json,
// and the read-only `account-usage` answer into account-usage.json, with the stored sign-in (#130).
// Reads only: initialize, tools/list and account-usage. Run after Connect Suno: `bun scripts/suno-capture-tools.ts`.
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
	const usage = await session.callReadTool('account-usage');
	await writeFile(join(out, 'account-usage.json'), `${JSON.stringify(usage, null, 2)}\n`);
	console.log('account-usage saved; check it for personal details before committing');
} finally {
	await session.close();
}

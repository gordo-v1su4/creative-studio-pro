// Saves Suno's live tool list (each tool's name, description and input schema) into tests/fixtures/suno/tools.json,
// the read-only `account-me` answer (handle only) into account-me.json and `account-usage` into account-usage.json, with the stored sign-in (#130).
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
	// Only the handle of the profile is kept; the avatar and profile links are left out of git.
	const me = (await session.callReadTool('account-me')) as Record<string, unknown>;
	await writeFile(join(out, 'account-me.json'), `${JSON.stringify({ display_name: me.display_name, handle: me.handle }, null, 2)}\n`);
	const usage = await session.callReadTool('account-usage');
	await writeFile(join(out, 'account-usage.json'), `${JSON.stringify(usage, null, 2)}\n`);
	console.log('account-usage saved; check it for personal details before committing');
} finally {
	await session.close();
}

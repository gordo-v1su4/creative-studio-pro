// Saves Suno's live tool list (each tool's name, description and input schema) into tests/fixtures/suno/tools.json,
// and the read-only `billing-credits` answer into billing-credits.json, with the stored sign-in (#130).
// Reads only: initialize, tools/list and billing-credits. Run after Connect Suno: `bun scripts/suno-capture-tools.ts`.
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
	const billing = await session.callReadTool('billing-credits');
	await writeFile(join(out, 'billing-credits.json'), `${JSON.stringify(billing, null, 2)}\n`);
	console.log('billing-credits saved; check it for personal details before committing');
} finally {
	await session.close();
}

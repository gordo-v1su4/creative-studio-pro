/**
 * Pull a real project's JSON from Hosted Studio into this copy (GitHub #123, ADR 0007). One way, read only:
 *
 *   bun run pull-project <project-id | code like TR130 or EP101>
 *   bun run pull-project --all
 *   bun run pull-project TR130 --yes      (replace a copy changed here without asking)
 *
 * Needs in .env.local: CSP_STUDIO_ORIGIN (BWS CREATIVE_STUDIO_PRO_HOSTED_ORIGIN), CSP_OPERATOR_TOKEN (BWS
 * CREATIVE_STUDIO_PRO_OPERATOR_TOKEN) and CSP_PROJECT_ROOT (default data/projects). Writes ledger.jsonl, prep.json, canvas-layout.json and
 * a pulled.json mark into <root>/<id>/, and the series record into series/ beside the root. No media.
 */
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pullProjects } from '../src/lib/server/pull-project';

const args = process.argv.slice(2);
const yes = args.includes('--yes');
const wanted = args.find((arg) => arg !== '--yes');
const token = process.env.CSP_OPERATOR_TOKEN?.trim();
const origin = process.env.CSP_STUDIO_ORIGIN?.trim();
if (!wanted) {
	console.error('Usage: bun run pull-project <project-id | code like TR130> [--yes]  |  bun run pull-project --all');
	process.exit(2);
}
if (!token || !origin) {
	console.error('Set CSP_OPERATOR_TOKEN and CSP_STUDIO_ORIGIN in .env.local from BWS (CREATIVE_STUDIO_PRO_OPERATOR_TOKEN, CREATIVE_STUDIO_PRO_HOSTED_ORIGIN)');
	process.exit(2);
}

const root = resolve(process.env.CSP_PROJECT_ROOT?.trim() || 'data/projects');

async function confirm(question: string): Promise<boolean> {
	console.warn(`Warning: ${question}`);
	if (yes) return true;
	if (!process.stdin.isTTY) {
		console.warn('Not replaced (no terminal to ask in; pass --yes to replace).');
		return false;
	}
	const ask = createInterface({ input: process.stdin, output: process.stdout });
	const answer = await ask.question('Replace it? Local changes are lost. [y/N] ');
	ask.close();
	return /^y(es)?$/i.test(answer.trim());
}

try {
	console.log(`Pulling from ${origin} into ${root}`);
	const results = await pullProjects({ origin, token, root, confirm, log: (line) => console.log(line) }, wanted);
	const pulled = results.filter((result) => result.status === 'pulled').length;
	console.log(`${pulled} of ${results.length} project${results.length === 1 ? '' : 's'} pulled. They are read-only here; change them on Hosted Studio.`);
} catch (cause) {
	console.error(cause instanceof Error ? cause.message : cause);
	process.exit(1);
}

/**
 * #119 / V1S-596 step 3: with each project's files/ renamed aside, every take (original, poster, strip) and every
 * moved file still plays from the app's media route. Asks the running app over HTTP with byte ranges, the way a
 * player seeks, and signs in as the studio's own scripts do (CSP_OPERATOR_TOKEN as x-csp-gateway).
 *
 * Run inside the Studio container:  bun /tmp/media-proof.js [--base=http://127.0.0.1:3000] [--only=<project id>]
 */
import { readdir } from 'node:fs/promises';
import { extname } from 'node:path';
import { ProjectStore } from '../src/lib/adapters/project-store';

const root = process.env.CSP_PROJECT_ROOT;
const token = process.env.CSP_OPERATOR_TOKEN?.trim();
if (!root || !token) throw new Error('Run in the configured Studio runtime (CSP_PROJECT_ROOT, CSP_OPERATOR_TOKEN)');
const flag = (name: string) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.split('=')[1];
const base = flag('base') ?? 'http://127.0.0.1:3000';
const only = flag('only');
const PLAYABLE = new Set(['.mp4', '.mov', '.webm', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.wav', '.mp3', '.m4a']);
const VIDEO = new Set(['.mp4', '.mov', '.webm']);
const store = new ProjectStore({ root });

type Check = { project: string; what: string; url: string };
const checks: Check[] = [];
for (const id of (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name)) {
	if (only && id !== only) continue;
	const project = await store.readProject(id);
	if (!project) continue;
	const urls = new Map<string, string>();
	for (const take of project.production.assets) urls.set(take.url.split(/[?#]/)[0], `take ${take.name}`);
	for (const path of Object.keys(project.stored_files ?? {})) {
		const url = `/api/projects/${id}/files/${path.split('/').map(encodeURIComponent).join('/')}`;
		if (!urls.has(url)) urls.set(url, `file ${path}`);
	}
	for (const [url, what] of urls) {
		const ext = extname(decodeURIComponent(url)).toLowerCase();
		if (!PLAYABLE.has(ext)) continue;
		checks.push({ project: project.title, what, url });
		if (VIDEO.has(ext) && what.startsWith('take')) {
			checks.push({ project: project.title, what: `${what} · poster`, url: `${url}?poster=1` });
			checks.push({ project: project.title, what: `${what} · strip`, url: `${url}?strip=1` });
		}
	}
}

let ok = 0;
const failed: string[] = [];
async function run(check: Check) {
	const still = /[?&](poster|strip)=1/.test(check.url);
	for (let attempt = 0; attempt < 3; attempt++) {
		try {
			const response = await fetch(base + check.url, { headers: { 'x-csp-gateway': token!, ...(still ? {} : { range: 'bytes=0-65535' }) }, redirect: 'manual', signal: AbortSignal.timeout(180_000) });
			const body = new Uint8Array(await response.arrayBuffer());
			const good = still ? response.status === 200 && body.byteLength > 100 : (response.status === 206 || response.status === 200) && body.byteLength > 0;
			if (good) { ok++; return; }
			if (attempt === 2) failed.push(`${response.status} ${check.project} · ${check.what} · ${check.url}`);
		} catch (cause) {
			if (attempt === 2) failed.push(`ERR ${check.project} · ${check.what}: ${cause instanceof Error ? cause.message : cause}`);
		}
		await Bun.sleep(2000);
	}
}
for (let i = 0; i < checks.length; i += 4) await Promise.all(checks.slice(i, i + 4).map(run));
for (const line of failed) console.log(line);
console.log(`proof: ${ok} of ${checks.length} answered with media${only ? ` (${only})` : ''}`);
if (failed.length) process.exit(1);

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { foldLedger, pullProjects, type PullDeps } from '../../src/lib/server/pull-project';
import { exportFile, readPulledMark, refusePulledChange } from '../../src/lib/server/pulled-copy';
import { ProjectStore } from '../../src/lib/adapters/project-store';

/**
 * `bun run pull-project` (GitHub #123) against a fake Hosted Studio that answers with replies captured from the real
 * one (tests/fixtures/hosted-studio): one way, GET only, JSON only.
 */

const FIXTURES = join(import.meta.dir, '../fixtures/hosted-studio');
const fixture = (name: string) => readFile(join(FIXTURES, name), 'utf8');
const TR130 = '01a2067a-6cdc-7d1f-b28c-19429297cb80';
const TOKEN = 'operator-token';

type Call = { method: string; path: string; token: string | null };
async function fakeHostedStudio(options: { exportRoute?: boolean } = {}) {
	const projects = await fixture('projects.json');
	const ledger = await fixture('tr130-ledger-tail.jsonl');
	const layout = await fixture('tr130-canvas-layout.json');
	const prepMissing = await fixture('tr130-prep-404.json');
	const series = await fixture('tr130-series.json');
	const project = foldLedger(ledger);
	const calls: Call[] = [];
	const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(String(input));
		const headers = new Headers(init?.headers);
		calls.push({ method: init?.method ?? 'GET', path: url.pathname, token: headers.get('x-csp-gateway') });
		// As the real origin: a wrong token gets the sign-in hook's 401 text.
		if (headers.get('x-csp-gateway') !== TOKEN) return new Response('Sign in through the studio domain', { status: 401, headers: { 'cache-control': 'no-store' } });
		if (url.pathname === '/api/projects') return new Response(projects, { headers: { 'content-type': 'application/json' } });
		if (url.pathname === `/api/projects/${TR130}`) return Response.json({ project, layout: JSON.parse(layout) });
		const exported = /^\/api\/projects\/([^/]+)\/export\/(.+)$/.exec(url.pathname);
		// Before the release, SvelteKit's own 404 page (HTML) answers the export route.
		if (exported && options.exportRoute === false) return new Response('<!doctype html><h1>404</h1>', { status: 404, headers: { 'content-type': 'text/html' } });
		if (exported?.[1] === TR130) {
			// TR130 has no Prep on Hosted Studio: the route's own 404, as captured.
			if (exported[2] === 'prep.json') return new Response(prepMissing, { status: 404, headers: { 'content-type': 'application/json' } });
			const body = { 'ledger.jsonl': ledger, 'canvas-layout.json': layout, 'series.json': series }[exported[2]];
			if (body !== undefined) return new Response(body, { headers: { 'content-type': 'application/json' } });
		}
		if (exported) return Response.json({ ok: false, error: { code: 'NOT_FOUND', message: `Project ${exported[1]} has no ${exported[2]}` } }, { status: 404 });
		// Any other project: its summary only, with no code (they are not TR130).
		const other = /^\/api\/projects\/([^/]+)$/.exec(url.pathname);
		if (other) return Response.json({ project: { project_id: other[1], title: 'other', review_room: null, series: null } });
		return new Response('unexpected', { status: 500 });
	}) as typeof globalThis.fetch;
	return { calls, fetch, ledger, layout, series };
}

let dataDir: string;
let root: string;
beforeEach(async () => {
	dataDir = await mkdtemp(join(tmpdir(), 'pull-project-'));
	root = join(dataDir, 'projects');
	await mkdir(root);
});
afterEach(() => rm(dataDir, { recursive: true, force: true }));

const deps = (fetch: typeof globalThis.fetch, confirm: PullDeps['confirm'] = async () => { throw new Error('should not ask'); }): PullDeps => ({
	origin: 'https://studio.test', token: TOKEN, root, fetch, confirm, now: () => new Date('2026-12-02T05:00:00Z')
});

describe('pull-project', () => {
	test('pulls TR130 by code: its JSON and the series record, a pull mark, no Prep it lacks, and no files/', async () => {
		const hosted = await fakeHostedStudio();
		const [result] = await pullProjects(deps(hosted.fetch), 'tr130');
		expect(result).toMatchObject({ project_id: TR130, code: 'TR130', status: 'pulled' });
		const folder = join(root, TR130);
		expect((await readdir(folder)).sort()).toEqual(['canvas-layout.json', 'ledger.jsonl', 'pulled.json']);
		expect(await readFile(join(folder, 'ledger.jsonl'), 'utf8')).toBe(hosted.ledger);
		const seriesId = (JSON.parse(hosted.series) as { series_id: string }).series_id;
		expect(await readFile(join(dataDir, 'series', `${seriesId}.json`), 'utf8')).toBe(hosted.series);
		// The app opens it as it is.
		const project = await new ProjectStore({ root }).readProject(TR130);
		expect(project?.version).toBe(result.version);
		expect(await readPulledMark(root, TR130)).toMatchObject({ code: 'TR130', origin: 'https://studio.test', pulled_at: '2026-12-02T05:00:00.000Z', series_id: seriesId });
	});

	test('only ever GETs, always with the operator token', async () => {
		const hosted = await fakeHostedStudio();
		await pullProjects(deps(hosted.fetch), TR130);
		expect(hosted.calls.length).toBeGreaterThan(0);
		expect(hosted.calls.every((call) => call.method === 'GET' && call.token === TOKEN)).toBe(true);
		expect(hosted.calls.map((call) => call.path)).not.toContain(expect.stringContaining('/files/'));
	});

	test('a pulled copy left alone is replaced without asking; one changed here asks, and a no keeps it', async () => {
		const hosted = await fakeHostedStudio();
		await pullProjects(deps(hosted.fetch), TR130);
		await pullProjects(deps(hosted.fetch), TR130);
		const layoutPath = join(root, TR130, 'canvas-layout.json');
		await writeFile(layoutPath, '{"edited":true}');
		const questions: string[] = [];
		const [kept] = await pullProjects(deps(hosted.fetch, async (question) => { questions.push(question); return false; }), TR130);
		expect(kept.status).toBe('skipped');
		expect(questions[0]).toContain('changed here since the pull (canvas-layout.json)');
		expect(await readFile(layoutPath, 'utf8')).toBe('{"edited":true}');
		const [replaced] = await pullProjects(deps(hosted.fetch, async () => true), TR130);
		expect(replaced.status).toBe('pulled');
		expect(await readFile(layoutPath, 'utf8')).toBe(hosted.layout);
	});

	test('a project this copy holds but never pulled is not replaced without a yes', async () => {
		const hosted = await fakeHostedStudio();
		await mkdir(join(root, TR130));
		await writeFile(join(root, TR130, 'ledger.jsonl'), 'local\n');
		const questions: string[] = [];
		await pullProjects(deps(hosted.fetch, async (question) => { questions.push(question); return false; }), TR130);
		expect(questions[0]).toContain('this copy holds it but did not pull it');
		expect(await readFile(join(root, TR130, 'ledger.jsonl'), 'utf8')).toBe('local\n');
	});

	test('a refused token, an unknown code and a Hosted Studio without the export route fail and write nothing', async () => {
		const hosted = await fakeHostedStudio();
		await expect(pullProjects({ ...deps(hosted.fetch), token: 'wrong' }, 'TR130')).rejects.toThrow('refused the operator token (401');
		await expect(pullProjects(deps(hosted.fetch), 'TR999')).rejects.toThrow('no project TR999');
		const old = await fakeHostedStudio({ exportRoute: false });
		await expect(pullProjects(deps(old.fetch), TR130)).rejects.toThrow('no export route yet');
		expect(await readdir(root)).toEqual([]);
	});

	test('a series record made or changed here is not replaced without a yes', async () => {
		const hosted = await fakeHostedStudio();
		const seriesId = (JSON.parse(hosted.series) as { series_id: string }).series_id;
		const seriesPath = join(dataDir, 'series', `${seriesId}.json`);
		await mkdir(join(dataDir, 'series'));
		await writeFile(seriesPath, '{"local":true}');
		const questions: string[] = [];
		const [kept] = await pullProjects(deps(hosted.fetch, async (question) => { questions.push(question); return false; }), TR130);
		expect(kept.status).toBe('skipped');
		expect(questions[0]).toContain(`series record series/${seriesId}.json was made or changed here`);
		expect(await readFile(seriesPath, 'utf8')).toBe('{"local":true}');
		await pullProjects(deps(hosted.fetch, async () => true), TR130);
		// Pulled now, so a second pull replaces it without asking.
		await pullProjects(deps(hosted.fetch), TR130);
		expect(await readFile(seriesPath, 'utf8')).toBe(hosted.series);
	});

	test('an unreadable pull mark asks instead of failing', async () => {
		const hosted = await fakeHostedStudio();
		await pullProjects(deps(hosted.fetch), TR130);
		await writeFile(join(root, TR130, 'pulled.json'), '{not json');
		const questions: string[] = [];
		await pullProjects(deps(hosted.fetch, async (question) => { questions.push(question); return true; }), TR130);
		expect(questions[0]).toContain('its pull mark is unreadable');
		expect(await readPulledMark(root, TR130)).not.toBeNull();
	});

	test('a ledger cut mid-record is refused', () => {
		expect(() => foldLedger('{"type":')).toThrow('ends mid-record');
	});
});

describe('export route and the read-only copy', () => {
	test('hands out the ledger to its last whole line, and the series the project needs', async () => {
		const hosted = await fakeHostedStudio();
		await mkdir(join(root, TR130));
		await writeFile(join(root, TR130, 'ledger.jsonl'), hosted.ledger + '{"type":"project.upd');
		expect((await exportFile(root, TR130, 'ledger.jsonl'))?.body).toBe(hosted.ledger);
		expect(await exportFile(root, TR130, 'prep.json')).toBeNull();
		await writeFile(join(root, TR130, 'ledger.jsonl'), hosted.ledger);
		const series = JSON.parse(hosted.series) as { series_id: string };
		await mkdir(join(dataDir, 'series'));
		await writeFile(join(dataDir, 'series', `${series.series_id}.json`), hosted.series);
		const exported = await exportFile(root, TR130, 'series.json');
		expect(JSON.parse(exported!.body).series_id).toBe(series.series_id);
	});

	test('refuses every change to a pulled project, its series, and nothing else', async () => {
		const hosted = await fakeHostedStudio();
		await pullProjects(deps(hosted.fetch), TR130);
		const seriesId = (JSON.parse(hosted.series) as { series_id: string }).series_id;
		const call = (method: string, path: string, body?: unknown) => refusePulledChange(root, new Request(`http://local${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) }), path);
		const refused = await call('POST', `/api/projects/${TR130}/layout`, {});
		expect(refused?.status).toBe(409);
		expect((await refused!.json()).error.code).toBe('READ_ONLY_COPY');
		expect((await call('POST', `/api/series/${seriesId}`, { action: 'sync' }))?.status).toBe(409);
		expect((await call('POST', '/api/series/another-series', { action: 'episode_codes', project_id: TR130 }))?.status).toBe(409);
		expect(await call('POST', '/api/series/another-series', { action: 'sync' })).toBeNull();
		expect(await call('GET', `/api/projects/${TR130}/files/a.mp4`)).toBeNull();
		expect(await call('POST', '/api/projects/01a2067a-0000-7000-8000-00000000a861/layout', {})).toBeNull();
		expect(await call('POST', '/api/projects', {})).toBeNull();
		// A malformed escape in the path names no project: let through (the route answers it), never a thrown URIError.
		expect(await call('POST', '/api/projects/%E0%A4%A/layout', {})).toBeNull();
		expect(await call('POST', '/api/series/%E0%A4%A', { action: 'sync' })).toBeNull();
		expect((await call('POST', '/api/series/%E0%A4%A', { action: 'episode_codes', project_id: TR130 }))?.status).toBe(409);
	});
});

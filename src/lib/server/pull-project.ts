import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { idSchema, ledgerEventSchema, projectSchema, type Project, type ProjectSummary } from '$lib/domain/schemas';
import { projectCodeOf } from '$lib/domain/shot-codes';
import { PULLED_MARK, pulledMarkSchema, type ExportFile, type PulledMark } from '$lib/server/pulled-copy';

/**
 * `bun run pull-project <id|code>` / `--all` (GitHub #123, ADR 0007): a one-way, read-only download of a real
 * project's JSON from Hosted Studio into this copy's project root. Only GETs, with the operator token as
 * `x-csp-gateway`; never media, never a `files/` folder. Media then plays as on the App VM: takes from Review Room,
 * every other file from the studio store through the project's `stored_files`.
 */

export type PullDeps = {
	/** Hosted Studio, e.g. https://studio.v1su4.com */
	origin: string;
	token: string;
	/** This copy's project root (CSP_PROJECT_ROOT); series records go beside it in `series/`. */
	root: string;
	fetch?: typeof globalThis.fetch;
	/** Asked before replacing a project that was changed here, or that this copy holds but did not pull. */
	confirm: (question: string) => Promise<boolean>;
	log?: (line: string) => void;
	now?: () => Date;
};

export type PullResult = { project_id: string; code: string | null; title: string; version: number; status: 'pulled' | 'skipped'; files: string[] };

const PROJECT_FILES = ['ledger.jsonl', 'prep.json', 'canvas-layout.json'] as const;
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

class HostedStudio {
	constructor(private readonly deps: PullDeps) {}

	/** Every read goes through here: a GET with the operator token, no redirects followed (a redirect is a sign-in page). */
	private async get(path: string): Promise<Response> {
		const url = new URL(path, this.deps.origin);
		const response = await (this.deps.fetch ?? fetch)(url, { method: 'GET', headers: { 'x-csp-gateway': this.deps.token, accept: 'application/json' }, redirect: 'manual' });
		if (response.status === 401 || (response.status >= 300 && response.status < 400)) {
			throw new Error(`Hosted Studio refused the operator token (${response.status} on ${url.pathname}); check CSP_OPERATOR_TOKEN`);
		}
		return response;
	}

	async json<T>(path: string): Promise<T> {
		const response = await this.get(path);
		if (!response.ok) throw new Error(`GET ${path} failed: ${response.status}`);
		return (await response.json()) as T;
	}

	/** A project file's text, or null when Hosted Studio has none. */
	async file(projectId: string, name: ExportFile): Promise<string | null> {
		const path = `/api/projects/${projectId}/export/${name}`;
		const response = await this.get(path);
		if (response.status === 404) {
			const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
			// SvelteKit's own 404 (no JSON error from the route) means this Hosted Studio has no export route yet.
			if (name === 'ledger.jsonl' && !body?.error?.message) throw new Error('Hosted Studio has no export route yet: it needs a release with GitHub #123');
			return null;
		}
		if (!response.ok) throw new Error(`GET ${path} failed: ${response.status}`);
		return response.text();
	}
}

/** The project a ledger folds to, checked record by record as the app reads it; throws on a cut or unknown record. */
export function foldLedger(text: string): Project {
	if (!text.endsWith('\n')) throw new Error('The ledger ends mid-record');
	let last: unknown = null;
	for (const line of text.split('\n')) {
		if (!line.trim()) continue;
		const parsed = ledgerEventSchema.safeParse(JSON.parse(line));
		if (!parsed.success) throw new Error(`Uninterpretable ledger record: ${parsed.error.issues[0]?.message ?? 'unknown'}`);
		last = parsed.data.payload;
	}
	if (!last) throw new Error('The ledger is empty');
	return projectSchema.parse(last);
}

/** Which projects to pull: `--all`, a project id, or a code (TR130, EP101). Titles that start with the code are tried first. */
export async function resolveProjects(hosted: HostedStudio, wanted: string): Promise<ProjectSummary[]> {
	const { projects } = await hosted.json<{ projects: ProjectSummary[] }>('/api/projects');
	if (wanted === '--all') return projects;
	const byId = projects.find((project) => project.project_id === wanted);
	if (byId) return [byId];
	const code = wanted.toUpperCase();
	const titled = (summary: ProjectSummary) => summary.title.toUpperCase().startsWith(code);
	const ordered = [...projects.filter(titled), ...projects.filter((summary) => !titled(summary))];
	const matches: ProjectSummary[] = [];
	for (const summary of ordered) {
		const { project } = await hosted.json<{ project: Project }>(`/api/projects/${summary.project_id}`);
		if (projectCodeOf(project)?.toUpperCase() === code) matches.push(summary);
		// A title that names the code and carries it is the one; no need to read every other project.
		if (matches.length && titled(summary) && !summary.archived_at) return [summary];
	}
	const live = matches.filter((summary) => !summary.archived_at);
	if (matches.length > 1 && live.length !== 1) throw new Error(`${matches.length} projects have the code ${wanted}: ${matches.map((match) => match.project_id).join(', ')}`);
	if (!matches.length) throw new Error(`Hosted Studio has no project ${wanted}`);
	return live.length ? [live[0]] : matches;
}

const parseMark = (text: string | null): PulledMark | null => {
	if (text === null) return null;
	try { return pulledMarkSchema.parse(JSON.parse(text)); } catch { return null; }
};

/**
 * Why replacing what this copy holds needs a yes, or null when it is safe: nothing there, or exactly what a pull
 * wrote. The series record counts as pulled when any pulled project recorded the same digest for it.
 */
async function localChanges(root: string, folder: string, seriesKey: string | null): Promise<string | null> {
	const markText = await readFile(join(folder, PULLED_MARK), 'utf8').catch(() => null);
	const present = await Promise.all(PROJECT_FILES.map((name) => readFile(join(folder, name), 'utf8').catch(() => null)));
	const reasons: string[] = [];
	if (markText === null) {
		if (present.some((text) => text !== null)) reasons.push('this copy holds it but did not pull it');
	} else {
		const mark = parseMark(markText);
		if (!mark) reasons.push('its pull mark is unreadable');
		else {
			const changed = PROJECT_FILES.filter((name, index) => (present[index] === null ? undefined : sha256(present[index]!)) !== mark.files[name]);
			if (changed.length) reasons.push(`changed here since the pull (${changed.join(', ')})`);
		}
	}
	const series = seriesKey ? await readFile(join(dirname(root), seriesKey), 'utf8').catch(() => null) : null;
	if (seriesKey && series !== null) {
		const names = await readdir(root).catch(() => [] as string[]);
		const marks = await Promise.all(names.map(async (name) => parseMark(await readFile(join(root, name, PULLED_MARK), 'utf8').catch(() => null))));
		const digest = sha256(series);
		if (!marks.some((mark) => mark?.files[seriesKey] === digest)) reasons.push(`its series record ${seriesKey} was made or changed here`);
	}
	return reasons.length ? reasons.join('; ') : null;
}

async function writeAtomic(path: string, text: string): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	await writeFile(`${path}.pulling`, text, 'utf8');
	await rename(`${path}.pulling`, path);
}

/** Pull one project: read every file first, check the ledger, then write; nothing is written if a read fails. */
async function pullOne(hosted: HostedStudio, deps: PullDeps, summary: ProjectSummary): Promise<PullResult> {
	const id = idSchema.parse(summary.project_id);
	const [ledger, prep, layout, series] = await Promise.all([
		hosted.file(id, 'ledger.jsonl'), hosted.file(id, 'prep.json'), hosted.file(id, 'canvas-layout.json'), hosted.file(id, 'series.json')
	]);
	if (ledger === null) throw new Error(`Hosted Studio has no ledger for ${id}`);
	const project = foldLedger(ledger);
	if (project.project_id !== id) throw new Error(`The ledger for ${id} is project ${project.project_id}`);
	const seriesRecord = series === null ? null : (JSON.parse(series) as { series_id?: unknown });
	const seriesId = typeof seriesRecord?.series_id === 'string' ? seriesRecord.series_id.replace(/[^a-z0-9-]/gi, '') : null;
	const code = projectCodeOf(project);
	const result = { project_id: id, code, title: project.title, version: project.version };

	const folder = join(deps.root, id);
	const seriesKey = series !== null && seriesId ? `series/${seriesId}.json` : null;
	const changes = await localChanges(deps.root, folder, seriesKey);
	if (changes && !(await deps.confirm(`${code ?? project.title} (${id}): ${changes}. Replace it with Hosted Studio's version ${project.version}?`))) {
		return { ...result, status: 'skipped', files: [] };
	}

	const files: Record<string, string | null> = { 'ledger.jsonl': ledger, 'prep.json': prep, 'canvas-layout.json': layout };
	const written: string[] = [];
	for (const [name, text] of Object.entries(files)) {
		if (text === null) await rm(join(folder, name), { force: true });
		else { await writeAtomic(join(folder, name), text); written.push(name); }
	}
	if (seriesKey) {
		await writeAtomic(join(dirname(deps.root), seriesKey), series!);
		written.push(seriesKey);
	}
	const mark: PulledMark = {
		schema_version: 1, ...result, origin: new URL(deps.origin).origin, pulled_at: (deps.now?.() ?? new Date()).toISOString(), series_id: seriesId,
		files: Object.fromEntries([...Object.entries(files), ...(seriesKey ? [[seriesKey, series]] : [])].flatMap(([name, text]) => (text === null ? [] : [[name!, sha256(text!)]])))
	};
	await writeAtomic(join(folder, PULLED_MARK), JSON.stringify(mark, null, '\t') + '\n');
	return { ...result, status: 'pulled', files: written };
}

export async function pullProjects(deps: PullDeps, wanted: string): Promise<PullResult[]> {
	const hosted = new HostedStudio(deps);
	const results: PullResult[] = [];
	for (const summary of await resolveProjects(hosted, wanted)) {
		const result = await pullOne(hosted, deps, summary);
		deps.log?.(`${result.status === 'pulled' ? 'pulled' : 'kept   '} ${(result.code ?? '').padEnd(6)} ${result.title}  v${result.version}  ${result.project_id}${result.files.length ? `  (${result.files.join(', ')})` : ''}`);
		results.push(result);
	}
	return results;
}

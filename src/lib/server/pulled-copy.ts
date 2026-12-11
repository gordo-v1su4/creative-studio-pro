import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { idSchema } from '$lib/domain/schemas';
import { ProjectStore } from '$lib/adapters/project-store';
import { SeriesStore } from '$lib/server/series';
import { seriesFor } from '$lib/server/story-brief';

/**
 * A local copy of a real project, pulled one way from Hosted Studio (GitHub #123, ADR 0007): its JSON only, never
 * media. Hosted Studio hands each file out (`exportFile`, GET only); `bun run pull-project` writes them into the
 * local project root with a `pulled.json` mark, and the local copy then refuses every change to that project.
 */

/** The files a pull carries, by the name the export route answers to. `series.json` is the series cache it needs. */
export const EXPORT_FILES = ['ledger.jsonl', 'prep.json', 'canvas-layout.json', 'series.json'] as const;
export type ExportFile = (typeof EXPORT_FILES)[number];
export const isExportFile = (name: string): name is ExportFile => (EXPORT_FILES as readonly string[]).includes(name);

/** The mark a pull leaves in the project folder: where it came from, and each file's digest as pulled. */
export const PULLED_MARK = 'pulled.json';
export const pulledMarkSchema = z.object({
	schema_version: z.literal(1),
	project_id: z.string(),
	code: z.string().nullable(),
	title: z.string(),
	version: z.number(),
	origin: z.string(),
	pulled_at: z.string(),
	series_id: z.string().nullable(),
	/** sha256 of each project file as pulled; a re-pull compares them to tell a local edit. */
	files: z.record(z.string(), z.string())
});
export type PulledMark = z.infer<typeof pulledMarkSchema>;

/**
 * One of a project's files as Hosted Studio holds it, or null when the project (or that file) has none.
 * The ledger is cut back to its last whole line, so a read during an append never hands out half a record.
 */
export async function exportFile(root: string, projectId: string, name: ExportFile): Promise<{ body: string; type: string } | null> {
	const id = idSchema.parse(projectId);
	const store = new ProjectStore({ root });
	if (name === 'series.json') {
		const project = await store.readProject(id);
		const record = project ? await seriesFor(project, SeriesStore.beside(root)) : null;
		return record ? { body: JSON.stringify(record, null, '\t'), type: 'application/json' } : null;
	}
	const text = await readFile(join(root, id, name), 'utf8').catch(() => null);
	if (text === null) return null;
	if (name !== 'ledger.jsonl') return { body: text, type: 'application/json' };
	const whole = text.slice(0, text.lastIndexOf('\n') + 1);
	return whole ? { body: whole, type: 'application/x-ndjson' } : null;
}

/** The pull mark of a project in this copy, or null when it was not pulled (or the id is not a project id). */
export async function readPulledMark(root: string, projectId: string): Promise<PulledMark | null> {
	const id = idSchema.safeParse(projectId);
	if (!id.success) return null;
	const text = await readFile(join(root, id.data, PULLED_MARK), 'utf8').catch(() => null);
	if (text === null) return null;
	try { return pulledMarkSchema.parse(JSON.parse(text)); } catch { return null; }
}

const PROJECT_API = /^\/api\/projects\/([^/]+)(?:\/|$)/;
const SERIES_API = /^\/api\/series\/([^/]+)(?:\/|$)/;

/** Every pull mark in this copy. */
async function pulledMarks(root: string): Promise<PulledMark[]> {
	const names = await readdir(root).catch(() => [] as string[]);
	const marks = await Promise.all(names.map((name) => readPulledMark(root, name)));
	return marks.filter((mark): mark is PulledMark => mark !== null);
}

/** A path segment decoded, or null when its escapes are malformed. */
const decoded = (segment: string) => { try { return decodeURIComponent(segment); } catch { return null; } };

const refusal = (mark: PulledMark) => {
	const message = `${mark.code ?? mark.title} is a read-only copy pulled from Hosted Studio; change it there (${mark.origin}).`;
	return new Response(JSON.stringify({ ok: false, error: { code: 'READ_ONLY_COPY', message, retryable: false, source: 'pulled-copy' } }), { status: 409, headers: { 'content-type': 'application/json' } });
};

/**
 * A refusal for a change to a pulled project in this copy, or null to let the request through. A change under
 * `/api/projects/<id>` is refused for a pulled project; one under `/api/series/<id>` for the series a pulled project
 * came with, or one naming a pulled project as `project_id` (the series routes write projects, Notion and Review Room).
 */
export async function refusePulledChange(root: string, request: Request, pathname: string): Promise<Response | null> {
	if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS') return null;
	const project = PROJECT_API.exec(pathname);
	if (project) {
		// A malformed escape (`%E0%A4%A`) names no project, pulled or not: let the route answer it, never a 500 here.
		const id = decoded(project[1]);
		const mark = id === null ? null : await readPulledMark(root, id);
		return mark ? refusal(mark) : null;
	}
	const series = SERIES_API.exec(pathname);
	if (!series) return null;
	const marks = await pulledMarks(root);
	if (!marks.length) return null;
	const seriesId = decoded(series[1]);
	const body = (await request.clone().json().catch(() => null)) as { project_id?: unknown } | null;
	const mark = marks.find((entry) => (seriesId !== null && entry.series_id === seriesId) || entry.project_id === body?.project_id);
	return mark ? refusal(mark) : null;
}

import { mkdir, readdir, readFile, appendFile, writeFile, stat, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Project, ProjectSummary, CanvasLayout, LedgerEvent } from '$lib/domain/schemas';
import {
	ledgerEventSchema,
	projectSchema,
	canvasLayoutSchema
} from '$lib/domain/schemas';
import { idSchema } from '$lib/domain/schemas';
import { uuid7ish } from '$lib/domain/ids';

type LedgerEventType = LedgerEvent['type'];

/**
 * Project store adapter (AD-2): one project folder owns canonical append-only
 * JSONL records plus a separate canvas-layout document (AD-3). The index is
 * disposable and rebuilt on read.
 */

export interface ProjectStoreConfig {
	/** Absolute project root; environment-injected (AD-14). */
	root: string;
}

const LEDGER = 'ledger.jsonl';
const LAYOUT = 'canvas-layout.json';

/**
 * The last fold of each ledger (by path): its whole-line length, its last record and the project it gave. The ledger
 * is append-only, so a read whose text still holds that record at that length folds only the lines after it, instead
 * of checking every past snapshot again. A ledger written anew (a pull) no longer matches and is folded in full.
 */
const folds = new Map<string, { length: number; last: string; project: Project | null }>();

function ledgerRecord(line: string, projectId: string): LedgerEvent {
	let value: unknown;
	try { value = JSON.parse(line); }
	catch { throw new Error(`Uninterpretable ledger record in project ${projectId}: not JSON`); }
	const parsed = ledgerEventSchema.safeParse(value);
	if (!parsed.success) {
		// Unknown event versions fail closed (AD-4): stop folding at the first record we cannot interpret.
		throw new Error(`Uninterpretable ledger record in project ${projectId}: ${parsed.error.issues[0]?.message ?? 'unknown'}`);
	}
	return parsed.data;
}

export class ProjectStore {
	private readonly root: string;
	private readonly projectLocks = new Map<string, Promise<void>>();

	constructor(config: ProjectStoreConfig) {
		this.root = config.root;
	}

	private projectDir(projectId: string): string {
		return join(this.root, idSchema.parse(projectId));
	}

	private async withProjectLock<T>(projectId: string, operation: () => Promise<T>): Promise<T> {
		const previous = this.projectLocks.get(projectId) ?? Promise.resolve();
		let release!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		const tail = previous.then(() => gate);
		this.projectLocks.set(projectId, tail);
		await previous;
		try {
			return await operation();
		} finally {
			release();
			if (this.projectLocks.get(projectId) === tail) this.projectLocks.delete(projectId);
		}
	}

	private async ensureRoot(): Promise<void> {
		await mkdir(this.root, { recursive: true });
	}

	/**
	 * Rebuild project state by folding the append-only ledger. Canonical
	 * records never depend on index survival (NFR-003).
	 */
	async readProject(projectId: string): Promise<Project | null> {
		const dir = this.projectDir(projectId);
		const path = join(dir, LEDGER);
		let content: string;
		try {
			content = await readFile(path, 'utf8');
		} catch {
			return null;
		}
		// Only whole lines: a read during an append must not meet half a record (as `exportFile` does).
		const whole = content.slice(0, content.lastIndexOf('\n') + 1);
		const before = folds.get(path);
		const resume = before && whole.length >= before.length && whole.slice(0, before.length).trimEnd().endsWith(before.last);
		let project: Project | null = resume ? before.project : null;
		let last = resume ? before.last : '';
		let changed = !resume;
		for (const line of whole.slice(resume ? before.length : 0).split('\n')) {
			const trimmed = line.trim();
			if (!trimmed) continue;
			project = ledgerRecord(trimmed, projectId).payload;
			last = trimmed;
			changed = true;
		}
		if (changed) {
			project = project && projectSchema.parse(project);
			folds.set(path, { length: whole.length, last, project });
		}
		// A copy each time: callers may change what they are handed.
		return project && structuredClone(project);
	}

	async listProjects(): Promise<ProjectSummary[]> {
		await this.ensureRoot();
		let entries: string[];
		try {
			entries = await readdir(this.root);
		} catch {
			return [];
		}
		const summaries: ProjectSummary[] = [];
		for (const entry of entries) {
			const dir = join(this.root, entry);
			try {
				const s = await stat(join(dir, LEDGER));
				if (!s.isFile()) continue;
			} catch {
				continue;
			}
			const project = await this.readProject(entry);
			if (project) {
				summaries.push({
					schema_version: 1,
					project_id: project.project_id,
					title: project.title,
					stage_id: project.stage.id,
					stage_state: project.stage.state,
					updated_at: project.updated_at,
					version: project.version,
					archived_at: project.archived_at ?? null
				});
			}
		}
		summaries.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
		return summaries;
	}

	async createProject(input: {
		title: string;
		brief: string;
		creative_focus: Project['seed']['creative_focus'];
		created_by: string;
	}): Promise<Project> {
		await this.ensureRoot();
		const now = new Date().toISOString();
		const project: Project = {
			schema_version: 1,
			project_id: uuid7ish(),
			title: input.title,
			created_at: now,
			updated_at: now,
			version: 0,
			archived_at: null,
			stage: { id: 'S0', state: 'BLOCKED', confidence: null },
			gate_history: [],
			interview: { status: 'BLOCKED', rounds: [] },
			brief_state: { versions: [], current_version: null },
			approval_history: [],
			catalog_snapshot: null,
			creative_room: null,
			voices: [],
			trailer_house: null,
			series: null,
			production: { status: 'empty', title: '', logline: '', premise: '', theme: '', cards: [], assets: [], updated_at: null },
			agent_model: { override: null, locked_at: null, history: [] },
			seed: {
				seed_id: uuid7ish(),
				title: input.title,
				brief: input.brief,
				creative_focus: input.creative_focus,
				created_by: input.created_by
			}
		};
		const dir = this.projectDir(project.project_id);
		await mkdir(dir, { recursive: true });
		const event: LedgerEvent = {
			type: 'project.created.v1',
			event_id: uuid7ish(),
			project_id: project.project_id,
			timestamp: now,
			payload: project
		};
		await appendFile(join(dir, LEDGER), JSON.stringify(event) + '\n', 'utf8');
		// Initial layout: one seed node centered in the first viewport.
		const layout: CanvasLayout = {
			schema_version: 1,
			project_id: project.project_id,
			nodes: [
				{
					node_id: project.seed.seed_id,
					type: 'seed',
					lane: 'seeds',
					x: 0,
					y: 0,
					width: 320,
					height: 400
				}
			],
			viewport: { x: 0, y: 0, zoom: 1 },
			updated_at: now
		};
		await writeFile(
			join(dir, LAYOUT),
			JSON.stringify(layout, null, '\t') + '\n',
			'utf8'
		);
		return project;
	}

	/**
	 * Single mutation gateway (AD-3): version precondition checked, atomic
	 * append, returned version.
	 */
	async updateProject(
		projectId: string,
		expectedVersion: number,
		mutate: (project: Project) => Project,
		eventType: LedgerEventType = 'project.updated.v1'
	): Promise<Project> {
		return this.withProjectLock(idSchema.parse(projectId), async () => {
		const current = await this.readProject(projectId);
		if (!current) {
			throw new Error(`Project ${projectId} not found`);
		}
		if (current.version !== expectedVersion) {
			throw new Error(
				`Version conflict: expected ${expectedVersion}, current ${current.version}`
			);
		}
		const next = projectSchema.parse({
			...mutate(structuredClone(current)),
			version: current.version + 1,
			updated_at: new Date().toISOString()
		});
		// Every event type shares this shape; past 25 members TypeScript can't match a union-typed tag itself.
		const event = {
			type: eventType,
			event_id: uuid7ish(),
			project_id: projectId,
			timestamp: next.updated_at,
			payload: next
		} as LedgerEvent;
		await appendFile(join(this.projectDir(projectId), LEDGER), JSON.stringify(event) + '\n', 'utf8');
		return next;
		});
	}

	/** The canvas layout, or null when the project has none yet. A file that cannot be read or parsed is an error, not "none". */
	async readCanvasLayout(projectId: string): Promise<CanvasLayout | null> {
		let content: string;
		try {
			content = await readFile(join(this.projectDir(projectId), LAYOUT), 'utf8');
		} catch (cause) {
			if ((cause as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
			throw cause;
		}
		return canvasLayoutSchema.parse(JSON.parse(content));
	}

	/**
	 * Canvas layout is a separate low-contention document: last-writer-wins,
	 * no aggregate version precondition, never canonical domain/audit records.
	 * Written whole to a file of its own and renamed into place, so a read never meets half a layout.
	 */
	async writeCanvasLayout(projectId: string, layout: CanvasLayout): Promise<CanvasLayout> {
		return this.withProjectLock(this.layoutLock(projectId), () => this.saveLayout(projectId, layout));
	}

	/**
	 * Read, change and write the layout as one step, so two changes at once (two drops) never lose one. A change that
	 * returns null leaves the file as it is (no layout file is made for nothing).
	 */
	async updateCanvasLayout(projectId: string, change: (layout: CanvasLayout | null) => CanvasLayout | null): Promise<CanvasLayout | null> {
		return this.withProjectLock(this.layoutLock(projectId), async () => {
			const current = await this.readCanvasLayout(projectId);
			const next = change(current);
			return next ? this.saveLayout(projectId, next) : current;
		});
	}

	/** Layout writes queue apart from ledger writes: the two documents never wait on each other. */
	private layoutLock(projectId: string): string {
		return `${idSchema.parse(projectId)}#layout`;
	}

	private async saveLayout(projectId: string, layout: CanvasLayout): Promise<CanvasLayout> {
		const next = canvasLayoutSchema.parse({
			...layout,
			project_id: projectId,
			updated_at: new Date().toISOString()
		});
		const target = join(this.projectDir(projectId), LAYOUT);
		const partial = `${target}.${randomUUID()}.tmp`;
		try {
			await writeFile(partial, JSON.stringify(next, null, '\t') + '\n', 'utf8');
			await rename(partial, target);
		} catch (cause) {
			await rm(partial, { force: true });
			throw cause;
		}
		return next;
	}
}

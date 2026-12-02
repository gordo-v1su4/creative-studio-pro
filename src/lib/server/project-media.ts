import { createHash } from 'node:crypto';
import { readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve, sep } from 'node:path';
import type { Project } from '$lib/domain/schemas';
import { storeKeyOfPath } from './project-files';
import { studioStoreKey, type StudioStore } from './studio-store';
import { NoStudioStoreError, storedUrl, workingCopy } from './take-intake';

/**
 * A project's files, wherever their bytes are (#124, ADR 0016). Every tool names a file by its path under the old
 * `files/` folder (`prep/made/Kai_sheet-1a2b.png`), the path its `/api/projects/<id>/files/…` address carries. Reading
 * gives a working copy in the system temp folder: from the take that plays there (studio store or Review Room), from
 * `stored_files` (files moved off a computer in #119, and every file written since), from a `stored/` address, or from
 * an old copy still on disk. Writing puts the bytes in the studio store and records the path in `stored_files`, so
 * the address keeps playing through the media route and nothing lands under `files/`.
 */
export interface ProjectMediaDeps {
	projectRoot: string;
	studio: StudioStore | null;
	/** A copy that is not Hosted Studio writes under the store's `tests/`. */
	test: boolean;
	projects: {
		readProject(projectId: string): Promise<Project | null>;
		updateProject(projectId: string, expectedVersion: number, mutate: (project: Project) => Project, eventType?: 'project.files_stored.v1'): Promise<Project>;
	};
	/** Review Room's signed links for a stored take's version, when this copy is linked to it. */
	versionMedia?: ((versionId: string) => Promise<{ original: { url: string } }>) | null;
	fetch?: typeof fetch;
	/** Where working copies are kept; the system temp folder by default, never a project folder. */
	dir?: string;
	now?: () => Date;
	/** Makes a video's poster, strip and playback copy beside it in the store (#118). */
	derive?: (key: string, bytes: Uint8Array) => Promise<void>;
}

export interface ProjectFileEntry { name: string; path: string; at: string }

export interface ProjectMedia {
	/** `/api/projects/<id>/files/<path>[?…]` → `<path>`; null for any other address or a path that leaves the folder. */
	pathOf(projectId: string, url: string): string | null;
	/** The address a project file plays at. */
	urlOf(projectId: string, path: string): string;
	/** A readable file for a project file (by path or address), or null when its bytes are nowhere. */
	local(projectId: string, pathOrUrl: string, project?: Project | null): Promise<string | null>;
	bytes(projectId: string, pathOrUrl: string): Promise<Uint8Array | null>;
	/** Put bytes in the studio store as this project file; answers its address and a working copy to keep using. */
	put(projectId: string, path: string, bytes: Uint8Array, type?: string): Promise<{ store_key: string; url: string; file: string }>;
	/** Put several project files at once, recorded in one change (an export's folder, a QC report). */
	putAll(projectId: string, files: Array<{ path: string; bytes: Uint8Array; type?: string }>): Promise<Array<{ store_key: string; url: string; file: string }>>;
	/**
	 * Put bytes in the studio store under a `stored/` address that carries its own key (#117), without touching the
	 * project: for a file whose address is kept in a project field (a take, a song), so no version moves.
	 */
	keep(projectId: string, fileName: string, bytes: Uint8Array, type?: string): Promise<{ store_key: string; url: string; file: string }>;
	/** The files directly inside a folder (`prep/made`), newest first. */
	list(projectId: string, folder: string): Promise<ProjectFileEntry[]>;
	/** Forget a project file (its stored bytes stay: keys are content-addressed and may back another file). */
	remove(projectId: string, path: string): Promise<void>;
}

const TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.md': 'text/markdown', '.txt': 'text/plain', '.json': 'application/json' };
export const typeOfPath = (path: string) => TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';

/** A path under `files/`, cleaned: forward slashes, no leading slash, nothing that climbs out. Null when unusable. */
export function cleanProjectPath(path: string): string | null {
	const parts = path.replace(/\\/g, '/').split('/').filter((part) => part && part !== '.');
	if (!parts.length || parts.some((part) => part === '..')) return null;
	return parts.join('/');
}

/** `<root>/<id>/files/<path>` (an absolute path a tool kept, e.g. in prep.json) → `<path>`; null outside the folder. */
export function projectPathOfFile(projectRoot: string, projectId: string, file: string): string | null {
	const files = resolve(join(projectRoot, projectId, 'files'));
	const full = resolve(file);
	return full.startsWith(files + sep) ? cleanProjectPath(full.slice(files.length + 1)) : null;
}

const dayOfKey = (key: string) => {
	const match = /media-uploads\/(\d{4})\/(\d{2})_(\d{2})\//.exec(key);
	return match ? `${match[1]}-${match[2]}-${match[3]}T00:00:00.000Z` : new Date(0).toISOString();
};

export function createProjectMedia(deps: ProjectMediaDeps): ProjectMedia {
	const dir = deps.dir ?? join(tmpdir(), 'csp-working-copies');
	const copyDeps = { studio: deps.studio, versionMedia: deps.versionMedia ?? null, fetch: deps.fetch, dir };
	const filesOf = (projectId: string) => resolve(join(deps.projectRoot, projectId, 'files'));
	const isFile = (file: string) => stat(file).then((info) => info.isFile(), () => false);

	const pathOf = (projectId: string, url: string): string | null => {
		const prefix = `/api/projects/${projectId}/files/`;
		const bare = url.split(/[?#]/)[0];
		if (!bare.startsWith(prefix)) return null;
		try { return cleanProjectPath(decodeURIComponent(bare.slice(prefix.length))); } catch { return null; }
	};
	const toPath = (projectId: string, pathOrUrl: string) => pathOrUrl.startsWith('/api/') ? pathOf(projectId, pathOrUrl) : cleanProjectPath(pathOrUrl);
	const urlOf = (projectId: string, path: string) => `/api/projects/${projectId}/files/${path.split('/').map(encodeURIComponent).join('/')}`;

	async function local(projectId: string, pathOrUrl: string, known?: Project | null): Promise<string | null> {
		const path = toPath(projectId, pathOrUrl);
		if (!path) return null;
		const name = basename(path);
		// A caller resolving many files of one project passes it in, so the ledger is folded once.
		const project = known !== undefined ? known : await deps.projects.readProject(projectId);
		const sources: Array<{ store_key?: string; review_room?: { version_id: string } }> = [];
		// The take that plays at this address first (the media route's order), then where the file was put or moved.
		const take = project?.production.assets.find((asset) => pathOf(projectId, asset.url) === path && (asset.store_key || asset.review_room));
		if (take?.review_room) sources.push({ review_room: take.review_room });
		if (take?.store_key) sources.push({ store_key: take.store_key });
		const stored = project?.stored_files?.[path];
		if (stored) sources.push(stored.startsWith('rr:') ? { review_room: { version_id: stored.slice(3) } } : { store_key: stored });
		const keyed = storeKeyOfPath(path);
		if (keyed) sources.push({ store_key: keyed });
		for (const source of sources) {
			const copy = await workingCopy(copyDeps, { ...source, name }, name).catch(() => null);
			if (copy) return copy;
		}
		// An old copy that still keeps its files on disk.
		const files = filesOf(projectId);
		const onDisk = resolve(join(files, path));
		return onDisk.startsWith(files + sep) && await isFile(onDisk) ? onDisk : null;
	}

	async function stash(bytes: Uint8Array, name: string, type?: string) {
		if (!deps.studio) throw new NoStudioStoreError();
		const ext = extname(name).slice(1).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'bin';
		const sha256 = createHash('sha256').update(bytes).digest('hex');
		const store_key = studioStoreKey({ sha256, ext, at: deps.now?.() ?? new Date(), test: deps.test });
		await deps.studio.put(store_key, bytes, type ?? typeOfPath(name));
		void deps.derive?.(store_key, bytes);
		const file = await workingCopy(copyDeps, { store_key, name: basename(name) }, basename(name)) ?? '';
		return { store_key, file };
	}

	async function record(projectId: string, change: (stored: Record<string, string>) => Record<string, string>): Promise<void> {
		for (let attempt = 0; ; attempt++) {
			const project = await deps.projects.readProject(projectId);
			if (!project) throw new Error(`Project ${projectId} not found`);
			try {
				await deps.projects.updateProject(projectId, project.version, (current) => ({ ...current, stored_files: change({ ...(current.stored_files ?? {}) }) }), 'project.files_stored.v1');
				return;
			} catch (cause) {
				// Another command landed in between: read again and retry.
				if (attempt < 4 && cause instanceof Error && cause.message.startsWith('Version conflict')) continue;
				throw cause;
			}
		}
	}

	return {
		pathOf,
		urlOf,
		local,
		async bytes(projectId, pathOrUrl) {
			const file = await local(projectId, pathOrUrl);
			return file ? new Uint8Array(await readFile(file)) : null;
		},
		async put(projectId, rawPath, bytes, type) {
			if (!deps.studio) throw new NoStudioStoreError();
			const path = cleanProjectPath(rawPath);
			if (!path) throw new Error(`Not a project file path: ${rawPath}`);
			const { store_key, file } = await stash(bytes, path, type);
			await record(projectId, (stored) => ({ ...stored, [path]: store_key }));
			return { store_key, url: urlOf(projectId, path), file };
		},
		async putAll(projectId, files) {
			if (!deps.studio) throw new NoStudioStoreError();
			const paths = files.map((entry) => { const path = cleanProjectPath(entry.path); if (!path) throw new Error(`Not a project file path: ${entry.path}`); return path; });
			const stashed: Array<{ store_key: string; file: string }> = [];
			for (const [i, entry] of files.entries()) stashed.push(await stash(entry.bytes, paths[i], entry.type));
			if (stashed.length) await record(projectId, (stored) => ({ ...stored, ...Object.fromEntries(paths.map((path, i) => [path, stashed[i].store_key])) }));
			return stashed.map((entry, i) => ({ ...entry, url: urlOf(projectId, paths[i]) }));
		},
		async keep(projectId, fileName, bytes, type) {
			const { store_key, file } = await stash(bytes, fileName, type);
			return { store_key, url: storedUrl(projectId, store_key, fileName), file };
		},
		async list(projectId, rawFolder) {
			const folder = cleanProjectPath(rawFolder);
			if (!folder) return [];
			const found = new Map<string, ProjectFileEntry>();
			const onDisk = join(filesOf(projectId), folder);
			const names = await readdir(onDisk).catch(() => [] as string[]);
			for (const name of names) {
				const info = await stat(join(onDisk, name)).catch(() => null);
				if (info?.isFile()) found.set(name, { name, path: `${folder}/${name}`, at: info.mtime.toISOString() });
			}
			const project = await deps.projects.readProject(projectId);
			for (const [path, where] of Object.entries(project?.stored_files ?? {})) {
				if (!path.startsWith(`${folder}/`) || path.slice(folder.length + 1).includes('/')) continue;
				const name = path.slice(folder.length + 1);
				if (!found.has(name)) found.set(name, { name, path, at: where.startsWith('rr:') ? new Date(0).toISOString() : dayOfKey(where) });
			}
			return [...found.values()].sort((a, b) => b.at.localeCompare(a.at));
		},
		async remove(projectId, rawPath) {
			const path = cleanProjectPath(rawPath);
			if (!path) return;
			const project = await deps.projects.readProject(projectId);
			if (project?.stored_files?.[path]) await record(projectId, (stored) => { delete stored[path]; return stored; });
			const files = filesOf(projectId);
			const onDisk = resolve(join(files, path));
			if (onDisk.startsWith(files + sep)) await rm(onDisk, { force: true });
		}
	};
}

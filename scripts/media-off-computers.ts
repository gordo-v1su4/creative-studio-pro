/**
 * #119 / V1S-596: move the media still kept on a computer into the studio store (ADR 0016), App VM first.
 *
 * Run inside the Studio container (CSP_PROJECT_ROOT, CSP_MEDIA_GATEWAY_*, CSP_REVIEW_ROOM_* set), bundled first:
 *   bun build scripts/media-off-computers.ts --target=bun --outfile=/tmp/media-off.js
 *   bun /tmp/media-off.js report  [--out=/tmp/media-report.json]   # read only: sha256 of every file, where it is held
 *   bun /tmp/media-off.js move    [--write]                          # put unheld files in the store, then one
 *                                                                     # project.files_stored.v1 event per project
 *   bun /tmp/media-off.js verify                                      # read every recorded location back, ranged
 *
 * A file is "held" when its sha256 is a Review Room version's (the sha256 Review Room keeps the version under, its
 * media link) or a studio-store object's. Nothing is deleted or renamed here.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join, relative } from 'node:path';
import { ProjectStore } from '../src/lib/adapters/project-store';
import { createReviewRoomClient } from '../src/lib/server/review-room';
import { createStudioStore, studioStoreKey } from '../src/lib/server/studio-store';
import { storedTakeSha } from '../src/lib/server/studio-derived';

const root = process.env.CSP_PROJECT_ROOT;
if (!root) throw new Error('Run in the configured Studio runtime (CSP_PROJECT_ROOT)');
const env = (name: string) => process.env[name]?.trim() || '';
const rr = createReviewRoomClient({ baseUrl: env('CSP_REVIEW_ROOM_URL'), apiKey: env('CSP_REVIEW_ROOM_API_KEY') });
const studio = createStudioStore({ gatewayUrl: env('CSP_MEDIA_GATEWAY_URL'), token: env('CSP_MEDIA_GATEWAY_TOKEN'), bucket: env('CSP_MEDIA_GATEWAY_BUCKET') });
const test = env('CSP_REQUIRE_GATEWAY') !== '1';
const projects = new ProjectStore({ root });
const mode = process.argv[2] ?? 'report';
const flag = (name: string) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.split('=')[1];

const MIME: Record<string, string> = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.txt': 'text/plain', '.md': 'text/markdown', '.json': 'application/json', '.csv': 'text/csv', '.py': 'text/x-python', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };

async function walk(dir: string): Promise<string[]> {
	const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
	const out: string[] = [];
	for (const entry of entries) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) out.push(...(await walk(path)));
		else if (entry.isFile()) out.push(path);
	}
	return out;
}
const sha256 = (file: string) => new Promise<string>((done, fail) => {
	const hash = createHash('sha256');
	createReadStream(file).on('data', (chunk) => hash.update(chunk)).on('end', () => done(hash.digest('hex'))).on('error', fail);
});

/**
 * Review Room versions by content sha256. Review Room's storage folder name is not the content hash, so originals are
 * streamed and hashed, but only those whose size equals a file we have (sizes first, so most are never downloaded).
 * Hashes are kept in a cache file between runs (a version's original never changes).
 */
async function reviewRoomIndex(rrProjects: string[], sizes: Set<number>) {
	const cacheFile = flag('rr-cache') ?? '/tmp/rr-hashes.json';
	const cache: Record<string, string> = JSON.parse(await readFile(cacheFile, 'utf8').catch(() => '{}'));
	const bySha = new Map<string, Array<{ version_id: string; asset_id: string; code: string; version: number; size: number; excluded: boolean }>>();
	for (const projectId of rrProjects) {
		const feed = await rr.changes(projectId, 0);
		const codes = new Map(feed.assets.map((asset) => [asset.assetId, asset.assetCode ?? asset.title]));
		let hashed = 0;
		for (let i = 0; i < feed.versions.length; i += 6) {
			await Promise.all(feed.versions.slice(i, i + 6).map(async (version) => {
				try {
					const media = await rr.versionMedia(version.versionId);
					if (!sizes.has(media.original.sizeBytes)) return;
					let sha = cache[version.versionId];
					if (!sha) {
						const response = await fetch(media.original.url);
						if (!response.ok || !response.body) throw new Error(`original answered ${response.status}`);
						const hash = createHash('sha256');
						for await (const chunk of response.body) hash.update(chunk);
						sha = cache[version.versionId] = hash.digest('hex');
						hashed++;
					}
					const list = bySha.get(sha) ?? [];
					list.push({ version_id: version.versionId, asset_id: version.assetId, code: codes.get(version.assetId) ?? '?', version: version.version, size: media.original.sizeBytes, excluded: Boolean(version.excluded) });
					bySha.set(sha, list);
				} catch (cause) { console.warn(`no media for ${version.versionId}: ${cause instanceof Error ? cause.message : cause}`); }
			}));
		}
		console.error(`Review Room ${projectId}: ${feed.versions.length} versions, ${hashed} newly hashed, ${bySha.size} matched by size`);
	}
	await writeFile(cacheFile, JSON.stringify(cache));
	return bySha;
}

const shaOfStoreKey = (key: string) => /\/([0-9a-f]{64})\/original\.[a-z0-9]+$/.exec(key)?.[1] ?? null;

interface FileRow { project: string; path: string; size: number; sha256: string; held: 'review_room' | 'studio_store' | 'none'; where: string; takes: string[]; duplicate_of: string[] }

async function report() {
	const ids = (await readdir(root!, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
	const loaded = await Promise.all(ids.map(async (id) => ({ id, project: await projects.readProject(id) })));
	const rrProjects = [...new Set(loaded.flatMap(({ project }) => project?.review_room?.project_id ? [project.review_room.project_id] : []))];
	// What the store already holds: every key the ledgers carry (takes) plus stored/ addresses and moved files.
	const storeShas = new Map<string, string>();
	for (const { project } of loaded) {
		for (const asset of project?.production.assets ?? []) if (asset.store_key) storeShas.set(shaOfStoreKey(asset.store_key)!, asset.store_key);
		for (const [, key] of Object.entries(project?.stored_files ?? {})) if (!key.startsWith('rr:') && shaOfStoreKey(key)) storeShas.set(shaOfStoreKey(key)!, key);
	}
	const rows: FileRow[] = [];
	for (const { id, project } of loaded) {
		const base = join(root!, id, 'files');
		const files = await walk(base);
		const takesByPath = new Map<string, string[]>();
		for (const asset of project?.production.assets ?? []) {
			const rel = decodeURIComponent(asset.url.split(/[?#]/)[0]).replace(`/api/projects/${id}/files/`, '');
			takesByPath.set(rel, [...(takesByPath.get(rel) ?? []), `${asset.name}${asset.review_room ? ` [${asset.review_room.code} v${String(asset.review_room.version).padStart(3, '0')}]` : ''}`]);
		}
		for (const file of files) {
			const rel = relative(base, file);
			const sha = await sha256(file);
			const size = (await stat(file)).size;
			rows.push({ project: id, path: rel, size, sha256: sha, held: 'none', where: '', takes: takesByPath.get(rel) ?? [], duplicate_of: [] });
		}
		console.error(`${id} ${project?.title ?? '?'}: ${files.length} files hashed`);
	}
	const rrIndex = await reviewRoomIndex(rrProjects, new Set(rows.map((row) => row.size)));
	for (const row of rows) {
		// A take already linked to a version counts only if that version is one of the same bytes.
		const inRr = rrIndex.get(row.sha256)?.toSorted((a, b) => Number(a.excluded) - Number(b.excluded))[0];
		const inStore = storeShas.get(row.sha256);
		if (inRr) Object.assign(row, { held: 'review_room', where: `${inRr.code} v${String(inRr.version).padStart(3, '0')} (${inRr.version_id})` });
		else if (inStore) Object.assign(row, { held: 'studio_store', where: inStore });
	}
	const bySha = new Map<string, FileRow[]>();
	for (const row of rows) bySha.set(row.sha256, [...(bySha.get(row.sha256) ?? []), row]);
	for (const row of rows) row.duplicate_of = (bySha.get(row.sha256) ?? []).filter((other) => other !== row).map((other) => `${other.project.slice(0, 8)}:${other.path}`);
	// Review Room versions with the same bytes under two shots, and takes named for another shot code.
	const rrDuplicates = [...rrIndex.entries()].filter(([, list]) => new Set(list.map((entry) => entry.asset_id)).size > 1)
		.map(([sha, list]) => ({ sha256: sha, versions: list.map((entry) => `${entry.code} v${String(entry.version).padStart(3, '0')}${entry.excluded ? ' (excluded)' : ''}`) }));
	const misnamed = loaded.flatMap(({ id, project }) => (project?.production.assets ?? []).flatMap((asset) => {
		const named = /BLR_TR\d{3}_[A-Z]{3}_\d{4}/.exec(asset.name)?.[0];
		const filed = asset.review_room?.code;
		return named && filed && !filed.startsWith(named) ? [{ project: id, take: asset.name, filed_as: `${filed} v${String(asset.review_room!.version).padStart(3, '0')}` }] : [];
	}));
	const caches = await Promise.all(['video-posters', 'video-proxies', 'video-strips', 'reference-variants'].map(async (name) => {
		const files = await walk(join(dirname(root!), name));
		let bytes = 0;
		for (const file of files) bytes += (await stat(file)).size;
		return { folder: name, files: files.length, bytes };
	}));
	const out = { at: new Date().toISOString(), projects: loaded.map(({ id, project }) => ({ id, title: project?.title ?? '?', archived: Boolean(project?.archived_at), takes: project?.production.assets.length ?? 0 })), rows, rrDuplicates, misnamed, caches };
	await writeFile(flag('out') ?? '/tmp/media-report.json', JSON.stringify(out, null, 1));
	const sum = (list: FileRow[]) => `${list.length} files, ${(list.reduce((total, row) => total + row.size, 0) / 1e9).toFixed(2)} GB`;
	for (const { id, project } of loaded) {
		const mine = rows.filter((row) => row.project === id);
		console.log(`${id.slice(0, 8)} ${project?.title}${project?.archived_at ? ' (archived)' : ''}: Review Room ${sum(mine.filter((row) => row.held === 'review_room'))}; store ${sum(mine.filter((row) => row.held === 'studio_store'))}; nowhere else ${sum(mine.filter((row) => row.held === 'none'))}`);
	}
}

async function move(write: boolean) {
	const data = JSON.parse(await readFile(flag('report') ?? '/tmp/media-report.json', 'utf8')) as { rows: FileRow[] };
	const at = new Date();
	const putDone = new Map<string, string>();
	const byProject = new Map<string, Record<string, string>>();
	for (const row of data.rows) {
		let location: string;
		if (row.held === 'review_room') location = `rr:${/\(([^)]+)\)$/.exec(row.where)![1]}`;
		else if (row.held === 'studio_store') location = row.where;
		else {
			const ext = (extname(row.path).slice(1) || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'bin';
			location = putDone.get(`${row.sha256}.${ext}`) ?? studioStoreKey({ sha256: row.sha256, ext, at, test });
			if (write && !putDone.has(`${row.sha256}.${ext}`)) {
				const file = join(root!, row.project, 'files', row.path);
				const bytes = new Uint8Array(await readFile(file));
				if (createHash('sha256').update(bytes).digest('hex') !== row.sha256) throw new Error(`${row.path} changed since the report`);
				await studio.put(location, bytes, MIME[extname(row.path).toLowerCase()] ?? 'application/octet-stream');
				const back = await studio.read(location);
				const got = back ? createHash('sha256').update(new Uint8Array(await back.arrayBuffer())).digest('hex') : null;
				if (got !== row.sha256) throw new Error(`${location} read back ${got ?? 'nothing'}, not ${row.sha256}`);
				console.log(`stored ${row.project.slice(0, 8)}:${row.path} → ${location}`);
			}
			putDone.set(`${row.sha256}.${ext}`, location);
		}
		byProject.set(row.project, { ...(byProject.get(row.project) ?? {}), [row.path]: location });
	}
	for (const [id, map] of byProject) {
		const project = await projects.readProject(id);
		if (!project) throw new Error(`Project ${id} is gone`);
		console.log(`${id.slice(0, 8)} ${project.title}: ${Object.keys(map).length} locations${write ? '' : ' (dry run)'}`);
		if (!write) continue;
		const saved = await projects.updateProject(id, project.version, (current) => ({ ...current, stored_files: { ...(current.stored_files ?? {}), ...map } }), 'project.files_stored.v1');
		console.log(`  project version ${project.version} → ${saved.version}`);
	}
}

async function verify() {
	const ids = (await readdir(root!, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
	let ok = 0, bad = 0;
	for (const id of ids) {
		const project = await projects.readProject(id);
		for (const [path, location] of Object.entries(project?.stored_files ?? {})) {
			try {
				let response: Response | null;
				if (location.startsWith('rr:')) {
					const media = await rr.versionMedia(location.slice(3));
					response = await fetch(media.original.url, { headers: { range: 'bytes=0-1023' } });
				} else response = await studio.read(location, 'bytes=0-1023');
				if (response && (response.status === 206 || response.status === 200)) { ok++; await response.body?.cancel(); }
				else { bad++; console.log(`MISSING ${id.slice(0, 8)}:${path} → ${location} (${response?.status ?? 'none'})`); }
			} catch (cause) { bad++; console.log(`FAILED ${id.slice(0, 8)}:${path} → ${location}: ${cause instanceof Error ? cause.message : cause}`); }
		}
	}
	console.log(`verify: ${ok} readable, ${bad} not`);
	if (bad) process.exit(1);
}

if (mode === 'report') await report();
else if (mode === 'move') await move(process.argv.includes('--write'));
else if (mode === 'verify') await verify();
else throw new Error(`Unknown mode ${mode}`);

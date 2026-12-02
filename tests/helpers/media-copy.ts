import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import uploadReply from '../fixtures/studio-store/gateway-upload.json';
import deleteReply from '../fixtures/studio-store/gateway-delete.json';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { ProjectCommandGateway } from '../../src/lib/application/gateway';
import { createStudioStore } from '../../src/lib/server/studio-store';
import { createProjectMedia, type ProjectMediaDeps } from '../../src/lib/server/project-media';
import type { Project } from '../../src/lib/domain/schemas';

/**
 * A copy with no `files/` folder (#124): a project store in a temp folder, the real studio store client against a
 * fake media gateway answering in the shape captured from the real one (tests/fixtures/studio-store), and the
 * project's media helper over both. `cleanup()` removes the temp folders.
 */
export function fakeMediaGateway() {
	const objects = new Map<string, Uint8Array>();
	const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		if (url === 'https://media.test/upload') {
			const form = init!.body as FormData;
			const file = form.get('file') as File;
			const objectKey = `${form.get('folder')}/${file.name}`;
			objects.set(objectKey, new Uint8Array(await file.arrayBuffer()));
			return Response.json({ ...uploadReply, objectKey, path: objectKey, publicUrl: `https://s3.v1su4.dev/creative-studio-pro/${objectKey}`, mediaUrl: `https://media.v1su4.dev/files/creative-studio-pro/${objectKey}`, mime: file.type });
		}
		const objectPrefix = 'https://media.test/objects/creative-studio-pro/';
		if (url.startsWith(objectPrefix)) { objects.delete(decodeURIComponent(url.slice(objectPrefix.length))); return Response.json(deleteReply); }
		const filePrefix = 'https://media.test/files/creative-studio-pro/';
		if (url.startsWith(filePrefix)) {
			const bytes = objects.get(decodeURIComponent(url.slice(filePrefix.length)));
			return bytes ? new Response(bytes as BlobPart) : new Response('not found', { status: 404 });
		}
		return new Response('unexpected', { status: 500 });
	}) as typeof globalThis.fetch;
	return { objects, studio: createStudioStore({ gatewayUrl: 'https://media.test', token: 'secret', bucket: 'creative-studio-pro', fetch }) };
}

export async function mediaCopy(options: { versionMedia?: ProjectMediaDeps['versionMedia']; fetch?: typeof fetch; now?: () => Date } = {}) {
	const root = await mkdtemp(join(tmpdir(), 'csp-media-copy-'));
	const dir = await mkdtemp(join(tmpdir(), 'csp-media-work-'));
	const store = new ProjectStore({ root });
	const gateway = new ProjectCommandGateway(store);
	const made = await gateway.createProject({ command: 'create_project', title: 'Trailer', brief: '', creative_focus: 'full room', created_by: 'test' });
	if (!made.ok) throw new Error(made.error.message);
	const fake = fakeMediaGateway();
	const media = createProjectMedia({ projectRoot: root, studio: fake.studio, test: true, projects: store, dir, versionMedia: options.versionMedia, fetch: options.fetch, now: options.now });
	const projectId = made.data.project_id;
	/** Put bytes straight in the store under `path` the way #119 moved an old file, without going through `media`. */
	const moved = async (path: string, bytes: Uint8Array) => {
		const key = `tests/media-uploads/2026/11_30/${new Bun.CryptoHasher('sha256').update(bytes).digest('hex')}/original.${path.split('.').pop()}`;
		fake.objects.set(key, bytes);
		const project = (await store.readProject(projectId))!;
		await store.updateProject(projectId, project.version, (current) => ({ ...current, stored_files: { ...(current.stored_files ?? {}), [path]: key } }), 'project.files_stored.v1');
		return key;
	};
	const update = async (mutate: (project: Project) => Project) => {
		const project = (await store.readProject(projectId))!;
		return store.updateProject(projectId, project.version, mutate);
	};
	const hasFilesFolder = () => stat(join(root, projectId, 'files')).then(() => true, () => false);
	const projectFolder = () => readdir(join(root, projectId));
	return {
		root, dir, store, gateway, media, projectId, objects: fake.objects, studio: fake.studio, moved, update, hasFilesFolder, projectFolder,
		project: async () => (await store.readProject(projectId))!,
		cleanup: () => Promise.all([rm(root, { recursive: true, force: true }), rm(dir, { recursive: true, force: true })])
	};
}

/** The project media helper for a test's project folder, over a fake studio store (nothing leaves the machine). */
export function testMedia(projectRoot: string) {
	return createProjectMedia({ projectRoot, studio: fakeMediaGateway().studio, test: true, projects: new ProjectStore({ root: projectRoot }) });
}

/** Media helper, studio store and test flag for a test's deps, all over one fake store. */
export function testStudio(projectRoot: string) {
	const { studio, objects } = fakeMediaGateway();
	return { studio, testCopy: true as const, objects, media: createProjectMedia({ projectRoot, studio, test: true, projects: new ProjectStore({ root: projectRoot }) }) };
}

/**
 * The media helper for a test whose project is not in a project store: `stored_files` is kept in memory per project
 * id, the studio store is the fake gateway. Takes given in `assets` play at their addresses.
 */
export function memoryMedia(projectRoot: string, assets: Project['production']['assets'] = []) {
	const { studio, objects } = fakeMediaGateway();
	const stored = new Map<string, { version: number; files: Record<string, string> }>();
	const read = (id: string) => stored.get(id) ?? { version: 1, files: {} };
	const projects: ProjectMediaDeps['projects'] = {
		readProject: async (id) => ({ project_id: id, version: read(id).version, production: { assets }, stored_files: read(id).files }) as unknown as Project,
		updateProject: async (id, _version, mutate) => {
			const next = mutate({ project_id: id, version: read(id).version, production: { assets }, stored_files: { ...read(id).files } } as unknown as Project);
			stored.set(id, { version: read(id).version + 1, files: next.stored_files ?? {} });
			return next;
		}
	};
	return { objects, studio, media: createProjectMedia({ projectRoot, studio, test: true, projects }) };
}

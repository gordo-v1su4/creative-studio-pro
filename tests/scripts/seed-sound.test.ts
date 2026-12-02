import { describe, expect, test } from 'bun:test';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectStore } from '../../src/lib/adapters/project-store';
import { SEED_PROJECT_ID, seedSoundProject } from '../../scripts/seed-sound';

async function withRoot(run: (root: string) => Promise<void>) {
	const root = await mkdtemp(join(tmpdir(), 'csp-seed-sound-'));
	try { await run(root); } finally { await rm(root, { recursive: true, force: true }); }
}

describe('seed:sound (#137)', () => {
	test('writes a project with a locked cut, take audio, a song with beats and sections, a bed and placed effects', async () => {
		await withRoot(async (root) => {
			await seedSoundProject(root);
			const project = await new ProjectStore({ root }).readProject(SEED_PROJECT_ID);
			expect(project).not.toBeNull();
			const cut = project!.production.cuts![0];
			expect(cut.locked).toBe(true);
			const locked = cut.versions!.find((v) => v.version === cut.version)!;
			expect(locked.entries.length).toBeGreaterThanOrEqual(3);
			expect(cut.music!.beats.length).toBeGreaterThan(8);
			expect(cut.music!.sections!.length).toBeGreaterThan(1);
			expect(locked.sound!.ambience).toBeDefined();
			expect(locked.sound!.effects.filter((e) => !e.suggested).length).toBeGreaterThanOrEqual(2);
			// Every file it points at is in the project's own files/ folder.
			const prefix = `/api/projects/${SEED_PROJECT_ID}/files/`;
			const urls = [...project!.production.assets.map((a) => a.url), cut.music!.url, locked.sound!.ambience!.url, ...locked.sound!.effects.map((e) => e.url)];
			for (const url of urls) {
				expect(url.startsWith(prefix)).toBe(true);
				expect((await stat(join(root, SEED_PROJECT_ID, 'files', url.slice(prefix.length)))).isFile()).toBe(true);
			}
		});
	});

	test('is never linked to Review Room, Notion or the studio store', async () => {
		await withRoot(async (root) => {
			await seedSoundProject(root);
			const project = (await new ProjectStore({ root }).readProject(SEED_PROJECT_ID))!;
			expect(project.review_room).toBeUndefined();
			expect(project.series).toBeNull();
			expect(project.stored_files).toBeUndefined();
			for (const asset of project.production.assets) {
				expect(asset.review_room).toBeUndefined();
				expect(asset.store_key).toBeUndefined();
			}
		});
	});

	test('a second run resets it to the seed state', async () => {
		await withRoot(async (root) => {
			await seedSoundProject(root);
			const store = new ProjectStore({ root });
			await store.updateProject(SEED_PROJECT_ID, 0, (p) => ({ ...p, title: 'changed' }));
			await writeFile(join(root, SEED_PROJECT_ID, 'files', 'stray.wav'), 'x');
			await seedSoundProject(root);
			const project = (await store.readProject(SEED_PROJECT_ID))!;
			expect(project.version).toBe(0);
			expect(project.title).not.toBe('changed');
			expect(await stat(join(root, SEED_PROJECT_ID, 'files', 'stray.wav')).catch(() => null)).toBeNull();
			expect((await readFile(join(root, SEED_PROJECT_ID, 'ledger.jsonl'), 'utf8')).trim().split('\n')).toHaveLength(1);
		});
	});

	test('refuses to replace a folder that is not the seed project', async () => {
		await withRoot(async (root) => {
			await mkdir(join(root, SEED_PROJECT_ID), { recursive: true });
			await writeFile(join(root, SEED_PROJECT_ID, 'ledger.jsonl'), '{"not":"the seed"}\n');
			await expect(seedSoundProject(root)).rejects.toThrow(/not the sound seed/);
			expect(await readFile(join(root, SEED_PROJECT_ID, 'ledger.jsonl'), 'utf8')).toContain('not');
		});
	});
});

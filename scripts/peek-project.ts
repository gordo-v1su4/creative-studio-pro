/**
 * Print one project as it stands, read from its ledger and never written:
 *
 *   bun scripts/peek-project.ts <project-id | code like TR100 or EP101>
 *
 * Projects live in CSP_PROJECT_ROOT (default data/projects) as <id>/ledger.jsonl. The project is rebuilt by
 * ProjectStore.readProject, which only reads; listProjects is not used because it makes the root folder. Nothing
 * here imports $lib/server/config.ts, which needs SvelteKit's $env.
 */
import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { ProjectStore } from '../src/lib/adapters/project-store';
import { episodeCode } from '../src/lib/domain/shot-codes';
import type { Project } from '../src/lib/domain/schemas';

const wanted = process.argv[2]?.trim();
if (!wanted) {
	console.error('Usage: bun scripts/peek-project.ts <project-id | code like TR100>');
	process.exit(2);
}

const root = resolve(process.env.CSP_PROJECT_ROOT || 'data/projects');
const store = new ProjectStore({ root });

/** The project's code: a standalone trailer's TR code, or an episode's EP code. */
function codeOf(project: Project): string | null {
	if (project.review_room?.code) return project.review_room.code;
	if (!project.series) return null;
	try { return episodeCode(project.series.season, project.series.episode_number); } catch { return null; }
}

async function find(): Promise<Project | null> {
	const direct = await store.readProject(wanted!).catch(() => null);
	if (direct) return direct;
	let entries: string[];
	try { entries = await readdir(root); } catch { return null; }
	const matches: Project[] = [];
	for (const entry of entries) {
		const project = await store.readProject(entry).catch(() => null);
		if (project && codeOf(project)?.toUpperCase() === wanted!.toUpperCase()) matches.push(project);
	}
	const live = matches.filter((project) => !project.archived_at);
	if (matches.length > 1 && live.length === 1) return live[0];
	if (matches.length > 1) {
		console.error(`${matches.length} projects have the code ${wanted}: ${matches.map((p) => p.project_id).join(', ')}`);
		process.exit(1);
	}
	return matches[0] ?? null;
}

const project = await find();
if (!project) {
	console.error(`No project ${wanted} in ${root}`);
	process.exit(1);
}

const { cards, assets } = project.production;
const groups = new Map((project.production.groups ?? []).map((group) => [group.group_id, group.name]));
const scenes = new Map((project.series?.scenes ?? []).map((scene) => [scene.group_id, scene.code ? `${scene.code} ${scene.title}` : scene.title]));
const trailerScenes = project.review_room?.scenes ?? {};
const groupOf = (groupId: string | undefined) => {
	if (!groupId) return 'Main';
	const code = trailerScenes[groupId]?.code;
	const name = scenes.get(groupId) ?? groups.get(groupId) ?? groupId;
	return code && !name.startsWith(code) ? `${code} ${name}` : name;
};
const takes = (cardId: string) => assets.filter((asset) => asset.card_id === cardId).length;

console.log(`${project.title}  (${codeOf(project) ?? 'no code'})  ${project.project_id}`);
console.log(`${cards.length} cards, ${assets.length} takes`);
for (const card of cards) console.log(`  ${groupOf(card.group_id).padEnd(28)}  ${card.title}  [${takes(card.card_id)}]`);

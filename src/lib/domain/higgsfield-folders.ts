/**
 * The folders a show keeps in its Higgsfield project (ADR 0013, GitHub #69 / V1S-547), and which one a take goes
 * in. Pure: no CLI, no files. Folders are named by code only; their keys are codes too, so a key stays the same
 * however the folder is renamed or moved on higgsfield.ai.
 *
 *   TR130/                 key ep:TR130            (montage takes, takes with no scene code)
 *     References/          key ep:TR130:refs       (reference sheets)
 *     Shots/               key ep:TR130:shots
 *       PAR/               key ep:TR130:scene:PAR  (shot takes and grids of scene PAR)
 */

export const REFERENCES_FOLDER = 'References';
export const SHOTS_FOLDER = 'Shots';

/** One folder the project should have: a stable key, its name, and its parent's key (null = the project root). */
export interface HiggsfieldFolder { key: string; name: string; parent: string | null }

/** An episode or trailer of the show, by code (EP101, TR130), with the scene codes it has so far. */
export interface FolderEpisode { code: string; scenes: string[] }

export const episodeKey = (code: string) => `ep:${code}`;
export const referencesKey = (code: string) => `ep:${code}:refs`;
export const shotsKey = (code: string) => `ep:${code}:shots`;
export const sceneKey = (code: string, scene: string) => `ep:${code}:scene:${scene}`;

/** Every folder the show's project should have, parents before children. Duplicate codes are listed once. */
export function folderPlan(episodes: FolderEpisode[]): HiggsfieldFolder[] {
	const folders: HiggsfieldFolder[] = [];
	const seen = new Set<string>();
	const add = (folder: HiggsfieldFolder) => { if (!seen.has(folder.key)) { seen.add(folder.key); folders.push(folder); } };
	for (const episode of episodes.toSorted((a, b) => a.code.localeCompare(b.code))) {
		const ep = episodeKey(episode.code);
		add({ key: ep, name: episode.code, parent: null });
		add({ key: referencesKey(episode.code), name: REFERENCES_FOLDER, parent: ep });
		add({ key: shotsKey(episode.code), name: SHOTS_FOLDER, parent: ep });
		for (const scene of [...new Set(episode.scenes)].sort()) add({ key: sceneKey(episode.code, scene), name: scene, parent: shotsKey(episode.code) });
	}
	return folders;
}

/** What a take is, for filing: a reference sheet, a shot take, a grid, or a montage take (several shots in one clip). */
export type TakeKind = 'reference' | 'shot' | 'grid' | 'montage';

export interface Placeable { kind: TakeKind; episode: string; scene: string | null }

/**
 * Where a take goes: a reference sheet in the episode's References; a shot take or grid in its scene's folder;
 * a montage take, or one with no scene code, in the episode folder itself.
 */
export function placeTake(take: Placeable): string {
	if (take.kind === 'reference') return referencesKey(take.episode);
	if ((take.kind === 'shot' || take.kind === 'grid') && take.scene) return sceneKey(take.episode, take.scene);
	return episodeKey(take.episode);
}

/** A folder and the folders above it, top first (the order they must exist in). */
export function folderChain(plan: HiggsfieldFolder[], key: string): HiggsfieldFolder[] {
	const byKey = new Map(plan.map((folder) => [folder.key, folder]));
	const chain: HiggsfieldFolder[] = [];
	for (let folder = byKey.get(key); folder; folder = folder.parent ? byKey.get(folder.parent) : undefined) chain.unshift(folder);
	return chain;
}

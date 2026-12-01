/**
 * One-off (gordo-v1su4/creative-studio-pro#114, V1S-591): link four TR130 takes to the Review Room versions that
 * already hold the same bytes (sha256 checked 2026-11-30), app-side only. Nothing is uploaded and Review Room is not
 * written. One `project.take_stored.v1` event, the same change `markTakeStored` makes.
 *
 * Run inside the Studio container (CSP_PROJECT_ROOT set), bundled first:
 *   bun build scripts/tr130-link-duplicates.ts --target=bun --outfile=/tmp/tr130-link.js
 *   bun /tmp/tr130-link.js            # dry run: prints what it would link
 *   bun /tmp/tr130-link.js --write    # appends the event
 */
import { ProjectStore } from '../src/lib/adapters/project-store';

const PROJECT = '01a2067a-6cdc-7d1f-b28c-19429297cb80';
const LINKS: Array<{ take: string; name: string; ref: { asset_id: string; version_id: string; version: number; code: string } }> = [
	{ take: '01a20719-95c0-748a-b1f5-46c840464bca', name: 'TR130 TRL01 v001 (2-35) exact mix.mp4', ref: { asset_id: 'm972kw0sstwxtrqd8fzqjv4rcd8jrx5m', version_id: 'mh7755t6njxqey7h9geyda270s8jrj8w', version: 1, code: 'BLR_TR130_TRL01' } },
	{ take: '01a2068f-e574-73b7-bf61-ebf626509987', name: 'MRN0040v3e-rumour-walk-stop-pushin.mp4', ref: { asset_id: 'm973g7v0x2sm97jw9rm0tsqms58js8vg', version_id: 'mh76886cbtxz6kdr6817raa0mx8js449', version: 4, code: 'BLR_TR130_MRN_0020' } },
	{ take: '01a20690-1696-7e01-bef4-1aa326e9b949', name: 'KAI0010v5c-walk.mp4', ref: { asset_id: 'm979wqbjjbb960jdj5k3hk2xyd8jrvv6', version_id: 'mh79k3ss7d6m99z73typ13745x8jr17k', version: 4, code: 'BLR_TR130_KAI_0010' } },
	{ take: '01a20690-90fb-77e7-b4d3-d505c9326407', name: 'CAM0030v2-0236-tape-mara.mp4', ref: { asset_id: 'm9793epeh8nnycycp8xye3sawn8js2rr', version_id: 'mh77npz34cveee0ebrajxbzmyh8jrsfv', version: 1, code: 'BLR_TR130_CAM_0030' } }
];

const root = process.env.CSP_PROJECT_ROOT;
if (!root) throw new Error('Run in the configured Studio runtime (CSP_PROJECT_ROOT)');
const store = new ProjectStore({ root });
const project = await store.readProject(PROJECT);
if (!project) throw new Error('TR130 not found');
for (const link of LINKS) {
	const take = project.production.assets.find((asset) => asset.asset_id === link.take);
	if (!take || take.name !== link.name) throw new Error(`Take ${link.take} is not ${link.name}`);
	if (take.review_room) throw new Error(`${link.name} is already linked to ${take.review_room.code} v${take.review_room.version}`);
	console.log(`${link.name} → ${link.ref.code} v${String(link.ref.version).padStart(3, '0')}`);
}
if (!process.argv.includes('--write')) { console.log(`dry run at project version ${project.version}`); process.exit(0); }
const byTake = new Map(LINKS.map((link) => [link.take, link.ref]));
const saved = await store.updateProject(PROJECT, project.version, (current) => ({
	...current,
	production: { ...current.production, assets: current.production.assets.map((asset) => (byTake.has(asset.asset_id) ? { ...asset, review_room: byTake.get(asset.asset_id)! } : asset)) }
}), 'project.take_stored.v1');
console.log(`linked ${LINKS.length}; project version ${project.version} → ${saved.version}`);

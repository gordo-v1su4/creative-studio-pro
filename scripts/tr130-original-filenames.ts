/**
 * One-off (gordo-v1su4/creative-studio-pro#122, V1S-601): give each TR130 version in Review Room its own Original
 * filename (review-room-svelte#39). Older versions have none of their own and show their asset's, so every take on a
 * shot reads the same name. The name is the Higgsfield original where #114 found the exact same bytes, else the
 * take's own name on the board. Only Review Room's per-version field is written; no media file is renamed and the
 * ledger is not changed.
 *
 * Run inside the Studio container (CSP_PROJECT_ROOT, CSP_REVIEW_ROOM_URL, CSP_REVIEW_ROOM_API_KEY set), bundled first:
 *   bun build scripts/tr130-original-filenames.ts --target=bun --outfile=/tmp/tr130-names.js
 *   bun /tmp/tr130-names.js                          # dry run: prints the list
 *   bun /tmp/tr130-names.js --one BLR_TR130_PTY_0080 4   # writes one version
 *   bun /tmp/tr130-names.js --write                  # writes every version whose name differs
 */
import { ProjectStore } from '../src/lib/adapters/project-store';
import { createReviewRoomClient } from '../src/lib/server/review-room';

const PROJECT = '01a2067a-6cdc-7d1f-b28c-19429297cb80';
/** #114's exact (same sha256) Higgsfield originals, by version. "Likely re-encode" matches are not the uploaded file. */
const HF: Record<string, string> = {
	'BLR_TR130_SUN_0010 1': 'hf_20261014_063259_dfda10e8-92e9-4056-bcb6-a74ff26e9ead.mp4',
	'BLR_TR130_SUN_0010 3': 'hf_20261014_063919_ac157cb1-daab-46fc-bf04-c24ce5e86015.mp4',
	'BLR_TR130_DRP_0040 1': 'hf_20261121_165109_d0200f9c-64ae-492c-bb30-a047b6e342cb.mp4',
	'BLR_TR130_MRN_0030 1': 'hf_20261103_034720_f53139b2-f1b0-4496-b357-0b3319414795.mp4',
	'BLR_TR130_VHV_0010 4': 'hf_20261122_030846_0431ecb4-09a5-49a2-abe0-9419789676ef.mp4'
};

const root = process.env.CSP_PROJECT_ROOT;
const baseUrl = process.env.CSP_REVIEW_ROOM_URL, apiKey = process.env.CSP_REVIEW_ROOM_API_KEY;
if (!root || !baseUrl || !apiKey) throw new Error('Run in the configured Studio runtime (CSP_PROJECT_ROOT, CSP_REVIEW_ROOM_*)');
const project = await new ProjectStore({ root }).readProject(PROJECT);
if (!project?.review_room) throw new Error('TR130 not found or not connected');
const client = createReviewRoomClient({ baseUrl, apiKey });
const feed = await client.changes(project.review_room.project_id, 0);
const now = new Map(feed.versions.map((entry) => [entry.versionId, entry.originalFilename ?? null]));

const rows = project.production.assets
	.filter((take) => take.review_room && take.review_room.code.startsWith('BLR_TR130_'))
	.map((take) => {
		const ref = take.review_room!;
		const hf = HF[`${ref.code} ${ref.version}`];
		const own = take.name.startsWith('hf_') ? take.name : hf ?? take.name;
		return { code: ref.code, version: ref.version, versionId: ref.version_id, take: take.name, name: own, from: hf ? 'hf (#114 exact)' : 'take name', now: now.get(ref.version_id) ?? null };
	})
	.filter((row) => feed.versions.some((entry) => entry.versionId === row.versionId))
	.toSorted((a, b) => a.code.localeCompare(b.code) || a.version - b.version);

const label = (row: (typeof rows)[number]) => `${row.code} v${String(row.version).padStart(3, '0')}`;
for (const row of rows) console.log(`${label(row)}\t${row.name}\t${row.from}\tnow: ${row.now ?? '-'}`);
console.log(`${rows.length} versions; ${rows.filter((row) => row.now !== row.name).length} to write`);

const one = process.argv.indexOf('--one');
const chosen = one >= 0 ? rows.filter((row) => row.code === process.argv[one + 1] && row.version === Number(process.argv[one + 2]))
	: process.argv.includes('--write') ? rows.filter((row) => row.now !== row.name) : [];
if (one >= 0 && chosen.length !== 1) throw new Error('--one needs a code and version number on the list');
for (const row of chosen) {
	const reply = await client.setVersionOriginalFilename(row.versionId, row.name);
	console.log(`wrote ${label(row)} → ${reply.originalFilename}`);
	if (one >= 0) console.log(JSON.stringify(reply));
}

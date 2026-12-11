import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProjectCommandGateway } from '$lib/application/gateway';
import type { ProjectStore } from '$lib/adapters/project-store';
import type { Project } from '$lib/domain/schemas';
import { EXPORT_FPS, bakePlan, buildFcpxml, draftTakes, frameGrid, mp4Plan } from '$lib/domain/export';
import type { QcReport } from '$lib/domain/qc';
import { runQc } from './qc';
import { qcEntries } from './qc-cut';
import { mixPlan, type Layer } from '$lib/domain/sound';
import { safeFileName } from '$lib/domain/media';
import { prepareMix, runFfmpeg } from '$lib/server/sound';
import { isSlateId } from '$lib/domain/slate';
import { ensureSlate } from './slate';
import { probeVideo } from './counter-cut';
import type { ProjectMedia } from './project-media';

type Failure = { ok: false; status: number; message: string };
const failure = (status: number, message: string): Failure => ({ ok: false, status, message });

/**
 * Export a locked, mixed cut version (V1S-130) as the project folder export/<cut>-v<n>/, in the studio store (#124):
 * each entry baked to an intermediate (trim and ramp rendered in), the mix
 * and one stem per layer, the MP4, and the Resolve timeline (.fcpxml) that
 * references them. Notes the export, and any takes still at draft
 * resolution, on the version's sound plan, with the QC report of the MP4
 * (V1S-505) and its contact sheet beside it.
 */
export async function exportCut(
	deps: { gateway: ProjectCommandGateway; store: ProjectStore; projectRoot: string; media: ProjectMedia },
	projectId: string, cutId: string, version: number
): Promise<{ ok: true; project: Project; folder: string; mp4: string; qc: QcReport } | Failure> {
	const prepared = await prepareMix(deps, projectId, cutId, version);
	if (!prepared.ok) return prepared;
	const { project, cut, locked, plan, prefix, local, mix } = prepared;
	const mixFile = plan.mix ? local(plan.mix.url) : null;
	if (!mixFile) return failure(400, 'Build the mix in the Sound tab first');

	const slug = `${safeFileName(cut.name).replace(/\.[^.]*$/, '')}-v${version}`;
	const folderName = `${cutId.slice(-8)}-v${version}`;
	// Rendered in the system temp folder, then put in the store as export/<folder>/ (#124): nothing under files/.
	const stage = await mkdtemp(join(tmpdir(), 'csp-export-'));
	const folder = join(stage, folderName);
	await mkdir(folder, { recursive: true });
	const exported = `export/${folderName}`;
	const url = (name: string) => `${prefix}export/${folderName}/${encodeURIComponent(name)}`;
	const titles = locked.entries.map((entry) => project.production.cards.find((card) => card.card_id === entry.card_id)?.title ?? entry.card_id);

	try {
		// Intermediates: trims and ramps baked in, one export frame grid.
		const clips = [];
		const grid = frameGrid(locked.entries);
		for (const [i, entry] of locked.entries.entries()) {
			const take = project.production.assets.find((asset) => asset.asset_id === entry.asset_id);
			// A missing shot exports as its text card (V1S-495).
			const source = isSlateId(entry.asset_id) ? (await ensureSlate(deps.media, project, entry.card_id)).file : take ? local(take.url) : null;
			if (!source) return failure(400, `${titles[i]}: its take isn't a file in the project`);
			const name = `${String(i + 1).padStart(2, '0')}-${safeFileName(titles[i]).replace(/\.[^.]*$/, '').slice(0, 60)}.mp4`;
			// The take's own rate puts the trim on its in-frame (a text card has none to keep).
			const fps = isSlateId(entry.asset_id) ? undefined : await probeVideo(source).then((probed) => (probed.fps > 0 ? probed.fps : undefined), () => undefined);
			const bake = bakePlan({ file: source, in_s: entry.in_s, out_s: entry.out_s, speed: entry.speed, output: join(folder, name), frames: grid[i].frames, fps });
			await runFfmpeg(bake.args);
			clips.push({ name: `${String(i + 1).padStart(2, '0')} ${titles[i]}`, file: join(folder, name), frames: bake.frames });
		}
		const total = clips.reduce((sum, clip) => sum + clip.frames, 0);

		// The mix, and one stem per layer that is on.
		await copyFile(mixFile, join(folder, 'mix.m4a'));
		const audio = [{ name: 'Mix', file: join(folder, 'mix.m4a'), frames: total }];
		const present: Record<Layer, boolean> = { take: mix.entries.some((e) => e.file), ambience: !!mix.ambience, music: !!mix.music, effects: mix.effects.length > 0 };
		for (const layer of ['take', 'ambience', 'music', 'effects'] as const) {
			if (!present[layer] || plan.layers[layer].mute) continue;
			const solo = { ...plan, layers: Object.fromEntries((['take', 'ambience', 'music', 'effects'] as const).map((l) => [l, { ...plan.layers[l], mute: l !== layer }])) as typeof plan.layers };
			const name = `stem-${layer}.m4a`;
			await runFfmpeg(mixPlan({ ...mix, plan: solo, output: join(folder, name) }).args);
			audio.push({ name: `${layer[0].toUpperCase()}${layer.slice(1)} stem`, file: join(folder, name), frames: total });
		}

		// The MP4 and the Resolve timeline.
		const mp4 = `${slug}.mp4`;
		await runFfmpeg(mp4Plan({ intermediates: clips.map((c) => c.file), mix: join(folder, 'mix.m4a'), output: join(folder, mp4) }), 600_000);
		const fcpxml = `${slug}.fcpxml`;
		await writeFile(join(folder, fcpxml), buildFcpxml({ title: `${cut.name} v${version}`, clips, audio }), 'utf8');

		// The QC report (V1S-505): picture, sound, song sync, lip sync and length of the MP4, beside it.
		const { entries: qcRows, planned_s } = qcEntries(project, locked, local);
		const musicFile = cut.music && !plan.layers.music.mute ? local(cut.music.url) : null;
		const qc = await runQc({
			file: join(folder, mp4), label: url(mp4), outDir: folder, sheetUrl: url('qc-sheet.jpg'), fps: EXPORT_FPS, entries: qcRows, planned_s,
			crossfade_s: plan.crossfade_s, take_muted: plan.layers.take.mute, music: musicFile ? { file: musicFile, sections: cut.music!.sections, pieces: mix.music?.pieces } : null
		});

		const drafts = draftTakes(locked.entries.map((entry, i) => ({ title: titles[i], take: project.production.assets.find((asset) => asset.asset_id === entry.asset_id) })));
		const written = await readdir(folder);
		await deps.media.putAll(projectId, await Promise.all(written.map(async (name) => ({ path: `${exported}/${name}`, bytes: new Uint8Array(await readFile(join(folder, name))) }))));
		const listed = [...clips.map((c) => ({ name: c.file.split(/[\\/]/).pop()! })), ...audio.map((a) => ({ name: a.file.split(/[\\/]/).pop()! })), ...(qc.sheet ? [{ name: 'qc-sheet.jpg' }] : []), { name: 'qc.json' }];
		// Read again: the files put above (and any missing-shot card) are noted on the project (stored_files, #124).
		const current = (await deps.store.readProject(projectId)) ?? project;
		const saved = await deps.gateway.setSoundPlan({
			command: 'set_sound_plan', project_id: projectId, expected_version: current.version, cut_id: cutId, version,
			plan: { ...plan, export: { built_at: new Date().toISOString(), folder: exported, mp4: url(mp4), fcpxml: url(fcpxml), files: listed.map((f) => ({ name: f.name, url: url(f.name) })), drafts }, qc }
		});
		if (!saved.ok) return failure(409, saved.error.message);
		return { ok: true, project: saved.data, folder: exported, mp4: url(mp4), qc };
	} catch (cause) {
		return failure(500, `The export render failed: ${cause instanceof Error ? cause.message : 'ffmpeg error'}`);
	} finally {
		await rm(stage, { recursive: true, force: true });
	}
}

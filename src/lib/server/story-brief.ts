import type { Project } from '$lib/domain/schemas';
import { projectCodes } from '$lib/domain/story-levels';
import type { SeriesRecord } from './series';

/**
 * Live chat 14 (#102 / V1S-579): a compact story brief for the voice's starting instructions, so it can talk about
 * the show at once (who's who and what drives them, the world's rules, the plot points, where this project sits)
 * instead of waiting minutes on the Agent. Built from the connected series as the app last read it from Notion: the
 * season story's sections, its story beats, the episodes and the References.
 *
 * Kept within a budget: the sections go in by priority, and the last that doesn't fit whole is cut at a line.
 */

/** About 2,000 tokens: enough for the gist, small beside the rest of the voice's instructions. */
export const STORY_BRIEF_MAX = 8000;

type Heading = { level: number; title: string; at: number; end: number };

function headingsOf(text: string): Heading[] {
	return [...text.matchAll(/^(#{1,3}) +(.+?)\s*$/gm)].map((match) => ({ level: match[1].length, title: match[2].trim(), at: match.index!, end: match.index! + match[0].length }));
}

/** The body under the first heading (at `level` or above) whose title matches, up to the next heading at that level or above. */
function sectionOf(text: string, title: RegExp, level = 1): string {
	const heads = headingsOf(text);
	const i = heads.findIndex((head) => head.level <= level && title.test(head.title));
	if (i < 0) return '';
	const next = heads.slice(i + 1).find((head) => head.level <= heads[i].level);
	return text.slice(heads[i].end, next?.at ?? text.length).trim();
}

/** Plain lines: no emphasis marks, block quotes, bullets or blank runs. */
const plain = (text: string) => text.replace(/\*\*|__|`/g, '').replace(/^>\s?.*$/gm, '').replace(/^\s*[-*•]\s+/gm, '').replace(/\n{2,}/g, '\n').trim();
const truncate = (text: string, max: number) => { const flat = text.replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, max - 1).replace(/\s+\S*$/, '')}…` : flat; };
/** The first sentences of a text, up to `max` characters. */
function opening(text: string, max: number): string {
	const flat = plain(text).replace(/\s+/g, ' ');
	const sentences = flat.match(/[^.!?]+[.!?]+(?=\s|$)/g) ?? [flat];
	let out = '';
	for (const sentence of sentences) {
		if ((out + sentence).length > max) break;
		out += sentence;
	}
	return (out || truncate(flat, max)).trim();
}

/** The connected series of a project: its own link, else the series with its show code. */
export async function seriesFor(project: Project, store: { read: (id: string) => Promise<SeriesRecord | null>; list: () => Promise<SeriesRecord[]> }): Promise<SeriesRecord | null> {
	const id = project.series?.series_id;
	if (id) return store.read(id);
	const show = projectCodes(project).show;
	return show ? (await store.list()).find((record) => record.show_code === show) ?? null : null;
}

/** Where the project sits in the series: its episode, or a trailer or other project of the show. */
function whereOf(record: SeriesRecord, project: Project): string {
	const pageId = project.series?.episode_page_id ?? Object.entries(record.episode_projects).find(([, projectId]) => projectId === project.project_id)?.[0];
	const episode = pageId ? record.episodes.find((entry) => entry.page_id === pageId) : undefined;
	const code = projectCodes(project).project;
	const named = code ? `${code} (${project.title})` : project.title;
	if (episode) return `This project, ${named}, is episode ${episode.number} of ${record.title}, "${episode.title}": ${truncate(episode.summary, 300)}`;
	const kind = code?.startsWith('TR') ? 'a trailer' : code?.startsWith('EP') ? 'an episode' : 'a project';
	return `This project, ${named}, is ${kind} for ${record.title}.`;
}

type Section = { title: string; lines: string[] };

/** The brief: what the voice knows of the story, within `max` characters. Empty when the series has nothing yet. */
export function storyBrief(record: SeriesRecord, project: Project, max = STORY_BRIEF_MAX): string {
	const story = record.story?.text ?? '';
	const sections: Section[] = [{ title: 'Where we are', lines: [whereOf(record, project)] }];

	const logline = sectionOf(story, /^log ?line/i);
	if (logline) sections.push({ title: 'Logline', lines: [opening(logline, 900)] });

	// Characters: each one's own sub-section in the season story, else the References' characters and their roles.
	const castText = sectionOf(story, /character/i);
	const cast = headingsOf(castText).filter((head) => head.level === 2).map((head) => `${head.title}: ${opening(sectionOf(castText, new RegExp(`^${head.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), 2), 260)}`);
	const refs = (record.references?.items ?? []).filter((item) => /character/i.test(item.kind)).map((item) => (item.role ? `${item.name}: ${item.role}` : item.name));
	if (cast.length || refs.length) sections.push({ title: 'The people and what drives them', lines: cast.length ? cast : refs });

	const rules = sectionOf(story, /\b(rules?|laws?)\b/i);
	if (rules) sections.push({ title: 'The rules of the world', lines: plain(rules).split('\n').map((line) => truncate(line, 360)).filter(Boolean).slice(0, 8) });

	const beats = (record.story_beats?.beats ?? []).toSorted((a, b) => (a.order ?? 999) - (b.order ?? 999));
	if (beats.length) sections.push({ title: 'The season\'s plot points, in order', lines: beats.map((beat) => `${beat.section} · ${beat.title}: ${truncate(beat.summary, 140)}`) });

	if (record.episodes.length) sections.push({ title: 'The episodes', lines: record.episodes.toSorted((a, b) => a.number - b.number).map((episode) => `${episode.number}. ${episode.title}: ${truncate(episode.summary, 120)}`) });

	const world = sectionOf(story, /^(world|setting)/i);
	if (world) sections.push({ title: 'The world', lines: plain(world).split('\n').map((line) => truncate(line, 260)).filter(Boolean).slice(0, 5) });

	const truth = sectionOf(story, /^(the truth|the season mystery|mystery)/i);
	if (truth) sections.push({ title: 'The truth underneath', lines: [opening(truth, 600)] });

	if (sections.length === 1) return '';
	let out = `${record.title}.`;
	for (const section of sections) {
		const head = `\n\n${section.title}:`;
		let body = '';
		for (const line of section.lines) {
			const next = `${body}\n- ${line}`;
			if (out.length + head.length + next.length > max) break;
			body = next;
		}
		if (!body) break;
		out += head + body;
	}
	return out;
}

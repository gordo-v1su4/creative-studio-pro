import { z } from 'zod';
import { bareId } from '$lib/domain/notion-series';
import { TEMPLATE_V3, TEMPLATE_V3_ORDER, createProperties, rollupProperties, syncedRenames, templateGaps, type ReadProps, type TemplateDatabase } from '$lib/domain/notion-template-v3';
import type { Project } from '$lib/domain/schemas';
import type { ProjectCommandGateway } from '$lib/application/gateway';
import { pageIdOf, readEpisode, type NotionApi } from './notion';
import { connectSeries, importEpisodeInto, type SeriesRecord, type SeriesStore } from './series';
import { sameShow, type ExistingSeries } from '$lib/domain/story-card';
import { notionUrl } from './story-writer';

/**
 * Live chat 5 (V1S-570): the front door's "No" path ends with the app making the series in Notion from template v3
 * (root page, Story page, References / Episodes / Scenes / Story Beats / Shots and Episode 1), then linking the
 * project to it as that episode, so the story cards write into it.
 *
 * Every write is confirmed before the next one: a page or database must come back with its id, and each database
 * is read back and checked against the template. The first write that can't be confirmed stops the whole run
 * (CODING_STANDARDS: no retries of a structural step); the error names the step and the root page made so far,
 * so the operator can look at it or move it to the Trash. Nothing here runs except from the operator's click.
 */

export const seriesInput = z.object({
	title: z.string().trim().min(1).max(200),
	story: z.string().trim().min(1).max(20_000),
	episode_title: z.string().trim().min(1).max(200),
	episode_summary: z.string().max(4000).optional()
});
export type SeriesInput = z.infer<typeof seriesInput>;

export class SeriesCreateError extends Error {
	constructor(readonly step: string, readonly rootUrl: string | null, cause: string) {
		super(`Stopped at ${step}: ${cause}${rootUrl ? ` The series page made so far: ${rootUrl}` : ''}`);
	}
}

const text = (content: string) => ({ type: 'text', text: { content } });
const chunks = (line: string) => line.match(/[\s\S]{1,1900}/g) ?? [''];
const rich = (line: string) => chunks(line).map(text);

/** The season story as Notion blocks: # / ## / ### headings, "- " bullets, "> " quotes, everything else a paragraph. */
export function storyBlocks(markdown: string): unknown[] {
	const blocks: unknown[] = [];
	for (const raw of markdown.split('\n')) {
		const line = raw.trimEnd();
		if (!line.trim()) continue;
		const heading = line.match(/^(#{1,3})\s+(.*)$/);
		if (heading) { const type = `heading_${heading[1].length}`; blocks.push({ type, [type]: { rich_text: rich(heading[2]) } }); continue; }
		const bullet = line.match(/^\s*[-*]\s+(.*)$/);
		if (bullet) { blocks.push({ type: 'bulleted_list_item', bulleted_list_item: { rich_text: rich(bullet[1]) } }); continue; }
		const quote = line.match(/^>\s?(.*)$/);
		if (quote) { blocks.push({ type: 'quote', quote: { rich_text: rich(quote[1]) } }); continue; }
		blocks.push({ type: 'paragraph', paragraph: { rich_text: rich(line) } });
	}
	return blocks;
}

export interface MadeSeries { root_id: string; url: string; episode_page_id: string; sources: Record<TemplateDatabase, string> }

/** Make the series under `parentPageId` (the Creative Studio Pro page). Throws SeriesCreateError at the first unconfirmed write. */
export async function createSeriesFromTemplate(api: NotionApi, parentPageId: string, input: SeriesInput): Promise<MadeSeries> {
	let rootUrl: string | null = null;
	const confirm = async <T>(step: string, write: () => Promise<T>, ok: (result: T) => boolean): Promise<T> => {
		let result: T;
		try { result = await write(); }
		catch (error) { throw new SeriesCreateError(step, rootUrl, error instanceof Error ? error.message : String(error)); }
		if (!ok(result)) throw new SeriesCreateError(step, rootUrl, 'Notion did not answer with what was made.');
		return result;
	};

	const root = await confirm('the series page', () => api.createChildPage(parentPageId, input.title, [
		{ type: 'paragraph', paragraph: { rich_text: [text('Made by Creative Studio Pro from the Series Template (v3). The Story page is the season story; the databases below are the series.')] } }
	]), (page) => !!page?.id);
	const rootId = bareId(root.id);
	rootUrl = notionUrl(rootId);

	// The season story. Notion takes 100 blocks a request; the rest is appended in order.
	const blocks = storyBlocks(input.story);
	const story = await confirm('the Story page', () => api.createChildPage(rootId, 'Season 1 Story', blocks.slice(0, 100)), (page) => !!page?.id);
	for (let at = 100; at < blocks.length; at += 100) {
		await confirm('the Story page', async () => { await api.appendBlocks(story.id, blocks.slice(at, at + 100)); return true; }, Boolean);
	}

	const sources: Partial<Record<TemplateDatabase, string>> = {};
	const made: TemplateDatabase[] = [];
	const read = async (key: TemplateDatabase): Promise<ReadProps> => {
		const source = await confirm(`reading ${TEMPLATE_V3[key].title} back`, () => api.dataSource(sources[key]!), (reply) => !!reply?.properties);
		return source.properties as ReadProps;
	};
	/** Read a database back and check it; rename a synced relation Notion named itself, once, then check again. */
	const check = async (key: TemplateDatabase, rollups: boolean) => {
		let props = await read(key);
		const renames = syncedRenames(key, props, sources);
		if (Object.keys(renames).length) {
			await confirm(`naming ${TEMPLATE_V3[key].title}' relations`, async () => {
				await api.updateDataSource(sources[key]!, { properties: Object.fromEntries(Object.entries(renames).map(([from, to]) => [from, { name: to }])) });
				return true;
			}, Boolean);
			props = await read(key);
		}
		const gaps = templateGaps(key, props, sources, { made, rollups });
		if (gaps.length) throw new SeriesCreateError(`checking ${TEMPLATE_V3[key].title}`, rootUrl, `${gaps.join('; ')}.`);
	};

	for (const key of TEMPLATE_V3_ORDER) {
		const title = TEMPLATE_V3[key].title;
		const database = await confirm(`the ${title} database`, () => api.createDatabase(rootId, title, createProperties(key, sources)), (reply) => !!reply?.id && !!reply.data_sources?.[0]?.id);
		sources[key] = database.data_sources![0].id;
		made.push(key);
		// Its data source carries the title readSeries finds it by.
		const named = await confirm(`reading ${title} back`, () => api.dataSource(sources[key]!), (reply) => !!reply?.properties);
		const name = (named.title ?? []).map((part) => part.plain_text ?? '').join('').trim() || database.data_sources![0].name || '';
		if (name !== title) await confirm(`naming ${title}`, async () => { await api.updateDataSource(sources[key]!, { title }); return true; }, Boolean);
		// This database and every earlier one it now relates to (their synced ends).
		for (const earlier of made) await check(earlier, false);
	}

	for (const key of ['episodes', 'scenes'] as const) {
		await confirm(`the ${TEMPLATE_V3[key].title} counts`, async () => { await api.updateDataSource(sources[key]!, { properties: rollupProperties(key) }); return true; }, Boolean);
	}
	for (const key of TEMPLATE_V3_ORDER) await check(key, true);

	const episode = await confirm('Episode 1', () => api.createPage(sources.episodes!, {
		Title: { title: [text(input.episode_title)] }, 'Episode #': { number: 1 }, Season: { number: 1 },
		Status: { select: { name: 'Outline' } }, ...(input.episode_summary ? { Summary: { rich_text: rich(input.episode_summary) } } : {})
	}), (page) => !!page?.id);

	return { root_id: rootId, url: rootUrl, episode_page_id: bareId(episode.id), sources: sources as Record<TemplateDatabase, string> };
}

export interface MakeSeriesDeps {
	notion: NotionApi | null;
	/** The Creative Studio Pro page new series go under (NOTION_SERIES_PARENT): a page URL or id. */
	parent: string | null;
	readProject(projectId: string): Promise<Project | null>;
	store: SeriesStore;
	gateway: ProjectCommandGateway;
}

export type MakeSeriesResult =
	| { ok: true; action: 'created'; kind: 'series'; title: string; page_id: string; url: string; record: SeriesRecord; project: Project }
	| { ok: false; status: number; error: string };

/** The "Make the series" card's click: make it in Notion, read it back as a series, link the project as Episode 1. */
export async function makeSeriesForProject(deps: MakeSeriesDeps, projectId: string, input: SeriesInput): Promise<MakeSeriesResult> {
	const project = await deps.readProject(projectId);
	if (!project) return { ok: false, status: 404, error: 'Project not found' };
	if (project.series?.series_id) return { ok: false, status: 409, error: 'This project is already an episode of a series' };
	// Checked before anything is made: the link needs an empty board (an import never merges into work).
	if (project.production.cards.length > 0) return { ok: false, status: 409, error: 'This project already has shots on its board, so it cannot become the new series\' first episode' };
	if (!deps.notion) return { ok: false, status: 503, error: 'No Notion connection (set the Notion key in Settings)' };
	const parent = deps.parent ? pageIdOf(deps.parent) : null;
	if (!parent) return { ok: false, status: 503, error: 'No page to make series under: set NOTION_SERIES_PARENT to the Creative Studio Pro page' };

	let made: MadeSeries;
	try { made = await createSeriesFromTemplate(deps.notion, parent, input); }
	catch (error) { return { ok: false, status: 502, error: `Notion: ${error instanceof Error ? error.message : String(error)}` }; }

	const fail = (step: string, error: unknown) => ({ ok: false as const, status: 502, error: `The series is made in Notion (${made.url}) but ${step}: ${error instanceof Error ? error.message : String(error)}` });
	let record: SeriesRecord;
	try { record = await connectSeries(deps.notion, deps.store, made.root_id, input.title); }
	catch (error) { return fail('reading it back failed', error); }
	const episode = record.episodes.find((entry) => bareId(entry.page_id) === made.episode_page_id);
	if (!record.checks.episodes.ok || !record.checks.scenes.ok || !record.checks.shots.ok || !episode) return fail('it does not read back as a series', 'check it on the Series page');

	const now = new Date().toISOString();
	const linked = await deps.gateway.importEpisode(project.project_id, project.version, {
		series: {
			series_id: record.series_id, episode_page_id: episode.page_id, episode_number: episode.number, season: episode.season ?? 1, episode_title: episode.title.slice(0, 300),
			summary: episode.summary.slice(0, 8000), twist: '', cliffhanger: '', imported_at: now, scenes: [], outline: ''
		},
		groups: [], cards: [], title: project.production.title, logline: project.production.logline
	});
	if (!linked.ok) return fail('linking this project failed', linked.error.message);
	const saved = await deps.store.update(record.series_id, (current) => ({ ...current, episode_projects: { ...current.episode_projects, [episode.page_id]: project.project_id } }));
	return { ok: true, action: 'created', kind: 'series', title: input.title, page_id: made.root_id, url: made.url, record: saved, project: linked.data };
}

/**
 * Before "Make the series": is this show already a series? Read-only: the app's series list first, then the pages
 * directly under the Creative Studio Pro page. Names match when only case, spacing or punctuation differ.
 * `note` says when Notion couldn't be looked in, so the card doesn't claim there is nothing there.
 */
export async function findExistingSeries(deps: { store: Pick<SeriesStore, 'list'>; notion: NotionApi | null; parent: string | null }, title: string): Promise<{ existing: ExistingSeries | null; note?: string }> {
	const known = (await deps.store.list()).find((record) => sameShow(record.title, title));
	if (known) return { existing: { root_id: bareId(known.notion_root_id), title: known.title, url: notionUrl(known.notion_root_id), found_in: 'app' } };
	const parent = deps.parent ? pageIdOf(deps.parent) : null;
	if (!deps.notion || !parent) return { existing: null };
	try {
		let cursor: string | undefined;
		do {
			const page = await deps.notion.children(parent, cursor);
			const found = page.results.find((block) => block.type === 'child_page' && sameShow(block.child_page?.title ?? '', title));
			if (found) return { existing: { root_id: bareId(found.id), title: (found.child_page?.title ?? title).trim(), url: notionUrl(found.id), found_in: 'notion' } };
			cursor = page.has_more ? page.next_cursor ?? undefined : undefined;
		} while (cursor);
		return { existing: null };
	} catch (error) {
		return { existing: null, note: `Couldn't look in Notion for a ${title} series already there (${error instanceof Error ? error.message : String(error)}).` };
	}
}

/**
 * "Use it": link this project to a series already in Notion, the way the Yes path imports an episode: read the
 * series (connect, read-only), then import its first episode that has no project yet onto this project's empty
 * board. A series with no episodes gets Episode 1 (the one write here, confirmed by its id).
 */
export async function useSeriesForProject(deps: MakeSeriesDeps, projectId: string, rootId: string, title: string): Promise<MakeSeriesResult> {
	const project = await deps.readProject(projectId);
	if (!project) return { ok: false, status: 404, error: 'Project not found' };
	if (project.series?.series_id) return { ok: false, status: 409, error: 'This project is already an episode of a series' };
	if (project.production.cards.length > 0) return { ok: false, status: 409, error: 'This project already has shots on its board, so it cannot become an episode of that series' };
	if (!deps.notion) return { ok: false, status: 503, error: 'No Notion connection (set the Notion key in Settings)' };
	const root = pageIdOf(rootId);
	if (!root) return { ok: false, status: 400, error: 'Which series? Its Notion page id is missing' };
	const api = deps.notion;
	try {
		let record = await connectSeries(api, deps.store, root, title);
		if (!record.checks.episodes.ok || !record.checks.scenes.ok || !record.checks.shots.ok) return { ok: false, status: 409, error: `${record.title} does not match the template yet; fix what the Series page lists, then try again` };
		if (record.episodes.length === 0) {
			const created = await api.createPage(record.sources.episodes!, { Title: { title: [text('Episode 1')] }, 'Episode #': { number: 1 }, Season: { number: 1 }, Status: { select: { name: 'Outline' } } });
			if (!created?.id) return { ok: false, status: 502, error: `Notion did not answer with ${record.title}'s Episode 1; nothing was linked` };
			record = await connectSeries(api, deps.store, root, title);
		}
		const free = record.episodes.toSorted((a, b) => a.number - b.number).find((episode) => !record.episode_projects[episode.page_id]);
		if (!free) return { ok: false, status: 409, error: `Every episode of ${record.title} already has a project; open one from the Series page, or make a new series` };
		const layout = await readEpisode(api, record.sources, free.page_id);
		const { project: linked, record: saved } = await importEpisodeInto(deps.store, deps.gateway, record, layout, project);
		return { ok: true, action: 'created', kind: 'series', title: saved.title, page_id: bareId(root), url: notionUrl(root), record: saved, project: linked };
	} catch (error) {
		return { ok: false, status: 502, error: `Notion: ${error instanceof Error ? error.message : String(error)}` };
	}
}

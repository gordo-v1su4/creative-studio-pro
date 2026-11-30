import templateDatabase from '../fixtures/notion/template-v3/database.json';
import episodes from '../fixtures/notion/template-v3/episodes.json';
import references from '../fixtures/notion/template-v3/references.json';
import scenes from '../fixtures/notion/template-v3/scenes.json';
import shots from '../fixtures/notion/template-v3/shots.json';
import storyBeats from '../fixtures/notion/template-v3/story-beats.json';
import pageScene from '../fixtures/notion/page-scene.json';
import notFound from '../fixtures/notion/error-not-found.json';
import capturedChildren from '../fixtures/notion/children.json';

/**
 * A fake Notion HTTP API for making a series (series-create.ts), behind the real client (`createNotionApi(token, { fetch })`).
 * It keeps what was made: pages, databases and their data sources. A data source read answers with the blank
 * Series Template's captured data source (tests/fixtures/notion/template-v3/), cut to the properties made so far, with
 * the ids of what this fake made. A dual relation adds its synced end to the other database, as Notion does.
 */
export interface NotionCall { method: string; path: string; body: Record<string, unknown> | null }
type Prop = { id: string; name: string; type: string; relation?: Record<string, unknown>; [key: string]: unknown };
interface Source { id: string; database: string; title: string; template: Record<string, Prop>; props: Map<string, { template: string }> }

const TEMPLATES: Record<string, { properties: Record<string, Prop> }> = {
	References: references.reply as never, Episodes: episodes.reply as never, Scenes: scenes.reply as never, 'Story Beats': storyBeats.reply as never, Shots: shots.reply as never
};
const clone = <T>(value: T): T => structuredClone(value);
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const bare = (id: string) => id.replace(/-/g, '');
const plainOf = (rich: unknown) => (Array.isArray(rich) ? rich.map((part: { text?: { content?: string } }) => ({ type: 'text', text: part.text, plain_text: part.text?.content ?? '' })) : []);

export function notionTemplateFake(options: {
	/** Answer the nth write (POST/PATCH, 1-based) with the captured 404. */
	failWrite?: number;
	/** Notion names a dual relation's synced end itself ("Related to …"), ignoring the name asked for. */
	ownSyncedNames?: boolean;
	/** A made database's data source comes back with no title. */
	untitledSources?: boolean;
	/** Pages already under a page (the Creative Studio Pro page's series), in the captured child-page block shape. */
	pagesUnder?: Record<string, string[]>;
} = {}) {
	const calls: NotionCall[] = [];
	let made = 0;
	let writes = 0;
	const id = () => `00000000-0000-4000-8000-${String(500 + ++made).padStart(12, '0')}`;
	const children = new Map<string, Array<Record<string, unknown>>>();
	const sources = new Map<string, Source>();
	const databases = new Map<string, string>();
	const rows = new Map<string, Array<Record<string, unknown>>>();
	const childOf = (parent: string) => children.get(bare(parent)) ?? children.set(bare(parent), []).get(bare(parent))!;
	const [paragraph, childPage] = capturedChildren.reply.results;
	for (const [parent, titles] of Object.entries(options.pagesUnder ?? {})) {
		childOf(parent).push(clone(paragraph) as never);
		for (const title of titles) childOf(parent).push({ ...clone(childPage), id: `00000000-0000-4000-8000-${String(700 + ++made).padStart(12, '0')}`, child_page: { title } } as never);
	}
	const sourceOf = (key: string) => sources.get(bare(key));

	const readSource = (source: Source) => {
		const properties: Record<string, Prop> = {};
		for (const [name, { template }] of source.props) {
			if (name === '__titled') continue;
			const prop = clone(source.template[template]);
			prop.name = name;
			if (prop.type === 'relation' && prop.relation) {
				const target = [...sources.values()].find((other) => other.title === titleOfSource(prop.relation!.data_source_id as string));
				prop.relation = { ...prop.relation, data_source_id: target?.id ?? 'unmade', database_id: target?.database ?? 'unmade' };
			}
			properties[name] = prop;
		}
		const shown = options.untitledSources && !source.props.has('__titled') ? '' : source.title;
		return { ...clone(episodes.reply), id: source.id, title: shown ? [{ type: 'text', text: { content: shown, link: null }, plain_text: shown, href: null }] : [], parent: { type: 'database_id', database_id: source.database }, properties };
	};
	// Which template database a captured relation points at, by the fixture's own placeholder ids.
	const titleOfSource = (fixtureId: string) => Object.entries(TEMPLATES).find(([, template]) => (template as unknown as { id: string }).id === fixtureId)?.[0];

	const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
		const method = (init?.method ?? 'GET').toUpperCase();
		const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
		const path = url.pathname.replace(/^\/v1/, '');
		calls.push({ method, path, body });
		const [, kind, target, sub] = path.split('/');
		if (method !== 'GET' && !(kind === 'data_sources' && sub === 'query')) {
			writes += 1;
			if (options.failWrite === writes) return reply(404, JSON.parse(notFound.reply.body));
		}

		if (kind === 'pages' && method === 'POST') {
			const parent = body?.parent as { page_id?: string; data_source_id?: string };
			const page = clone(pageScene.reply) as Record<string, unknown>;
			page.id = id();
			if (parent.page_id) {
				const title = ((body?.properties as { title?: { title?: Array<{ text: { content: string } }> } })?.title?.title ?? []).map((part) => part.text.content).join('');
				childOf(parent.page_id).push({ object: 'block', id: page.id, type: 'child_page', has_children: true, child_page: { title } });
				children.set(bare(page.id as string), ((body?.children as Array<Record<string, unknown>>) ?? []).map((block) => blockOf(block)));
			} else if (parent.data_source_id) {
				page.parent = { type: 'data_source_id', data_source_id: parent.data_source_id };
				page.properties = Object.fromEntries(Object.entries((body?.properties ?? {}) as Record<string, Record<string, unknown>>).map(([name, value]) => [name, propertyValue(value)]));
				(rows.get(bare(parent.data_source_id)) ?? rows.set(bare(parent.data_source_id), []).get(bare(parent.data_source_id))!).push(page);
			}
			return reply(200, page);
		}
		if (kind === 'blocks' && sub === 'children' && method === 'PATCH') {
			childOf(target).push(...((body?.children as Array<Record<string, unknown>>) ?? []).map((block) => blockOf(block)));
			return reply(200, { object: 'list', results: [], next_cursor: null, has_more: false });
		}
		if (kind === 'blocks' && sub === 'children' && method === 'GET') {
			return reply(200, { object: 'list', results: children.get(bare(target)) ?? [], next_cursor: null, has_more: false, type: 'block', block: {} });
		}
		if (kind === 'databases' && method === 'POST') {
			const title = ((body?.title as Array<{ text: { content: string } }>) ?? []).map((part) => part.text.content).join('');
			const template = TEMPLATES[title];
			if (!template) return reply(400, { object: 'error', status: 400, code: 'validation_error', message: `Fake has no template database "${title}"` });
			const databaseId = id();
			const source: Source = { id: id(), database: databaseId, title, template: template.properties, props: new Map() };
			const asked = ((body?.initial_data_source as { properties?: Record<string, Record<string, unknown>> })?.properties ?? {});
			for (const [name, config] of Object.entries(asked)) {
				source.props.set(name, { template: name });
				const relation = config.relation as { data_source_id: string; dual_property?: { synced_property_name?: string } } | undefined;
				const other = relation ? sourceOf(relation.data_source_id) : undefined;
				if (other && relation?.dual_property) {
					const wanted = relation.dual_property.synced_property_name ?? '';
					const synced = Object.entries(other.template).find(([, prop]) => prop.type === 'relation' && titleOfSource(prop.relation!.data_source_id as string) === title)?.[0] ?? wanted;
					other.props.set(options.ownSyncedNames ? `Related to ${title} (${name})` : wanted, { template: synced });
				}
			}
			sources.set(bare(source.id), source);
			databases.set(bare(databaseId), source.id);
			childOf((body?.parent as { page_id: string }).page_id).push({ object: 'block', id: databaseId, type: 'child_database', has_children: false, child_database: { title } });
			const out = clone(templateDatabase.reply) as Record<string, unknown>;
			out.id = databaseId;
			out.title = [{ type: 'text', text: { content: title, link: null }, plain_text: title, href: null }];
			out.data_sources = [{ id: source.id, name: options.untitledSources ? '' : title }];
			return reply(200, out);
		}
		if (kind === 'databases' && method === 'GET') {
			const sourceId = databases.get(bare(target));
			if (!sourceId) return reply(404, JSON.parse(notFound.reply.body));
			const out = clone(templateDatabase.reply) as Record<string, unknown>;
			out.id = target;
			out.data_sources = [{ id: sourceId, name: sourceOf(sourceId)!.title }];
			return reply(200, out);
		}
		if (kind === 'data_sources' && sub === 'query') {
			return reply(200, { object: 'list', results: rows.get(bare(target)) ?? [], next_cursor: null, has_more: false, type: 'page_or_data_source', page_or_data_source: {} });
		}
		if (kind === 'data_sources' && method === 'GET') {
			const source = sourceOf(target);
			return source ? reply(200, readSource(source)) : reply(404, JSON.parse(notFound.reply.body));
		}
		if (kind === 'data_sources' && method === 'PATCH') {
			const source = sourceOf(target);
			if (!source) return reply(404, JSON.parse(notFound.reply.body));
			if (body?.title) source.props.set('__titled', { template: '__titled' });
			for (const [name, change] of Object.entries((body?.properties ?? {}) as Record<string, Record<string, unknown>>)) {
				const was = source.props.get(name);
				if (was && typeof change.name === 'string') { source.props.delete(name); source.props.set(change.name, was); }
				else if (!was) source.props.set(name, { template: name });
			}
			return reply(200, readSource(source));
		}
		return reply(400, { object: 'error', status: 400, code: 'invalid_request_url', message: `Fake has no reply for ${method} ${path}` });
	}) as typeof globalThis.fetch;

	// `__titled` is a marker, never a property: keep it out of reads.
	const realProps = (source: Source) => [...source.props.keys()].filter((name) => name !== '__titled');
	return {
		fetch, calls,
		writes: () => calls.filter((call) => call.method !== 'GET' && !call.path.endsWith('/query')),
		/** The property names a made database now has (by its title). */
		propsOf: (title: string) => realProps([...sources.values()].find((source) => source.title === title)!),
		childrenOf: (pageId: string) => children.get(bare(pageId)) ?? [],
		rowsOf: (title: string) => rows.get(bare([...sources.values()].find((source) => source.title === title)!.id)) ?? []
	};
}

function blockOf(block: Record<string, unknown>) {
	const type = block.type as string;
	const content = block[type] as { rich_text?: unknown };
	return { object: 'block', id: `block-${Math.random().toString(16).slice(2)}`, type, has_children: false, [type]: { ...content, rich_text: plainOf(content?.rich_text) } };
}

function propertyValue(value: Record<string, unknown>) {
	if ('title' in value) return { type: 'title', title: plainOf(value.title) };
	if ('rich_text' in value) return { type: 'rich_text', rich_text: plainOf(value.rich_text) };
	if ('number' in value) return { type: 'number', number: value.number };
	if ('select' in value) return { type: 'select', select: value.select };
	if ('checkbox' in value) return { type: 'checkbox', checkbox: value.checkbox };
	if ('relation' in value) return { type: 'relation', relation: value.relation, has_more: false };
	return value;
}

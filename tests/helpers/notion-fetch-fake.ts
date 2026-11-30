import database from '../fixtures/notion/database.json';
import dataSource from '../fixtures/notion/data-source.json';
import pageBeat from '../fixtures/notion/page-beat.json';
import pageScene from '../fixtures/notion/page-scene.json';
import notFound from '../fixtures/notion/error-not-found.json';

/**
 * A fake Notion HTTP API for `createNotionApi(token, { fetch })`: it answers the real client's requests with the
 * captured replies in tests/fixtures/notion/, with the ids the test chooses. Every request is logged.
 */
export interface NotionCall { method: string; path: string; body: Record<string, unknown> | null }

const dashed = (id: string) => (/^[0-9a-f]{32}$/i.test(id) ? id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') : id);
const clone = <T>(value: T): T => structuredClone(value);
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function notionFetchFake(options: {
	/** The data source a database retrieve gives back. */
	beatsSource?: string;
	sceneNumberType?: string;
	/** Answer the nth page write (1-based, creates and updates counted together) with the captured 404. */
	failWrite?: number;
} = {}) {
	const calls: NotionCall[] = [];
	let created = 0;
	let writes = 0;
	const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
		const method = (init?.method ?? 'GET').toUpperCase();
		const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
		const path = url.pathname.replace(/^\/v1/, '');
		calls.push({ method, path, body });
		const [, kind, id] = path.split('/');
		if (method === 'GET' && kind === 'databases') {
			const out = clone(database.reply);
			out.id = dashed(id);
			out.data_sources[0].id = options.beatsSource ?? out.data_sources[0].id;
			return reply(200, out);
		}
		if (method === 'GET' && kind === 'data_sources') {
			const out = clone(dataSource.reply) as typeof dataSource.reply & { properties: Record<string, { type: string }> };
			out.id = dashed(id);
			if (options.sceneNumberType) out.properties['Scene #'].type = options.sceneNumberType;
			return reply(200, out);
		}
		if (kind === 'pages' && (method === 'POST' || method === 'PATCH')) {
			writes += 1;
			if (options.failWrite === writes) return reply(404, JSON.parse(notFound.reply.body));
			const parent = (body?.parent as { data_source_id?: string } | undefined)?.data_source_id;
			const out = clone(parent === options.beatsSource ? pageBeat.reply : pageScene.reply) as { id: string };
			out.id = method === 'POST' ? `00000000-0000-4000-8000-${String(900 + ++created).padStart(12, '0')}` : dashed(id);
			return reply(200, out);
		}
		return reply(400, { object: 'error', status: 400, code: 'invalid_request_url', message: `Fake has no reply for ${method} ${path}` });
	}) as typeof globalThis.fetch;
	return { fetch, calls, writes: () => calls.filter((call) => call.path.startsWith('/pages')) };
}

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import { modelChoiceSchema, modelTestResultSchema } from '$lib/domain/model-provider';
import type { PublicAppSettings } from '$lib/domain/model-provider';

/**
 * App settings (V1S-117): one server-side JSON file outside every project
 * folder. It is the only place provider keys are stored; keys never enter a
 * project, its ledger, or a response to the browser.
 */

const key = z.string().trim().max(4000).nullable().default(null);

export const appSettingsSchema = z.object({
	schema_version: z.literal(1).default(1),
	hyper: z.object({ api_key: key }).default({ api_key: null }),
	custom: z.object({ base_url: z.string().trim().max(500).nullable().default(null), api_key: key }).default({ base_url: null, api_key: null }),
	/** App-wide default Agent model; null = legacy KIMI_* env fallback. */
	default_model: modelChoiceSchema.nullable().default(null),
	/** Last pick-time test per provider|endpoint|model. */
	model_tests: z.record(z.string(), modelTestResultSchema).default({}),
	/** The local sound-effects folder the Agent picks hits, whooshes and risers from (V1S-129). */
	sfx_folder: z.string().trim().max(1000).nullable().default(null),
	/**
	 * Notion (decision 23, ADR 0010): the operator's one key, entered in Settings and never shown again, and the
	 * address of the public series template. Both optional: a project can be made with no Notion at all.
	 */
	notion: z.object({ api_key: key, template_url: z.string().trim().max(500).nullable().default(null) }).default({ api_key: null, template_url: null }),
	/** Live chat (ADR 0014): past this many dollars of Live chat in a day the Agent bar shows a warning. Null = the default. */
	live_chat: z.object({
		daily_warn_usd: z.number().min(0).max(1000).nullable().default(null),
		/** Which voice a Live chat uses (R&D, 2026-12-11): GPT-Live (ADR 0014) or Gemini Live, which sees the player. */
		engine: z.enum(['gpt-live', 'gemini-live']).default('gpt-live')
	}).default({ daily_warn_usd: null, engine: 'gpt-live' }),
	/** The council (R&D, 2026-12-11): three models judge a locked cut; it runs on a spoken ask up to this many dollars a day. */
	council: z.object({ daily_usd: z.number().min(0).max(1000).default(5) }).default({ daily_usd: 5 })
});
export type AppSettings = z.infer<typeof appSettingsSchema>;

export const emptyAppSettings = (): AppSettings => appSettingsSchema.parse({});

/** Browser-safe view: key presence only. */
export function publicAppSettings(settings: AppSettings): PublicAppSettings {
	return {
		hyper: { has_key: Boolean(settings.hyper.api_key) },
		custom: { base_url: settings.custom.base_url, has_key: Boolean(settings.custom.api_key) },
		default_model: settings.default_model,
		model_tests: settings.model_tests
	};
}

/** The Notion key in use: the one entered in Settings, else the NOTION_TOKEN variable (the fallback from before Settings held it). */
export function notionTokenFrom(settings: AppSettings, envToken: string | null | undefined): string | null {
	return settings.notion.api_key?.trim() || envToken?.trim() || null;
}

/** Browser-safe view of the Notion settings: whether there is a key and where it comes from, never the key. */
export interface NotionSettingsView { has_key: boolean; source: 'settings' | 'environment' | null; template_url: string | null }
export function notionSettingsView(settings: AppSettings, envToken: string | null | undefined): NotionSettingsView {
	const source = settings.notion.api_key?.trim() ? 'settings' : envToken?.trim() ? 'environment' : null;
	return { has_key: source !== null, source, template_url: settings.notion.template_url };
}

/**
 * A change to the Notion settings. A field left out is kept; null or an empty string clears it.
 * The template address must be a public https page, since anyone is meant to open it.
 */
export function applyNotionSettings(settings: AppSettings, input: { api_key?: string | null; template_url?: string | null }): { ok: true; settings: AppSettings } | { ok: false; message: string } {
	const notion = { ...settings.notion };
	if (input.api_key !== undefined) notion.api_key = input.api_key?.trim() || null;
	if (input.template_url !== undefined) {
		const url = input.template_url?.trim() || null;
		if (url) {
			let parsed: URL;
			try { parsed = new URL(url); } catch { return { ok: false, message: 'The template address is not a web address' }; }
			if (parsed.protocol !== 'https:') return { ok: false, message: 'The template address must start with https://' };
		}
		notion.template_url = url;
	}
	return { ok: true, settings: { ...settings, notion } };
}

/**
 * Default location: next to the project root, never inside it — with
 * CSP_PROJECT_ROOT=data/projects the file is data/app-settings.json.
 */
export function appSettingsPath(projectRoot: string, override?: string | null): string {
	const path = override?.trim() ? resolve(override.trim()) : join(dirname(resolve(projectRoot)), 'app-settings.json');
	const root = resolve(projectRoot);
	const inside = relative(root, path);
	if (inside === '' || (!inside.startsWith('..') && !isAbsolute(inside))) {
		throw new Error('CSP_APP_SETTINGS_PATH must be outside CSP_PROJECT_ROOT; keys never live with projects');
	}
	return path;
}

export class AppSettingsStore {
	private queue: Promise<unknown> = Promise.resolve();

	constructor(readonly path: string) {}

	async read(): Promise<AppSettings> {
		let content: string;
		try { content = await readFile(this.path, 'utf8'); }
		catch (cause) {
			if ((cause as NodeJS.ErrnoException)?.code === 'ENOENT') return emptyAppSettings();
			throw cause;
		}
		return appSettingsSchema.parse(JSON.parse(content));
	}

	/** Serialized read-modify-write; atomic replace; owner-only file mode where supported. */
	update(mutate: (current: AppSettings) => AppSettings): Promise<AppSettings> {
		const run = this.queue.then(async () => {
			const next = appSettingsSchema.parse(mutate(await this.read()));
			await mkdir(dirname(this.path), { recursive: true });
			const temp = `${this.path}.${process.pid}.tmp`;
			await writeFile(temp, JSON.stringify(next, null, '\t') + '\n', { encoding: 'utf8', mode: 0o600 });
			await rename(temp, this.path);
			return next;
		});
		this.queue = run.catch(() => undefined);
		return run;
	}
}

import { createGeminiClient } from '$lib/server/gemini';
import { readFile, stat } from 'node:fs/promises';
import { EditorRunLog, type EditorDeps } from '$lib/server/editor';
import OpenAI from 'openai';
import { CouncilRunLog, createAnthropicPost, type CouncilDeps } from '$lib/server/council';
import { visionDeps } from '$lib/server/live-vision';
import { seriesFor, storyBrief } from '$lib/server/story-brief';
import { burnCounterCut, clipTake } from '$lib/server/counter-cut';
import { env } from '$env/dynamic/private';
import { createRenderProviders, type RenderProviders } from './render-providers';
import type { EssentiaConfig } from '$lib/server/essentia';
import { ProjectStore } from '$lib/adapters/project-store';
import type { ProjectStoreConfig } from '$lib/adapters/project-store';
import { RaycastBridge } from '$lib/adapters/m3-bridge';
import { checkRaycastBridgeConnected } from '$lib/adapters/capability';
import { ProjectCommandGateway } from '$lib/application/gateway';
import type { Project } from '$lib/domain/schemas';
import { createStageAgent } from '$lib/server/stage-agent';
import type { StageAgentResolution } from '$lib/server/stage-agent-handler';
import { createStoryBuilder } from '$lib/server/story-builder';
import type { StoryBuilder } from '$lib/server/story-builder';
import { AppSettingsStore, appSettingsPath, notionSettingsView, notionTokenFrom, type NotionSettingsView } from '$lib/server/app-settings';
import { SeriesStore } from '$lib/server/series';
import { LiveChatLedger } from '$lib/server/live-chat';
import { createOpenAICompatibleClient, resolveAgentModel } from '$lib/server/model-provider';
import type { ModelResolution, ProviderEnvironment, RaycastBridgeAccess } from '$lib/server/model-provider';
import type { ModelSettingsDeps } from '$lib/server/model-settings';
import type { AnimateDeps } from '$lib/server/animate';
import { cliRunner, createHiggsfieldCli, createHiggsfieldImages, higgsfieldCliPath, type VideoGenerator, createHiggsfieldSfx, type SoundEffectGenerator, type CliRunner } from '$lib/server/higgsfield';
import { probeMedia } from '$lib/server/media-probe';
import { createReviewRoomClient } from '$lib/server/review-room';
import type { PushDeps } from '$lib/server/review-room-takes';
import { runFfmpeg } from '$lib/server/ffmpeg';
import type { GridDeps } from '$lib/server/grid';
import { reviewRoomReferenceFiles, type ReferenceFileDeps } from '$lib/server/reference-files';
import { dirname, join as joinPath } from 'node:path';
import { createSplitter } from '$lib/server/splitter';
import { readPrep, uvScaleCheck, uvStamper, type PrepDeps } from '$lib/server/prep';
import { createHiggsfieldProjects } from '$lib/server/higgsfield-projects';
import type { FilingDeps } from '$lib/server/higgsfield-filing';
import { fileAfterLanding } from '$lib/server/higgsfield-autofile';
import { createNotionApi } from '$lib/server/notion';
import { ReferenceVariantCache } from '$lib/server/reference-variants';
import { createStudioStore, type StudioStore } from '$lib/server/studio-store';
import { createDerivedMaker, derivedFolderOf, isVideoKey, type DerivedMaker } from '$lib/server/studio-derived';
import { workingCopy } from '$lib/server/take-intake';
import { createFileLocator, createVersionMediaCache, type ProjectFileDeps } from '$lib/server/project-files';
import { createProjectMedia, type ProjectMedia } from '$lib/server/project-media';
import { normalizeReferenceSheet } from '$lib/server/reference-sheet';
import { fetchWithHeadersTimeout, MEDIA_HEADERS_TIMEOUT_MS } from '$lib/server/fetch-timeout';

/**
 * Runtime configuration (AD-14): environment-injected, explicit schema at
 * startup, fail closed on missing required values.
 */

let cachedStore: ProjectStore | null = null;
let cachedSettings: AppSettingsStore | null = null;
let referenceVariants: ReferenceVariantCache | null = null;

export function getReferenceVariants(): ReferenceVariantCache | null {
	if (!env.CSP_MEDIA_GATEWAY_URL || !env.CSP_MEDIA_GATEWAY_TOKEN || !env.CSP_MEDIA_GATEWAY_BUCKET) return null;
	return referenceVariants ??= new ReferenceVariantCache({ url: env.CSP_MEDIA_GATEWAY_URL, token: env.CSP_MEDIA_GATEWAY_TOKEN, bucket: env.CSP_MEDIA_GATEWAY_BUCKET }, joinPath(dirname(getProjectRoot()), 'reference-variants'));
}

/** An unavailable thumbnail service must not discard an otherwise successful import. Reads retry it. */
async function prepareReferenceVariants(file: string): Promise<void> {
	const cache = getReferenceVariants();
	if (cache) await cache.prepare(file).catch(() => { console.warn('Reference variants pending; the media service will be retried on thumbnail read.'); });
}

export function getProjectRoot(): string {
	const root = env.CSP_PROJECT_ROOT;
	if (!root || root.length === 0) {
		throw new Error('CSP_PROJECT_ROOT is not configured; refusing to start with an implicit project root');
	}
	return root;
}

export function getProjectStore(): ProjectStore {
	if (cachedStore) return cachedStore;
	const config: ProjectStoreConfig = { root: getProjectRoot() };
	cachedStore = new ProjectStore(config);
	return cachedStore;
}

export function getRaycastBridge(): RaycastBridge | null {
	const baseUrl = env.CSP_RAYCAST_BRIDGE_URL ?? env.CSP_M3_BRIDGE_URL;
	const token = env.CSP_RAYCAST_BRIDGE_TOKEN ?? env.CSP_M3_BRIDGE_TOKEN;
	if (!baseUrl || !token) return null;
	return new RaycastBridge({ baseUrl, token });
}

/** Legacy name retained for callers during CSP_M3_* migration. */
export const getM3Bridge = getRaycastBridge;

export function getGateway(): ProjectCommandGateway {
	const gateway = new ProjectCommandGateway(getProjectStore(), getRaycastBridge());
	// ADR 0013 (#70): a landed take files its show in the background; never awaited, never fails the landing.
	gateway.onTakeLanded = (project) => fileTakesInBackground(project);
	return gateway;
}

/** Everything the Higgsfield filing step reads and calls, or null when the CLI isn't installed. */
export function getFilingDeps(): FilingDeps | null {
	const run = getHiggsfieldRunner();
	if (!run) return null;
	const root = getProjectRoot();
	return {
		projects: createHiggsfieldProjects(run), store: getSeriesStore(),
		readProject: (id) => getProjectStore().readProject(id),
		listProjectIds: async () => (await getProjectStore().listProjects()).map((summary) => summary.project_id),
		readPrepJobs: async (id) => Object.values((await readPrep(root, id)).entries).flatMap((entry) => (entry.result?.job_id ? [entry.result.job_id] : []))
	};
}

/** Start filing the project's show after a take landed (ADR 0013, #70). Returns at once; a failure is only logged. */
export function fileTakesInBackground(project: Project): void {
	try {
		const deps = getFilingDeps();
		if (deps) void fileAfterLanding(deps, project);
	} catch (cause) { console.warn(`Higgsfield filing not started: ${cause instanceof Error ? cause.message : String(cause)}`); }
}

// --- Agent model provider (V1S-117) ---

/** App settings live beside the project root, never inside a project. */
export function getAppSettingsStore(): AppSettingsStore {
	if (cachedSettings) return cachedSettings;
	cachedSettings = new AppSettingsStore(appSettingsPath(getProjectRoot(), env.CSP_APP_SETTINGS_PATH));
	return cachedSettings;
}

/** Legacy KIMI_* stays the fallback default when no app default is picked. */
export function getProviderEnvironment(): ProviderEnvironment {
	return { KIMI_API_KEY: env.KIMI_API_KEY, KIMI_API_BASE: env.KIMI_API_BASE, KIMI_MODEL: env.KIMI_MODEL, HYPER_API_KEY: env.HYPER_API_KEY };
}

/** The Raycast bridge as a Model provider: offered only while its health check passes. */
export function getRaycastBridgeAccess(): RaycastBridgeAccess | null {
	const baseUrl = env.CSP_RAYCAST_BRIDGE_URL ?? env.CSP_M3_BRIDGE_URL;
	const token = env.CSP_RAYCAST_BRIDGE_TOKEN ?? env.CSP_M3_BRIDGE_TOKEN;
	if (!baseUrl || !token) return null;
	return { baseUrl, token, isConnected: () => checkRaycastBridgeConnected(baseUrl) };
}

export function getModelSettingsDeps(): ModelSettingsDeps {
	const bridge = getRaycastBridge();
	return {
		settings: getAppSettingsStore(),
		env: getProviderEnvironment(),
		raycast: getRaycastBridgeAccess(),
		raycastCatalog: bridge ? async () => (await bridge.getModelCatalog()).models.map((model) => model.label) : undefined
	};
}

export async function resolveProjectModel(project: Pick<Project, 'agent_model'> | null): Promise<ModelResolution> {
	return resolveAgentModel(project, {
		settings: await getAppSettingsStore().read(),
		env: getProviderEnvironment(),
		raycast: getRaycastBridgeAccess()
	});
}

export async function resolveStageAgent(project: Project): Promise<StageAgentResolution> {
	const resolved = await resolveProjectModel(project);
	if (!resolved.ok) return { ok: false, code: resolved.code, message: resolved.message };
	return { ok: true, agent: createStageAgent({ client: createOpenAICompatibleClient(resolved.connection) }) };
}

export async function resolveStoryBuilder(project: Project): Promise<{ ok: true; builder: StoryBuilder } | { ok: false; code: string; message: string }> {
	const resolved = await resolveProjectModel(project);
	if (!resolved.ok) return { ok: false, code: resolved.code, message: resolved.message };
	return { ok: true, builder: createStoryBuilder(createOpenAICompatibleClient(resolved.connection)) };
}

export function getOperatorId(): string {
	return env.CSP_OPERATOR_ID?.trim() || 'operator';
}

/** The Higgsfield CLI generator (operator's higgsfield.ai account), or null when the CLI isn't installed. */
export function getVideoGenerator(): VideoGenerator | null {
	const bin = higgsfieldCliPath(env.HIGGSFIELD_CLI);
	return bin ? createHiggsfieldCli(cliRunner(bin)) : null;
}

/** The render providers (slice 8): Higgsfield through its CLI, fal.ai once FAL_KEY is set, SwarmUI listed only. */
export function getRenderProviders(): RenderProviders {
	return createRenderProviders({ higgsfield: getHiggsfieldRunner(), falKey: env.FAL_KEY });
}

/** The operator's caption gateway (Qwen3-VL) for shot tags, or null when it isn't set up. */
export function getCaptionGateway(): { url: string; token: string } | null {
	const url = env.SCENE_CAPTION_SMART_GATEWAY_URL?.trim(), token = env.SCENE_CAPTION_SMART_GATEWAY_TOKEN?.trim();
	return url && token ? { url, token } : null;
}

/** The operator's Essentia service for song analysis, or null when ESSENTIA_API_URL / ESSENTIA_API_KEY aren't set. */
export function getEssentia(): EssentiaConfig | null {
	const url = env.ESSENTIA_API_URL?.trim(), key = env.ESSENTIA_API_KEY?.trim();
	return url && key ? { url, key } : null;
}

/** The Higgsfield CLI runner for reading the operator's renders, or null when the CLI isn't installed. */
export function getHiggsfieldRunner(): CliRunner | null {
	const bin = higgsfieldCliPath(env.HIGGSFIELD_CLI);
	return bin ? cliRunner(bin) : null;
}

/** Sound-effect generation through the same CLI (V1S-129), or null when the CLI isn't installed. */
export function getSfxGenerator(): SoundEffectGenerator | null {
	const bin = higgsfieldCliPath(env.HIGGSFIELD_CLI);
	return bin ? createHiggsfieldSfx(cliRunner(bin)) : null;
}

/** The local sound-effects folder: Settings, else CSP_SFX_DIR, else none. */
export async function getSfxFolder(): Promise<string | null> {
	const settings = await getAppSettingsStore().read();
	return settings.sfx_folder?.trim() || env.CSP_SFX_DIR?.trim() || null;
}

// --- Live chat (ADR 0014) ---

/** The OpenAI project key for GPT-Live. Server-side only; null means no Live chat at all. */
export function getOpenAIKey(): string | null {
	return env.CSP_OPENAI_API_KEY?.trim() || null;
}

/** The Gemini key for the Editor (ADR 0015). Server-side only; null means no edit passes. */
export function getGeminiKey(): string | null {
	return env.GEMINI_API_KEY?.trim() || null;
}

/** The council's Claude seat (R&D): optional; without it the Agent model takes the third seat. */
export function getAnthropicKey(): string | null {
	return env.CSP_ANTHROPIC_API_KEY?.trim() || null;
}

/** The edit pass's dependencies (Editor 5): Gemini, the project, the counter burn, the prompts and the run log. */
export function getEditorDeps(): EditorDeps {
	const key = getGeminiKey();
	const root = getProjectRoot();
	return {
		gemini: key ? createGeminiClient(key) : null,
		readProject: (id) => getProjectStore().readProject(id),
		gateway: getGateway(),
		projectRoot: root,
		media: getProjectMedia(),
		burn: burnCounterCut,
		clip: clipTake,
		readPrompt: () => readFile(joinPath(process.cwd(), 'prompts', 'editor.md'), 'utf8'),
		readStoryCraft: () => readFile(joinPath(process.cwd(), 'prompts', 'story-craft.md'), 'utf8'),
		series: getSeriesStore(),
		log: new EditorRunLog(joinPath(dirname(getAppSettingsStore().path), 'editor-runs.jsonl'))
	};
}

/** The council's dependencies (R&D, ADR 0019): the three seats' clients, the counter burn, stills, the budget and its run log. */
export function getCouncilDeps(): CouncilDeps {
	const gemini = getGeminiKey();
	const openai = getOpenAIKey();
	const anthropic = getAnthropicKey();
	const client = openai ? new OpenAI({ apiKey: openai }) : null;
	return {
		gemini: gemini ? createGeminiClient(gemini) : null,
		openai: client ? (body, options) => client.chat.completions.create(body, options) : null,
		anthropic: anthropic ? createAnthropicPost(anthropic) : null,
		// The Agent model and its stills, the way the Live chat's watch reaches them (stills 1024 px wide).
		agent: (project) => visionDeps(project.project_id, 1024).model(project),
		frames: (projectId) => visionDeps(projectId, 1024).frames,
		readProject: (id) => getProjectStore().readProject(id),
		media: getProjectMedia(),
		burn: burnCounterCut,
		story: async (project) => { const series = await seriesFor(project, getSeriesStore()); return series ? storyBrief(series, project) : ''; },
		budget: async () => (await getAppSettingsStore().read()).council.daily_usd,
		log: new CouncilRunLog(joinPath(dirname(getAppSettingsStore().path), 'council-runs.jsonl'))
	};
}

let cachedLedger: LiveChatLedger | null = null;
/** The Live chat cost ledger, beside the app settings (never inside a project). */
export function getLiveChatLedger(): LiveChatLedger {
	cachedLedger ??= new LiveChatLedger(joinPath(dirname(getAppSettingsStore().path), 'live-chat-ledger.json'));
	return cachedLedger;
}

/** Animate's dependencies. */
/**
 * The Notion key (server-side only; the integration sees only the pages shared with it): the one entered in
 * Settings, else the NOTION_TOKEN variable. Null means no Notion: nothing is read from it or written to it.
 */
export async function getNotionToken(): Promise<string | null> {
	return notionTokenFrom(await getAppSettingsStore().read(), env.NOTION_TOKEN);
}

/** What the browser may know about Notion: whether a key is set and the public template's address. */
export async function getNotionView(): Promise<NotionSettingsView> {
	return notionSettingsView(await getAppSettingsStore().read(), env.NOTION_TOKEN);
}

/** Prep (V1S-374): references made from approved specs with the app's ONE SHOT skill, through the still path. */
export async function getPrepDeps(): Promise<PrepDeps> {
	const bin = higgsfieldCliPath(env.HIGGSFIELD_CLI);
	const animate = await getAnimateDeps();
	const token = await getNotionToken();
	return {
		store: getProjectStore(), gateway: getGateway(), projectRoot: getProjectRoot(), series: getSeriesStore(),
		images: bin ? createHiggsfieldImages(cliRunner(bin)) : null, download: animate.download,
		agent: async (project) => { const resolved = await resolveProjectModel(project); return resolved.ok ? createOpenAICompatibleClient(resolved.connection) : null; },
		references: getReferenceFileDeps(), notion: token ? createNotionApi(token) : null, stamp: uvStamper(process.cwd()), scaleCheck: uvScaleCheck(process.cwd()),
		studio: getStudioStore(), testCopy: isTestCopy(), media: getProjectMedia(),
		prepareReference: prepareReferenceVariants, normalizeSheet: normalizeReferenceSheet
	};
}

/** Grid stills (V1S-278): ChatGPT Image 2.6 through the Higgsfield CLI (V1S-373), split by the splitter service. */
export async function getGridDeps(): Promise<GridDeps> {
	const bin = higgsfieldCliPath(env.HIGGSFIELD_CLI);
	const animate = await getAnimateDeps();
	return {
		store: getProjectStore(), gateway: getGateway(), projectRoot: getProjectRoot(),
		images: bin ? createHiggsfieldImages(cliRunner(bin)) : null,
		splitter: env.CSP_SPLITTER_URL ? createSplitter({ url: env.CSP_SPLITTER_URL, pin: env.SPLITTER_APP_ACCESS_PIN || null }) : null,
		studio: getStudioStore(), testCopy: isTestCopy(), derive: makeDerived,
		download: animate.download, probe: probeMedia, referenceFiles: animate.referenceFiles, media: getProjectMedia()
	};
}

/** Reference images in Review Room (V1S-326); null until Review Room is configured. The cache sits beside the series records. */
/** Local copies of Review Room reference images, readable without a Review Room connection. */
export function getReferenceCacheDir(): string {
	return joinPath(dirname(getProjectRoot()), 'series', 'reference-cache');
}

/** Full-size sheets kept when Review Room gets their 2K (Drift 07, V1S-509; ADR 0012); durable, unlike the cache. */
export function getReferenceSourceDir(): string {
	return joinPath(dirname(getProjectRoot()), 'series', 'reference-sources');
}

export function getReferenceFileDeps(): ReferenceFileDeps | null {
	const config = getReviewRoomConfig();
	if (!config) return null;
	return {
		client: createReviewRoomClient(config), store: getSeriesStore(), cacheDir: getReferenceCacheDir(), sourceDir: getReferenceSourceDir(), probe: probeMedia,
		studio: getStudioStore(), testCopy: isTestCopy(),
		poster: (input, output) => runFfmpeg(['-y', '-i', input, '-frames:v', '1', '-vf', 'scale=min(1280\\,iw):-2', '-q:v', '3', output]),
		prepareReference: prepareReferenceVariants, normalizeSheet: normalizeReferenceSheet
	};
}

/** What pushing a series take to Review Room needs (V1S-276); null until Review Room is configured. */
export async function getPushDeps(): Promise<PushDeps | null> {
	const config = getReviewRoomConfig();
	if (!config) return null;
	return {
		store: getProjectStore(), gateway: getGateway(), series: getSeriesStore(), projectRoot: getProjectRoot(),
		client: createReviewRoomClient(config), probe: probeMedia,
		studio: getStudioStore(), media: getProjectMedia(),
		poster: (input, output) => runFfmpeg(['-y', '-i', input, '-frames:v', '1', '-vf', 'scale=min(1280\\,iw):-2', '-q:v', '3', output])
	};
}

/** Review Room automation (V1S-275): base URL + a key restricted to the series' Review Room project. */
export function getReviewRoomConfig(): { baseUrl: string; apiKey: string } | null {
	const baseUrl = env.CSP_REVIEW_ROOM_URL?.trim();
	const apiKey = env.CSP_REVIEW_ROOM_API_KEY?.trim();
	return baseUrl && apiKey ? { baseUrl, apiKey } : null;
}

/** Live chat 5 (V1S-570): the Creative Studio Pro page new series are made under (a page URL or id), or null. */
export function getSeriesParent(): string | null {
	return env.NOTION_SERIES_PARENT?.trim() || null;
}

export function getSeriesStore(): SeriesStore {
	return SeriesStore.beside(getProjectRoot());
}

export async function getAnimateDeps(): Promise<AnimateDeps> {
	return {
		gateway: getGateway(),
		store: getProjectStore(),
		projectRoot: getProjectRoot(),
		media: getProjectMedia(),
		generator: getVideoGenerator(),
		probe: probeMedia,
		referenceFiles: (() => { const refs = getReferenceFileDeps(); return refs ? reviewRoomReferenceFiles(refs) : undefined; })(),
		studio: getStudioStore(),
		testCopy: isTestCopy(),
		derive: makeDerived,
		workingCopy: (take) => workingCopy({ studio: getStudioStore(), versionMedia: (() => { const rr = getReviewRoomConfig(); const client = rr && createReviewRoomClient(rr); return client ? (id: string) => client.versionMedia(id) : null; })() }, take),
		download: async (url) => {
			// A headers timeout only: the body is a whole rendered video.
			const response = await fetchWithHeadersTimeout(fetch, url, {}, MEDIA_HEADERS_TIMEOUT_MS);
			if (!response.ok) { await response.body?.cancel(); throw new Error(`Download failed: ${response.status}`); }
			return new Uint8Array(await response.arrayBuffer());
		}
	};
}

let studioStore: StudioStore | null | undefined;
/** The studio store (ADR 0016), through the media gateway that already writes this app's bucket; null when unset. */
export function getStudioStore(): StudioStore | null {
	if (studioStore !== undefined) return studioStore;
	const gatewayUrl = env.CSP_MEDIA_GATEWAY_URL?.trim(), token = env.CSP_MEDIA_GATEWAY_TOKEN?.trim(), bucket = env.CSP_MEDIA_GATEWAY_BUCKET?.trim();
	return (studioStore = gatewayUrl && token && bucket ? createStudioStore({ gatewayUrl, token, bucket }) : null);
}

/** A copy that is not Hosted Studio (no sign-in gateway in front) is a test copy: it writes under the store's `tests/`. */
export function isTestCopy(): boolean {
	return env.CSP_REQUIRE_GATEWAY !== '1';
}

let projectMedia: ProjectMedia | null = null;
/** Every server tool's project files (#124): read wherever their bytes are, written to the studio store, never files/. */
export function getProjectMedia(): ProjectMedia {
	if (projectMedia) return projectMedia;
	const reviewRoom = getReviewRoomConfig();
	const client = reviewRoom && createReviewRoomClient(reviewRoom);
	return (projectMedia = createProjectMedia({
		projectRoot: getProjectRoot(), studio: getStudioStore(), test: isTestCopy(), projects: getProjectStore(),
		versionMedia: client ? (id) => client.versionMedia(id) : null, derive: makeDerived
	}));
}

let projectFileDeps: ProjectFileDeps | null = null;
/** The media route's sources: Review Room for stored takes, the studio store for unstored ones, then the local file. */
export function getProjectFileDeps(): ProjectFileDeps {
	if (projectFileDeps) return projectFileDeps;
	const root = getProjectRoot();
	const reviewRoom = getReviewRoomConfig();
	const client = reviewRoom && createReviewRoomClient(reviewRoom);
	return (projectFileDeps = {
		projectRoot: root,
		locate: createFileLocator((id) => getProjectStore().readProject(id), (id) => stat(joinPath(root, id, 'ledger.jsonl')).then((info) => info.mtimeMs, () => null)),
		media: client && createVersionMediaCache((versionId) => client.versionMedia(versionId)),
		store: getStudioStore(),
		fetch,
		variants: getReferenceVariants(),
		derived: getDerivedMaker(),
		testCopy: isTestCopy()
	});
}

let derivedMaker: DerivedMaker | null | undefined;
/** Makes posters, strips and playback copies into the studio store (ADR 0016, #118); null without a store. */
export function getDerivedMaker(): DerivedMaker | null {
	if (derivedMaker !== undefined) return derivedMaker;
	const store = getStudioStore();
	return (derivedMaker = store && createDerivedMaker(store));
}

/**
 * Call when a file lands in the studio store at `key` (its `original.<ext>`): a video gets its poster, strip and
 * playback copy made once beside it, in the background. Anything else, or no store, does nothing.
 */
export function makeDerived(key: string, bytes: Uint8Array): Promise<void> {
	const maker = getDerivedMaker();
	if (!maker || !isVideoKey(key)) return Promise.resolve();
	return maker.derive(derivedFolderOf(key), async () => bytes).then(() => undefined, (cause) => console.warn(`Poster, strip or playback copy pending for ${key}: ${cause instanceof Error ? cause.message : cause}`));
}

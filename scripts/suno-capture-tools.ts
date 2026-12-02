// Saves Suno's live tool list (each tool's name, description and input schema) into tests/fixtures/suno/tools.json,
// the read-only `account-me` answer (handle only) into account-me.json and `account-usage` into account-usage.json, with
// placeholders for the handle, plan, numbers and dates, with the stored sign-in (#130).
// Score 2 (#131): also the newest library song as `audio-retrieve` answers it (score/audio-retrieve-complete.json),
// keeping only the keys the app reads, with placeholders.
// Reads only: initialize, tools/list, account-me, account-usage, one library-list page of one song and one
// audio-retrieve. Run after Connect Suno: `bun scripts/suno-capture-tools.ts`.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openSunoSession, SunoAuthStore, SunoError, type SunoSession } from '../src/lib/server/suno';

const out = join(import.meta.dir, '..', 'tests', 'fixtures', 'suno');

let session: SunoSession;
try {
	session = await openSunoSession(new SunoAuthStore(), 'http://localhost');
} catch (cause) {
	if (!(cause instanceof SunoError)) throw cause;
	console.error(`${cause.message}. Connect Suno in the app (Cut → Sound → Score) first, then run this again.`);
	process.exit(1);
}
try {
	const tools = await session.listTools();
	await mkdir(out, { recursive: true });
	await writeFile(join(out, 'tools.json'), `${JSON.stringify({ captured_at: new Date().toISOString(), tools }, null, 2)}\n`);
	console.log(`tools: ${tools.map((tool) => tool.name).join(', ')}`);
	// The repo is public: the profile and usage are saved with their shape only, and only keys known to be safe are kept.
	// The handle becomes "example-handle", every number 1000, the plan "Example Plan" and every date 2030-01-01, so nothing
	// of the account lands in git; any key Suno adds later is dropped until it is added to the lists below.
	const me = await session.callReadTool('account-me');
	const usage = await session.callReadTool('account-usage');
	if (!isRecord(me) || !isRecord(usage)) {
		console.error('account-me or account-usage did not answer with an object: account-me.json and account-usage.json were not written');
		process.exitCode = 1;
	} else {
		await writeFile(join(out, 'account-me.json'), `${JSON.stringify({ display_name: me.display_name === undefined ? undefined : 'example-handle', handle: me.handle === undefined ? undefined : 'example-handle' }, null, 2)}\n`);
		await writeFile(join(out, 'account-usage.json'), `${JSON.stringify(safeUsage(usage), null, 2)}\n`);
		console.log('account-me and account-usage saved with placeholder values');
	}
	const library = await session.callReadTool('library-list', { limit: 1 });
	const newest = isRecord(library) && Array.isArray(library.items) ? library.items[0] : isRecord(library) && Array.isArray(library.clips) ? library.clips[0] : null;
	if (isRecord(newest) && typeof newest.id === 'string') {
		const clip = await session.callReadTool('audio-retrieve', { id: newest.id });
		await mkdir(join(out, 'score'), { recursive: true });
		await writeFile(join(out, 'score', 'audio-retrieve-complete.json'), `${JSON.stringify(safeClip(clip), null, 2)}
`);
		console.log('audio-retrieve saved with placeholder values (keys: ' + Object.keys(isRecord(clip) ? clip : {}).sort().join(', ') + ')');
	} else console.log('library-list gave no song: score/audio-retrieve-complete.json was not written');
} finally {
	await session.close();
}

/** A song as the app reads it: id, status, title, duration and the file address, each a placeholder. */
function safeClip(clip: unknown): Record<string, unknown> {
	if (!isRecord(clip)) return {};
	const kept: Record<string, unknown> = { id: 'example-clip-1' };
	if (typeof clip.status === 'string' && /^[a-z_]+$/.test(clip.status)) kept.status = clip.status;
	if ('title' in clip) kept.title = 'Example title';
	for (const key of ['audio_url', 'song_url'] as const) if (typeof clip[key] === 'string') kept[key] = `https://cdn1.suno.ai/example-clip-1.mp3`;
	if (isRecord(clip.metadata) && typeof clip.metadata.duration === 'number') kept.metadata = { duration: 120 };
	return kept;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Only the known-safe keys of the usage answer, each with a placeholder value. */
function safeUsage(usage: Record<string, unknown>): Record<string, unknown> {
	const kept: Record<string, unknown> = {};
	for (const key of ['allowed_models', 'features'] as const) {
		const list = usage[key];
		// Model and feature names are Suno's own identifiers, not the account's; anything else in the list is dropped.
		if (Array.isArray(list)) kept[key] = list.filter((item): item is string => typeof item === 'string' && /^[a-z0-9][\w.-]*$/i.test(item));
	}
	const account = usage.suno_account;
	if (!isRecord(account)) return kept;
	const safe: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(account)) {
		if (key === 'credits_remaining' || key === 'monthly_limit' || key === 'monthly_usage' || /^[a-z]+_credits_remaining$/.test(key)) safe[key] = placeholderNumber(value);
		else if (key === 'renews_on' || key === 'cancel_on') safe[key] = value === null ? null : '2030-01-01T00:00:00Z';
		else if (key === 'plan' && isRecord(value)) {
			const plan: Record<string, unknown> = {};
			if ('name' in value) plan.name = 'Example Plan';
			if ('period' in value) plan.period = typeof value.period === 'string' && /^(day|week|month|year)$/.test(value.period) ? value.period : 'month';
			safe.plan = plan;
		}
	}
	kept.suno_account = Object.fromEntries(Object.entries(safe).sort(([a], [b]) => a.localeCompare(b)));
	return kept;
}

function placeholderNumber(value: unknown): number | null {
	return typeof value === 'number' ? 1000 : null;
}

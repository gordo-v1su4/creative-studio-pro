// Saves Suno's live tool list (each tool's name, description and input schema) into tests/fixtures/suno/tools.json,
// the read-only `account-me` answer (handle only) into account-me.json and `account-usage` into account-usage.json, with
// placeholders for the handle, plan, numbers and dates, with the stored sign-in (#130).
// Reads only: initialize, tools/list, account-me and account-usage. Run after Connect Suno: `bun scripts/suno-capture-tools.ts`.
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
} finally {
	await session.close();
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

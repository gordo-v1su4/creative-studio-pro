import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CliRunner } from '../../src/lib/server/higgsfield';

/**
 * A fake Higgsfield CLI that answers only in the shapes of the recorded replies in tests/fixtures/higgsfield-cli.
 * Tests choose the values (ids, names, a failed status) through the reply builders below; every reply the fake
 * serves is checked against its fixture's keys and nesting, so a test can never answer in an invented shape again
 * (the filing tests once answered a folder create with `{ id }`, and the first real run made 36 empty folders).
 */
export const FIXTURE_DIR = join(import.meta.dir, '..', 'fixtures', 'higgsfield-cli');

/** Every CLI call the app makes, by its command words, and the fixture holding its reply. */
export const FIXTURES = {
	'project list': 'project-list.json',
	'project folders list': 'project-folders-list.json',
	'project folders create': 'project-folders-create.json',
	'project assets add': 'project-assets-add.json',
	'generate list': 'generate-list.json',
	'generate get': 'generate-get.json',
	'generate cost': 'generate-cost.json',
	'generate create': 'generate-create.json',
	'upload create': 'upload-create.json',
	'account status': 'account-status.json'
} as const;
export type CliCommand = keyof typeof FIXTURES;

export interface Fixture {
	/** "live, <date>" for a captured reply; a write call not yet seen says so. */
	_source: string;
	_command: string;
	/** Paths (`results[].folder_id`) that a reply may leave out: the CLI's omitempty fields. */
	_optional?: string[];
	/** Paths whose contents vary by model (`params`) and are not checked below them. */
	_open?: string[];
	reply: unknown;
}

const cache = new Map<CliCommand, Fixture>();
export function fixture(command: CliCommand): Fixture {
	if (!cache.has(command)) cache.set(command, JSON.parse(readFileSync(join(FIXTURE_DIR, FIXTURES[command]), 'utf8')) as Fixture);
	return cache.get(command)!;
}

/** The command a CLI call runs (`project folders create`), or null for one the app never makes. */
export function commandOf(args: string[]): CliCommand | null {
	const three = args.slice(0, 3).join(' '), two = args.slice(0, 2).join(' ');
	return three in FIXTURES ? (three as CliCommand) : two in FIXTURES ? (two as CliCommand) : null;
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const at = (path: string, key: string) => (path ? `${path}.${key}` : key);

/** How a reply's keys and nesting differ from its fixture's; empty when they match. Values are not compared. */
export function shapeProblems(command: CliCommand, reply: unknown): string[] {
	const { reply: expected, _optional = [], _open = [] } = fixture(command);
	const problems: string[] = [];
	const walk = (want: unknown, got: unknown, path: string) => {
		if (_open.includes(path)) return;
		const where = path || '(reply)';
		if (Array.isArray(want)) {
			if (!Array.isArray(got)) { problems.push(`${where}: expected a list`); return; }
			if (want.length) got.forEach((item) => walk(want[0], item, `${path}[]`));
			return;
		}
		if (isObject(want)) {
			if (!isObject(got)) { problems.push(`${where}: expected an object`); return; }
			for (const key of Object.keys(want)) {
				if (key in got) walk(want[key], got[key], at(path, key));
				else if (!_optional.includes(at(path, key))) problems.push(`${at(path, key)}: missing`);
			}
			for (const key of Object.keys(got)) if (!(key in want)) problems.push(`${at(path, key)}: not in the fixture`);
			return;
		}
		if (got !== null && typeof got === 'object') problems.push(`${where}: expected a plain value`);
	};
	walk(expected, reply, '');
	return problems;
}

const copy = <T>(value: T): T => structuredClone(value);
const template = (command: CliCommand) => copy(fixture(command).reply) as Record<string, unknown> & { items?: Array<Record<string, unknown>>; results?: Array<Record<string, unknown>> };

export interface Page { has_more?: boolean; cursor?: string | null }

/** `project list`: the account's projects, each with the fixture's capabilities and workspace. */
export function projectListReply(items: Array<{ id: string; name: string }>, page: Page = {}) {
	const reply = template('project list');
	const item = reply.items![0];
	return { ...reply, items: items.map(({ id, name }) => ({ ...copy(item), id, name })), has_more: page.has_more ?? false, cursor: page.cursor ?? null };
}

/** `project folders list`: the folders directly inside a folder. */
export function folderListReply(items: Array<{ id: string; name: string; parent_id: string | null }>, page: Page = {}) {
	const reply = template('project folders list');
	const item = reply.items![0];
	return { ...reply, items: items.map(({ id, name, parent_id }) => ({ ...copy(item), id, name, parent_id })), has_more: page.has_more ?? false, cursor: page.cursor ?? null };
}

export interface ActionOverrides { status?: string; error?: string; all_succeeded?: boolean }

/** An action reply (`folders create`, `assets add`): `{ all_succeeded, project_root_id, results: [one result] }`. */
function actionReply(command: 'project folders create' | 'project assets add', idKey: 'folder_id' | 'item_id', id: string | null | undefined, over: ActionOverrides) {
	const reply = template(command);
	const result = { ...reply.results![0] };
	if (id === null) delete result[idKey]; else if (id !== undefined) result[idKey] = id;
	if (over.error) result.error = over.error; else delete result.error;
	if (over.status) result.status = over.status;
	return { ...reply, all_succeeded: over.all_succeeded ?? result.status !== 'failed', results: [result] };
}

/** `project folders create`. `folder_id: null` leaves the id out, as a reply the app cannot read an id from. */
export const folderCreateReply = (over: ActionOverrides & { folder_id?: string | null } = {}) => actionReply('project folders create', 'folder_id', over.folder_id, over);

/** `project assets add`. */
export const assetAddReply = (over: ActionOverrides & { item_id?: string | null } = {}) => actionReply('project assets add', 'item_id', over.item_id, over);

export type Handlers = Partial<Record<CliCommand, (args: string[]) => unknown>>;

/**
 * A CliRunner that answers each call with its handler and records every call. A call with no handler is refused
 * as forbidden; a reply whose shape is not its fixture's throws, naming the fixture and what differs.
 */
export function fakeHiggsfieldCli(handlers: Handlers): CliRunner & { calls: string[][] } {
	const calls: string[][] = [];
	const run = (async (args: string[]) => {
		calls.push(args);
		const command = commandOf(args);
		const handler = command ? handlers[command] : undefined;
		if (!command || !handler) throw new Error(`forbidden call: ${args.join(' ')}`);
		const reply = await handler(args);
		const problems = shapeProblems(command, reply);
		if (problems.length) throw new Error(`fake reply to \`${command}\` does not match ${FIXTURES[command]}: ${problems.join('; ')}`);
		return reply;
	}) as CliRunner & { calls: string[][] };
	run.calls = calls;
	return run;
}

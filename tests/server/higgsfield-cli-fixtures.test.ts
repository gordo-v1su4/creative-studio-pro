import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import {
	FIXTURES, FIXTURE_DIR, fixture, shapeProblems, fakeHiggsfieldCli, commandOf,
	projectListReply, folderListReply, folderCreateReply, assetAddReply, type CliCommand
} from '../helpers/higgsfield-cli-fake';

const commands = Object.keys(FIXTURES) as CliCommand[];

test('every CLI call in src/lib/server/higgsfield*.ts has a reply fixture, and every fixture says where it came from', () => {
	const sources = readdirSync('src/lib/server').filter((file) => /^higgsfield.*\.ts$/.test(file));
	const called = new Set<string>();
	for (const file of sources) {
		const source = readFileSync(`src/lib/server/${file}`, 'utf8');
		for (const match of source.matchAll(/run\(\[\s*'([a-z]+)',\s*'([a-z]+)'(?:,\s*'([a-z]+)')?/g)) called.add(match.slice(1).filter(Boolean).join(' '));
	}
	expect([...called].filter((command) => !(command in FIXTURES))).toEqual([]);
	expect(readdirSync(FIXTURE_DIR).filter((file) => file.endsWith('.json')).sort()).toEqual(Object.values(FIXTURES).sort());
	for (const command of commands) expect(fixture(command)._source).toMatch(/^(live, \d{4}-\d{2}-\d{2}|binary strings \+ .+; not yet seen live)$/);
});

test('live fixtures are scrubbed: placeholder ids and no real email', () => {
	for (const command of commands) {
		const text = JSON.stringify(fixture(command).reply);
		const ids = text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) ?? [];
		expect(ids.filter((id) => !id.startsWith('00000000-0000-4000-8000-'))).toEqual([]);
		expect(text.match(/[\w.+-]+@[\w-]+\.[\w.]+/g)?.filter((mail) => !mail.endsWith('example.invalid')) ?? []).toEqual([]);
	}
});

test('every fixture matches itself, and every reply builder matches its fixture', () => {
	for (const command of commands) expect(shapeProblems(command, fixture(command).reply)).toEqual([]);
	expect(shapeProblems('project list', projectListReply([{ id: 'p1', name: 'Bloodrush' }], { has_more: true, cursor: 'c' }))).toEqual([]);
	expect(shapeProblems('project folders list', folderListReply([{ id: 'f1', name: 'TR130', parent_id: 'root' }]))).toEqual([]);
	expect(shapeProblems('project folders create', folderCreateReply())).toEqual([]);
	expect(shapeProblems('project folders create', folderCreateReply({ folder_id: null }))).toEqual([]);
	expect(shapeProblems('project folders create', folderCreateReply({ status: 'failed', error: 'no' }))).toEqual([]);
	expect(shapeProblems('project assets add', assetAddReply({ status: 'failed', error: 'no' }))).toEqual([]);
	expect(folderCreateReply({ status: 'failed' }).all_succeeded).toBe(false);
});

test('the fake refuses a reply whose keys or nesting are not its fixture\'s', async () => {
	// The invented shape that made 36 empty folders: a folder create answered with the folder itself.
	expect(shapeProblems('project folders create', { id: 'f1' })).toContain('all_succeeded: missing');
	expect(shapeProblems('project folders create', { id: 'f1' })).toContain('id: not in the fixture');
	expect(shapeProblems('project folders list', { items: [{ id: 'f1', name: 'x' }], has_more: false })).toContain('items[].parent_id: missing');
	expect(shapeProblems('project assets add', { ...assetAddReply(), results: { status: 'succeeded' } })).toContain('results: expected a list');
	expect(shapeProblems('project list', { ...projectListReply([]), items: [{ ...projectListReply([{ id: 'p', name: 'n' }]).items[0], capabilities: 'all' }] })).toContain('items[].capabilities: expected an object');

	const cli = fakeHiggsfieldCli({ 'project folders create': () => ({ id: 'f1' }) });
	await expect(cli(['project', 'folders', 'create', 'p', '--name', 'TR130'])).rejects.toThrow('does not match project-folders-create.json');
	await expect(cli(['project', 'delete', 'p'])).rejects.toThrow('forbidden call');
	expect(commandOf(['project', 'list', '--limit', '50'])).toBe('project list');
	expect(commandOf(['project', 'folders', 'list', 'p'])).toBe('project folders list');
});

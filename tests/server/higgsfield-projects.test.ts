import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createHiggsfieldProjects, higgsfieldCliProblem, CLI_MISSING, matchProject } from '../../src/lib/server/higgsfield-projects';
import type { CliRunner } from '../../src/lib/server/higgsfield';

/** A fake CLI holding the account's projects, two to a page; it records every call. */
function fakeCli(names: string[]): CliRunner & { calls: string[][] } {
	const calls: string[][] = [];
	const run = (async (args: string[]) => {
		calls.push(args);
		if (args[0] !== 'project' || args[1] !== 'list') throw new Error(`unexpected call: ${args.join(' ')}`);
		const at = args.includes('--cursor') ? Number(args[args.indexOf('--cursor') + 1]) : 0;
		const items = names.slice(at, at + 2).map((name, i) => ({ id: `p${at + i}`, name, capabilities: {}, workspace_id: 'w' }));
		const more = at + 2 < names.length;
		return { items, has_more: more, cursor: more ? String(at + 2) : null, workspace_id: 'w' };
	}) as CliRunner & { calls: string[][] };
	run.calls = calls;
	return run;
}

test('the client reads every page of projects and only ever runs `project list`', async () => {
	const cli = fakeCli(['New project', 'CSP Test', 'Bloodrush', 'New folder', 'Other show']);
	const projects = await createHiggsfieldProjects(cli).list();
	expect(projects.map((project) => project.name)).toEqual(['New project', 'CSP Test', 'Bloodrush', 'New folder', 'Other show']);
	expect(cli.calls.length).toBe(3);
	expect(cli.calls.every((args) => args[0] === 'project' && args[1] === 'list')).toBe(true);
});

test('the client has no call that writes to Higgsfield', () => {
	const source = readFileSync('src/lib/server/higgsfield-projects.ts', 'utf8');
	const verbs = [...source.matchAll(/run\(\[\s*'([a-z]+)',\s*'([a-z]+)'/g)].map((match) => `${match[1]} ${match[2]}`);
	expect(verbs).toEqual(['project list']);
	expect(source).not.toMatch(/'(create|update|delete|archive|publication|move|rename|sharing)'/);
});

test('the show is matched to its project ignoring case and spaces; no match or two matches suggest nothing', () => {
	const projects = [{ id: 'a', name: 'New project' }, { id: 'b', name: 'Bloodrush' }];
	expect(matchProject(projects, 'Blood Rush')).toEqual({ id: 'b', name: 'Bloodrush' });
	expect(matchProject(projects, 'Night Shift')).toBeNull();
	expect(matchProject([...projects, { id: 'c', name: 'BLOOD RUSH' }], 'Blood Rush')).toBeNull();
});

test('a missing CLI is said plainly', () => {
	expect(higgsfieldCliProblem(new Error('Higgsfield CLI: spawn higgsfield ENOENT'))).toBe(CLI_MISSING);
	expect(higgsfieldCliProblem(new Error('Higgsfield CLI: not signed in'))).toBe('Higgsfield CLI: not signed in');
});

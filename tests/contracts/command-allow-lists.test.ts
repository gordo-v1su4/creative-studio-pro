import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';

/**
 * Routes that pass commands through to the gateway only when they are in an allow-list Set
 * (`CUT_COMMANDS`, `BOARD_COMMANDS`, any `*_COMMANDS = new Set([...])` under src/).
 * A name in a list that the gateway has no `case` for fails only at runtime, so check it here.
 */
async function allowLists(): Promise<Map<string, string[]>> {
	const lists = new Map<string, string[]>();
	const glob = new Bun.Glob('src/**/*.ts');
	for await (const file of glob.scan('.')) {
		const source = await readFile(file, 'utf8');
		for (const match of source.matchAll(/const (\w+_COMMANDS) = new Set\(\[([^\]]*)\]\)/g)) {
			const names = [...match[2].matchAll(/'([^']+)'/g)].map((m) => m[1]);
			lists.set(`${file} ${match[1]}`, names);
		}
	}
	return lists;
}

async function gatewayCases(): Promise<Set<string>> {
	const source = await readFile('src/lib/application/gateway.ts', 'utf8');
	const start = source.indexOf('switch (command)');
	expect(start).toBeGreaterThan(-1);
	return new Set([...source.slice(start).matchAll(/case '([^']+)':/g)].map((m) => m[1]));
}

test('every allow-listed command is a case the gateway handles', async () => {
	const lists = await allowLists();
	const keys = [...lists.keys()];
	expect(keys.some((key) => key.endsWith(' CUT_COMMANDS'))).toBeTrue();
	expect(keys.some((key) => key.endsWith(' BOARD_COMMANDS'))).toBeTrue();
	const cases = await gatewayCases();
	const missing: string[] = [];
	for (const [key, names] of lists) {
		expect(names.length).toBeGreaterThan(0);
		for (const name of names) if (!cases.has(name)) missing.push(`${key}: ${name}`);
	}
	expect(missing).toEqual([]);
});

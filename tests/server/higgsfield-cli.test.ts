import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cliRunner, GeneratorError, RENDERS_OFF, callAllowed } from '../../src/lib/server/higgsfield';

/** Stand-in CLIs are shell scripts, so these run where /bin/sh does. */
const dir = mkdtempSync(join(tmpdir(), 'hf-cli-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function standIn(name: string, body: string): string {
	const path = join(dir, name);
	writeFileSync(path, `#!/bin/sh\n${body}\n`);
	chmodSync(path, 0o755);
	return path;
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe.skipIf(process.platform === 'win32')('cliRunner', () => {
	test('a CLI that reads stdin before answering still returns, because stdin is closed', async () => {
		// Like the Higgsfield CLI: it waits for stdin to end, then prints its answer.
		const bin = standIn('reads-stdin', `cat > /dev/null\necho '{"credits": 2}'`);
		const started = Date.now();
		expect(await cliRunner(bin, 5_000)(['generate', 'cost'])).toEqual({ credits: 2 });
		expect(Date.now() - started).toBeLessThan(2_000);
	});

	test('the CLI gets the arguments as given, plus --json --no-color', async () => {
		const bin = standIn('echo-args', `printf '['; sep=''; for a in "$@"; do printf '%s"%s"' "$sep" "$a"; sep=','; done; printf ']'`);
		expect(await cliRunner(bin, 5_000)(['generate', 'cost', 'x y'])).toEqual(['generate', 'cost', 'x y', '--json', '--no-color']);
	});

	test('a missing CLI is reported, not thrown past the caller', async () => {
		const error: unknown = await cliRunner(join(dir, 'no-such-cli'), 5_000)(['generate', 'cost']).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(GeneratorError);
	});

	test('a call that hangs is killed at its timeout and reported', async () => {
		const pidFile = join(dir, 'hang.pid');
		const bin = standIn('hangs', `echo $$ > '${pidFile}'\nexec sleep 30`);
		const started = Date.now();
		const error: unknown = await cliRunner(bin, 1_000)(['generate', 'cost']).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(GeneratorError);
		expect((error as GeneratorError).message).toContain('timed out after 1 s');
		expect(Date.now() - started).toBeLessThan(5_000);
		expect(existsSync(pidFile)).toBe(true);
		expect(alive(Number(readFileSync(pidFile, 'utf8').trim()))).toBe(false);
	});
});

/** Unlimited-only (operator, 2026-11-26; #127): no route the app can call renders with Unlimited on, so the runner never creates a job. */
describe.skipIf(process.platform === 'win32')('cliRunner refuses renders', () => {
	const ranFile = join(dir, 'ran');
	const marks = () => standIn('marks-run', `touch '${ranFile}'\necho '{"id":"00000000-0000-4000-8000-000000000001"}'`);

	test('generate create is refused with the reason, and the CLI is never started', async () => {
		rmSync(ranFile, { force: true });
		const error: unknown = await cliRunner(marks(), 5_000)(['generate', 'create', 'gpt_image_2_6', '--prompt', '@p.json']).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(GeneratorError);
		expect((error as GeneratorError).message).toBe(RENDERS_OFF);
		expect(RENDERS_OFF).toContain('Unlimited');
		expect(existsSync(ranFile)).toBe(false);
	});

	test('anything else that could spend (workflows, studio tools) is refused too', async () => {
		rmSync(ranFile, { force: true });
		for (const args of [['generate', 'workflow', 'reframe'], ['project', 'delete', 'p'], ['marketing-studio', 'generate'], ['product-photoshoot'], ['soul-id', 'create'], ['generate'], []]) {
			const error: unknown = await cliRunner(marks(), 5_000)(args).catch((e: unknown) => e);
			expect(error).toBeInstanceOf(GeneratorError);
		}
		expect(existsSync(ranFile)).toBe(false);
	});

	test('quotes, reads, uploads and project filing still run', async () => {
		for (const args of [['account', 'status'], ['generate', 'cost', 'x'], ['generate', 'get', 'j'], ['generate', 'list'], ['upload', 'create', 'f.png'], ['project', 'list'], ['project', 'folders', 'create', 'p'], ['project', 'assets', 'add', 'p'], ['model', 'get', 'seedance_2_5']]) {
			expect(callAllowed(args)).toBe(true);
		}
		rmSync(ranFile, { force: true });
		expect(await cliRunner(marks(), 5_000)(['generate', 'cost', 'x'])).toEqual({ id: '00000000-0000-4000-8000-000000000001' });
		expect(existsSync(ranFile)).toBe(true);
	});
});

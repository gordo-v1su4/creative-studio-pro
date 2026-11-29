import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { saveQueue } from '../../src/lib/ui/save-queue';

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

describe('saveQueue (Lock must not lose the last edit, PR #86)', () => {
	test('an edit waits out the debounce, then writes once', async () => {
		let writes = 0;
		const queue = saveQueue(async () => { writes++; return true; }, 20);
		queue.schedule();
		queue.schedule();
		expect(queue.pending).toBe(true);
		await tick(40);
		expect(writes).toBe(1);
		expect(queue.pending).toBe(false);
	});

	test('flush writes a debounced edit now and resolves after it is written', async () => {
		const order: string[] = [];
		const queue = saveQueue(async () => { await tick(5); order.push('written'); return true; }, 500);
		queue.schedule();
		const ok = await queue.flush();
		order.push('flushed');
		expect(ok).toBe(true);
		expect(order).toEqual(['written', 'flushed']);
		await tick(10);
		expect(order).toEqual(['written', 'flushed']);
	});

	test('flush waits for a save already on its way', async () => {
		const order: string[] = [];
		let release = () => {};
		const queue = saveQueue(() => new Promise<boolean>((resolve) => { release = () => { order.push('written'); resolve(true); }; }), 5);
		queue.schedule();
		await tick(15);
		expect(queue.pending).toBe(true);
		const flushed = queue.flush().then((ok) => { order.push('flushed'); return ok; });
		await tick(5);
		expect(order).toEqual([]);
		release();
		expect(await flushed).toBe(true);
		expect(order).toEqual(['written', 'flushed']);
	});

	test('an edit made while a save is on its way is written after it, and flush waits for both', async () => {
		let writes = 0;
		let release: (() => void) | null = null;
		const queue = saveQueue(() => new Promise<boolean>((resolve) => { writes++; if (writes === 1) release = () => resolve(true); else resolve(true); }), 5);
		queue.schedule();
		await tick(15);
		queue.schedule();
		const flushed = queue.flush();
		await tick(5);
		expect(writes).toBe(1);
		release!();
		expect(await flushed).toBe(true);
		expect(writes).toBe(2);
	});

	test('flush says when the write failed', async () => {
		const queue = saveQueue(async () => false, 500);
		queue.schedule();
		expect(await queue.flush()).toBe(false);
	});

	test('flush with nothing pending resolves at once', async () => {
		let writes = 0;
		const queue = saveQueue(async () => { writes++; return true; }, 500);
		expect(await queue.flush()).toBe(true);
		expect(writes).toBe(0);
	});
});

test('Lock writes the player’s waiting edit before it sends lock_cut', () => {
	const stage = readFileSync('src/lib/ui/cut/CutStage.svelte', 'utf8');
	const player = readFileSync('src/lib/ui/SequencePlayer.svelte', 'utf8');
	expect(stage).toContain('bind:this={player}');
	expect(stage.indexOf('await player.flushSave()')).toBeGreaterThan(-1);
	expect(stage.indexOf('await player.flushSave()')).toBeLessThan(stage.indexOf("'lock_cut'"));
	expect(player).toMatch(/export function flushSave\(\): Promise<boolean> \{\s*return saves\.flush\(\);/);
	expect(player).toContain('saves.schedule()');
});

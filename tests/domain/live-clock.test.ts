import { describe, expect, test } from 'bun:test';
import { clockOf } from '../../src/lib/domain/live-look';
import { watchPrompt } from '../../src/lib/domain/live-watch';

describe('the m:ss.s clock in the watch and cut prompts', () => {
	test('rounds to tenths before splitting off the minutes', () => {
		expect(clockOf(59.97)).toBe('1:00.0');
		expect(clockOf(119.96)).toBe('2:00.0');
		expect(clockOf(59.94)).toBe('0:59.9');
		expect(clockOf(5.04)).toBe('0:05.0');
		expect(clockOf(0)).toBe('0:00.0');
		expect(clockOf(-1)).toBe('0:00.0');
	});

	test('the watch prompt never says :60', () => {
		const prompt = watchPrompt({ cut: '"Rough" v1', from_s: 59.97, to_s: 65, frames: [{ at_s: 59.98, code: 'DRP_0040', title: '', seen: true }], ask: 'let me watch it', screen: '' });
		expect(prompt).toContain('from 1:00.0 to 1:05.0');
		expect(prompt).toContain('1. 1:00.0 DRP_0040');
		expect(prompt).not.toContain(':60');
	});
});

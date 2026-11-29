import { describe, expect, test } from 'bun:test';
import { magnifyMode, magnifyScale } from '../../src/lib/ui/shell/magnify';

describe('hover magnify on the folded list (Look fix 5, #66 / V1S-543)', () => {
	test('dock: the hovered code grows most, its two neighbours less, the rest stay', () => {
		expect(magnifyScale(0)).toBeGreaterThan(magnifyScale(1));
		expect(magnifyScale(1)).toBeGreaterThan(1);
		expect(magnifyScale(-1)).toBe(magnifyScale(1));
		expect(magnifyScale(2)).toBe(1);
		expect(magnifyScale(-5)).toBe(1);
	});

	test('one: only the hovered code grows', () => {
		expect(magnifyScale(0, 'one')).toBe(magnifyScale(0, 'dock'));
		expect(magnifyScale(1, 'one')).toBe(1);
		expect(magnifyScale(-1, 'one')).toBe(1);
	});

	test('the switch: ?magnify=1 is the dock, ?magnify=one the single code, anything else off', () => {
		expect(magnifyMode(new URL('http://x/?project=a&magnify=1'))).toBe('dock');
		expect(magnifyMode(new URL('http://x/?magnify=one'))).toBe('one');
		expect(magnifyMode(new URL('http://x/?project=a'))).toBe(null);
		expect(magnifyMode(new URL('http://x/?magnify=0'))).toBe(null);
	});
});

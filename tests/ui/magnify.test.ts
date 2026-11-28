import { describe, expect, test } from 'bun:test';
import { magnifyOn, magnifyScale } from '../../src/lib/ui/shell/magnify';

describe('hover magnify on the folded list (Look fix 5, #66 / V1S-543)', () => {
	test('the hovered code grows most, its two neighbours less, the rest stay', () => {
		expect(magnifyScale(0)).toBeGreaterThan(magnifyScale(1));
		expect(magnifyScale(1)).toBeGreaterThan(1);
		expect(magnifyScale(-1)).toBe(magnifyScale(1));
		expect(magnifyScale(2)).toBe(1);
		expect(magnifyScale(-5)).toBe(1);
	});

	test('the switch is ?magnify=1', () => {
		expect(magnifyOn(new URL('http://x/?project=a&magnify=1'))).toBe(true);
		expect(magnifyOn(new URL('http://x/?project=a'))).toBe(false);
		expect(magnifyOn(new URL('http://x/?magnify=0'))).toBe(false);
	});
});

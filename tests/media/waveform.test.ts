import { describe, expect, test } from 'bun:test';
import { waveColumns, waveLevel, wavePath } from '../../src/lib/media/waveform';

test('peaks reduce to the loudest value in each column', () => {
	expect(waveColumns([0.1, 0.9, 0.2, 0.3, 1, 0], 3)).toEqual([0.9, 0.3, 1]);
	expect(waveColumns([0.5, 0.25], 10)).toEqual([0.5, 0.25]);
	expect(waveColumns([], 10)).toEqual([]);
});

test('the wave is one closed shape mirrored about the middle; silence keeps a hairline', () => {
	expect(wavePath([1, 0])).toBe('M0,0 1,0 1,0.96 2,0.96 L2,1.04 1,1.04 1,2 0,2 Z');
	expect(wavePath([])).toBe('');
});

describe('waveLevel', () => {
	test('peak is the loudest sample in the span, body the RMS around it', () => {
		const level = waveLevel([0.2, 1, 0.2, 0.2, 0.2, 0.2, 0.2], 0, 7, 0);
		expect(level.peak).toBe(1);
		expect(level.body).toBeCloseTo(Math.sqrt((1 + 6 * 0.04) / 7), 6);
		expect(level.body).toBeLessThan(level.peak);
	});

	test('a column narrower than one sample still gets a body from its neighbours', () => {
		const peaks = [0, 0, 0, 1, 0, 0, 0];
		const level = waveLevel(peaks, 3, 4, 3);
		expect(level.peak).toBe(1);
		expect(level.body).toBeCloseTo(Math.sqrt(1 / 7), 6);
	});

	test('outside the samples is silence', () => {
		expect(waveLevel([0.5], 4, 6, 2)).toEqual({ peak: 0, body: 0 });
	});
});

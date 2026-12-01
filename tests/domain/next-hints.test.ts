import { expect, test } from 'bun:test';
import { nextHints } from '../../src/lib/domain/next-hints';

const free = { picked: true, inSeries: false };

test('after a pick the main road comes first and the teaser is marked optional (V1S-570)', () => {
	const hints = nextHints('brief', free);
	expect(hints[0]).toBe('Next: Build the story');
	expect(hints[1]).toMatch(/^Optional:/);
	expect(hints.length).toBeLessThanOrEqual(3);
});

test('in a series the story is already there, so the brief leads', () => {
	expect(nextHints('pick', { picked: true, inSeries: true })[0]).toBe('Next: read the brief, then save it');
	expect(nextHints('teaser', { picked: true, inSeries: true }).join(' ')).not.toContain('Build the story');
});

test('every action gives at most three short lines, and unknown actions none', () => {
	for (const key of ['pitch', 'pick', 'teaser', 'propose']) for (const hint of nextHints(key, free)) expect(hint.length).toBeLessThanOrEqual(45);
	for (const key of ['pitch', 'pick', 'brief', 'teaser', 'propose:scenes']) expect(nextHints(key, free).length).toBeLessThanOrEqual(3);
	expect(nextHints('propose:beats', free)[0]).toContain('approve');
	expect(nextHints('drift', free)).toEqual([]);
});

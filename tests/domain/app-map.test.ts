import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSteering } from '../../src/lib/domain/live-steering';
import { scoreMoveSaid } from '../../src/lib/domain/score-voice';
import { APP_CONTROLS, mapBrief, parseAppMap, talkSheet, unmarked, voiceMoves } from '../../src/lib/domain/app-map';

/**
 * The app map (#159 / V1S-619): one outline read by the voice and the typed Agent. It fails here the moment it names a
 * move the voice can't hand over or a control the app no longer has, so it never goes stale.
 */

const ROOT = join(import.meta.dir, '../..');
const map = parseAppMap(readFileSync(join(ROOT, 'prompts/app-map.md'), 'utf8'));

/** What a map names that the app doesn't have. */
function problems(names: { moves: string[]; controls: string[] }): string[] {
	const moves = new Set(voiceMoves());
	return [
		...names.moves.filter((name) => !moves.has(name)).map((name) => `move:${name} is not a move the voice can hand over`),
		...names.controls.filter((name) => !(name in APP_CONTROLS)).map((name) => `control:${name} is not a known control`)
	];
}

describe('the map is honest', () => {
	test('every move it names is one of the voice\'s moves', () => {
		expect(map.moves.length).toBeGreaterThan(10);
		expect(problems(map)).toEqual([]);
	});

	test('every control it names is on screen: its words are still in the file that draws it', () => {
		expect(map.controls.length).toBeGreaterThan(4);
		for (const name of new Set(map.controls)) {
			const control = APP_CONTROLS[name];
			const source = readFileSync(join(ROOT, control.file), 'utf8');
			for (const words of control.has) expect({ name, words, found: source.includes(words) }).toEqual({ name, words, found: true });
		}
	});

	test('a map naming a move or control that does not exist fails', () => {
		const stale = parseAppMap('x\n---\n## Cut\nFly the drone `move:fly_drone`, open the Mixer `control:mixer`, go to Sound `move:go_to_step`.');
		expect(problems(stale)).toEqual(['move:fly_drone is not a move the voice can hand over', 'control:mixer is not a known control']);
	});

	test('the new moves are on the map: Cut\'s steps, Score takes, Build mix, Details', () => {
		for (const name of ['go_to_step', 'open_score', 'open_build_mix', 'build_mix', 'open_details', 'rewrite_score', 'ask_suno']) expect(map.moves).toContain(name);
	});
});

describe('the cheat sheet comes from the same map', () => {
	test('each stage has things to say, and the bar has More, Heads-up and Quiet', () => {
		for (const stage of ['story', 'prep', 'shots', 'cut'] as const) expect(map.say[stage].length).toBeGreaterThan(0);
		expect(map.say.cut).toContain("let's do a mix");
		expect(map.say.cut).toContain("let's do the music");
		expect(map.bar.map((line) => line.name)).toEqual(['More', 'Heads-up', 'Quiet']);
		for (const line of map.bar) expect(line.text).not.toMatch(/`|move:|control:|\*\*/);
	});

	test('the sheet for the stage on screen, Story when none is', () => {
		expect(talkSheet(map, 'cut')).toMatchObject({ stage: 'Cut', say: map.say.cut, bar: map.bar });
		expect(talkSheet(map, null).stage).toBe('Story');
	});

	test('every "things to say" line on Shots and Cut is read as a move, as said (a "find" and a note on the music go through the fast model)', () => {
		for (const line of [...map.say.shots, ...map.say.cut].filter((said) => !said.startsWith('find') && !said.startsWith('make it'))) {
			expect({ line, read: !!(parseSteering(line) ?? scoreMoveSaid(line, { panel: true })) }).toEqual({ line, read: true });
		}
	});
});

test('the map body is what the voice and the Agent read, under one line saying what the marks are', () => {
	expect(map.body.startsWith('# The app')).toBe(true);
	expect(map.body).not.toContain('Marks the app checks');
	expect(mapBrief(map.body)).toContain('A `move:` mark is a move the voice hands to the app');
	expect(mapBrief('')).toBe('');
	expect(unmarked('Build mix `control:build_mix` `move:open_build_mix`: the lanes.')).toBe('Build mix: the lanes.');
});

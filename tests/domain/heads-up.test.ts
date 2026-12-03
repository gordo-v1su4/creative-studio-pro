import { describe, expect, test } from 'bun:test';
import { answeredOnScreen, canSpeak, headsUpBar, headsUpCommentary, headsUpsFor, talkLevelSaid, waiting, type HeadsUp, type HeadsUpClock } from '../../src/lib/domain/heads-up';
import { projectSchema, productionStateSchema, type Project } from '../../src/lib/domain/schemas';

/** Heads-up (#145 / V1S-615): the four rules, drop-away, the three talk levels and when the voice may say one. */

const T0 = '2026-12-02T10:00:00.000Z';
const at = (minutes: number) => new Date(Date.parse(T0) + minutes * 60_000).toISOString();
/** The app opened at T0; it is now an hour later. */
const clock: HeadsUpClock = { since: Date.parse(T0), now: Date.parse(at(60)) };

const card = (id: string, order: number) => ({ card_id: id, group_id: 'g', order, title: `Shot ${id}`, beat: 'x', purpose: 'Story', duration_ms: 2500, image_prompt: 'x', video_prompt: 'x', status: 'draft' as const });
const music = (url: string, duration_s: number) => ({ url, name: url, duration_s, bpm: 120, beats: [] });
/** A cut of two entries, 30 s each: 60 s long. */
const cut = (id: string, extra: object = {}) => ({ cut_id: id, name: 'Cut 1', version: 1, locked: false, created_at: T0, updated_at: T0, entries: [
	{ entry_id: `${id}e1`, card_id: 'a', asset_id: 'a1', in_s: 0, out_s: 30 }, { entry_id: `${id}e2`, card_id: 'b', asset_id: 'b1', in_s: 0, out_s: 30 }
], ...extra });
const locked = (id: string, minutes = 10, extra: object = {}) => cut(id, { locked: true, locked_at: at(minutes), versions: [{ version: 1, locked_at: at(minutes), entries: cut(id).entries }], ...extra });
const request = (extra: object = {}) => ({
	request_id: 'r1', cut_id: 'c1', sent_at: at(20), fields: { title: 't', styles: 's', lyrics: '', exclude: '' }, sent: [], not_sent: [], price_credits: 10, credits_before: 100,
	status: 'done', takes: [{ clip_id: 'k1', title: 'One', status: 'ready', music: music('/t1.mp3', 60.4) }, { clip_id: 'k2', title: 'Two', status: 'ready', music: music('/t2.mp3', 59.8) }], ...extra
});

function project(production: object = {}, extra: object = {}): Project {
	return projectSchema.parse({
		schema_version: 1, project_id: 'p1', title: 'TR120', created_at: T0, updated_at: T0, version: 3,
		stage: { id: 'S0', state: 'BLOCKED', confidence: null }, seed: { seed_id: 's1', title: 'TR120', brief: '', creative_focus: 'full room', created_by: 'test', created_at: T0 },
		production: productionStateSchema.parse({ groups: [{ group_id: 'g', name: 'Scene', created_at: T0 }], cards: [card('a', 0), card('b', 1)], ...production }),
		...extra
	});
}
const L = { gain_db: 0, mute: false };
const kinds = (items: HeadsUp[]) => items.map((item) => item.kind);

describe('rule 1: score takes came back', () => {
	test('both takes ready and none used: one heads-up with Hear them, to the Score panel', () => {
		const [item, ...rest] = headsUpsFor(project({ cuts: [locked('c1', 10, { music: undefined })], score_request: request() }), clock);
		expect(rest.filter((other) => other.kind === 'score_takes')).toEqual([]);
		expect(item).toMatchObject({ kind: 'score_takes', line: 'Both score takes are ready', action: { label: 'Hear them', move: { type: 'score', cut_id: 'c1' } } });
	});
	test('still making, or one take used on the cut: nothing (it drops away)', () => {
		expect(kinds(headsUpsFor(project({ cuts: [cut('c1')], score_request: request({ status: 'making' }) }), clock))).not.toContain('score_takes');
		expect(kinds(headsUpsFor(project({ cuts: [cut('c1', { music: music('/t2.mp3', 59.8) })], score_request: request() }), clock))).not.toContain('score_takes');
	});
	test('a request two days old is not news', () => {
		expect(kinds(headsUpsFor(project({ cuts: [cut('c1')], score_request: request({ sent_at: at(-3000) }) }), clock))).not.toContain('score_takes');
	});
});

describe('rule 2: a cut locked with no score', () => {
	test('locked, no music, no request for it: "Want me to write one?"', () => {
		const items = headsUpsFor(project({ cuts: [locked('c1')] }), clock);
		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({ kind: 'locked_no_score', id: 'locked_no_score:c1:1', line: 'Cut 1 v1 is locked with no score. Want me to write one?', action: { label: 'Write a score' } });
	});
	test('drops away once a score is asked for or the cut has music; an Editor copy is not counted', () => {
		expect(kinds(headsUpsFor(project({ cuts: [locked('c1')], score_request: request({ status: 'making' }) }), clock))).not.toContain('locked_no_score');
		expect(kinds(headsUpsFor(project({ cuts: [locked('c1', 10, { music: music('/song.mp3', 60) })] }), clock))).not.toContain('locked_no_score');
		expect(kinds(headsUpsFor(project({ cuts: [locked('c1', 10, { copied_from: { cut_id: 'x', version: 1, by: 'editor' } })] }), clock))).toEqual([]);
	});
});

describe('rule 3: a job the operator asked for finished', () => {
	const editorCopy = cut('c2', { name: 'Cut 1 (Editor)', created_at: at(30), copied_from: { cut_id: 'c1', version: 1, by: 'editor' }, edit_pass: { model: 'gemini', usd: 0.4, input_tokens: 1, output_tokens: 1, seconds: 30, at: at(30), summary: 's', applied: 2, skipped: 0, notes: 1 } });
	test("an Editor's copy made since the app opened", () => {
		const items = headsUpsFor(project({ cuts: [cut('c1'), editorCopy] }), clock).filter((item) => item.kind === 'edit_pass_done');
		expect(items.map((item) => item.line)).toEqual(["The Editor's copy of Cut 1 v1 is ready"]);
		expect(items[0].action.move).toEqual({ type: 'cut', cut_id: 'c2', version: null, tab: 'cuts' });
	});
	test('a render landing (or failing) since the app opened; one from before is old news', () => {
		const render = (id: string, settled: string, state: string) => ({ request_id: id, card_id: 'a', provider: 'higgsfield', model: 'm', prompt: 'p', duration_s: 5, resolution: '1080p', estimate_credits: 1, status: 'completed', state, submitted_at: T0, settled_at: settled });
		const items = headsUpsFor(project({ generations: [render('g1', at(40), 'done'), render('g2', at(41), 'failed'), render('g0', at(-5), 'done')] }), clock);
		expect(items.map((item) => item.line)).toEqual(["Shot 01's render failed", "Shot 01's new take is in"]);
		expect(items.map((item) => item.id)).toEqual(['render:g2', 'render:g1']);
		expect(items[1].action).toEqual({ label: 'Show it', move: { type: 'shot', card_id: 'a' } });
	});
	test('a mix built since the app opened', () => {
		const withMix = locked('c1', 10, { music: music('/song.mp3', 60), versions: [{ version: 1, locked_at: at(10), entries: cut('c1').entries, sound: { layers: { take: L, ambience: L, music: L, effects: L }, effects: [], crossfade_s: 0.1, duck_db: -6, limiter_db: -1, mix: { url: '/mix.wav', built_at: at(50), report: [] } } }] });
		const items = headsUpsFor(project({ cuts: [withMix] }), clock);
		expect(items.map((item) => item.line)).toEqual(['The mix of Cut 1 v1 is built']);
		expect(items[0].action.move).toEqual({ type: 'cut', cut_id: 'c1', version: 1, tab: 'sound' });
	});
});

describe('rule 4: a length looks off', () => {
	const series = (target_min: number) => ({ series: { series_id: 's', episode_page_id: 'e', episode_number: 1, episode_title: 'Pilot', target_min, summary: '', twist: '', cliffhanger: '', imported_at: T0, scenes: [] } });
	test('the locked cut well under the episode target; close enough says nothing', () => {
		const music60 = { music: music('/song.mp3', 60) };
		expect(headsUpsFor(project({ cuts: [locked('c1', 10, music60)] }, series(2)), clock).map((item) => item.line)).toEqual(['Cut 1 v1 runs 1:00, well under the 2 min target']);
		expect(headsUpsFor(project({ cuts: [locked('c1', 10, music60)] }, series(1)), clock)).toEqual([]);
	});
	test('a score take seconds past its cut', () => {
		const items = headsUpsFor(project({ cuts: [cut('c1', { music: music('/t1.mp3', 63.2) })], score_request: request({ takes: [{ clip_id: 'k1', title: 'One', status: 'ready', music: music('/t1.mp3', 63.2) }, { clip_id: 'k2', title: 'Two', status: 'ready', music: music('/t2.mp3', 60.3) }] }) }), clock);
		expect(items.map((item) => item.line)).toEqual(['Score take 1 runs 3.2 s past Cut 1']);
	});
});

describe('the answers and drop-away', () => {
	const items = headsUpsFor(project({ cuts: [locked('c1')], score_request: request({ cut_id: 'c9' }) }), clock);
	test('× drops one by id; "I\'ll do it" drops its kind for the session; Only when I ask drops them all', () => {
		expect(kinds(items)).toEqual(['score_takes', 'locked_no_score']);
		expect(kinds(waiting(items, 'on', { dismissed: new Set(['score_takes:r1']), declined: new Set() }))).toEqual(['locked_no_score']);
		expect(kinds(waiting(items, 'on', { dismissed: new Set(), declined: new Set(['locked_no_score']) }))).toEqual(['score_takes']);
		expect(waiting(items, 'ask', { dismissed: new Set(), declined: new Set() })).toEqual([]);
		expect(waiting(items, 'quiet', { dismissed: new Set(), declined: new Set() })).toHaveLength(2);
	});
	test('looking at the thing answers a job heads-up', () => {
		const render: HeadsUp = { id: 'render:g1', kind: 'render_done', line: 'x', action: { label: 'Show it', move: { type: 'shot', card_id: 'a' } }, at: T0, answered_by: { card_id: 'a' } };
		const mix: HeadsUp = { ...render, id: 'mix', kind: 'mix_done', answered_by: { cut_id: 'c1', tab: 'sound' } };
		expect(answeredOnScreen(render, { tab: 'beats', cut_id: null, card_id: 'a' })).toBe(true);
		expect(answeredOnScreen(render, { tab: 'beats', cut_id: null, card_id: 'b' })).toBe(false);
		expect(answeredOnScreen(mix, { tab: 'cuts', cut_id: 'c1', card_id: null })).toBe(false);
		expect(answeredOnScreen(mix, { tab: 'sound', cut_id: 'c1', card_id: null })).toBe(true);
		expect(answeredOnScreen(items[1], { tab: 'sound', cut_id: 'c1', card_id: null })).toBe(false);
	});
});

describe('the bar at each level', () => {
	const one: HeadsUp = { id: 'a', kind: 'score_takes', line: 'Both score takes are ready', action: { label: 'Hear them', move: { type: 'score', cut_id: 'c1', version: null } }, at: T0 };
	const two: HeadsUp = { ...one, id: 'b', kind: 'locked_no_score', line: 'Other' };
	test('On: the line and its choices, or the count; seen ones leave the mark lit without a line', () => {
		expect(headsUpBar([one], 'on', new Set())).toEqual({ mark: true, count: 1, line: 'Both score takes are ready', choices: one, shimmer: true });
		expect(headsUpBar([one, two], 'on', new Set())).toEqual({ mark: true, count: 2, line: '2 heads-ups', choices: null, shimmer: true });
		expect(headsUpBar([one, two], 'on', new Set(['a', 'b']))).toEqual({ mark: true, count: 2, line: null, choices: null, shimmer: false });
	});
	test('Quiet: the mark and the count only; Only when I ask and nothing waiting: dark', () => {
		expect(headsUpBar([one, two], 'quiet', new Set())).toEqual({ mark: true, count: 2, line: null, choices: null, shimmer: false });
		expect(headsUpBar([one], 'ask', new Set())).toEqual({ mark: false, count: 0, line: null, choices: null, shimmer: false });
		expect(headsUpBar([], 'on', new Set()).mark).toBe(false);
	});
});

describe('the voice', () => {
	test('spoken only when On, live chat on, nothing playing or recording, and a quiet moment', () => {
		const ok = { live: true, playing: false, quiet_ms: 5000 };
		expect(canSpeak('on', ok)).toBe(true);
		expect(canSpeak('quiet', ok)).toBe(false);
		expect(canSpeak('ask', ok)).toBe(false);
		expect(canSpeak('on', { ...ok, live: false })).toBe(false);
		expect(canSpeak('on', { ...ok, playing: true })).toBe(false);
		expect(canSpeak('on', { ...ok, recording: true })).toBe(false);
		expect(canSpeak('on', { ...ok, quiet_ms: 800 })).toBe(false);
	});
	test('the voice words the line itself, as an offer it does not act on', () => {
		const text = headsUpCommentary({ id: 'a', kind: 'score_takes', line: 'Both score takes are ready', action: { label: 'Hear them', move: { type: 'score', cut_id: 'c1', version: null } }, at: T0 });
		expect(text).toContain('"Both score takes are ready"');
		expect(text).toContain('in one short sentence of your own');
		expect(text).toContain('unless they say yes');
	});
	test('score takes back (#159): offer to play them, then ask how they feel; a note is a free rewrite, the price comes after', () => {
		const text = headsUpCommentary({ id: 'a', kind: 'score_takes', line: 'Both score takes are ready', action: { label: 'Hear them', move: { type: 'score', cut_id: 'c1', version: null } }, at: T0 });
		expect(text).toContain('ask how they feel');
		expect(text).toContain('for free');
		expect(text.indexOf('say the change in a sentence')).toBeLessThan(text.indexOf('price question'));
	});
	test('the spoken levels', () => {
		expect(talkLevelSaid('Be quiet.')).toBe('quiet');
		expect(talkLevelSaid('okay, keep quiet')).toBe('quiet');
		expect(talkLevelSaid('Only when I ask')).toBe('ask');
		expect(talkLevelSaid("don't talk unless I ask")).toBe('ask');
		expect(talkLevelSaid('speak up')).toBe('on');
		expect(talkLevelSaid('you can talk again')).toBe('on');
		expect(talkLevelSaid('play the cut')).toBeNull();
		expect(talkLevelSaid('quiet the music down a bit')).toBeNull();
	});
});

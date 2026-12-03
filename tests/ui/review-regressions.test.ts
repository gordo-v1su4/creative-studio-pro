import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse } from 'svelte/compiler';
import ts from 'typescript';

// Execute the component's actual handlers with controlled async dependencies.
// This tests races without requiring a decoder or mutating a real project.
function handlers(path: string, names: string[], environment: Record<string, unknown>, setup = '', result = '') {
	const source = readFileSync(path, 'utf8');
	const script = parse(source).instance!.content;
	const code = source.slice(script.start, script.end);
	const ast = ts.createSourceFile(path + '.ts', code, ts.ScriptTarget.Latest, true);
	const functions = names.map((name) => {
		const declaration = ast.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name);
		if (!declaration) throw new Error(`Missing handler ${name}`);
		return declaration.getText(ast);
	}).join('\n');
	const js = ts.transpile(`${setup}\n${functions}\nreturn { ${names.join(', ')}, ${result} };`, { target: ts.ScriptTarget.ESNext });
	return new Function(...Object.keys(environment), js)(...Object.values(environment));
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const deferred = <T>() => Promise.withResolvers<T>();
const player = 'src/lib/ui/SequencePlayer.svelte';

test('a late reload cannot replace the bank of a newly chosen take', async () => {
	const pending = deferred<unknown>();
	const old = { id: 'entry', src: 'old.mp4', assetId: 'old', in: 0 };
	const clips = [old];
	const { startBankLoad } = handlers(player, ['startBankLoad'], {
		clips, MAX_HEIGHT: 288, loadBank: () => pending.promise
	}, 'const reloading = new Set<string>();');
	startBankLoad(old);
	const replacement = { ...old, src: 'new.mp4', assetId: 'new', bank: { name: 'new picture' } };
	clips[0] = replacement;
	pending.resolve({ name: 'old picture' });
	await settled();
	expect(clips[0]).toBe(replacement);
});

test('a valid reload preserves edits made while decoding', async () => {
	const pending = deferred<unknown>();
	const old = { id: 'entry', src: 'clip.mp4', assetId: 'take', in: 0 };
	const clips: Array<typeof old & { bank?: unknown }> = [old];
	const { startBankLoad } = handlers(player, ['startBankLoad'], {
		clips, MAX_HEIGHT: 288, loadBank: () => pending.promise
	}, 'const reloading = new Set<string>();');
	startBankLoad(old);
	clips[0] = { ...old, in: 2 };
	const bank = { name: 'picture' };
	pending.resolve(bank);
	await settled();
	expect(clips[0].bank).toBe(bank);
	expect(clips[0].in).toBe(2);
});

test('an oversized prefetch is probed once and never uploaded', async () => {
	let probes = 0, loads = 0;
	const clips = [
		{ id: 'playing', src: 'a', bank: { stats: { ready: true, bytes: 60 }, frameAt: () => ({}) } },
		{ id: 'next', src: 'b', assetId: 'b', in: 0 }
	];
	const { ensureBank } = handlers(player, ['ensureBank'], {
		clips, index: 0, MAX_HEIGHT: 288, upcoming: () => [clips[1]],
		getResidentBudget: () => ({ limit: 100, available: 40 }),
		estimateBankBytes: async () => { probes++; return 60; },
		startBankLoad: () => { loads++; }
	}, "const reloading = new Set<string>(); let prefetchFor = '';");
	for (let i = 0; i < 20; i++) { ensureBank(1); await settled(); }
	expect(probes).toBe(1);
	expect(loads).toBe(0);
});

test('prefetch rechecks capacity after its async metadata probe', async () => {
	const pending = deferred<number>();
	let available = 100, loads = 0;
	const clips = [
		{ id: 'playing', src: 'a', bank: { stats: { ready: true, bytes: 40 } } },
		{ id: 'next', src: 'b', assetId: 'b', in: 0 }
	];
	const { ensureBank } = handlers(player, ['ensureBank'], {
		clips, index: 0, MAX_HEIGHT: 288, upcoming: () => [clips[1]],
		getResidentBudget: () => ({ limit: available + 40, available }), estimateBankBytes: () => pending.promise,
		startBankLoad: () => { loads++; }
	}, "const reloading = new Set<string>(); let prefetchFor = '';");
	ensureBank(1);
	available = 20;
	pending.resolve(60);
	await settled();
	expect(loads).toBe(0);
});

test('prefetch can reclaim old unpinned clips when the playing and next banks fit together', async () => {
	let loads = 0;
	const clips = [
		{ id: 'playing', src: 'a', bank: { stats: { ready: true, bytes: 40 } } },
		{ id: 'next', src: 'b', assetId: 'b', in: 0 }
	];
	const { ensureBank } = handlers(player, ['ensureBank'], {
		clips, index: 0, MAX_HEIGHT: 288, upcoming: () => [clips[1]],
		getResidentBudget: () => ({ limit: 100, available: 0 }),
		estimateBankBytes: async () => 40,
		startBankLoad: () => { loads++; }
	}, "const reloading = new Set<string>(); let prefetchFor = '';");
	ensureBank(1);
	await settled();
	expect(loads).toBe(1);
});

test('the first cold bank is prefetched even when the next shot is ready', () => {
	const prefetched: number[] = [];
	const armed: string[] = [];
	const current = { id: 'entry', in: 0, bank: { frameAt: () => ({}) } };
	const next = { ...current, id: 'next' };
	const cold = { id: 'cold', in: 0 };
	const { stageUpcoming } = handlers(player, ['stageUpcoming'], {
		current, clips: [current, next, cold], scrubbing: false,
		voices: new Map(), upcoming: () => [next, cold],
		armVoice: (clip: { id: string }) => armed.push(clip.id), ensureBank: (i: number) => prefetched.push(i)
	});
	stageUpcoming();
	expect(armed).toEqual(['next', 'cold']);
	expect(prefetched).toEqual([2]);
});

test('a missing bank holds picture time and sound until decoding finishes', () => {
	let ready = false, pauses = 0, resumes = 0;
	const clip = { id: 'entry', in: 0, out: 10, bank: { duration: 10, frameAt: () => ready ? { view: {} } : null } };
	const { tick, time } = handlers(player, ['tick', 'holdPlayback'], {
		clips: [clip], index: 0, paused: false, scrubbing: false, rate: 1,
		voices: new Map(), song: null, songOn: false, songPlays: false, tune: null, draw: null,
		starts: [0], lengths: [10], programTime: 1,
		sourceTime: (_clip: unknown, s: number) => s,
		ensureBank: () => {}, pauseAll: () => { pauses++; }, stageUpcoming: () => {}, armVoice: () => {}, warmPeaks: () => {},
		resumed: () => { resumes++; }, readyAudio: () => true, requestAnimationFrame: () => 1, fetchAhead: () => {}
	}, 'let buffering = false, cold = false, playhead = 1, lastTick = 1000, frame = 0; function syncAudio() { buffering = false; resumed(); }', 'time: () => playhead');
	tick(1100);
	tick(1200);
	expect(time()).toBe(1);
	expect(pauses).toBe(1);
	expect(resumes).toBe(0);
	ready = true;
	tick(1300);
	expect(time()).toBe(1);
	expect(resumes).toBe(1);
	tick(1316);
	expect(time()).toBeCloseTo(1.016);
});

test('an armed incoming voice keeps its decoded trim at the cut', () => {
	const seeks: number[] = [];
	class Audio {
		private time = 0;
		readyState = 0;
		metadataLoaded?: () => void;
		addEventListener(_name: string, listener: () => void) { this.metadataLoaded = listener; }
		get currentTime() { return this.time; }
		set currentTime(value: number) { this.time = value; seeks.push(value); }
	}
	const { armVoice } = handlers(player, ['armVoice', 'seekVoice', 'voiceLevel'], {
		Audio, mixUrl: undefined, voices: new Map(), HTMLMediaElement: { HAVE_METADATA: 1 }, muted: false, takeVolume: 1, untrack: (run: () => void) => run(),
		loadClipBlob: () => new Promise(() => {})
	});
	const clip = { id: 'next', src: 'take.mp4', hasAudio: true };
	const staged = armVoice(clip, 3);
	expect(seeks).toEqual([]);
	staged.readyState = 1;
	staged.metadataLoaded();
	expect(armVoice(clip, 3)).toBe(staged);
	expect(seeks).toEqual([3]);
});

test('ready picture holds the cut while the incoming audio is still seeking', () => {
	const take = { seeking: true, paused: true, readyState: 4, currentTime: 2, play: () => Promise.resolve() };
	const voice = { audio: take, target: 2 };
	let holds = 0, starts = 0;
	const { syncAudio, isBuffering } = handlers(player, ['syncAudio', 'readyAudio'], {
		current: { id: 'next', bank: { frameAt: () => ({}) } },
		paused: false, scrubbing: false, playhead: 2, rate: 1,
		song: null, songOn: true, songPlays: true, tune: null, mixUrl: undefined, cut: null, programTime: 10,
		armVoice: () => take, voices: new Map([['next', voice]]),
		HTMLMediaElement: { HAVE_FUTURE_DATA: 3 }, pauseAll: () => {},
		held: () => { holds++; }, syncSong: () => { starts++; }
	}, 'let buffering = false; function holdPlayback() { buffering = true; held(); }', 'isBuffering: () => buffering');
	syncAudio();
	expect(holds).toBe(1);
	expect(starts).toBe(0);
	expect(isBuffering()).toBe(true);
	take.seeking = false;
	syncAudio();
	expect(starts).toBe(1);
	expect(isBuffering()).toBe(false);
});

test('cold scrubbing seeks to the latest pointer position when metadata arrives', () => {
	const current = { src: 'cold.mp4' };
	const seekPreview = { src: '', readyState: 0, currentTime: 0 };
	const { previewSeek, seekPreviewAfterMetadata, setTime } = handlers(player, ['previewSeek', 'seekPreviewAfterMetadata'], {
		current, seekPreview, HTMLMediaElement: { HAVE_METADATA: 1 },
		clearSeekPreview: () => {}, loadClipBlob: () => new Promise(() => {})
	}, 'let previewSource = "", previewTarget = -1, previewEpoch = 0, playhead = 3;', 'setTime: (s) => { playhead = s; }');
	previewSeek(current);
	setTime(4);
	previewSeek(current);
	expect(seekPreview.currentTime).toBe(0);
	seekPreview.readyState = 1;
	seekPreviewAfterMetadata();
	expect(seekPreview.currentTime).toBe(4);
});

test('Refs prefers a local replacement and rejects an aborted response', async () => {
	const pending = deferred<unknown>();
	const data = { ok: true, data: { items: [
		{ entry: { key: 'hero', name: 'Hero', kind: 'character' }, state: { result: { url: 'local?v=2' } }, current: { url: 'inherited' } },
		{ entry: { key: 'place', name: 'Place', kind: 'location' }, state: {}, current: { url: 'fallback' } }
	] } };
	const { loadPrepRefs, refs } = handlers('src/routes/+page.svelte', ['loadPrepRefs'], {
		fetch: () => pending.promise
	}, "let prepRefsFor = 'trailer'; let prepRefs = [];", 'refs: () => prepRefs');
	const cancelled = new AbortController();
	loadPrepRefs('trailer', cancelled.signal);
	cancelled.abort();
	pending.resolve({ json: async () => data });
	await settled();
	expect(refs()).toEqual([]);
	loadPrepRefs('trailer', new AbortController().signal);
	await settled();
	expect(refs().map((ref: { url: string }) => ref.url)).toEqual(['local?v=2', 'fallback']);
});

test('a score take heard against the cut plays it once: at the end it stops and hands the lanes back (#146)', () => {
	const started: number[] = [];
	let ended = 0, pauses = 0;
	const clips = [{ id: 'a', in: 0, out: 5 }, { id: 'b', in: 0, out: 5 }];
	const environment = {
		clips, voices: new Map(), looping: false, modify: null, modifyAt: [], picking: { picked: [] },
		following: (i: number) => (i + 1) % clips.length, startClip: (i: number) => { started.push(i); },
		pauseAll: () => { pauses++; }, onauditionend: () => { ended++; }
	};
	const listen = handlers(player, ['advanceClip', 'endAudition'], { ...environment, audition: { url: 'take.mp3' } },
		"let index = 1, paused = false, heard = 'take.mp3'; const current = clips[1];", 'paused: () => paused');
	listen.advanceClip(10);
	expect(started).toEqual([]);
	expect(listen.paused()).toBe(true);
	expect(ended).toBe(1);
	expect(pauses).toBe(1);
	// Without a listen, the cut goes round as before.
	const plain = handlers(player, ['advanceClip', 'endAudition'], { ...environment, audition: null },
		"let index = 1, paused = false, heard = null; const current = clips[1];");
	plain.advanceClip(10);
	expect(started).toEqual([0]);
	expect(ended).toBe(1);
});

<script lang="ts">
	/**
	 * Cut → Sound (slice 7): the locked version plays with its mix, and each sound layer is a lane under the
	 * picture with its on/off and gain beside it: take audio, music, and effects with the ambience bed under them (#134).
	 * Below the lanes, one line per lane for its file and settings, then the auto-mix. Placed effects are edited in the dock's Details; the Agent's
	 * effects pass shows in the Agent tab. What a mix is and how it is built is unchanged (V1S-128, V1S-129).
	 */
	import { onDestroy, onMount, untrack } from 'svelte';
	import type { Cut, CutMusic, Project } from '$lib/domain/schemas';
	import type { Layer } from '$lib/domain/sound';
	import { musicFlow } from '$lib/domain/sound';
	import { timecode } from '$lib/domain/viewer-keys';
	import { loadPeaks, PEAKS_HZ } from '$lib/media/waveform';
	import SequencePlayer, { type LaneView } from '$lib/ui/SequencePlayer.svelte';
	import Waveform from '$lib/ui/timeline/Waveform.svelte';
	import { soundDesk } from './sound-desk.svelte';
	import SunoConnect from './SunoConnect.svelte';
	import ScorePanel from './ScorePanel.svelte';
	import JoinedDropdown from '$lib/ui/shell/JoinedDropdown.svelte';
	import { scoreTakesOf } from '$lib/domain/score';
	import { cutList, typing } from './cut-list.svelte';
	import { cutView } from './cut-view.svelte';

	let { project, cut, version, facts, detailsHost = null, onUpdated, onAgent }: {
		project: Project; cut: Cut; version: number; facts: string; detailsHost?: HTMLElement | null;
		onUpdated: (project: Project) => void;
		/** Show the dock's Agent tab, where the effects pass answers. */
		onAgent?: () => void;
	} = $props();

	onMount(() => { soundDesk.open = true; });
	// The Score panel (#131): asks Suno for two score takes from this cut. Open while a request is being made.
	let scoring = $state(false);
	let canScore = $state(false);
	/** Suno's download credits left this month, from the Suno line's read; the Score panel shows them on Use this take. */
	let downloadCredits = $state<number | null>(null);
	/**
	 * Score listening (#146): a downloaded score take heard against the picture. It sits on the Music lane and the Take
	 * audio lane is silent only while it plays; nothing is placed or saved, and stopping brings the cut's own song back.
	 */
	let audition = $state<{ clip_id: string; music: CutMusic } | null>(null);
	$effect(() => { void cut.cut_id; void version; untrack(() => (audition = null)); });
	/** The Score takes button: the panel drops from it with the Agent drop's joined shape (#160). */
	let scoreButton = $state<HTMLButtonElement>();
	/** A phone has no room to drop leftward from the button: there the panel sits under the Score line in the page. */
	let phone = $state(false);
	onMount(() => {
		const query = window.matchMedia('(max-width: 767px)');
		const read = () => (phone = query.matches);
		read();
		query.addEventListener('change', read);
		return () => query.removeEventListener('change', read);
	});
	/**
	 * Follows Suno (#131, #160) while the panel is open or folded: the takes being made, and a used take's WAV and stems
	 * coming in. Each step is one GET; it spends only what the operator's yes already allowed.
	 */
	const following = $derived(project.production.score_request?.status === 'making' || scoreTakesOf(project.production).some(({ take }) => take.use?.status === 'wav' || take.use?.status === 'stems'));
	let followBusy = false;
	$effect(() => {
		if (!following) return;
		const id = project.project_id;
		const timer = setInterval(async () => {
			if (followBusy) return;
			followBusy = true;
			try {
				const response = await fetch(`/api/projects/${id}/score/takes`);
				const body = await response.json().catch(() => null) as { ok?: boolean; data?: Project } | null;
				if (response.ok && body?.ok && body.data) onUpdated(body.data);
			} catch { /* asked again on the next tick */ }
			finally { followBusy = false; }
		}, 5000);
		return () => clearInterval(timer);
	});
	/** The stems kept with the cut's song (#160): the mark on the Music clip plays either one on its own. */
	const stems = $derived(cut.music?.suno?.stems ?? null);
	let stemAudio = $state<HTMLAudioElement>();
	let stemPlaying = $state<'vocals' | 'instrumental' | null>(null);
	function playStem(part: 'vocals' | 'instrumental') {
		const url = stems?.[part]?.url;
		if (!stemAudio || !url) return;
		if (stemPlaying === part) { stemAudio.pause(); return; }
		stemAudio.src = url;
		stemPlaying = part;
		void stemAudio.play().catch(() => (stemPlaying = null));
	}
	// The listen belongs to the panel: when it folds (a click elsewhere, Escape, Use), the cut's own song is back.
	$effect(() => { if (!scoring) untrack(() => (audition = null)); });
	/** Where the drop starts on the window, so a long panel scrolls inside itself instead of running off the bottom. */
	let dropTop = $state(160);
	$effect(() => { if (scoring && scoreButton) dropTop = Math.round(scoreButton.getBoundingClientRect().bottom + 8); });
	// A heads-up asked for the Score panel (#145): it opens once, for the cut it was about.
	$effect(() => { if (cutView.scoreAsked && cutView.cutId === cut.cut_id) untrack(() => { scoring = true; cutView.scoreAsked = false; }); });
	onDestroy(() => { soundDesk.open = false; });
	$effect(() => { const p = project, id = cut.cut_id, v = version; untrack(() => { soundDesk.sync(p, id, v); converge(); }); });

	const desk = soundDesk;
	const plan = $derived(desk.plan);
	const mix = $derived(cut.versions?.find((v) => v.version === version)?.sound?.mix ?? null);
	const mixUrl = $derived(mix ? `${mix.url}?t=${encodeURIComponent(mix.built_at)}` : undefined);
	const LAYERS: Array<{ key: Layer; label: string; title: string }> = [
		{ key: 'take', label: 'Take audio', title: "Each take's own sound, crossfaded at cuts; cut-off hits ring out; ramps stretch up to 1.5×, muted above" },
		{ key: 'music', label: 'Music', title: "The cut's song, ducked under hits, dialogue and effects" },
		{ key: 'effects', label: 'Effects', title: 'The ambience bed looped under the whole cut, with hits, whooshes and risers placed at times on top' }
	];
	/* Three lanes (#134, operator): the ambience bed is drawn in the Effects lane and follows its On and fader. The plan
	   still keeps it as its own layer, so the mix renders as before. */
	const tied = (key: Layer): Layer[] => (key === 'effects' ? ['effects', 'ambience'] : [key]);
	function setLane(key: Layer, patch: { mute?: boolean; gain_db?: number }) {
		for (const each of tied(key)) desk.setLayer(each, patch);
	}
	/* A plan saved before the tie can hold a different level or On for effects and the bed. Bring them together once
	   when it loads, to what the Effects lane shows (its fader; On while either is on), so the fader, the plan and
	   what plays agree. */
	function converge() {
		const { effects, ambience } = desk.plan.layers;
		if (effects.gain_db === ambience.gain_db && effects.mute === ambience.mute) return;
		setLane('effects', { gain_db: effects.gain_db, mute: effects.mute && ambience.mute });
	}

	// Peaks of the ambience bed and the song, read once per file.
	let bedPeaks = $state<number[] | null>(null);
	let songPeaks = $state<number[] | null>(null);
	let bedReading = $state(false);
	$effect(() => {
		const url = plan.ambience?.url;
		bedPeaks = null;
		bedReading = !!url;
		if (url) void loadPeaks(url).then((peaks) => { if (plan.ambience?.url === url) { bedPeaks = peaks; bedReading = false; } });
	});
	/** The song the Music lane draws: a score take while it is being listened to, else the cut's own. */
	const heardSong = $derived(audition?.music ?? cut.music ?? null);
	$effect(() => { const url = heardSong?.url; songPeaks = null; if (url) void loadPeaks(url).then((peaks) => { if (heardSong?.url === url) songPeaks = peaks; }); });

	/* Each lane its own colour in the muted tone of the picture strip's blocks (#134, operator: green, maroon, purple), swept slightly darker to lighter across the lane
	   as project-stack-structure draws it; before the playhead it is lit, after it the same colour dimmed. */
	const HUES: Record<Layer, [number, number, number]> = { take: [165, 0.035, 0], ambience: [295, 0.04, 0], music: [15, 0.04, -0.02], effects: [295, 0.04, 0] };
	function sweepOf(key: Layer, played: boolean, start: number, length: number, total: number) {
		const [h, c, dl] = HUES[key];
		const a = played ? 1 : 0.45;
		const colors = [0.32, 0.36, 0.40].map((l, i) => `oklch(${l + dl} ${c} ${h + i * 6} / ${a})`) as [string, string, string];
		const of = Math.max(1e-6, length / Math.max(1e-6, total));
		return { colors, at: start / Math.max(1e-6, total), of };
	}
	const pct = (seconds: number, total: number) => `${Math.max(0, Math.min(100, (seconds / Math.max(1e-6, total)) * 100))}%`;
	const db = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(1)} dB`;
	const placed = $derived(plan.effects.filter((effect) => !effect.suggested).length);
	let effectAt = $state<number | null>(null);
	const song = $derived(cut.music ?? null);
	const flow = $derived(plan.music_flow);
	const loopFrom = $derived(flow?.loop_from_s ?? (song ? +(song.duration_s / 4).toFixed(1) : 0));
	const loopTo = $derived(flow?.loop_to_s ?? (song ? +((song.duration_s * 3) / 4).toFixed(1) : 0));
	const bed = $derived(flow?.bed_db ?? -6);
	function setFlow(patch: Partial<{ loop_from_s: number; loop_to_s: number; bed_db: number }>) {
		desk.setFlow({ loop_from_s: loopFrom, loop_to_s: loopTo, bed_db: bed, ...patch });
	}
	const num = (event: Event) => Number((event.currentTarget as HTMLInputElement).value.replace('−', '-'));

	function intoDock(node: HTMLElement, host: HTMLElement | null) {
		const place = (target: HTMLElement | null) => { if (target && node.parentNode !== target) target.appendChild(node); };
		place(host);
		return { update: place, destroy: () => node.remove() };
	}

	function listKey(event: KeyboardEvent) {
		if (event.key !== '[' || event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return;
		event.preventDefault();
		cutList.toggle();
	}

	function suggest() {
		onAgent?.();
		void desk.propose();
	}
</script>

{#snippet build()}
	<button type="button" class="key go" onclick={() => void desk.build()} disabled={desk.building} title="Render the mix of this version: take audio, music, effects and the bed, auto-levelled, ducked and limited">{desk.building ? 'Building the mix…' : mix ? 'Rebuild mix' : 'Build mix'}</button>
{/snippet}

{#snippet layers(lane: LaneView)}
	{#each LAYERS as layer (layer.key)}
		<!-- Effects also carries the bed: it reads On while either layer is on, so a click never turns a muted bed back on unseen. -->
		{@const kept = layer.key === 'effects' ? { ...plan.layers.effects, mute: plan.layers.effects.mute && plan.layers.ambience.mute } : plan.layers[layer.key]}
		<!-- While a score take is heard against the cut, the Take audio lane reads Off and the lanes can't be changed: the listen edits nothing. -->
		{@const settings = audition && layer.key === 'take' ? { ...kept, mute: true } : kept}
		<div class="mrow" data-off={settings.mute ? '' : undefined}>
			<div class="mh" title={audition ? 'Muted for the score listen; back as it was when it stops' : layer.title}>
				<span class="cp lab">{layer.label}</span>
				<button type="button" class="tg" aria-pressed={!settings.mute} disabled={!!audition} onclick={() => setLane(layer.key, { mute: !settings.mute })} aria-label={`${layer.label} ${settings.mute ? 'off' : 'on'}`}>{settings.mute ? 'Off' : 'On'}</button>
				<input class="gain" type="range" min="-24" max="12" step="0.5" value={settings.gain_db} disabled={!!audition} style:--at={`${((settings.gain_db + 24) / 36) * 100}%`} oninput={(event) => setLane(layer.key, { gain_db: num(event) })} aria-label={`${layer.label} gain`} />
				<span class="code db">{db(settings.gain_db)}</span>
			</div>
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div class="ml lane" onwheel={(event) => { if (event.ctrlKey || event.metaKey || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return; event.preventDefault(); lane.scroll(event.deltaX); }} onpointerdown={(event) => { const rect = event.currentTarget.getBoundingClientRect(); lane.seek(((lane.x + event.clientX - rect.left) / (rect.width * lane.zoom)) * lane.total); }}>
				<!-- The lane's content is as wide as the picture row's zoom and scrolls with it (#134). -->
				<div class="track" style:width={`${lane.zoom * 100}%`} style:transform={`translateX(${-lane.x}px)`}>
				{#if layer.key === 'take'}
					{#each [false, true] as played (played)}
						<div class="layer" class:played style:clip-path={played ? `inset(0 ${100 - (lane.time / Math.max(1e-6, lane.total)) * 100}% 0 0)` : undefined}>
							{#each lane.clips as clip, i (i)}
								{#if clip.wave}<div class="part" style:left={pct(clip.start, lane.total)} style:width={pct(clip.length, lane.total)}><Waveform peaks={clip.wave} from={clip.in} to={clip.out} speed={clip.speed} solid sweep={sweepOf('take', played, clip.start, clip.length, lane.total)} /></div>{/if}
							{/each}
						</div>
					{/each}
				{:else if layer.key === 'music'}
					{#if heardSong && songPeaks?.length}
						<!-- A take being listened to plays straight from the cut's start, so it is drawn that way (no loop). -->
						{@const pieces = audition ? [{ from: 0, to: Math.min(heardSong.duration_s, lane.total), at_s: 0, gain_db: 0 }] : musicFlow({ song_s: heardSong.duration_s, cut_s: lane.total, beats: heardSong.beats, flow }).pieces}
						{#each [false, true] as played (played)}
							<div class="layer" class:played style:clip-path={played ? `inset(0 ${100 - (lane.time / Math.max(1e-6, lane.total)) * 100}% 0 0)` : undefined}>
								{#each pieces as piece, i (i)}
									<div class="part" class:bed={piece.gain_db < 0} style:left={pct(piece.at_s, lane.total)} style:width={pct(piece.to - piece.from, lane.total)}><Waveform peaks={songPeaks} from={piece.from} to={piece.to} solid sweep={sweepOf('music', played, piece.at_s, piece.to - piece.from, lane.total)} /></div>
								{/each}
							</div>
						{/each}
						{#each pieces.filter((piece) => piece.gain_db < 0).slice(0, 1) as piece (piece.at_s)}
							<span class="cp loop" style:left={pct(piece.at_s, lane.total)}>Loop</span>
						{/each}
					{/if}
				{:else}
					{#if plan.ambience && bedPeaks?.length}
						{@const length = bedPeaks.length / PEAKS_HZ}
						{#each [false, true] as played (played)}
							<div class="layer" class:played style:clip-path={played ? `inset(0 ${100 - (lane.time / Math.max(1e-6, lane.total)) * 100}% 0 0)` : undefined}>
								{#each Array.from({ length: Math.min(200, Math.ceil(lane.total / Math.max(0.5, length))) }, (_, n) => n) as i (i)}
									<div class="part" style:left={pct(i * length, lane.total)} style:width={pct(Math.min(length, lane.total - i * length), lane.total)}><Waveform peaks={bedPeaks} from={0} to={Math.min(length, lane.total - i * length)} solid sweep={sweepOf('effects', played, i * length, Math.min(length, lane.total - i * length), lane.total)} /></div>
								{/each}
							</div>
						{/each}
					{/if}
					<div class="fx">
						{#each plan.effects as effect (effect.effect_id)}
							<i class:suggested={effect.suggested} style:left={pct(effect.at_s, lane.total)} title={`${effect.name} · ${timecode(effect.at_s)}${effect.suggested ? ' · suggested' : ''}`}></i>
						{/each}
					</div>
				{/if}
				<b class="head" style:left={pct(lane.time, lane.total)} style:--hue={HUES[layer.key][0]}></b>
				</div>
				{#if layer.key === 'music' && audition}<span class="cp empty listen">Listening · {audition.music.name}</span>{/if}
				{#if layer.key === 'music' && !audition && stems}
					<!-- The stems are kept with the song, never lanes (#160): this mark shows them and plays either one on its own. -->
					<!-- svelte-ignore a11y_no_static_element_interactions -->
					<span class="stems" onpointerdown={(event) => event.stopPropagation()} title={stems.status === 'pending' ? 'Suno is splitting the vocals and instrumental stems' : stems.status === 'failed' ? (stems.error ?? 'Suno could not split the stems') : 'The stems kept with this song: play either on its own'}>
						{#if stems.status === 'pending'}<span class="cp">stems coming…</span>
						{:else if stems.status === 'failed'}<span class="cp">no stems</span>
						{:else}
							{#each [['vocals', 'vocals'], ['instrumental', 'instrumental']] as const as [part, label], i (part)}
								{#if i}<span class="cp">·</span>{/if}
								<button type="button" class={['stem', stemPlaying === part && 'on']} disabled={!stems[part]?.url} aria-pressed={stemPlaying === part} onclick={() => playStem(part)}>{label}</button>
							{/each}
						{/if}
					</span>
				{/if}
				{#if layer.key === 'music' && !(heardSong && songPeaks?.length)}<span class="cp empty">{heardSong ? 'Reading the song…' : 'No song · attach one in Picture'}</span>{/if}
				<!-- The bed's cue only while nothing else is drawn in the lane, so it never sits over the placed effects. -->
				{#if layer.key === 'effects' && !(plan.ambience && bedPeaks?.length) && plan.effects.length === 0}<span class="cp empty">{plan.ambience && bedReading ? 'Reading the bed…' : 'No bed'}</span>{/if}
			</div>
		</div>
	{/each}

{/snippet}

{#snippet bedPart()}
		<span class="fd cp">Bed</span>
		<span class="t">{plan.ambience?.name ?? 'None'}</span>
		{#if plan.ambience}<button type="button" class="key" onclick={() => desk.removeAmbience()}>Remove</button>{/if}
		<label class="key file" title="One ambience bed, looped under the whole cut">Choose bed<input type="file" accept="audio/*" onchange={(event) => { void desk.setAmbience(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} /></label>
{/snippet}

{#snippet musicLine()}
	<div class="ln">
		<span class="cp lab">Music</span>
		{#if song}
			<span class="t" title={`${song.name} · ${song.bpm} BPM · ${song.duration_s.toFixed(1)}s`}>{song.name} · {song.bpm} BPM</span>
			<label class="fd cp" title="When the cut runs longer than the song, these bars repeat quietly and the song's own ending lands on the last frame. Shots are never trimmed to the song.">Loop from<input class="num" type="text" inputmode="decimal" value={loopFrom.toFixed(1)} onchange={(event) => setFlow({ loop_from_s: num(event) })} aria-label="Loop from, seconds" /></label>
			<label class="fd cp">To<input class="num" type="text" inputmode="decimal" value={loopTo.toFixed(1)} onchange={(event) => setFlow({ loop_to_s: num(event) })} aria-label="Loop to, seconds" /></label>
			<label class="fd cp">Loop level<input class="num" type="text" inputmode="decimal" value={String(bed)} onchange={(event) => setFlow({ bed_db: num(event) })} aria-label="Loop level, dB" /></label>
			{#if flow}<button type="button" class="key" onclick={() => desk.setFlow(undefined)}>Default</button>{/if}
		{:else}
			<span class="t dim">No song on this cut: attach one in Picture</span>
		{/if}
	</div>
{/snippet}

{#snippet fxLine(lane: LaneView)}
	<div class="ln">
		<span class="cp lab">Effects</span>
		<span class="t">{placed} placed{desk.suggested.length ? ` · ${desk.suggested.length} suggested` : ''}</span>
		<label class="fd cp">Add at<input class="num" type="text" inputmode="decimal" value={(effectAt ?? lane.time).toFixed(2)} onchange={(event) => (effectAt = Math.max(0, num(event)))} aria-label="Add the effect at, seconds" /></label>
		<label class="key file">Choose file<input type="file" accept="audio/*" onchange={(event) => { void desk.addEffect(event.currentTarget.files?.[0], effectAt ?? lane.time); event.currentTarget.value = ''; }} /></label>
		{@render bedPart()}
		<button type="button" class="key agent" onclick={suggest} disabled={desk.proposing} title="The Agent picks hits, whooshes and risers from your effects folder for the cuts and impacts in this version; each lands as a suggestion you keep or remove. Generating new ones always asks first, with the price.">{desk.proposing ? 'Listening…' : 'Suggest effects'}</button>
	</div>
{/snippet}

{#snippet autoLine()}
	<div class="ln">
		<span class="cp lab">Auto-mix</span>
		<label class="fd cp">Crossfade ms<input class="num" type="text" inputmode="numeric" value={String(Math.round(plan.crossfade_s * 1000))} onchange={(event) => desk.setMix({ crossfade_s: Math.min(1, Math.max(0, num(event) / 1000)) })} aria-label="Crossfade, milliseconds" /></label>
		<label class="fd cp">Duck music dB<input class="num" type="text" inputmode="numeric" value={String(plan.duck_db)} onchange={(event) => desk.setMix({ duck_db: Math.min(0, Math.max(-40, num(event))) })} aria-label="Duck music, dB" /></label>
		<label class="fd cp">Limiter dBFS<input class="num" type="text" inputmode="decimal" value={String(plan.limiter_db)} onchange={(event) => desk.setMix({ limiter_db: Math.min(0, Math.max(-12, num(event))) })} aria-label="Limiter, dBFS" /></label>
	</div>
{/snippet}

{#snippet settings(lane: LaneView)}
	<div class="lines">
		{@render musicLine()}
		{@render fxLine(lane)}
		{@render autoLine()}
		{#if desk.error}<p class="said" role="alert">{desk.error}</p>{/if}
	</div>
{/snippet}

{#snippet listToggle()}
	<button type="button" class="side-key" aria-pressed={!cutList.hidden} onclick={() => cutList.toggle()} aria-label={cutList.hidden ? 'Show the cuts list' : 'Hide the cuts list'} title={cutList.hidden ? 'Show the cuts list  [' : 'Hide the cuts list  ['}>
		<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" /><path d="M6 2.75v10.5" />{#if !cutList.hidden}<path d="M3.6 6h.8M3.6 8h.8M3.6 10h.8" stroke-linecap="round" />{/if}</svg>
	</button>
{/snippet}

<svelte:window onkeydown={listKey} />

<!-- The score line sits where Picture's does, so the viewer under it never moves between the steps (#134). -->
<div class="scorestrip" style:--drop-top={`${dropTop}px`}>
	<SunoConnect onstatus={(status) => { canScore = status.state === 'connected' && status.can_score !== false; downloadCredits = status.state === 'connected' ? status.account.download_credits ?? null : null; }} />
	<button type="button" class="key" bind:this={scoreButton} aria-haspopup="dialog" aria-expanded={scoring} onclick={() => (scoring = !scoring)} title="GHOSTSUNO's prompt from this cut, then two score takes from Suno at the price shown">{project.production.score_request?.status === 'making' ? 'Score takes…' : 'Score takes'}</button>
	<!-- Build mix sits beside Score takes (operator, 2026-12-02), not in the player's top-right corner by the side buttons. -->
	{@render build()}
	<!-- The panel drops out of the Score line with the Agent drop's joined shape and glass (#160): lined up with the button's
	     right end, it opens into the room on the left, and only past the line's start does it reach right. -->
	{#if !phone}
		<JoinedDropdown bind:open={scoring} trigger={scoreButton} width={560} align="end" label={`Score takes for ${cut.name}`} role="dialog">
			{#if scoring}{@render scorePanel()}{/if}
		</JoinedDropdown>
	{/if}
</div>
{#if phone && scoring}<div class="scorepanel">{@render scorePanel()}</div>{/if}
<audio bind:this={stemAudio} preload="none" onpause={() => (stemPlaying = null)} onended={() => (stemPlaying = null)}></audio>

{#snippet scorePanel()}
	<ScorePanel {project} {cut} {canScore} {downloadCredits} {onUpdated} listening={audition?.clip_id ?? null} onlisten={(take) => (audition = take)} ondownloadcredits={(left) => (downloadCredits = left)} onused={() => { audition = null; scoring = false; }} onclose={() => { audition = null; scoring = false; }} />
{/snippet}

{#key `${cut.cut_id}:${version}:${mixUrl ?? ''}`}
	<SequencePlayer {project} {onUpdated} source={{ kind: 'cut', cutId: cut.cut_id, version, mixUrl }} inline lanes="mix" levels={{ take: plan.layers.take, music: plan.layers.music }} audition={audition?.music ?? null} onauditionend={() => (audition = null)} facts={`${facts}${desk.saving ? ' · saving…' : ''}`} below={layers} side={settings} lead={listToggle} />
{/key}

{#if detailsHost}
	<div class="details" role="group" aria-label="Sound details" use:intoDock={detailsHost}>
		<section>
			<p class="cp">Mix · v{version}</p>
			{#if mix}
				<p class="code">Built {new Date(mix.built_at).toLocaleString()}</p>
				{#each mix.report as line, i (i)}<p class="line" title={line}>{line}</p>{/each}
			{:else}
				<p class="hint">Not built yet. Build it to hear it with the picture and to deliver.</p>
			{/if}
		</section>
		<section>
			<p class="cp">Effects · {plan.effects.length}</p>
			{#if !plan.effects.length}<p class="hint">None placed. Choose a file, or ask the Agent to suggest some.</p>{/if}
			{#each plan.effects as effect (effect.effect_id)}
				<div class="effect" class:suggested={effect.suggested}>
					<span class="name" title={effect.note ?? effect.name}>{effect.name}</span>
					<span class="row">
						<label class="fd cp">At<input class="num" type="text" inputmode="decimal" value={effect.at_s.toFixed(2)} onchange={(event) => desk.setEffect(effect.effect_id, { at_s: Math.max(0, num(event)) })} aria-label={`${effect.name}: at, seconds`} /></label>
						<label class="fd cp">Gain<input class="num" type="text" inputmode="decimal" value={String(effect.gain_db)} onchange={(event) => desk.setEffect(effect.effect_id, { gain_db: Math.min(12, Math.max(-24, num(event))) })} aria-label={`${effect.name}: gain, dB`} /></label>
						{#if effect.suggested}<button type="button" class="key agent" onclick={() => desk.keepEffect(effect.effect_id)}>Keep</button>{/if}
						<button type="button" class="key" onclick={() => desk.removeEffect(effect.effect_id)}>Remove</button>
					</span>
				</div>
			{/each}
			{#if desk.suggested.length}<p class="hint">Suggested effects stay out of the mix until you keep them.</p>{/if}
		</section>
	</div>
{/if}

<style>
	.code { color: var(--color-ink-3); font: 10.5px var(--font-mono); letter-spacing: 0.01em; white-space: nowrap; }
	/* A sound lane grows into the room the step has left (#134), between its own height and 68px, below the picture lane. */
	.mrow { display: flex; min-height: var(--lane-h, 22px); max-height: 68px; flex: 1 1 var(--lane-h, 22px); flex-wrap: wrap; align-items: stretch; gap: 3px 10px; }
	.mrow > .mh { align-self: center; }
	/* A lane's header (#134, operator): its name on top, then On, the fader and the level under it, so the column is narrow
	   and the lanes start further left. */
	.mrow[data-off] .lane { opacity: 0.35; }
	.mh { display: grid; min-width: 0; flex: 0 0 var(--head, 148px); grid-template-columns: auto minmax(36px, 1fr) auto; align-items: center; gap: 3px 6px; }
	.mh .lab { grid-column: 1 / -1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-ink-3); }
	.mh .db { min-width: 48px; color: var(--color-ink); }
	.ml { position: relative; min-width: 0; flex: 1 1 320px; }
	/* The lane's own dark well, as in project-stack-structure: a little lighter at the edges than through the middle. */
	.lane { height: auto; min-height: var(--lane-h, 22px); overflow: hidden; border-radius: 4px; background: linear-gradient(oklch(.165 .002 70), oklch(.13 .002 70) 50%, oklch(.165 .002 70)); cursor: ew-resize; touch-action: none; }
	.track { position: absolute; top: 0; bottom: 0; left: 0; will-change: transform; }
	.layer { position: absolute; inset: 0; pointer-events: none; }
	.part { position: absolute; top: 0; bottom: 0; }
	.part.bed { opacity: 0.55; }
	.loop { position: absolute; top: 50%; padding-left: 4px; transform: translateY(-50%); color: var(--color-ink-2); pointer-events: none; }
	.empty { position: absolute; top: 50%; left: 8px; transform: translateY(-50%); color: var(--color-ink-3); pointer-events: none; }
	.empty.listen { top: 2px; transform: none; color: var(--color-ink-2); }
	.fx { position: absolute; inset: 0; pointer-events: none; }
	.fx i { position: absolute; top: 4px; bottom: 4px; width: 6px; margin-left: -1px; background: var(--color-graphite-500); }
	.fx i.suggested { background: #6d5bd0; }
	/* The playhead in each lane is the lane's own colour at half strength, screened over the wave: it reads strongly over sound and faintly over silence, like a scan (operator, 2026-12-02; was a white bar). */
	.head { position: absolute; top: -2px; bottom: -2px; z-index: 2; width: 3px; margin-left: -1px; background: oklch(.8 .13 var(--hue) / .5); mix-blend-mode: screen; pointer-events: none; }
	/* A slider is a tall rectangle on a fine groove (DESIGN.md rule 8). */
	.gain { width: 100%; min-width: 36px; height: 22px; margin: 0; appearance: none; -webkit-appearance: none; background: linear-gradient(var(--color-graphite-400), var(--color-graphite-400)) 0 50% / var(--at) 3px no-repeat, linear-gradient(oklch(.274 .004 70), oklch(.274 .004 70)) 0 50% / 100% 3px no-repeat; cursor: ew-resize; }
	.gain::-webkit-slider-thumb { width: 2px; height: 13px; appearance: none; -webkit-appearance: none; border-radius: 0; background: oklch(.952 .004 70); }
	.gain::-moz-range-thumb { width: 2px; height: 13px; border: 0; border-radius: 0; background: oklch(.952 .004 70); }
	.gain:focus-visible { outline: 2px solid var(--color-teal); outline-offset: 1px; }
	.lines { display: flex; flex: none; flex-direction: column; padding: 8px 0 6px; }
	.ln { display: flex; min-height: 24px; flex-wrap: wrap; align-items: center; gap: 3px 10px; }
	.ln .lab { width: var(--head, 78px); flex: none; color: var(--color-ink-3); }
	/* Positioned and stacked over the viewer, so the joined drop (a direct child) draws from the button over the picture. */
	.scorestrip { position: relative; z-index: 30; display: flex; min-height: 30px; flex: none; flex-wrap: wrap; box-sizing: border-box; align-items: center; padding: 8px 14px 2px; --head: auto; --ln-h: 20px; }
	.scorestrip :global(.ln) { min-width: 0; flex-wrap: nowrap; }
	.scorestrip { gap: 4px 10px; }
	/* A phone (#160): the panel sits under the Score line in the page, in the joined drop's tone, so the line and its keys stay in view. */
	.scorepanel { flex: none; margin: 4px 12px 8px; border-radius: var(--joined-radius); background: var(--joined-tone); }
	.scorestrip :global(.drop > .content) { max-height: calc(100dvh - var(--drop-top, 160px) - 12px); }
	.stems { position: absolute; top: 2px; right: 4px; z-index: 3; display: inline-flex; align-items: center; gap: 3px; border-radius: 4px; background: rgb(0 0 0 / 0.55); padding: 1px 5px; font-size: 10.5px; }
	.stem { border: 0; background: none; padding: 0 1px; color: var(--color-ink-2); font: inherit; cursor: pointer; }
	.stem:hover, .stem.on { color: var(--color-ink); }
	.stem.on { text-decoration: underline; text-underline-offset: 2px; }
	.stem:disabled { color: var(--color-ink-3); cursor: default; }
	.stem:focus-visible { outline: 2px solid var(--color-teal); outline-offset: 1px; }
	.side-key { display: inline-flex; width: 24px; height: 20px; flex: none; align-items: center; justify-content: center; margin-right: 2px; border: 0; border-radius: 5px; background: var(--color-control); padding: 0; color: var(--color-ink-2); cursor: pointer; }
	.side-key:hover { background: oklch(.26 .0039 70); color: var(--color-ink); }
	.side-key[aria-pressed='false'] { background: color-mix(in oklch, var(--color-teal) 22%, var(--color-control)); color: var(--color-ink); }
	.side-key:focus-visible { outline: 2px solid var(--color-teal); outline-offset: 1px; }
	@media (max-width: 767px) { .side-key { display: none; } }
	.ln .t { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-ink); }
	.ln .t.dim { color: var(--color-ink-3); }
	.fd { display: inline-flex; align-items: center; gap: 6px; color: var(--color-ink-3); }
	.num { width: 46px; height: 20px; box-sizing: border-box; border: 0; border-radius: 5px; background: var(--color-raised); padding: 0 6px; color: var(--color-ink); font: 10.5px var(--font-mono); text-align: right; outline: none; }
	.num:focus { background: var(--color-control); }
	.file { position: relative; overflow: hidden; }
	.file input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
	.key.agent { background: var(--color-agent-purple-deep); color: #ddd6fe; }
	.said { margin: 4px 0 0; color: #ff7a6b; font: 10.5px var(--font-mono); }
	.details { display: flex; flex-direction: column; gap: 14px; padding: 12px 8px 10px; color: var(--color-ink-2); font: 12.5px/1.35 var(--font-sans); }
	.details section { display: flex; min-width: 0; flex-direction: column; gap: 3px; }
	.details p { margin: 0; padding: 0 6px; }
	.details .cp { color: var(--color-ink-3); }
	.details .line { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-ink-2); font-size: 12px; }
	.details .hint { color: var(--color-ink-3); font-size: 12px; line-height: 1.5; }
	.effect { display: flex; flex-direction: column; gap: 3px; border-radius: 5px; padding: 4px 6px; }
	.effect.suggested { background: var(--color-agent-surface); }
	.effect .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-ink); }
	.effect .row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
	@media (pointer: coarse) { .num { height: 36px; } }
	/* A phone: the name and its fader on one line, the lane under it at its own height. */
	@media (max-width: 767px) { .mrow { max-height: none; flex: none !important; } .lane { height: var(--lane-h, 22px); } }

</style>

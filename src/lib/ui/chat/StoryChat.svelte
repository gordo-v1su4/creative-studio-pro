<script lang="ts">
	import { tick } from 'svelte';
	import { Chat } from '@ai-sdk/svelte';
	import { DefaultChatTransport } from 'ai';
	import { isDriftQuestion } from '$lib/domain/drift';
	import { screenNow } from '$lib/ui/screen-now.svelte';
	import { SERIES_MADE_FOLLOW_UP, seriesUsedFollowUp, isStoryCard, writeInOrder, type StoryCard, type StoryCardWrite } from '$lib/domain/story-card';
	import { isLoglinesCard, type LoglinesCard as Loglines } from '$lib/domain/logline-card';
	import type { Project } from '$lib/domain/schemas';
	import { ui } from '$lib/ui/app-state.svelte';
	import NotionWriteCard from './NotionWriteCard.svelte';
	import LoglinesCard from './LoglinesCard.svelte';
	import ReviewNotes from './ReviewNotes.svelte';
	import { answerNote, isStoryReview, takeNoteAsk, type ReviewNote, type StoryReview } from '$lib/domain/story-review';
	import VerdictCard from './VerdictCard.svelte';
	import CutCard from './CutCard.svelte';
	import { storyLive } from './story-live.svelte';
	import { onPage, pageNote } from '$lib/domain/story-live';
	import { chatMarkdown } from '$lib/domain/chat-markdown';
	import { isVerdictCard } from '$lib/domain/live-watch';
	import { isCutCard } from '$lib/domain/live-look';
	import ThinkingLine from './ThinkingLine.svelte';
	import { agentActivity } from '$lib/domain/agent-activity';
	import { liveChat } from './live-chat.svelte';
	import ListenMeter from './ListenMeter.svelte';

	/**
	 * The Agent's Story mode (V1S-282): a streamed chat on the Vercel AI SDK that runs the story-interview
	 * skill (idea → three directions → Save the Cat season and TV-episode acts, at most three rounds), reading
	 * the connected Notion series through a tool whose results show inline. V1S-324: it can also write story
	 * beats, episode outlines and this episode's scenes into Notion. V1S-569 (ADR 0014): each write lands as a card;
	 * nothing reaches Notion until the operator clicks "Write to Notion" (or "Write all", in order, stopping at the
	 * first failure). A written card keeps its page link in the message itself.
	 */
	/** `onDrift`: "what's out of step?" runs the drift check (Drift 03) instead of going to the model. */
	/** `onDriftWords`: "add all six" answers the drift message's items (Drift 10); true when the words were that. */
	/** `active`: the Agent panel is open, so an empty thread may be opened (the dropped panel stays mounted while closed). */
	let { projectId, onDrift, onDriftWords, active = true }: { projectId: string; onDrift?: () => void; onDriftWords?: (text: string) => boolean; active?: boolean } = $props();
	// Live chat 2 (#89): the project's saved conversation loads into the chat, and each send names its thread.
	let threadId = $state<string | null>(null);
	const chat = $derived(new Chat({ transport: new DefaultChatTransport({ api: `/api/projects/${projectId}/agent/chat`, body: () => ({ thread_id: threadId, screen: screenNow.payload() }) }) }));
	let input = $state('');
	let loadError = $state<string | null>(null);
	/** Only the newest load may replace the messages: an older reply arriving late would drop newer turns. */
	let loads = 0;

	async function loadThread(method: 'GET' | 'POST') {
		const target = chat;
		const load = ++loads;
		const response = await fetch(`/api/projects/${projectId}/agent/chat/thread`, { method }).catch(() => null);
		const result = (await response?.json().catch(() => null)) as { ok: boolean; data?: { thread: { thread_id: string; turns: typeof target.messages } }; error?: { message: string } } | null;
		if (target !== chat || load !== loads) return;
		if (!result?.ok || !result.data) { loadError = result?.error?.message ?? 'The saved chat could not be loaded'; return; }
		loadError = null;
		threadId = result.data.thread.thread_id;
		target.messages = result.data.thread.turns;
		// An empty thread (a first chat, or New chat) opens with the Agent's summary and "What do you want to work on?".
		empty = !result.data.thread.turns.length;
		// Live chat 7 (#94): once the turns are on screen, the voice may say a delegated result is up.
		await tick();
		liveChat.shown(projectId, target.messages.map((message) => message.id));
		loaded = true;
	}
	let loaded = $state(false);
	/** Writing the opening (the model can take a while): shows a thinking line, and keeps sends waiting. */
	let opening = $state(false);
	/** The thread on screen has no turns yet; it is opened once the panel is open. */
	let empty = $state(false);
	$effect(() => { if (active && empty && loaded && !opening) { empty = false; void openThread(chat, loads); } });
	async function openThread(target: typeof chat, load: number) {
		opening = true;
		const response = await fetch(`/api/projects/${projectId}/agent/chat/opening`, {
			method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ thread_id: threadId, screen: screenNow.payload() })
		}).catch(() => null);
		const result = (await response?.json().catch(() => null)) as { ok: boolean; data?: { thread: { thread_id: string; turns: typeof target.messages } } } | null;
		opening = false;
		// Only if nothing newer replaced this thread, and nothing was sent while the opening was written.
		if (target !== chat || load !== loads || !result?.ok || !result.data || target.messages.length) return;
		target.messages = result.data.thread.turns;
	}
	/** The next things offered on "I don't know" (newest reply only): a click sends that line. */
	const suggestions = $derived.by(() => {
		const last = chat.messages.at(-1);
		return !busy && last?.role === 'assistant' ? ((last.metadata as { suggestions?: string[] } | undefined)?.suggestions ?? []) : [];
	});
	function pick(line: string) { if (!busy) void chat.sendMessage({ text: line }); }
	// Live chat 5 (V1S-570): "Build the story" after a pick sends its first message here, once the saved chat is in.
	$effect(() => {
		const ask = ui.storyAsk;
		if (!loaded || ask?.projectId !== projectId || busy) return;
		ui.storyAsk = null;
		void chat.sendMessage({ text: ask.text });
	});
	$effect(() => { void chat; threadId = null; loaded = false; void loadThread('GET'); });
	// Another project's chat replaces this one: the old one's reply (and the model's tool loop behind it) stops.
	let previousChat: typeof chat | null = null;
	$effect(() => { const current = chat; if (previousChat && previousChat !== current) void previousChat.stop(); previousChat = current; });
	// Live chat 7: which thread is on screen, so a delegated turn goes where the operator can see it. The project and
	// thread are taken now, so closing tells the call about the project that was shown, not the one opened next.
	$effect(() => { const shownId = projectId; liveChat.showing(shownId, threadId); return () => liveChat.showing(shownId, null); });
	function newChat() { if (!busy) void loadThread('POST'); }
	// Live chat (#93): spoken turns are saved on the server as they're said; reload the thread to show them, only
	// when a save happened since the last reload (a typed reply ending is not one: its own save may still be on the
	// way), and not mid-reply, so a streaming answer isn't replaced; a save made meanwhile reloads once it ends.
	let seenSaves = liveChat.savedTurns;
	$effect(() => {
		const saves = liveChat.savedTurns;
		if (saves > seenSaves && liveChat.projectId === projectId && !busy) { seenSaves = saves; void loadThread('GET'); }
	});
	const busy = $derived(chat.status === 'submitted' || chat.status === 'streaming');
	// Live chat 5: from a send until reply text streams, the Agent says it is working (and which tool it is in).
	const activity = $derived(agentActivity(chat.messages, chat.status));
	$effect(() => { ui.chatWorking = busy; return () => { ui.chatWorking = false; }; });

	function send() {
		const text = input.trim();
		if (!text || busy) return;
		input = '';
		if (onDrift && isDriftQuestion(text)) return onDrift();
		if (onDriftWords?.(text)) return;
		void chat.sendMessage({ text });
	}
	const toolLabel = (type: string) => type.replace(/^tool-/, '').replaceAll('_', ' ');
	// Who said it, and when (operator, 2026-12-03): "You said · 5:42 PM", "Agent said · …". The time is the server's
	// stamp on each saved turn; a typed turn not reloaded yet has none and shows no time.
	const whoSaid = (message: { role: string; metadata?: unknown }) => {
		const meta = (message.metadata ?? {}) as { spoken?: boolean; at?: string };
		const who = message.role === 'user' ? 'You' : 'Agent';
		const at = meta.at ? new Date(meta.at) : null;
		const time = at && !Number.isNaN(at.getTime()) ? at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
		return { label: meta.spoken ? `${who} said` : who, time };
	};
	const isWrite = (type: string) => type.startsWith('tool-write_');
	type Written = Extract<StoryCardWrite, { ok: true }>;
	type CardOutput = StoryCard & { written?: Written };
	type CardPart = { type: string; toolCallId: string; input?: unknown; output: CardOutput };
	const isLoglinesPart = (part: { type: string }): part is { type: string; output: Loglines } => isLoglinesCard((part as { output?: unknown }).output);
	const isCardPart = (part: { type: string }): part is CardPart & typeof part => isWrite(part.type) && isStoryCard((part as { output?: unknown }).output);
	const cards = $derived(chat.messages.flatMap((message) => message.parts).filter(isCardPart) as CardPart[]);
	const unwritten = $derived(cards.filter((part) => !part.output.written));
	let writing = $state<Record<string, boolean>>({});
	let failures = $state<Record<string, string>>({});
	let writingAll = $state(false);
	const anyWriting = $derived(Object.values(writing).some(Boolean));

	/** What one write needs: the card, the input it was made from, and where its result is kept. */
	type WriteTarget = { id: string; output: CardOutput; input: unknown; save: (output: CardOutput) => void };
	const partTarget = (part: CardPart): WriteTarget => ({ id: part.toolCallId, output: part.output, input: part.input, save: (output) => { part.output = output; } });

	/** One card's write, through the write route. The page link is kept on the card's own output. */
	async function writeCard(target: WriteTarget, choice?: 'use' | 'new'): Promise<StoryCardWrite> {
		const part = { output: target.output };
		const existing = part.output.existing;
		// A show already in Notion waits for its own choice; "Write all" never picks for it.
		if (existing && !choice) return { ok: false, error: 'Pick Use it or Make a new one on the series card' };
		const use = existing && choice === 'use' ? { root_id: existing.root_id, title: existing.title } : undefined;
		const id = target.id;
		writing[id] = true;
		delete failures[id];
		let result: StoryCardWrite;
		try {
			const response = await fetch(`/api/projects/${projectId}/agent/chat/write`, {
				method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tool: part.output.tool, input: target.input, ...(use ? { use } : {}) })
			});
			result = (await response.json().catch(() => null)) ?? { ok: false, error: `The write failed (${response.status})` };
		} catch (error) {
			result = { ok: false, error: error instanceof Error ? error.message : 'The write failed' };
		}
		writing[id] = false;
		if (result.ok) {
			const { project, ...written } = result as typeof result & { project?: Project };
			part.output = { ...part.output, written };
			target.save(part.output);
			// The series is made and this project is its Episode 1: the page takes the linked project, and the chat goes on.
			if (part.output.tool === 'write_series') {
				if (project) ui.adoptIfOpen(project);
				void chat.sendMessage({ text: use ? seriesUsedFollowUp(use.title) : SERIES_MADE_FOLLOW_UP });
			}
		} else failures[id] = result.error;
		return result;
	}
	async function writeAll() {
		writingAll = true;
		await writeInOrder(unwritten.filter((part) => !writing[part.toolCallId] && !part.output.existing), (part) => writeCard(partTarget(part)));
		writingAll = false;
	}

	// Live chat 11 (V1S-576): proposals go on the Story page; the chat keeps one line per reply. The page and the
	// folded chat's dock borrow this chat's writes and sends.
	const onPagePart = (part: { type: string }) => isCardPart(part) && onPage(part.output);
	/** The reply's one line, drawn at its first page card; the rest of its page cards draw nothing here. */
	const noteFor = (message: { parts: Array<{ type: string }> }, index: number) => {
		const first = message.parts.findIndex(onPagePart);
		return first === index ? pageNote(message.parts.filter(onPagePart).map((part) => (part as CardPart).output)) : null;
	};
	$effect(() => {
		storyLive.projectId = projectId;
		storyLive.items = cards.filter((part) => onPage(part.output)).map((part) => ({ id: part.toolCallId, card: part.output, writing: !!writing[part.toolCallId], error: failures[part.toolCallId] }));
		const last = chat.messages.findLast((message) => message.role === 'assistant');
		const landed = last?.parts.filter(onPagePart) ?? [];
		const said = last?.parts.findLast((part) => part.type === 'text') as { text?: string } | undefined;
		storyLive.lineKind = landed.length ? 'page' : 'said';
		storyLive.line = landed.length ? pageNote(landed.map((part) => (part as CardPart).output)) : said?.text?.replace(/[*_`#>]/g, '').split('\n').find((row) => row.trim())?.trim() ?? null;
		storyLive.activity = activity;
		storyLive.busy = busy || writingAll;
	});
	$effect(() => {
		storyLive.write = (id) => { const part = cards.find((entry) => entry.toolCallId === id); if (part && !busy) void writeCard(partTarget(part)); };
		storyLive.writeAll = () => { if (!busy) void writeAll(); };
		storyLive.send = (text) => { if (!busy) void chat.sendMessage({ text }); };
		return () => { storyLive.write = storyLive.writeAll = storyLive.send = null; };
	});
	function showOnPage() { ui.openStory?.(); storyLive.folded = true; ui.chatOpen = false; }

	// Live chat 12 (V1S-577): the story review. A note's answer and its card's write are kept on the review itself.
	type ReviewPart = { type: string; toolCallId: string; output: StoryReview };
	const isReviewPart = (part: { type: string }): part is ReviewPart & typeof part => part.type === 'tool-review_story' && isStoryReview((part as { output?: unknown }).output);
	function answer(part: ReviewPart, note: ReviewNote, choice: 'taken' | 'skipped') {
		part.output = answerNote(part.output, note.id, choice);
		// A note with no card yet: the Agent drafts it as one.
		if (choice === 'taken' && !note.card && !busy) void chat.sendMessage({ text: takeNoteAsk(note) });
	}
	const noteTarget = (part: ReviewPart, note: ReviewNote): WriteTarget => ({
		id: `${part.toolCallId}:${note.id}`, output: note.card as CardOutput, input: note.change?.input,
		save: (card) => { part.output = { ...part.output, notes: part.output.notes.map((entry) => (entry.id === note.id ? { ...entry, card } : entry)) }; }
	});
</script>

<div class="story-chat">
	<div class="bar">
		<button type="button" class="key" onclick={newChat} disabled={busy || chat.messages.length === 0} title="Start a fresh thread; this one stays saved">New chat</button>
	</div>
	<div class="log" aria-live="polite">
		{#if chat.messages.length === 0 && opening}
			<ThinkingLine label="Looking over the project" />
		{:else if chat.messages.length === 0}
			<p class="hint">Tell me the idea in a sentence or two. I'll offer three directions, fill the season (Save the Cat) and the episode acts, and only ask about real gaps — three rounds at most.</p>
		{/if}
		{#each chat.messages as message (message.id)}
			<div class={['msg', message.role, (message.metadata as { spoken?: boolean } | undefined)?.spoken && 'spoken']}>
				{#if message.parts.some((part) => part.type === 'text')}{@const who = whoSaid(message)}<p class="who">{who.label}{#if who.time}<span class="at"> · {who.time}</span>{/if}</p>{/if}
				{#each message.parts as part, i (i)}
					{#if part.type === 'text'}
						{#if message.role === 'assistant'}
							<!-- eslint-disable-next-line svelte/no-at-html-tags -- escaped first: chatMarkdown never passes HTML through -->
							<div class="text md">{@html chatMarkdown(part.text)}</div>
						{:else}
							<p class="text">{part.text}</p>
						{/if}
					{:else if part.type === 'data-verdict' && isVerdictCard((part as { data?: unknown }).data)}
						<VerdictCard card={(part as { data: import('$lib/domain/live-watch').VerdictCard }).data} />
					{:else if part.type === 'data-cut' && isCutCard((part as { data?: unknown }).data)}
						<CutCard card={(part as { data: import('$lib/domain/live-look').CutCard }).data} />
					{:else if isLoglinesPart(part)}
						<LoglinesCard card={part.output} />
					{:else if part.type === 'tool-pitch_loglines'}
						<p class="write"><span>Pitching loglines…</span></p>
					{:else if onPagePart(part)}
						{@const note = noteFor(message, i)}
						{#if note}<p class="on-page"><span class="chrome">On the page</span><span class="what">{note}</span><button type="button" class="key" onclick={showOnPage}>Show</button></p>{/if}
					{:else if isCardPart(part)}
						<NotionWriteCard card={part.output} written={part.output.written} error={failures[part.toolCallId]} writing={!!writing[part.toolCallId]} disabled={busy || writingAll} onWrite={(choice) => void writeCard(partTarget(part), choice)} />
					{:else if isReviewPart(part)}
						<ReviewNotes review={part.output} disabled={busy} onAnswer={(note, choice) => answer(part, note, choice)}>
							{#snippet card(note)}
								{@const target = noteTarget(part, note)}
								<NotionWriteCard card={target.output} written={target.output.written} error={failures[target.id]} writing={!!writing[target.id]} disabled={busy || writingAll} onWrite={() => void writeCard(target)} />
							{/snippet}
						</ReviewNotes>
					{:else if isWrite(part.type)}
						{@const toolPart = part as { type: string; output?: unknown }}
						{@const out = toolPart.output as { ok?: boolean; error?: string } | undefined}
						<p class={['write', out && 'refused']}>
							{#if !out}
								<span>Drafting {toolLabel(toolPart.type).replace(/^write /, '')}…</span>
							{:else}
								<span>Can't write that: {out.error ?? 'no card came back'}</span>
							{/if}
						</p>
					{:else if part.type.startsWith('tool-')}
						{@const toolPart = part as { type: string; state?: string; output?: unknown }}
						<details class="tool">
							<summary>{toolLabel(toolPart.type)} · {toolPart.state === 'output-available' ? 'read' : toolPart.state === 'output-error' ? 'failed' : 'reading…'}</summary>
							{#if toolPart.output}<pre>{JSON.stringify(toolPart.output, null, 2).slice(0, 4000)}</pre>{/if}
						</details>
					{/if}
				{/each}
			</div>
		{/each}
		{#if suggestions.length}
			<div class="picks" role="group" aria-label="Next things to work on">
				{#each suggestions as line (line)}<button type="button" onclick={() => pick(line)}>{line}</button>{/each}
			</div>
		{/if}
		{#if activity}<ThinkingLine label={activity} />{/if}
		{#if chat.error}<p class="error" role="alert">{chat.error.message}</p>{/if}
		{#if loadError}<p class="error" role="alert">{loadError}</p>{/if}
	</div>
	{#if unwritten.filter((part) => !onPage(part.output)).length > 1}
		<div class="write-all">
			<span>{unwritten.length} cards to write</span>
			<button type="button" class="key go" disabled={busy || writingAll || anyWriting} onclick={() => void writeAll()}>{writingAll ? 'Writing…' : 'Write all'}</button>
		</div>
	{/if}
	<form class="composer" onsubmit={(event) => { event.preventDefault(); send(); }}>
		{#if liveChat.state === 'on' && liveChat.mic}<ListenMeter stream={liveChat.mic} />{/if}
		<textarea bind:value={input} rows="1" placeholder="Your idea, or an answer…" aria-label="Message the Agent" onkeydown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send(); } }}></textarea>
		{#if busy}
			<button type="button" class="key" onclick={() => void chat.stop()}>Stop</button>
		{:else}
			<button type="submit" class="key accent" disabled={!input.trim()}>Send</button>
		{/if}
	</form>
</div>

<style>
	.story-chat { display: grid; grid-template-rows: auto minmax(0, 1fr) auto auto; gap: 8px; height: 100%; min-height: 0; }
	.bar { display: flex; justify-content: flex-end; }
	.log { display: grid; grid-template-columns: minmax(0, 1fr); align-content: start; gap: 12px; overflow-y: auto; padding-right: 4px; scrollbar-color: oklch(.271 .004 70) transparent; }
	.hint { color: var(--color-ink-3); font-size: 12px; line-height: 1.6; }
	.msg { display: grid; min-width: 0; gap: 6px; }
	.msg.user .text { justify-self: end; max-width: 85%; border-radius: 9px; background: var(--color-control); padding: 4px 9px; color: var(--color-ink); }
	.msg.assistant .text { color: oklch(.835 .004 70); }
	.who { color: var(--color-ink-3); font: 9.5px var(--font-mono); letter-spacing: 0.11em; text-transform: uppercase; }
	.msg.user .who { justify-self: end; }
	.who .at { letter-spacing: 0.04em; text-transform: none; opacity: .8; }
	.text { font-size: 12.5px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
	.text.md { display: grid; gap: 6px; white-space: normal; }
	.md :global(strong), .md :global(.h) { color: var(--color-ink); font-weight: 400; }
	.md :global(code) { border-radius: 4px; background: var(--color-raised); padding: 0 4px; font: 11.5px var(--font-mono); }
	.md :global(ul), .md :global(ol) { display: grid; gap: 2px; padding-left: 18px; }
	.md :global(ul) { list-style: disc; }
	.md :global(ol) { list-style: decimal; }
	.on-page { display: flex; align-items: center; gap: 8px; min-width: 0; border-radius: 7px; background: oklch(.27 .06 290 / .38); padding: 3px 3px 3px 9px; color: #d8cffc; font-size: 12px; }
	.on-page .chrome { flex: none; opacity: .75; font: 9.5px var(--font-mono); letter-spacing: 0.11em; text-transform: uppercase; white-space: nowrap; }
	.on-page .what { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.tool { color: var(--color-ink-3); font-size: 11px; }
	.tool summary { cursor: pointer; font: 9.5px var(--font-mono); letter-spacing: 0.11em; text-transform: uppercase; }
	.tool pre { max-height: 220px; margin-top: 6px; overflow: auto; border-radius: 6px; background: var(--color-raised); padding: 6px 8px; color: var(--color-ink-2); font: 10.5px/1.5 var(--font-mono); white-space: pre-wrap; }
	.write { color: var(--color-ink-2); font-size: 11.5px; }
	.write span { color: var(--color-ink-3); font: 9.5px var(--font-mono); letter-spacing: 0.11em; text-transform: uppercase; }
	.write.refused span { color: #ff7a6b; letter-spacing: 0; text-transform: none; }
	.error { color: #ff7a6b; font-size: 12px; }
	.picks { display: flex; flex-direction: column; margin-top: -6px; }
	.picks button { border: 0; border-radius: 5px; background: none; padding: 3px 6px; color: var(--color-ink-2); font: 12.5px/1.45 var(--font-sans); text-align: left; cursor: pointer; }
	.picks button:hover, .picks button:focus-visible { background: var(--color-raised); color: var(--color-ink); outline: none; }
	.write-all { display: flex; align-items: center; justify-content: space-between; gap: 8px; border-radius: 9px; background: oklch(.19 .004 70); padding: 4px 4px 4px 10px; }
	.write-all span { color: var(--color-ink-3); font: 9.5px var(--font-mono); letter-spacing: 0.11em; text-transform: uppercase; white-space: nowrap; }
	.composer { display: flex; align-items: center; gap: 4px; border-radius: 9px; background: #ffffff0d; padding: 4px 4px 4px 10px; }
	textarea { min-width: 0; flex: 1; resize: none; border: 0; background: none; padding: 3px 0; color: var(--color-ink); font: 12.5px/1.5 var(--font-sans); outline: none; caret-color: var(--color-agent-purple); }
	textarea::placeholder { color: var(--color-ink-3); }
	.key.accent { background: var(--color-agent-purple-deep); color: #d8cffc; }
</style>

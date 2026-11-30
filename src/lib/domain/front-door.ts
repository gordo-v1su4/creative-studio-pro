import { mediaKind } from './media';

/**
 * The front door (decision 3): one screen that asks what is being made and takes whatever the operator has.
 * These are its rules: what each dropped file is, which way a start goes, and what the project is called until
 * the brief names it.
 */

/** The door's first screen (V1S-570): one question, two answers. */
export const DOOR_QUESTION = 'Do you have your story?';
/** Yes opens the import (a Notion draft, a show folder, files); No starts the Agent on loglines. */
export type DoorAnswer = 'yes' | 'no';
export const DOOR_ANSWERS = [
	{ answer: 'yes', label: 'Yes, I have it', hint: 'Import the Notion draft, or drop files' },
	{ answer: 'no', label: 'No, not yet', hint: 'The Agent pitches three loglines' }
] as const;
/** The no path's first ask: the Agent opens with it, whatever direction comes with it. */
export const PITCH_OPENER = 'Pitch me three loglines.';

/** The example phrases, one group per answer. The no group's phrases are directions to pitch in. */
export const DOOR_EXAMPLES = [
	{ answer: 'yes', title: 'You have something', pitch: false, phrases: ["Here's my Notion series. Make the trailer.", 'This folder is the whole show.', 'Turn these eight stills into a teaser.', 'Cut it to this song.'] },
	{ answer: 'no', title: 'A direction, if you like', pitch: true, phrases: ['Something like a heist, but quiet.', 'A lighthouse keeper who never sleeps.', 'Surprise me.'] }
] as const;

/** The examples shown under an answer. */
export function doorExamples(answer: DoorAnswer) {
	return DOOR_EXAMPLES.filter((group) => group.answer === answer);
}

const SONG = /\.(mp3|wav|m4a|aac|flac|ogg|aiff?)$/i;
const TEXT = /\.(md|markdown|txt|json|fountain)$/i;

/** A drop, sorted by what each file is: pictures and clips, songs, text that tells the story, and the rest. */
export function sortDrop(names: string[]): { media: string[]; songs: string[]; texts: string[]; other: string[] } {
	const out = { media: [] as string[], songs: [] as string[], texts: [] as string[], other: [] as string[] };
	const bucketFor = (name: string): string[] => {
		if (mediaKind(name)) return out.media;
		if (SONG.test(name)) return out.songs;
		if (TEXT.test(name)) return out.texts;
		return out.other;
	};
	for (const name of names) bucketFor(name).push(name);
	return out;
}

const TITLE_MAX = 48;
export const UNTITLED = 'Untitled project';

/**
 * What a project is called until its brief gives it a title: its first sentence, cut at a word.
 * A project still carrying this name takes the brief's title when the brief is approved.
 */
export function workingTitle(text: string): string {
	const sentence = (text.trim().split(/\n|(?<=[.!?])\s/)[0] ?? '').trim().replace(/[.!?\s]+$/, '');
	if (!sentence) return UNTITLED;
	if (sentence.length <= TITLE_MAX) return sentence;
	const cut = sentence.slice(0, TITLE_MAX + 1);
	const lastSpace = cut.lastIndexOf(' ');
	return `${cut.slice(0, lastSpace > 0 ? lastSpace : TITLE_MAX).replace(/[,;:\s]+$/, '')}…`;
}

const NOTION_LINK = /https:\/\/(?:www\.)?notion\.(?:so|site)\/\S+/i;
/** "…/Blood-Rush-0123456789abcdef0123456789abcdef" → "Blood Rush": a title from a Notion link, until the series itself is read. */
function notionTitle(link: string): string {
	const raw = link.split(/[?#]/)[0].split('/').filter(Boolean).at(-1) ?? '';
	// The link is typed, so it can hold a stray `%` mid-word; then the raw segment names it.
	let slug = raw;
	try {
		slug = decodeURIComponent(raw);
	} catch {
		slug = raw;
	}
	return slug.replace(/-?[0-9a-f]{32}$/i, '').replace(/-/g, ' ').trim() || 'Notion series';
}

/** Words that only ask for a pitch; what follows them, if anything, is the direction to pitch in. */
const KIND = '(?:\\s+(?:loglines?|ideas?))?';
const PITCH_ASK = new RegExp(`^\\s*(?:pitch\\s+me(?:\\s+(?:three|3))?${KIND}|pitch\\s+(?:three|3)${KIND}|pitch\\s+(?:loglines?|ideas?)|pitch(?=\\s*[.!]*\\s*$)|surprise\\s+me|give\\s+me\\s+(?:three\\s+|3\\s+)?(?:loglines?|ideas?))\\s*[.!:,–—-]*\\s*`, 'i');

export interface DoorInput {
	text: string;
	/** The answer to "Do you have your story?". Without one, the start is read from what was typed and held. */
	answer?: DoorAnswer;
	/** A "nothing yet" example was chosen: the text is a direction to pitch in, not the idea itself. */
	pitch?: boolean;
	/** A Notion series link, or a series already connected. */
	notion?: string; seriesId?: string; seriesTitle?: string;
	/** Story text read from dropped text files. */
	story?: string;
	/** How many pictures and clips are held, and the song's name. */
	media?: number; song?: string | null;
}

export type DoorStart = {
	/** From an idea, from a story that already exists, or from nothing (the Agent pitches). */
	way: 'idea' | 'story' | 'pitch';
	path: 'have_idea' | 'have_story' | 'need_idea';
	title: string; text: string;
	notion_root?: string; series_id?: string;
	/** What the Agent does first, unasked (story 6). */
	then: 'draft_brief' | 'pitch';
};

/** Which way a start goes, from what was typed and what is held. Everything it returns goes to the start endpoint. */
export function doorStart(input: DoorInput): DoorStart {
	const text = input.text.trim();
	// No story yet: the Agent pitches first; whatever was typed is the direction.
	if (input.answer === 'no') {
		const direction = text.replace(PITCH_ASK, '').trim();
		return { way: 'pitch', path: 'need_idea', title: workingTitle(direction), text: direction, then: 'pitch' };
	}
	const link = input.notion?.trim() || NOTION_LINK.exec(text)?.[0];
	if (input.seriesId) return { way: 'story', path: 'have_story', title: input.seriesTitle?.trim() || workingTitle(text), text: '', series_id: input.seriesId, then: 'draft_brief' };
	if (link) return { way: 'story', path: 'have_story', title: notionTitle(link), text: '', notion_root: link, then: 'draft_brief' };
	if (input.story?.trim()) return { way: 'story', path: 'have_story', title: workingTitle(text || input.story), text: input.story.trim(), then: 'draft_brief' };
	const held = (input.media ?? 0) > 0 || !!input.song;
	// Yes means there is something to import, so only the no path pitches.
	const asks = input.answer !== 'yes' && PITCH_ASK.test(text);
	if (input.answer !== 'yes' && (input.pitch || asks || (!text && !held))) {
		const direction = asks ? text.replace(PITCH_ASK, '').trim() : text;
		return { way: 'pitch', path: 'need_idea', title: workingTitle(direction), text: direction, then: 'pitch' };
	}
	return { way: 'idea', path: 'have_idea', title: workingTitle(text), text: text || madeFrom(input.media ?? 0, !!input.song), then: 'draft_brief' };
}

/** Whether Start can go: the no path always can; the yes path needs something to import or a sentence. */
export function doorCanStart(input: DoorInput): boolean {
	if (input.answer !== 'yes') return true;
	return !!(input.text.trim() || input.notion?.trim() || input.seriesId || input.story?.trim() || (input.media ?? 0) > 0 || input.song);
}

/** The brief's seed when nothing was typed: what was dropped, the song included. */
function madeFrom(files: number, song: boolean): string {
	const dropped = `${files} dropped file${files === 1 ? '' : 's'}`;
	if (!files) return 'Made from a dropped song.';
	return song ? `Made from ${dropped} and a song.` : `Made from ${dropped}.`;
}

/** What each drop target holds, as the few words shown on it. */
export function doorHeld(held: { media: number; song: string | null; texts: number; notion: boolean }): { notion: string; folder: string; media: string; song: string } {
	const count = (n: number, one: string) => (n ? `${n} ${one}${n === 1 ? '' : 's'}` : '');
	return { notion: held.notion ? 'Linked' : '', folder: count(held.texts, 'text file'), media: count(held.media, 'file'), song: held.song ?? '' };
}

/** Live chat 5 (V1S-570): the Story chat's first message after a pick on the "No" path. */
export function buildStoryOpener(pitch: { logline: string; description: string }): string {
	return `Build the story from the pick.\n\n${pitch.logline}\n\n${pitch.description}`.trim();
}

/** Live chat 10 (V1S-575): on the No path, Live chat starts the project and the brainstorm is spoken. */
export const DOOR_LIVE = { label: 'Talk it through', hint: 'Start the project and turn on Live chat: brainstorm out loud, say "pitch me three", then pick one by voice. Writing to Notion stays a click.' } as const;

const ORDINAL: Record<string, number> = { first: 0, one: 0, '1': 0, a: 0, second: 1, two: 1, '2': 1, b: 1, third: 2, three: 2, '3': 2, c: 2, fourth: 3, four: 3, '4': 3, fifth: 4, five: 4, '5': 4 };
const LEAD = "(?:(?:i(?:'d| would)? (?:like|love|want|pick|choose|take|go with|go for)|let's (?:go with|go for|do|take|use|make|build)|go with|go for|pick|choose|take|use|make|build|do)\\s+)?";
const WHICH = '(?:the\\s+)?(?:(first|second|third|fourth|fifth|last)(?:\\s+(?:one|logline|pitch|idea))?|(?:number|option|logline|pitch|idea)\\s+(one|two|three|four|five|[1-5]|a|b|c))';
const PICK_LOGLINE = new RegExp(`^${LEAD}${WHICH}(?:\\s+(?:one|please|then|it is|it's))?$`);

/**
 * "The second one", "go with number two", "I like the last one": which logline of the newest card the operator
 * picked out loud, as an index ('last' as -1); null when the words aren't a pick. Only the last sentence counts.
 */
export function loglineChoice(text: string): number | null {
	const last = text.split(/(?<=[.!?])\s+/).map((part) => part.trim()).filter(Boolean).at(-1) ?? '';
	const said = last.toLowerCase().replace(/[‘’]/g, "'").replace(/[.!?,]+/g, ' ')
		.replace(/\b(?:um+|uh+|okay|ok|yeah|yes|so|alright|hmm+|mm+|right|great|cool|nice|actually|maybe|just)\b/g, ' ')
		.replace(/\s+/g, ' ').trim();
	const match = PICK_LOGLINE.exec(said);
	if (!match) return null;
	if (match[1] === 'last') return -1;
	return ORDINAL[match[1] ?? match[2]] ?? null;
}

/** What the voice is told after a spoken pick: picked, building on screen, and Notion still a click. */
export function loglinePickCommentary(pick: { index: number; logline: string } | { count: number }): string {
	if ('count' in pick) return `The card has ${pick.count === 1 ? 'one logline' : `${pick.count} loglines`}, so that one isn't there. Tell the operator in a few words and ask which.`;
	return `The operator picked logline ${pick.index + 1}: "${pick.logline.slice(0, 300).replace(/[.!?\s]+$/, '')}". The app sent it to the Story chat, where the Agent is building the story from it on screen now; anything for Notion lands as a card the operator clicks. Say so in a few words.`;
}

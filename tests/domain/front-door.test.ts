import { describe, expect, test } from 'bun:test';
import { DOOR_ANSWERS, DOOR_EXAMPLES, DOOR_QUESTION, PITCH_OPENER, doorCanStart, doorExamples, doorHeld, doorStart, loglineChoice, loglinePickCommentary, sortDrop, workingTitle } from '../../src/lib/domain/front-door';

test('a drop is sorted into what each file is', () => {
	const sorted = sortDrop(['01_wide.png', 'take 3.mp4', 'theme.mp3', 'bible.md', 'notes.txt', 'manifest.json', 'budget.xlsx', 'score.wav']);
	expect(sorted).toEqual({ media: ['01_wide.png', 'take 3.mp4'], songs: ['theme.mp3', 'score.wav'], texts: ['bible.md', 'notes.txt', 'manifest.json'], other: ['budget.xlsx'] });
});

test('the working title is the first sentence, cut at a word, without its full stop', () => {
	expect(workingTitle("It's a vampire thing, but it all happens in a video store at night.")).toBe("It's a vampire thing, but it all happens in a…");
	expect(workingTitle('Late Fees.')).toBe('Late Fees');
	expect(workingTitle('  A heist.\nBut quiet. ')).toBe('A heist');
	expect(workingTitle('')).toBe('Untitled project');
	expect(workingTitle('Pitch me three loglines.')).toBe('Pitch me three loglines');
});

test('one sentence and nothing else starts from the idea: the Agent drafts the brief', () => {
	expect(doorStart({ text: "It's a vampire thing in a video store at night." })).toEqual({
		way: 'idea', path: 'have_idea', title: "It's a vampire thing in a video store at night", text: "It's a vampire thing in a video store at night.", then: 'draft_brief'
	});
});

test('asking for a pitch, or saying nothing at all, starts with three loglines', () => {
	expect(doorStart({ text: 'Pitch me three loglines.' })).toEqual({ way: 'pitch', path: 'need_idea', title: 'Untitled project', text: '', then: 'pitch' });
	expect(doorStart({ text: 'Surprise me.' })).toMatchObject({ way: 'pitch', text: '' });
	expect(doorStart({ text: '' })).toMatchObject({ way: 'pitch', path: 'need_idea', title: 'Untitled project' });
	// A direction given with the ask is what the pitches grow from.
	expect(doorStart({ text: 'Something like a heist, but quiet.', pitch: true })).toEqual({ way: 'pitch', path: 'need_idea', title: 'Something like a heist, but quiet', text: 'Something like a heist, but quiet.', then: 'pitch' });
	expect(doorStart({ text: 'pitch me three: a lighthouse keeper who never sleeps' })).toMatchObject({ way: 'pitch', text: 'a lighthouse keeper who never sleeps' });
	// The word alone does not make it an ask.
	expect(doorStart({ text: 'Pitch black night in a lighthouse.' })).toMatchObject({ way: 'idea', text: 'Pitch black night in a lighthouse.' });
});

test('a Notion series or a pasted story starts from the story', () => {
	expect(doorStart({ text: "Here's my Notion series. Make the trailer.", notion: 'https://www.notion.so/Blood-Rush-0123456789abcdef0123456789abcdef' })).toEqual({
		way: 'story', path: 'have_story', title: 'Blood Rush', text: '', notion_root: 'https://www.notion.so/Blood-Rush-0123456789abcdef0123456789abcdef', then: 'draft_brief'
	});
	expect(doorStart({ text: '', seriesId: 'series-1', seriesTitle: 'Blood Rush' })).toMatchObject({ way: 'story', path: 'have_story', title: 'Blood Rush', series_id: 'series-1' });
	// A link pasted into the sentence is found.
	expect(doorStart({ text: 'Make the trailer from https://www.notion.so/Blood-Rush-0123456789abcdef0123456789abcdef please' })).toMatchObject({ way: 'story', notion_root: 'https://www.notion.so/Blood-Rush-0123456789abcdef0123456789abcdef' });
	// Text files from a show folder are the story.
	expect(doorStart({ text: 'This folder is the whole show.', story: 'ACT ONE\nKai walks.' })).toEqual({ way: 'story', path: 'have_story', title: 'This folder is the whole show', text: 'ACT ONE\nKai walks.', then: 'draft_brief' });
});

test('media with no words still starts a project; the sentence can come later', () => {
	expect(doorStart({ text: '', media: 8 })).toEqual({ way: 'idea', path: 'have_idea', title: 'Untitled project', text: 'Made from 8 dropped files.', then: 'draft_brief' });
	expect(doorStart({ text: 'Cut it to this song.', song: 'theme.mp3' })).toMatchObject({ way: 'idea', path: 'have_idea', title: 'Cut it to this song' });
});

test('what is held reads as one short line per kind', () => {
	expect(doorHeld({ media: 8, song: 'theme.mp3', texts: 2, notion: true })).toEqual({ notion: 'Linked', folder: '2 text files', media: '8 files', song: 'theme.mp3' });
	expect(doorHeld({ media: 1, song: null, texts: 0, notion: false })).toEqual({ notion: '', folder: '', media: '1 file', song: '' });
});

test('the examples come in two groups, one per answer, and the no group asks for a pitch', () => {
	expect(DOOR_EXAMPLES.map((group) => group.answer)).toEqual(['yes', 'no']);
	expect(doorExamples('yes').map((group) => group.title)).toEqual(['You have something']);
	expect(doorExamples('no').every((group) => group.pitch)).toBe(true);
	expect(DOOR_EXAMPLES[1].phrases.every((phrase) => doorStart({ text: phrase, answer: 'no' }).way === 'pitch')).toBe(true);
	// "Pitch me three loglines" is no longer an example at the bottom: it is how the no path starts.
	expect(DOOR_EXAMPLES.flatMap((group) => group.phrases as readonly string[])).not.toContain(PITCH_OPENER);
});

test('the first screen asks one question with two answers', () => {
	expect(DOOR_QUESTION).toBe('Do you have your story?');
	expect(DOOR_ANSWERS.map((choice) => choice.answer)).toEqual(['yes', 'no']);
});

test('no: the Agent opens with three loglines, and anything typed is the direction', () => {
	expect(doorStart({ text: '', answer: 'no' })).toEqual({ way: 'pitch', path: 'need_idea', title: 'Untitled project', text: '', then: 'pitch' });
	expect(doorStart({ text: 'A lighthouse keeper who never sleeps.', answer: 'no' })).toEqual({ way: 'pitch', path: 'need_idea', title: 'A lighthouse keeper who never sleeps', text: 'A lighthouse keeper who never sleeps.', then: 'pitch' });
	// Even a sentence that reads like an idea is pitched from, and the opener itself is not the direction.
	expect(doorStart({ text: 'Pitch black night in a lighthouse.', answer: 'no' })).toMatchObject({ way: 'pitch', text: 'Pitch black night in a lighthouse.' });
	expect(doorStart({ text: PITCH_OPENER, answer: 'no' })).toMatchObject({ way: 'pitch', text: '' });
	expect(doorCanStart({ text: '', answer: 'no' })).toBe(true);
});

test('yes: the start is the import, never a pitch', () => {
	const link = 'https://www.notion.so/Blood-Rush-0123456789abcdef0123456789abcdef';
	expect(doorStart({ text: '', notion: link, answer: 'yes' })).toMatchObject({ way: 'story', path: 'have_story', title: 'Blood Rush', notion_root: link, then: 'draft_brief' });
	expect(doorStart({ text: '', seriesId: 'series-1', seriesTitle: 'Blood Rush', answer: 'yes' })).toMatchObject({ way: 'story', series_id: 'series-1' });
	expect(doorStart({ text: '', story: 'ACT ONE', answer: 'yes' })).toMatchObject({ way: 'story', text: 'ACT ONE' });
	expect(doorStart({ text: '', media: 8, answer: 'yes' })).toMatchObject({ way: 'idea', text: 'Made from 8 dropped files.' });
	// Asking for a pitch under yes is still the idea it says.
	expect(doorStart({ text: 'Surprise me.', answer: 'yes' })).toMatchObject({ way: 'idea', text: 'Surprise me.' });
	// With nothing to import, Start waits.
	expect(doorCanStart({ text: '', answer: 'yes' })).toBe(false);
	expect(doorCanStart({ text: '', notion: link, answer: 'yes' })).toBe(true);
	expect(doorCanStart({ text: '', song: 'theme.mp3', answer: 'yes' })).toBe(true);
});

test('a stray % in a typed Notion link does not throw; the raw segment names it', () => {
	expect(() => doorStart({ text: 'https://notion.so/x%' })).not.toThrow();
	expect(doorStart({ text: 'https://www.notion.so/Blood%-Rush' })).toMatchObject({ way: 'story', title: 'Blood% Rush', notion_root: 'https://www.notion.so/Blood%-Rush' });
	expect(doorStart({ text: 'https://www.notion.so/Late%20Fees-0123456789abcdef0123456789abcdef' })).toMatchObject({ title: 'Late Fees' });
});

test('a song with no words says it was made from the song, not from no files', () => {
	expect(doorStart({ text: '', song: 'theme.mp3' })).toMatchObject({ way: 'idea', text: 'Made from a dropped song.' });
	expect(doorStart({ text: '', media: 3, song: 'theme.mp3' })).toMatchObject({ way: 'idea', text: 'Made from 3 dropped files and a song.' });
	expect(doorStart({ text: '', media: 1 })).toMatchObject({ text: 'Made from 1 dropped file.' });
});

describe('after the pick (V1S-570)', () => {
	test('the Story chat opens on the picked logline and its description', async () => {
		const { buildStoryOpener } = await import('../../src/lib/domain/front-door');
		expect(buildStoryOpener({ logline: 'A locksmith robs a bank.', description: 'Quiet, patient.' })).toBe('Build the story from the pick.\n\nA locksmith robs a bank.\n\nQuiet, patient.');
	});

	test('the series card says what it makes, and that this project becomes Episode 1', async () => {
		const { seriesCard } = await import('../../src/lib/domain/story-card');
		const card = seriesCard({ title: ' Quiet Heist ', story: '# Logline\nA locksmith.', episode_title: 'The Vault Tour', episode_summary: 'Mara takes the tour.' });
		expect(card).toMatchObject({ ok: true, card: true, tool: 'write_series', action: 'create', kind: 'series', title: 'Quiet Heist' });
		expect(card.fields.map((field) => field.label)).toEqual(['Makes', 'Episode 1', 'Story']);
		expect(card.fields[0].text).toContain('This project becomes Episode 1');
		expect(card.fields[1].text).toBe('The Vault Tour — Mara takes the tour.');
	});
});

describe('Live chat 10: picking a logline out loud', () => {
	const picks: [string, number | null][] = [
		['The second one.', 1], ['Okay, go with number two.', 1], ['I like the third one', 2], ["Let's go with the first.", 0],
		['Yeah. The last one.', -1], ['Option B', 1], ['pick number 3', 2], ['Hmm, those are good. I like the first one.', 0],
		['Pitch me three loglines.', null], ['The second act needs work.', null], ['Number two is weird but the third is better', null], ['Play.', null]
	];
	for (const [said, index] of picks) test(JSON.stringify(said), () => expect(loglineChoice(said)).toBe(index));
	test('what the voice is told', () => {
		expect(loglinePickCommentary({ index: 1, logline: 'A keeper who never sleeps.' })).toStartWith('The operator picked logline 2: "A keeper who never sleeps". The app sent it to the Story chat');
		expect(loglinePickCommentary({ index: 1, logline: 'x' })).toContain('anything for Notion lands as a card the operator clicks');
		expect(loglinePickCommentary({ count: 3 })).toStartWith("The card has 3 loglines, so that one isn't there.");
	});
});

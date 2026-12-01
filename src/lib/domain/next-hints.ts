/**
 * Live chat 5 (V1S-570): after an Agent action finishes, what can come next, as up to three short lines for the
 * in-page status to roll through. The main road comes first; anything optional says so ("Or …", "Not sure? …").
 */

export interface HintState {
	/** A logline is picked. */
	picked: boolean;
	/** The project is an episode of a series (the story is then built in its Notion series). */
	inSeries: boolean;
}

export function nextHints(key: string, state: HintState): string[] {
	const story = state.inSeries ? null : 'Next: Build the story';
	if (key === 'pitch') return ['Next: pick one with Make this', 'Not right? Say what\'s off, Three more'];
	if (key === 'pick' || key === 'brief') {
		if (!state.picked) return ['Next: read the brief, then save it'];
		return [story ?? 'Next: read the brief, then save it', 'Optional: a quick teaser first', 'Not sure? Pick another'];
	}
	if (key === 'teaser') return ['Next: get its price (nothing spent yet)', 'Off? Write again', ...(story ? ['Or skip it and build the story'] : [])];
	if (key.startsWith('propose')) return ['Next: read them, then approve'];
	return [];
}

/**
 * The Cut outline (cuts and entries) hidden on Sound (#134, operator): the audio gets the whole width, the way the
 * Claude app's sidebar collapses. `[` or the key at the start of Sound's header toggles it; it is remembered across
 * reloads in this browser.
 */
const KEY = 'csp.cut-list.hidden';

class CutList {
	hidden = $state(false);
	constructor() {
		try { this.hidden = typeof localStorage !== 'undefined' && localStorage.getItem(KEY) === '1'; } catch { /* storage off: shown */ }
	}
	toggle() {
		this.hidden = !this.hidden;
		try { localStorage.setItem(KEY, this.hidden ? '1' : '0'); } catch { /* storage off: this page only */ }
	}
}

export const cutList = new CutList();

/** A key pressed while typing in a field is the field's, not a shortcut. */
export function typing(target: EventTarget | null): boolean {
	const node = target as HTMLElement | null;
	return !!node && (node.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(node.tagName));
}

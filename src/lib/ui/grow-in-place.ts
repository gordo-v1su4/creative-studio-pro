/**
 * Growing a card in place (Shots look 7, GitHub #53 / V1S-532; Prep look 4, GitHub #59 / V1S-537): the grid changes
 * (one card spans several columns and rows, its neighbours fill in around it) and every card slides from where it was
 * to where it lands, over 260ms. Shots' grown shot and Prep's open reference both move this way.
 */

export const GROW_MS = 260;
const EASE = 'cubic-bezier(.2, .7, .2, 1)';
const ID = 'grow';

/** Where each card is now, by its key, and with any slide still running stopped so the next one starts clean. */
export function boxesOf(cards: HTMLElement[], keyOf: (card: HTMLElement) => string | undefined): Map<string, DOMRect> {
	const boxes = new Map<string, DOMRect>();
	for (const card of cards) {
		for (const motion of card.getAnimations()) if (motion.id === ID) motion.cancel();
		const key = keyOf(card);
		if (key) boxes.set(key, card.getBoundingClientRect());
	}
	return boxes;
}

/** Slides every card that moved from its box in `before` to where it is now. */
export function slideFrom(before: Map<string, DOMRect>, cards: HTMLElement[], keyOf: (card: HTMLElement) => string | undefined) {
	for (const card of cards) {
		const key = keyOf(card);
		const was = key ? before.get(key) : undefined;
		if (!was) continue;
		const now = card.getBoundingClientRect();
		if (!now.width || !now.height) continue;
		const dx = was.left - now.left, dy = was.top - now.top, sx = was.width / now.width, sy = was.height / now.height;
		if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) < 0.01 && Math.abs(sy - 1) < 0.01) continue;
		const motion = card.animate([{ transformOrigin: '0 0', transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` }, { transformOrigin: '0 0', transform: 'none' }], { duration: GROW_MS, easing: EASE });
		motion.id = ID;
	}
}

/**
 * Scrolls the grid just enough to show the grown card whole, by its laid-out place (offsets, not its box, which is
 * still mid-slide). `above` is what covers the grid's top (a sticky heading); `below` the room it needs under itself.
 */
export function bringIntoView(scroller: HTMLElement, card: HTMLElement, above = 8, below = 8) {
	let top = 0;
	for (let at: HTMLElement | null = card; at && at !== scroller; at = at.offsetParent as HTMLElement | null) top += at.offsetTop;
	const from = top - above;
	const bottom = top + card.offsetHeight + below - scroller.clientHeight;
	const to = from < scroller.scrollTop ? from : bottom > scroller.scrollTop ? Math.min(from, bottom) : null;
	if (to !== null) scroller.scrollTo({ top: Math.max(0, to), behavior: 'smooth' });
}

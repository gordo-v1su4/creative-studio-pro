/**
 * Look fix 5 (GitHub #66 / V1S-543), a try-out: on the list folded to codes, the code under the pointer grows a little
 * and its two neighbours a little less, like a dock. It scales the code only (a transform), so no row or column moves.
 * Off unless the page is opened with `?magnify=1`.
 */
export const magnifyOn = (url: URL) => url.searchParams.get('magnify') === '1';

/** The scale of a code `distance` rows from the hovered one. */
export function magnifyScale(distance: number): number {
	const away = Math.abs(distance);
	return away === 0 ? 1.4 : away === 1 ? 1.18 : 1;
}

/**
 * Look fix 5 (GitHub #66 / V1S-543), a try-out: on the list folded to codes, the code under the pointer grows a little.
 * Two ways to try: `?magnify=1` is the dock, the two neighbours growing a little less; `?magnify=one` grows the hovered
 * code alone. It scales the code only (a transform), so no row or column moves. Off without the flag.
 */
export type Magnify = 'dock' | 'one';

export function magnifyMode(url: URL): Magnify | null {
	const flag = url.searchParams.get('magnify');
	return flag === '1' ? 'dock' : flag === 'one' ? 'one' : null;
}

/** The scale of a code `distance` rows from the hovered one. */
export function magnifyScale(distance: number, mode: Magnify = 'dock'): number {
	const away = Math.abs(distance);
	if (away === 0) return 1.4;
	return away === 1 && mode === 'dock' ? 1.18 : 1;
}

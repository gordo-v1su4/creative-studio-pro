/**
 * mediabunny (the demuxer and decoder behind every frame bank) is most of the page's script. It loads the first time
 * a clip is read or decoded, not with the page, so the studio opens without waiting for it.
 */
let loaded: Promise<typeof import('mediabunny')> | null = null;

export function mediabunny(): Promise<typeof import('mediabunny')> {
	loaded ??= import('mediabunny');
	// A failed load (a dropped connection) is tried again next time rather than kept.
	loaded.catch(() => { loaded = null; });
	return loaded;
}

// Fetched once the page is idle, so the first hover or play does not wait for it either.
if (typeof window !== 'undefined') {
	const idle = (window as Window & { requestIdleCallback?: (run: () => void, options?: { timeout: number }) => number }).requestIdleCallback;
	if (idle) idle(() => void mediabunny(), { timeout: 3000 });
	else setTimeout(() => void mediabunny(), 1500);
}

/**
 * A debounced save that can be made to finish now. Edits schedule a write that waits `delayMs` for more edits;
 * writes run one after another (each reads the project version the last one left); `flush` writes a waiting edit at
 * once and resolves only when nothing is waiting or on its way, so a Lock or a push sent after it carries every edit.
 */
export type SaveQueue = {
	/** An edit was made: write it once the edits settle. */
	schedule(): void;
	/** Write a waiting edit now and wait for every write on its way; false when the last one failed. */
	flush(): Promise<boolean>;
	/** Drop a waiting edit (the player is going away). A write on its way still finishes. */
	cancel(): void;
	/** An edit is waiting or being written. */
	readonly pending: boolean;
};

export function saveQueue(write: () => Promise<boolean>, delayMs = 500): SaveQueue {
	let timer: ReturnType<typeof setTimeout> | null = null;
	let running: Promise<boolean> | null = null;

	function start(): Promise<boolean> {
		timer = null;
		const before = running;
		const run = (async () => {
			if (before) await before;
			try { return await write(); }
			catch { return false; }
		})();
		running = run;
		void run.then(() => { if (running === run) running = null; });
		return run;
	}

	return {
		schedule() {
			if (timer) clearTimeout(timer);
			timer = setTimeout(() => void start(), delayMs);
		},
		async flush() {
			let ok = true;
			while (timer || running) {
				if (timer) { clearTimeout(timer); ok = await start(); }
				else ok = await running!;
			}
			return ok;
		},
		cancel() {
			if (timer) clearTimeout(timer);
			timer = null;
		},
		get pending() { return timer !== null || running !== null; }
	};
}

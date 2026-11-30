/**
 * Whether the players draw the frame counter (Editor 3): on by default, as in any edit suite; the Counter key hides
 * it. One switch for both players, remembered on this machine.
 */
const KEY = 'csp.cut.counter';

function read(): boolean {
	try { return typeof localStorage === 'undefined' || localStorage.getItem(KEY) !== 'off'; } catch { return true; }
}

export const counterView = $state({ on: read() });

export function toggleCounter() {
	counterView.on = !counterView.on;
	try { localStorage.setItem(KEY, counterView.on ? 'on' : 'off'); } catch { /* storage blocked: it holds for this visit */ }
}

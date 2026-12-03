/**
 * Detached chat (gordo-v1su4/creative-studio-pro#150, V1S-618; spec Q22): where the Agent chat is. It docks as a side
 * panel beside the work (open or collapsed), or it is popped out to its own small browser window for a second
 * monitor. There is only ever one copy. Nothing here opens by itself: every change is the operator's click or key.
 */
export type AgentWhere = 'panel' | 'window';

/** The popped-out window's name: opening it again reuses the same window, so there is never a second one. */
export const AGENT_WINDOW_NAME = 'csp-agent';
export const AGENT_WINDOW_TITLE = 'Agent · Creative Studio Pro';
/** The panel's width beside the work on a wide screen, and on a tablet. A phone gets a full-width sheet. */
export const AGENT_PANEL_WIDTH = 380;
export const AGENT_PANEL_WIDTH_NARROW = 320;

/** The chat is showing: the panel is open, or the chat is in its own window. */
export function chatShown(where: AgentWhere, open: boolean): boolean {
	return where === 'window' || open;
}

/** What a click on the Agent bar does: open or collapse the panel, or bring the popped-out window to the front. */
export function barClick(where: AgentWhere, open: boolean): 'expand' | 'collapse' | 'focus-window' {
	if (where === 'window') return 'focus-window';
	return open ? 'collapse' : 'expand';
}

/** The width the work area gives the docked panel: none while it is collapsed or popped out. */
export function panelWidth(where: AgentWhere, open: boolean, narrow = false): number {
	if (where === 'window' || !open) return 0;
	return narrow ? AGENT_PANEL_WIDTH_NARROW : AGENT_PANEL_WIDTH;
}

export interface ScreenBox { availLeft?: number; availTop?: number; availWidth: number; availHeight: number }

/**
 * The popped-out window's features: a small chat-sized window at the right of the screen the app is on, so it can be
 * dragged to the second monitor. Sized to fit a small screen too.
 */
export function popupFeatures(screen: ScreenBox, size: { width: number; height: number } = { width: 440, height: 760 }): string {
	const width = Math.max(320, Math.min(size.width, screen.availWidth - 32));
	const height = Math.max(360, Math.min(size.height, screen.availHeight - 64));
	const left = Math.round((screen.availLeft ?? 0) + Math.max(0, screen.availWidth - width - 24));
	const top = Math.round((screen.availTop ?? 0) + 48);
	return `popup=yes,width=${width},height=${height},left=${left},top=${top}`;
}

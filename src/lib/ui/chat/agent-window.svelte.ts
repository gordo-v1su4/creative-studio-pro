import { AGENT_WINDOW_NAME, AGENT_WINDOW_TITLE, popupFeatures, type AgentWhere } from '$lib/domain/agent-window';

/**
 * Detached chat (gordo-v1su4/creative-studio-pro#150, V1S-618): the one Agent chat, docked in the side panel or popped
 * out to its own small window.
 *
 * The chat is mounted once, into its own host element, and that element is moved between the panel and the window.
 * It is never a second copy: the conversation, a reply still streaming, the heads-ups and voice all keep running in
 * this page, and only the chat's elements are shown in the other window. Its stylesheets are copied across, and the
 * keys pressed there (hold V) reach the page's own key handlers.
 */
export interface AgentKeys {
	down: (event: KeyboardEvent) => void;
	up: (event: KeyboardEvent) => void;
	blur: () => void;
}

class AgentWindow {
	where = $state<AgentWhere>('panel');
	/** The element the chat is mounted in; set by the panel once it has mounted the chat. */
	host: HTMLElement | null = null;
	/** Where the chat sits while docked. */
	slot: HTMLElement | null = null;
	/** The page's key handlers, so hold V works with the window in front. */
	keys: AgentKeys | null = null;
	/** Called when the window is closed from its own close box (the chat goes back to the panel, collapsed). */
	onClosed: (() => void) | null = null;
	#win: Window | null = null;
	#cleanup: (() => void) | null = null;

	/** Puts the chat in the panel's slot (unless it is popped out). */
	attach(slot: HTMLElement | null) {
		this.slot = slot;
		if (slot && this.host && this.where === 'panel' && this.host.parentNode !== slot) slot.append(this.host);
	}

	/** Moves the chat to its own window. Returns false when the browser blocked the window (it stays docked). */
	popOut(): boolean {
		if (!this.host || typeof window === 'undefined') return false;
		if (this.#win && !this.#win.closed) { this.#win.focus(); return true; }
		const win = window.open('', AGENT_WINDOW_NAME, popupFeatures(window.screen as Screen & { availLeft?: number; availTop?: number }));
		if (!win) return false;
		this.#win = win;
		const doc = win.document;
		doc.title = AGENT_WINDOW_TITLE;
		// A window of that name left from before a reload is reused: it is emptied first.
		doc.head.replaceChildren();
		doc.body.replaceChildren();
		const base = doc.createElement('base');
		base.href = location.origin + '/';
		doc.head.append(base);
		const viewport = doc.createElement('meta');
		viewport.name = 'viewport';
		viewport.content = 'width=device-width, initial-scale=1';
		doc.head.append(viewport);
		const copy = (node: Node) => {
			if (node instanceof HTMLStyleElement || (node instanceof HTMLLinkElement && node.rel === 'stylesheet')) doc.head.append(doc.importNode(node, true));
		};
		document.head.querySelectorAll('style, link[rel="stylesheet"]').forEach(copy);
		// A part of the chat loaded later brings its own styles: those are copied too.
		const styles = new MutationObserver((records) => records.forEach((record) => record.addedNodes.forEach(copy)));
		styles.observe(document.head, { childList: true });
		doc.documentElement.className = document.documentElement.className;
		doc.documentElement.lang = document.documentElement.lang;
		doc.body.className = 'agent-window';
		const frame = doc.createElement('style');
		frame.textContent = 'html, body { height: 100%; margin: 0; overflow: hidden; background: var(--color-panel, #151412); } .agent-window > .agent-host { display: flex; height: 100%; flex-direction: column; }';
		doc.head.append(frame);
		doc.body.append(this.host);
		this.where = 'window';

		const down = (event: KeyboardEvent) => this.keys?.down(event);
		const up = (event: KeyboardEvent) => this.keys?.up(event);
		const blur = () => this.keys?.blur();
		// Closed, or reloaded from its own window (which would leave it empty): the chat comes back to the panel.
		const gone = () => {
			if (this.#win !== win) return;
			this.#back(true);
			try { if (!win.closed) win.close(); } catch { /* already gone */ }
		};
		win.addEventListener('keydown', down);
		win.addEventListener('keyup', up);
		win.addEventListener('blur', blur);
		win.addEventListener('pagehide', gone);
		// Some browsers skip pagehide when a popup is closed: its closed flag is the backstop.
		const poll = setInterval(() => { if (win.closed) gone(); }, 700);
		const leaving = () => win.close();
		window.addEventListener('pagehide', leaving);
		this.#cleanup = () => {
			styles.disconnect();
			clearInterval(poll);
			window.removeEventListener('pagehide', leaving);
			try {
				win.removeEventListener('keydown', down);
				win.removeEventListener('keyup', up);
				win.removeEventListener('blur', blur);
				win.removeEventListener('pagehide', gone);
			} catch { /* the window is already gone */ }
		};
		win.focus();
		return true;
	}

	/** Brings the chat back into the panel and closes the window. */
	dock() {
		const win = this.#win;
		this.#back(false);
		if (win && !win.closed) win.close();
	}

	/** Brings the popped-out window to the front. */
	focus() {
		if (this.#win && !this.#win.closed) this.#win.focus();
		else this.dock();
	}

	#back(closedThere: boolean) {
		this.#cleanup?.();
		this.#cleanup = null;
		this.#win = null;
		if (this.host && this.slot) this.slot.append(this.host);
		const was = this.where;
		this.where = 'panel';
		if (closedThere && was === 'window') this.onClosed?.();
	}
}

export const agentWindow = new AgentWindow();

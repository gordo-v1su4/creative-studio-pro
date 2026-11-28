import type { PrepKind } from '$lib/domain/prep';
import type { ListedReference } from '$lib/domain/prep-cards';

/**
 * Prep look 3 (GitHub #58 / V1S-536): what the Prep grid and the left column's reference list share. The grid
 * (PrepWorkspace) loads the references and says which kind it shows, which card is selected and which reference
 * is open; the list (shell/Outline) shows the same and changes them. Picking a reference in the list also asks the
 * grid to scroll to its card.
 */
export class PrepList {
	/** The project these references belong to; the list shows nothing for another one. */
	projectId = $state<string | null>(null);
	refs = $state<ListedReference[]>([]);
	/** The kind the Kind view shows. */
	kind = $state<PrepKind>('character');
	/** Kind shows one kind's references; All shows every kind under its own heading. */
	scope = $state<'kind' | 'all'>('kind');
	/** The selected card: a reference's key, or a waiting image's id. */
	selectedKey = $state<string | null>(null);
	/** The reference opened by a double-click; the list folds itself while one is open. */
	openKey = $state<string | null>(null);
	/** Set by the list: the card the grid should scroll to next. */
	scrollTo = $state<{ key: string; at: number } | null>(null);

	/** A new project: nothing selected or open, the first kind showing. */
	reset(projectId: string) {
		this.projectId = projectId;
		this.refs = [];
		this.kind = 'character';
		this.scope = 'kind';
		this.selectedKey = null;
		this.openKey = null;
		this.scrollTo = null;
	}

	/** A kind row in the list: show that kind. */
	showKind(kind: PrepKind) {
		this.kind = kind;
		this.scope = 'kind';
	}

	/** A reference row in the list: select its card and scroll to it (or open it, when a reference is open). */
	pick(key: string) {
		const ref = this.refs.find((one) => one.key === key);
		if (!ref) return;
		if (this.scope === 'kind') this.kind = ref.kind;
		this.selectedKey = key;
		if (this.openKey) this.openKey = key;
		this.scrollTo = { key, at: Date.now() };
	}
}

export const prepList = new PrepList();

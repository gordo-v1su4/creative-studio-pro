import type { CapabilityReport, Project } from '$lib/domain/schemas';
import type { StoryLevel } from '$lib/domain/story-levels';

/**
 * Shared UI chrome state (drawers, palette, capability cache). UI-only:
 * canonical project truth stays server-side behind the command gateway.
 */

export type PaletteAction = {
	id: string;
	label: string;
	hint?: string;
	disabled?: boolean;
	run?: () => void;
};

class AppUiState {
	chatOpen = $state(false);
	chatMode = $state<'focus' | 'dock'>('focus');
	/** The Agent popped out of the bar into a window floating over the app (FloatingAgent); Dock puts it back. */
	chatFloat = $state(false);
	paletteOpen = $state(false);
	/** The story plan level open on the Story stage; null follows the next level that is not approved. */
	storyLevel = $state<StoryLevel | null>(null);
	/** The story plan on screen has changes that are not saved yet; an Agent action elsewhere would replace them. */
	storyDirty = $state(false);
	/** What the Agent does first for a project just started at the front door, unasked (story 6). Taken once, by the screen that does it. */
	agentAsk = $state<{ projectId: string; action: 'draft_brief' | 'pitch' } | null>(null);
	/** Live chat 5 (V1S-570): open the Agent's Story chat on this project and send this first message. Taken once, by the Story chat. */
	storyAsk = $state<{ projectId: string; text: string } | null>(null);
	/** Live chat 5: the Story chat is waiting on the Agent (the top bar's Agent mark is lit while anything is). */
	chatWorking = $state(false);
	/** Live chat 11 (V1S-576): opens the Story stage (set by the page), for the chat's "Show" on an on-the-page line. */
	openStory: (() => void) | null = null;
	capabilitiesOpen = $state(false);
	/** Canvas page context surfaced in global chrome (agent drawer). */
	activeProjectTitle = $state('');
	activeProject = $state<Project | null>(null);
	activeProjectUpdater: ((project: Project) => void) | null = null;
	/** Page-contributed palette actions, merged after the global set. */
	pageActions = $state<PaletteAction[]>([]);
	capabilities = $state<CapabilityReport[]>([]);
	capabilitiesLoading = $state(false);
	capabilitiesError = $state<string | null>(null);

	get capabilitiesChecked(): boolean {
		return this.capabilities.length > 0;
	}

	adoptActiveProject(project: Project): void {
		if (this.activeProjectUpdater) this.activeProjectUpdater(project);
		else this.activeProject = project;
	}

	/**
	 * Adopts a project only while it is the one open. Work that ends after the operator moved to another project (an
	 * Agent action) leaves the open one alone; its own project has the saved result when it is opened again.
	 */
	adoptIfOpen(project: Project): boolean {
		if (this.activeProject?.project_id !== project.project_id) return false;
		this.adoptActiveProject(project);
		return true;
	}

	async refreshCapabilities(): Promise<void> {
		this.capabilitiesLoading = true;
		this.capabilitiesError = null;
		try {
			const response = await fetch('/api/capabilities');
			if (!response.ok) throw new Error(`GET /api/capabilities failed: ${response.status}`);
			const body = (await response.json()) as { ok: boolean; data: CapabilityReport[] };
			if (!body.ok) throw new Error('Capability check rejected');
			this.capabilities = body.data;
		} catch (e) {
			this.capabilitiesError = e instanceof Error ? e.message : 'Capability check failed';
		} finally {
			this.capabilitiesLoading = false;
		}
	}
}

export const ui = new AppUiState();

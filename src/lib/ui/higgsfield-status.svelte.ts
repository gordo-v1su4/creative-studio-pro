/**
 * The board's read-only view of Higgsfield filing (ADR 0013, #71), one fetch per project, shared by every card that
 * shows it. Load it when a project opens so the line and the marks are known before a card appears (nothing reflows).
 */
export interface FilingStatus {
	show: { series_id: string; title: string; name: string; linked: boolean; project_name: string | null } | null;
	not_filed: string[];
}

const statuses = $state<Record<string, FilingStatus>>({});
const loading = new Set<string>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

async function fetchStatus(projectId: string) {
	try {
		const response = await fetch(`/api/projects/${projectId}/filing`);
		const body = await response.json();
		if (body.ok) statuses[projectId] = body.data as FilingStatus;
	} catch { /* the line and marks just stay hidden */ }
}

/** Fetch once per project (call from an $effect). */
export function loadFilingStatus(projectId: string): void {
	if (loading.has(projectId)) return;
	loading.add(projectId);
	void fetchStatus(projectId);
}

/** Read again after a moment: filing runs in the background after a take lands. */
export function refreshFilingStatus(projectId: string, delayMs = 4000): void {
	clearTimeout(timers.get(projectId));
	timers.set(projectId, setTimeout(() => { timers.delete(projectId); void fetchStatus(projectId); }, delayMs));
}

export const filingStatusOf = (projectId: string): FilingStatus | null => statuses[projectId] ?? null;

import type { CouncilAnswer, SeatId } from '$lib/domain/council';

/**
 * The council (R&D, ADR 0019) from Cut → Editor: "Ask the council" on a locked version. There is no price question:
 * the server runs it while today's council spend is under the daily budget (Settings) and refuses past it. The run
 * goes on in the background while the operator works elsewhere; its answer stays here until the next run. One at a time.
 */

export type CouncilQuote = {
	available: boolean;
	seats: Array<{ seat: SeatId; label: string; model: string; sees: 'video' | 'stills' }>;
	missing: Array<{ seat: SeatId; label: string; model: string; why: string }>;
	usd: number; price: string; today_usd: number; budget_usd: number; label: string;
};
type Answer<T> = { ok: true; data: T } | { ok: false; error?: { message?: string; code?: string } };
export type CouncilState = { key: string; label: string; state: 'doing' | 'done' | 'failed'; answer: CouncilAnswer | null; error: string | null };

const keyOf = (projectId: string, cutId: string, version: number) => `${projectId}:${cutId}:${version}`;

class CouncilRun {
	quotes = $state<Record<string, CouncilQuote | { error: string }>>({});
	current = $state<CouncilState | null>(null);

	busy(): boolean { return this.current?.state === 'doing'; }
	quoteFor(projectId: string, cutId: string, version: number) { return this.quotes[keyOf(projectId, cutId, version)] ?? null; }
	stateFor(projectId: string, cutId: string, version: number): CouncilState | null {
		return this.current?.key === keyOf(projectId, cutId, version) ? this.current : null;
	}

	/** Who sits and today's spend against the budget (asked again after each run). */
	async quote(projectId: string, cutId: string, version: number, again = false): Promise<void> {
		const key = keyOf(projectId, cutId, version);
		if (this.quotes[key] && !again) return;
		try {
			const response = await fetch(`/api/projects/${projectId}/cuts/council?cut_id=${encodeURIComponent(cutId)}&version=${version}`);
			const answer = (await response.json()) as Answer<CouncilQuote>;
			this.quotes = { ...this.quotes, [key]: answer.ok ? answer.data : { error: answer.error?.message ?? 'The council could not be asked' } };
		} catch {
			this.quotes = { ...this.quotes, [key]: { error: 'Could not reach the app' } };
		}
	}

	async run(projectId: string, cutId: string, version: number, label: string, question: string): Promise<void> {
		if (this.busy()) return;
		const key = keyOf(projectId, cutId, version);
		this.current = { key, label, state: 'doing', answer: null, error: null };
		try {
			const response = await fetch(`/api/projects/${projectId}/cuts/council`, {
				method: 'POST', headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ cut_id: cutId, version, ...(question.trim() ? { question: question.trim() } : {}) })
			});
			const answer = (await response.json()) as Answer<CouncilAnswer>;
			this.current = answer.ok
				? { key, label, state: 'done', answer: answer.data, error: null }
				: { key, label, state: 'failed', answer: null, error: answer.error?.message ?? 'The council did not answer' };
		} catch {
			this.current = { key, label, state: 'failed', answer: null, error: 'Lost the app while the council sat' };
		}
		void this.quote(projectId, cutId, version, true);
	}
}

export const councilRun = new CouncilRun();

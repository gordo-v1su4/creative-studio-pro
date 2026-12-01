import type { Project } from '$lib/domain/schemas';
import { ui } from '$lib/ui/app-state.svelte';
import { cutsOf } from '$lib/domain/cuts';
import type { PassEnd } from '$lib/domain/live-editor';

/**
 * Editor 5 (#108): "Edit this version". The price is asked for first and shown on the key; a press runs the pass in
 * the background (the request keeps going while the operator works elsewhere in the app) with the line "Editor
 * watching TRL01 v004…", and what came of it stays here until the next pass. One pass at a time.
 */

export type EditorQuote = { available: boolean; model: string; duration_s: number; usd: number; price: string; today_usd: number; label: string };
type Answer<T> = { ok: true; data: T } | { ok: false; error?: { message?: string } };
export type PassLine = { key: string; text: string; state: 'doing' | 'done' | 'failed'; copyId: string | null };

const keyOf = (projectId: string, cutId: string, version: number) => `${projectId}:${cutId}:${version}`;

class EditorPass {
	quotes = $state<Record<string, EditorQuote | { error: string }>>({});
	line = $state<PassLine | null>(null);
	/** Who hears that a pass ended (Editor 10: a Live chat tells the operator). */
	private listeners = new Set<(end: PassEnd) => void>();

	/** Hear each pass end, done or failed; the returned function stops it. */
	onEnd(listener: (end: PassEnd) => void): () => void {
		this.listeners.add(listener);
		return () => { this.listeners.delete(listener); };
	}
	private ended(end: PassEnd) {
		for (const listener of this.listeners) { try { listener(end); } catch { /* a listener's failure isn't the pass's */ } }
	}

	busy(): boolean { return this.line?.state === 'doing'; }
	lineFor(projectId: string, cutId: string): PassLine | null {
		return this.line && this.line.key.startsWith(`${projectId}:${cutId}:`) ? this.line : null;
	}
	quoteFor(projectId: string, cutId: string, version: number) { return this.quotes[keyOf(projectId, cutId, version)] ?? null; }

	/** Ask what a pass on this version costs (kept per version until a pass runs). */
	async quote(projectId: string, cutId: string, version: number): Promise<void> {
		const key = keyOf(projectId, cutId, version);
		if (this.quotes[key]) return;
		try {
			const response = await fetch(`/api/projects/${projectId}/cuts/editor?cut_id=${encodeURIComponent(cutId)}&version=${version}`);
			const answer = (await response.json()) as Answer<EditorQuote>;
			this.quotes = { ...this.quotes, [key]: answer.ok ? answer.data : { error: answer.error?.message ?? 'No price' } };
		} catch {
			this.quotes = { ...this.quotes, [key]: { error: 'Could not reach the app for a price' } };
		}
	}

	/** Run one pass. The new copy comes back in the project, which the page takes if it is still open. */
	async run(project: Project, cutId: string, version: number, label: string): Promise<void> {
		if (this.busy()) return;
		const key = keyOf(project.project_id, cutId, version);
		this.line = { key, text: `Editor watching ${label}…`, state: 'doing', copyId: null };
		try {
			const response = await fetch(`/api/projects/${project.project_id}/cuts/editor`, {
				method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cut_id: cutId, version })
			});
			const answer = (await response.json()) as Answer<{ project: Project; copy_cut_id: string | null; copy_name: string | null; usd: number; summary: string }>;
			if (!answer.ok) {
				this.line = { key, text: answer.error?.message ?? 'The edit pass failed', state: 'failed', copyId: null };
				this.ended({ ok: false, project_id: project.project_id, label, message: this.line.text });
				return;
			}
			ui.adoptIfOpen(answer.data.project);
			this.line = { key, text: `${answer.data.copy_name ?? 'The Editor’s copy'} is ready · $${answer.data.usd.toFixed(2)}`, state: 'done', copyId: answer.data.copy_cut_id };
			const pass = cutsOf(answer.data.project.production).find((cut) => cut.cut_id === answer.data.copy_cut_id)?.edit_pass;
			this.ended({ ok: true, project_id: project.project_id, label, copy_name: answer.data.copy_name, changes: pass?.applied ?? 0, notes: pass?.notes ?? 0, usd: answer.data.usd });
		} catch {
			this.line = { key, text: 'Lost touch with the app; the pass may still finish, so check the copies before running it again', state: 'failed', copyId: null };
			this.ended({ ok: false, project_id: project.project_id, label, message: this.line.text });
		} finally {
			// Today's spend moved: ask again next time.
			const { [key]: _old, ...rest } = this.quotes;
			this.quotes = rest;
		}
	}
}

export const editorPass = new EditorPass();

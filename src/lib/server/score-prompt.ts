import { z } from 'zod';
import type { Project } from '$lib/domain/schemas';
import { cutLength } from '$lib/domain/cuts';
import { generateStructured, type AgentModelClient } from './model-provider';
import { readAgentSkill } from './agent-skills';

/**
 * Score prompt (V1S-378, parked: mainly for trailers): the app's copy of `ghostsuno` turns a finished cut into
 * Suno's three fields (Styles, Lyrics as instrumental section tags, Exclude Styles). Suno has no API, so
 * nothing is sent: the operator copies the boxes. No film, character or artist names reach any field.
 */
export interface ScorePrompt { cue: string; styles: string; lyrics: string; exclude: string; advice: string }

const answer = z.object({
	cue: z.string().trim().min(1).max(300),
	styles: z.string().trim().min(1).max(1000),
	lyrics: z.string().trim().min(1).max(4000),
	exclude: z.string().trim().min(1).max(1000),
	advice: z.string().trim().max(400).default('')
});

/** What GhostSuno reads about the cut: its length and its shots in order, by what happens (no names). */
export function cutBrief(project: Project, cutId: string): string | null {
	const cut = project.production.cuts?.find((entry) => entry.cut_id === cutId);
	if (!cut) return null;
	const cards = new Map(project.production.cards.map((card) => [card.card_id, card]));
	let at = 0;
	const lines = cut.entries.map((entry) => {
		const length = Math.max(0, entry.out_s - entry.in_s);
		const line = `${at.toFixed(1)}–${(at + length).toFixed(1)} s: ${cards.get(entry.card_id)?.beat ?? 'a shot'}`;
		at += length;
		return line;
	});
	return [`CUT: ${cut.name}, ${cutLength(cut).toFixed(1)} s, ${cut.entries.length} shots.`, `THE SHOTS IN ORDER:\n${lines.join('\n')}`].join('\n\n');
}

/** Names of people and references in the project, which must never reach a Suno field. */
const namesIn = (project: Project) => [...new Set((project.series?.scenes ?? []).flatMap((scene) => scene.characters).flatMap((name) => name.split(/\s+/)).filter((word) => /^[A-Z][a-z]{2,}/.test(word)))];

/** A rewrite: the fields as they stand and the operator's note on what is wrong with them. */
export interface ScoreRevision { note: string; previous: { title: string; styles: string; lyrics: string; exclude: string } }

/** What the cue is for, read from the project's title, so a trailer is scored as a trailer and not as a mood piece. */
function purpose(project: Project, seconds: number): string {
	const title = project.title ?? '';
	const trailer = /\b(trailer|teaser|promo|sizzle)\b/i.test(title);
	const length = `The cue is exactly ${Math.round(seconds)} s: it ends on the cut's last second, with the ending written to land there (no fade-out tail, nothing past the cut).`;
	return trailer
		? `WHAT IT IS FOR: "${title}", a trailer for a film or series. Score it as trailer music: momentum from the first seconds (a pulse or ostinato already moving), a build that keeps pushing, at most one full stop before the climax, then the climax and a short button. Risers and hits are allowed; never braams (the house sound excludes them). ${length}`
		: `WHAT IT IS FOR: "${title}". ${length}`;
}

export async function scorePrompt(client: AgentModelClient, project: Project, cutId: string, revision?: ScoreRevision): Promise<ScorePrompt | null> {
	const brief = cutBrief(project, cutId);
	if (!brief) return null;
	const cut = project.production.cuts?.find((entry) => entry.cut_id === cutId);
	const names = namesIn(project);
	const rewrite = revision?.note.trim()
		? `\n\nTHE LAST VERSION:\nTitle: ${revision.previous.title}\nStyles: ${revision.previous.styles}\nLyrics:\n${revision.previous.lyrics}\nExclude: ${revision.previous.exclude}\n\nTHE OPERATOR LISTENED TO IT AND SAYS: ${revision.note.trim()}\nRewrite the prompt to fix exactly that; keep what the note does not complain about.`
		: '';
	const ask = `${brief}\n\n${purpose(project, cut ? cutLength(cut) : 60)}${rewrite}\n\nWrite the Suno prompt for this cut, the GhostSuno way. Describe the music only: no film, show, character, artist or song names (never ${names.slice(0, 12).join(', ') || 'any names'}). Answer with only JSON: {"cue":"one line naming the cue (scene, mood, length)","styles":"the STYLES line: short comma tags, 150 to 300 characters, nothing to avoid in it","lyrics":"the LYRICS: each section tag on its own line, then its direction of a few words on the next line in its own brackets, like [Build] then [frame drums enter]; nothing outside brackets, since Suno sings any line that is not in brackets","exclude":"the EXCLUDE STYLES comma list","advice":"one line of slider advice, or empty"}`;
	return generateStructured(client, { system: await readAgentSkill('ghostsuno'), prompt: ask, maxOutputTokens: 2000, timeoutMs: 120_000 }, (value) => {
		const out = answer.parse(value);
		const leaked = names.filter((name) => new RegExp(`\\b${name}\\b`).test(`${out.styles}\n${out.lyrics}\n${out.exclude}`));
		if (leaked.length) throw new Error(`names in a Suno field: ${leaked.join(', ')}; describe the music instead`);
		return out;
	});
}

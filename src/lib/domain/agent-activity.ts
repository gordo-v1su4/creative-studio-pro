/**
 * What the Agent is doing right now, as one short line for the chat (Live chat 5, V1S-570): "Thinking…" from a
 * send until reply text starts, and a tool's own line while a tool runs. Null when nothing is pending or text is
 * already streaming (the reply is the sign of life then).
 */

type Part = { type: string; text?: string; state?: string };
type Message = { role: string; parts: Part[] };

export const THINKING = 'Thinking…';

/** A tool's line while it runs. Notion write tools draw their own "Drafting …" row, so they need none here. */
export const TOOL_LINES: Record<string, string> = {
	pitch_loglines: 'Pitching loglines…',
	read_series: 'Checking Notion…',
	write_series: 'Checking Notion for the show…',
	review_story: 'Looking over the whole story…'
};

export function agentActivity(messages: Message[], status: string): string | null {
	if (status !== 'submitted' && status !== 'streaming') return null;
	const last = messages.at(-1);
	if (!last || last.role !== 'assistant') return THINKING;
	const part = [...last.parts].reverse().find((entry) => entry.type !== 'step-start');
	if (!part) return THINKING;
	if (part.type === 'text') return part.text?.trim() ? null : THINKING;
	if (part.type.startsWith('tool-')) {
		const name = part.type.slice(5);
		const running = part.state !== 'output-available' && part.state !== 'output-error';
		if (!running) return THINKING;
		if (name === 'write_series') return TOOL_LINES.write_series;
		if (name.startsWith('write_')) return null;
		return TOOL_LINES[name] ?? `${name.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase())}…`;
	}
	return THINKING;
}

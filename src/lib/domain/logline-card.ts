/**
 * Live chat 7 (#94 / V1S-572): the Agent's pitched loglines as a card in the chat, the same spoken or typed.
 * The card only shows them; nothing is saved or made.
 */
export type LoglinePitch = { logline: string; description?: string };
export interface LoglinesCard { ok: true; card: 'loglines'; pitches: LoglinePitch[] }

export const loglinesCard = (pitches: LoglinePitch[]): LoglinesCard => ({ ok: true, card: 'loglines', pitches });

export const isLoglinesCard = (output: unknown): output is LoglinesCard =>
	!!output && typeof output === 'object' && (output as { card?: unknown }).card === 'loglines' && Array.isArray((output as { pitches?: unknown }).pitches);

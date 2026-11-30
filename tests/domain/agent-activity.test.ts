import { expect, test } from 'bun:test';
import { THINKING, agentActivity } from '../../src/lib/domain/agent-activity';

const user = { role: 'user', parts: [{ type: 'text', text: 'Build the story.' }] };
const agent = (...parts: Array<{ type: string; text?: string; state?: string }>) => ({ role: 'assistant', parts });

test('nothing shows when the Agent is not working', () => {
	expect(agentActivity([user], 'ready')).toBeNull();
	expect(agentActivity([user], 'error')).toBeNull();
});

test('"Thinking…" from the send until reply text streams, reasoning included', () => {
	expect(agentActivity([user], 'submitted')).toBe(THINKING);
	expect(agentActivity([user, agent({ type: 'step-start' })], 'streaming')).toBe(THINKING);
	expect(agentActivity([user, agent({ type: 'step-start' }, { type: 'reasoning', text: 'I need to…' })], 'streaming')).toBe(THINKING);
	expect(agentActivity([user, agent({ type: 'text', text: '' })], 'streaming')).toBe(THINKING);
	expect(agentActivity([user, agent({ type: 'text', text: 'Here is' })], 'streaming')).toBeNull();
});

test('a tool shows its own line while it runs, then back to thinking', () => {
	expect(agentActivity([user, agent({ type: 'tool-pitch_loglines', state: 'input-streaming' })], 'streaming')).toBe('Pitching loglines…');
	expect(agentActivity([user, agent({ type: 'tool-read_series', state: 'input-available' })], 'streaming')).toBe('Checking Notion…');
	expect(agentActivity([user, agent({ type: 'tool-write_series', state: 'input-available' })], 'streaming')).toBe('Checking Notion for the show…');
	expect(agentActivity([user, agent({ type: 'tool-read_series', state: 'output-available' }, { type: 'step-start' })], 'streaming')).toBe(THINKING);
	// Notion write cards draw their own "Drafting …" row.
	expect(agentActivity([user, agent({ type: 'tool-write_scene', state: 'input-streaming' })], 'streaming')).toBeNull();
});

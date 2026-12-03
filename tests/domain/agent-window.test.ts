import { describe, expect, test } from 'bun:test';
import { AGENT_PANEL_WIDTH, AGENT_PANEL_WIDTH_NARROW, barClick, chatShown, panelWidth, popupFeatures } from '../../src/lib/domain/agent-window';

/** Detached chat (gordo-v1su4/creative-studio-pro#150, V1S-618): docked panel or its own window, one copy. */
describe('agent window', () => {
	test('the Agent bar opens and collapses the panel, or brings the popped-out window forward', () => {
		expect(barClick('panel', false)).toBe('expand');
		expect(barClick('panel', true)).toBe('collapse');
		expect(barClick('window', false)).toBe('focus-window');
		expect(barClick('window', true)).toBe('focus-window');
	});

	test('the chat shows when the panel is open or it is in its own window', () => {
		expect(chatShown('panel', false)).toBe(false);
		expect(chatShown('panel', true)).toBe(true);
		expect(chatShown('window', false)).toBe(true);
	});

	test('the work gives the panel room only while it is docked and open', () => {
		expect(panelWidth('panel', true)).toBe(AGENT_PANEL_WIDTH);
		expect(panelWidth('panel', true, true)).toBe(AGENT_PANEL_WIDTH_NARROW);
		expect(panelWidth('panel', false)).toBe(0);
		expect(panelWidth('window', true)).toBe(0);
	});

	test('the window opens small at the right of the screen the app is on', () => {
		expect(popupFeatures({ availWidth: 1920, availHeight: 1040 })).toBe('popup=yes,width=440,height=760,left=1456,top=48');
		// A second monitor to the left: its own coordinates.
		expect(popupFeatures({ availLeft: -1920, availTop: 0, availWidth: 1920, availHeight: 1040 })).toBe('popup=yes,width=440,height=760,left=-464,top=48');
		// A small screen: it still fits.
		expect(popupFeatures({ availWidth: 400, availHeight: 600 })).toBe('popup=yes,width=368,height=536,left=8,top=48');
	});
});

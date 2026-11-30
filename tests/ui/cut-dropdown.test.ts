import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const stage = readFileSync('src/lib/ui/cut/CutStage.svelte', 'utf8');
const editor = readFileSync('src/lib/ui/cut/EditorStep.svelte', 'utf8');
const deliver = readFileSync('src/lib/ui/cut/ExportStep.svelte', 'utf8');
const markup = (source: string) => source.slice(source.indexOf('</script>'), source.indexOf('<style>'));

// Editor 4 (#107, ADR 0015): Cut reads Picture · Editor · Sound · Deliver.

test('the Editor view opens whatever is locked, and Deliver says Deliver where it said Export', () => {
	// The Editor branch comes before the "nothing locked" state, so its list and empty state always show.
	expect(markup(stage).indexOf("step === 'editor'")).toBeLessThan(markup(stage).indexOf('version === null || blocked'));
	expect(markup(stage)).toContain('<EditorStep');
	expect(markup(deliver)).toContain("done ? 'Deliver again' : 'Deliver'");
	expect(markup(deliver)).not.toMatch(/>[^<{]*\bExport/);
	expect(markup(stage)).not.toMatch(/'Export'/);
});

test("the Editor view lists the Editor's copies, with an empty state until there are any", () => {
	expect(editor).toContain('editorCopiesOf(');
	expect(markup(editor)).toContain('No edit passes yet');
	expect(markup(editor)).toContain('from v{copy.from}');
});

test('Duplicate sits with Lock, saves the waiting edit first, then opens the copy', () => {
	expect(stage).toContain("command: 'duplicate_cut'");
	expect(stage.indexOf('await player.flushSave()', stage.indexOf('async function duplicate'))).toBeLessThan(stage.indexOf("'duplicate_cut'"));
	expect(markup(stage)).toContain("{duplicating ? 'Duplicating…' : 'Duplicate'}");
});

test('the Editor view draws no borders and keeps its rows to one line', () => {
	const css = editor.slice(editor.indexOf('<style>'));
	expect(css).not.toMatch(/border(-(top|bottom|left|right))?: [^0;]/);
	expect(css).toMatch(/\.copy \{[^}]*white-space: nowrap;/);
});

import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';

/**
 * A Live chat ledger write to data/live-chat-ledger.json once made Vite reload the page and drop every call.
 * data/ (CSP_PROJECT_ROOT, app settings, the ledger) and agent worktrees must stay out of Vite's watch.
 */
test('vite server.watch.ignored covers data/ and .claude/worktrees/', async () => {
	const source = await readFile('vite.config.ts', 'utf8');
	const match = source.match(/watch:\s*\{[^}]*ignored:\s*\[([^\]]*)\]/);
	expect(match).not.toBeNull();
	const ignored = [...match![1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
	expect(ignored).toContain('**/data/**');
	expect(ignored).toContain('**/.claude/worktrees/**');
});

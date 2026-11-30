/**
 * Live chat 11 (V1S-576): the model's replies are Markdown; the chat shows them formatted instead of raw
 * (`**Action**`). A small, safe subset: paragraphs, headings (shown as a strong line), bullet and numbered
 * lists, bold, italics and inline code. All text is escaped first, so a reply can never add HTML.
 */

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function inline(text: string): string {
	return escape(text)
		.replace(/`([^`]+)`/g, '<code>$1</code>')
		.replace(/\*\*([^*]+?)\*\*|__([^_]+?)__/g, (_, a, b) => `<strong>${a ?? b}</strong>`)
		.replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\*)/g, '$1<em>$2</em>')
		.replace(/(^|[^_\w])_([^_\s][^_]*?)_(?![_\w])/g, '$1<em>$2</em>');
}

export function chatMarkdown(text: string): string {
	const out: string[] = [];
	type List = { tag: 'ul' | 'ol'; items: string[] };
	let list = null as List | null;
	let para: string[] = [];
	const flushPara = () => { if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; };
	const flushList = () => { if (list) out.push(`<${list.tag}>${list.items.map((item) => `<li>${item}</li>`).join('')}</${list.tag}>`); list = null; };

	for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
		const line = raw.trimEnd();
		const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
		const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
		const heading = /^\s*#{1,6}\s+(.*)$/.exec(line);
		if (!line.trim()) { flushPara(); flushList(); continue; }
		if (heading) { flushPara(); flushList(); out.push(`<p class="h">${inline(heading[1])}</p>`); continue; }
		if (bullet || numbered) {
			flushPara();
			const tag = bullet ? 'ul' : 'ol';
			const current: List = list?.tag === tag ? list : (flushList(), (list = { tag, items: [] }));
			current.items.push(inline((bullet ?? numbered)![1]));
			continue;
		}
		flushList();
		para.push(line.trim());
	}
	flushPara();
	flushList();
	return out.join('');
}

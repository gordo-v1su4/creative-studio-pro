/**
 * The pixel size of a PNG, JPEG or WebP, read from the file's own header (no decoder, no dependency). Prep's
 * intake uses it to tell a sheet in the house shape from any other picture. Null when the bytes say nothing.
 */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const tag = (at: number, length = 4) => (at + length <= bytes.length ? String.fromCharCode(...bytes.subarray(at, at + length)) : '');
	const sized = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : null);
	if (bytes.length >= 24 && bytes[0] === 0x89 && tag(1, 3) === 'PNG' && tag(12) === 'IHDR') return sized(view.getUint32(16), view.getUint32(20));
	if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
		let at = 2;
		while (at + 9 <= bytes.length && bytes[at] === 0xff) {
			const marker = bytes[at + 1];
			// Start-of-frame markers carry the size; C4, C8 and CC share the range and do not.
			if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return sized(view.getUint16(at + 7), view.getUint16(at + 5));
			at += 2 + view.getUint16(at + 2);
		}
		return null;
	}
	if (tag(0) === 'RIFF' && tag(8) === 'WEBP') {
		const chunk = tag(12);
		if (chunk === 'VP8X' && bytes.length >= 30) return sized(1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)), 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)));
		if (chunk === 'VP8 ' && bytes.length >= 30) return sized(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
		if (chunk === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) { const packed = view.getUint32(21, true); return sized(1 + (packed & 0x3fff), 1 + ((packed >>> 14) & 0x3fff)); }
	}
	return null;
}

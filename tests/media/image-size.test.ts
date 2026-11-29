import { expect, test } from 'bun:test';
import { imageSize } from '../../src/lib/media/image-size';

const bytes = (...parts: Array<number[] | string>) => Uint8Array.from(parts.flatMap((part) => (typeof part === 'string' ? [...part].map((letter) => letter.charCodeAt(0)) : part)));
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const be16 = (n: number) => [(n >>> 8) & 255, n & 255];
const le24 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255];

test('a PNG says its size in its first chunk', () => {
	expect(imageSize(bytes([137, 80, 78, 71, 13, 10, 26, 10], be32(13), 'IHDR', be32(2048), be32(1152), [8, 6, 0, 0, 0]))).toEqual({ width: 2048, height: 1152 });
});

test('a JPEG says it in its frame header, after whatever segments come first', () => {
	const app0 = [0xff, 0xe0, ...be16(4), 1, 2];
	const sof2 = [0xff, 0xc2, ...be16(11), 8, ...be16(1000), ...be16(800), 3, 0, 0];
	expect(imageSize(bytes([0xff, 0xd8], app0, sof2))).toEqual({ width: 800, height: 1000 });
});

test('a WebP says it in one of three ways', () => {
	const riff = (chunk: number[] | string, body: number[]) => bytes('RIFF', [0, 0, 0, 0], 'WEBP', chunk, [0, 0, 0, 0], body);
	expect(imageSize(riff('VP8X', [0, 0, 0, 0, ...le24(1919), ...le24(1079)]))).toEqual({ width: 1920, height: 1080 });
	expect(imageSize(riff('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, 0x40, 0x06, 0x84, 0x03]))).toEqual({ width: 1600, height: 900 });
	// Lossless: 14 bits of width-1, then 14 bits of height-1, after the 0x2f mark.
	const w = 1599, h = 899, packed = w | (h << 14);
	expect(imageSize(riff('VP8L', [0x2f, packed & 255, (packed >>> 8) & 255, (packed >>> 16) & 255, (packed >>> 24) & 255]))).toEqual({ width: 1600, height: 900 });
});

test('anything else has no size', () => {
	expect(imageSize(bytes('GIF89a'))).toBeNull();
	expect(imageSize(new Uint8Array())).toBeNull();
	expect(imageSize(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBeNull();
});

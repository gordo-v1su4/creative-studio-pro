import { describe, expect, test } from 'bun:test';
import { ReviewRoomError } from '../../src/lib/server/review-room';
import { isRefusal } from '../../src/lib/server/review-room-takes';

describe('isRefusal: only a 4xx before the upload was completed means nothing was stored', () => {
	test('a 4xx before completing is a refusal', () => {
		expect(isRefusal(new ReviewRoomError(400, 'Upload class does not match'))).toBe(true);
	});
	test('a 4xx at or after completing is not: the version may be stored', () => {
		const late = new ReviewRoomError(409, 'metadata conflict');
		late.afterStore = true;
		expect(isRefusal(late)).toBe(false);
	});
	test('a 5xx, a network error or a local failure is not', () => {
		expect(isRefusal(new ReviewRoomError(503, 'unavailable'))).toBe(false);
		expect(isRefusal(new TypeError('fetch failed'))).toBe(false);
		expect(isRefusal(new Error('ffmpeg could not make the poster'))).toBe(false);
	});
});

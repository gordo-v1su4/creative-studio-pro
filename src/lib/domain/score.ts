/**
 * Credits one Suno score request costs (#131): `audio-create` makes two songs at suno.com's standard price. Suno's tool
 * schema gives no number and has no dry run for songs (2026-12-02), so this is the price the button shows; each
 * request also records the account's credits before and after, so the real charge is on the request.
 */
export const SCORE_REQUEST_CREDITS = 10;

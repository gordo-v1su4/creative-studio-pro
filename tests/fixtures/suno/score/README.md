# Suno score replies (#131)

What the score flow reads back from Suno. **Not yet captured from the real server** (2026-12-02): the workstation
had no Suno sign-in, and `audio-create` and `audio-download` cannot be captured without spending. These files follow
the shapes Suno's live tool descriptions give (`../tools.json`: `audio-create` answers `clip_ids`, `audio-retrieve`
answers the clip with its `status`, `audio-download` answers `url`, `requires_credit` or `processing`).

Replace them after the operator's first live run:

- `audio-retrieve-complete.json`: `bun scripts/suno-capture-tools.ts` after Connect Suno writes it (reads only).
- `audio-create.json` and `audio-download.json`: from the first live request's answers, with ids replaced by
  `example-clip-1` / `example-clip-2` and every address by `https://cdn1.suno.ai/example-clip-N.mp3`.

## Use this take (#160): WAV and stems

Also **not captured** (2026-12-02): a WAV download and a stem split spend (a download credit; 10 credits for `two`
stems, per Suno's `audio-stems-create` description). Shapes follow `../tools.json`'s descriptions:
`audio-download-wav.json` (`url` on Suno's S3 bucket), `audio-stems-create.json` (the group `id`, `status`),
`audio-stems-retrieve-*.json` (`status` and `stems`, each with its `audio_id` and `take`; the field naming the part is
read loosely from `stem`/`part`/`type`/`name`). After the first watched live Use, replace them with the real answers
(ids replaced as above) and check `stemsOf` in `src/lib/server/score-takes.ts` still finds the vocals and instrumental.

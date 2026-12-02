Replies from Hosted Studio (studio.v1su4.com) for `bun run pull-project` (GitHub #123), read with GETs only and the
operator token as `x-csp-gateway`, on 2026-12-02 after the export route was released (main c9c489d).

- `projects.json`: `GET /api/projects`, verbatim.
- `tr130-canvas-layout.json`, `tr130-series.json`: `GET /api/projects/01a2067a-6cdc-7d1f-b28c-19429297cb80/export/`
  `canvas-layout.json` and `series.json`, verbatim.
- `tr130-ledger-tail.jsonl`: the last line of `…/export/ledger.jsonl` (the whole ledger is 38 MB; the app's project is
  the last record's).
- `tr130-prep-404.json`: `…/export/prep.json`, which answers `404` with this body: TR130 has no Prep.
- A wrong token gets `401` with the text `Sign in through the studio domain`. Before the release, the export route got
  SvelteKit's own `404` HTML page.

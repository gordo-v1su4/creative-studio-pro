Replies from Hosted Studio (studio.v1su4.com) for `bun run pull-project` (GitHub #123), read with GETs only and the
operator token as `x-csp-gateway`, on 2026-12-02.

- `projects.json`: `GET /api/projects`, verbatim.
- `tr130-canvas-layout.json`: TR130's layout, from `GET /api/projects/01a2067a-6cdc-7d1f-b28c-19429297cb80`.
- `tr130-ledger-tail.jsonl`: one ledger record holding TR130 as that same reply has it (the real ledger is too large
  to keep; the app reads only the last record's project).
- `tr130-prep.json`, `tr130-series.json`: for now TR110's Prep and the Blood Rush series record from the Mac's copy;
  replaced with TR130's own export replies once the export route is released.
- A wrong token gets `401` with the text `Sign in through the studio domain`. Before the export route was released,
  `GET /api/projects/<id>/export/<file>` got SvelteKit's own `404` HTML page.

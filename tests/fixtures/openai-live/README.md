# GPT-Live reply fixtures

Captured live on 2026-11-30 (Live chat 1, gordo-v1su4/creative-studio-pro#98) from one 42-second test call:
`gpt-live-1.1`, voice `gleam`, client delegation, `wake_policy: speech`, `idle_timeout_s: 20`, instructions from
`prompts/live-chat.md` (with test values: Blood Rush, TR130, Shots, DRP_0040 selected).

- `session-create.json`: the request to `POST /v1/live/sessions` (made with the `openai` SDK's `client.live.create`,
  v7.65.0) and its reply (`session.id`, `transport.sdp`). Instructions are replaced by a pointer; SDP ICE credentials,
  fingerprints and candidates are scrubbed.
- `session-events.jsonl`: every data-channel event in order, one per line, as `{ dir, at, event }` where `dir` is
  `server` (from OpenAI) or `client` (sent by the page). It holds `session.started`, input and output transcript
  deltas, one `session.delegation.created`, the client's `session.commentary.append` (a fixed stand-in for the
  Agent's answer) and its `session.commentary.appended`, `session.usage.updated`, `session.close` and
  `session.closed` with `usage: { active_seconds: 42, paused_seconds: 0, seconds: 42 }`.

Not captured yet: `session.paused` / `session.resumed` (the call never went quiet for 20 s), an error event, and
`session.thinking.append`. Capture them on the first watched live run of ticket 6 and add them here.

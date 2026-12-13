# Handoff: Gemini Live voice + the council (R&D)

Written 2026-12-11 (evening, ET) so a Claude Code session can carry this on. Branch: `rnd/gemini-live-council`, off
`main` at `cb3a7ba`. Nothing here is on `main` or on studio.v1su4.com.

## What the operator asked for (his words, condensed)

- GPT-Live (ADR 0014) is awkward: it only talks, can't see the screen, and every move goes through a hand-over to a
  second agent. Try **Gemini Live**: it can see what's on screen in real time, so in a review he can go to a point in
  the trailer, say "this doesn't work because of this", circle something, "this frame I don't like", and go back and
  forth. Keep GPT-Live behind a switch to compare. Frames only while he asks it to look.
- Writing can stay in the background (Kimi, GPT or Claude). Gemini is best at video, Claude at writing, GPT at
  understanding: "find a smart, cool way where they can all communicate".
- **The council**: several models judge an Editor pass, each gives its two cents, then they agree. Modelled on Theo
  Browne's `council` skill (`t3dotgg/tstack`, `skills/council`, MIT): three flagship models from three providers,
  parallel, read-only, score out of 10, re-review until they agree, fight scope creep.
- "Just throw something together on a branch, not attached to anything, and show me something that works." It's an
  experiment, not a do-or-die.

## His rules for this work

- One branch, one big PR to `main` at the very end. **Ask him before tagging Greptile** (it costs him). Merge only on
  his word: a push to `main` releases to studio.v1su4.com (Deploy to App VM).
- Latency is his top concern. Light GSAP motion is welcome.
- Bun only. Anything that spends credits or writes outside the app needs his word each time.

## What's built (4 commits)

| Commit | What |
| --- | --- |
| `8c725f3` | Settings: `live_chat.engine` (`gpt-live` / `gemini-live`), `council.daily_usd` (default 5). Optional `CSP_ANTHROPIC_API_KEY` in `.env.example`. |
| `1eb5789` | The council. `src/lib/domain/council.ts`, `src/lib/server/council.ts`, `GET/POST /api/projects/[id]/cuts/council`, `src/lib/ui/cut/council-run.svelte.ts`, "Ask the council" card in `EditorStep.svelte`, ADR 0019, CONTEXT terms (Council, Seat, Council round). |
| `3f572fe` | Gemini Live. `src/lib/domain/gemini-live.ts` (setup, 3 tools, server message reader, token pricing, PCM), `src/lib/server/gemini-live.ts` + `POST /api/projects/[id]/live-chat/gemini` (mints a `v1beta/auth_tokens` token locked to `gemini-4-live`), `prompts/gemini-live.md`, `src/lib/ui/chat/gemini-socket.ts` (WebSocket, AudioWorklet mic at 16 kHz, 24 kHz playback, resume on goAway), `live-chat.svelte.ts` (the ask pipeline pulled into `runTask`, shared by both voices; tools `app` / `watch` / `ask_council`), `LiveMarkLayer.svelte` + `live-marks.svelte.ts` + `live-frame.ts` (Mark key on the cut player and the Viewer; marks drawn into the frames), Voice switch in Settings → Live chat, ledger priced by tokens for Gemini sessions, ADR 0020, CONTEXT term Mark. |
| next | `thinkingLevel: MINIMAL` for Gemini 4 Live (non-blocking tools are reported to loop at higher levels). |

Checks at the tip: `bun test` 2268 tests, 0 fail; `bun run check` 0 errors; `bun run build` ok.

### The council in one paragraph

Seats: **Gemini** (`gemini-3.1-pro-preview`, the Editor's model) watches the burnt-counter mp4 of a locked version;
**GPT** (`gpt-6.1-sol`) and **Claude** (`claude-opus-5-5`, plain fetch to the Messages API) read up to 24 labelled
stills. Without `CSP_ANTHROPIC_API_KEY` the project's Agent model takes the third seat if it can see images. Round 1 in
parallel → notes merged (±1 s, same entry, agree count) → round 2 (each seat agrees/disagrees, text only) when they
differ → Gemini chairs a short spoken verdict (plain fallback if it fails). Writes nothing to the project; each run is
logged to `council-runs.jsonl` beside the app settings; refuses past the daily budget (`OVER_BUDGET`).

### The Gemini voice in one paragraph

Settings → Live chat → Voice → Gemini Live. The browser gets a one-session token from our server and opens Google's
socket itself (the key never leaves the server). `app` runs the operator's words through the same pipeline a GPT-Live
hand-over uses (talk level, score moves, regex moves, the fast reader, logline picks, the Editor's notes, picture
asks, then the Agent), so writing still happens on the Agent with the house skills. `watch` sends the player's picture
once a second (≤768 px, labelled shot code and frame) for up to a minute; drawing with the Mark key starts it too.
`ask_council` runs the council on the newest locked version of the cut on screen and speaks the verdict.

## Not verified (no keys in the cloud session that built it)

Nothing has run against Google, OpenAI or Anthropic. In order of risk:

1. **Gemini Live socket**: the constrained endpoint URL (`…v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=`),
   the setup fields, `thinkingConfig`, tool `behavior: NON_BLOCKING`, `scheduling: WHEN_IDLE`, and whether
   `clientContent` with `turnComplete: false` (used for "On screen now" lines) interrupts the voice. Docs read:
   ai.google.dev/api/live, …/live-api/ephemeral-tokens, …/live-api/capabilities, the Dec 2 Gemini 4 Live post.
   Forum reports on `gemini-4-live`: tool calls spoken instead of made, empty turns, talking on after a SILENT reply.
   Fallback: `gemini-3.8-live` (steadier, >1 s to first audio, takes no thinking level).
2. **Usage**: whether `usageMetadata` is per turn (we add it up) or cumulative (we'd overcount).
3. **Council requests**: `gpt-6.1-sol` id and price (guessed at twice `gpt-6.1-terra`), the Claude request
   (API version `2026-10-21`, adaptive thinking, structured output, `server-side-fallback-2026-07-01` beta header:
   drop the beta if it's refused), Gemini chair.
4. **Marks**: strokes are kept in screen coordinates and mapped onto the picture at grab time (object-fit contain);
   scrolling between drawing and the next frame would shift them.

## Next steps

1. The operator's first watched Gemini call on his Mac (`bun run dev`, localhost:5175, Settings → Live chat → Voice).
   Fix what breaks on this branch. A good script: "let's go to the cut", "watch this bit", draw a circle,
   "this frame I don't like", "give me a Suno prompt that's more trailer", "play take one against the cut",
   "ask the council if the ending lands".
2. One council run on a locked TR130/TR120 version, watched (costs model fees, under $1).
3. Open questions for him: should the Agent seat count toward the budget (it counts $0 now)? Gemini watches the whole
   version even when asked about a stretch (trim the burn?). Pin council notes as markers on the cut? Keep the
   council's second round always, or only on disagreement (now: only when they differ)?
4. Add `CSP_ANTHROPIC_API_KEY` to BWS and the env table in the Hermes vault note
   (`04-Projects/Creative Studio Pro/README.md`); `check:env` skipped that table here because the vault isn't on disk.
5. When he's happy: one PR `rnd/gemini-live-council` → `main`, then ask him before `@greptileai review`.

Session notes from the thread that built it: `/mnt/project-files/.task-notes/cmsg_01R9ALMvNGm8tDCjfc3imiNQ7PPy2c85UnRoVBiM7Wt3C8/working-notes.md`
(project files of the Claude Duet project; not in the repo).

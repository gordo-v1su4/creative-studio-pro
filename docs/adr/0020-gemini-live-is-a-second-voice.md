---
status: experimental (2026-12-11), branch rnd/gemini-live-council
---

# Gemini Live is a second voice that can see

The operator found GPT-Live awkward to work with (ADR 0014): it only talks, it can't see the screen, and everything it does goes through a hand-over to a second model. Reviewing a trailer should feel like sitting with someone: go to a point, say "this doesn't work because of this", circle a hand, "this frame I don't like", and go back and forth. So a Live chat can now use **Gemini Live** (`gemini-4-live`, preview since 2026-12-02) instead, chosen in Settings → Live chat → Voice. GPT-Live stays, so the two can be compared on real calls.

**How it works.**
- **The connection.** The server mints a short-lived token (`v1beta/auth_tokens`, one session, locked to the model); the browser opens Google's WebSocket with it. Audio goes up as 16 kHz PCM and comes back as 24 kHz PCM. The key stays on the server. Google ends a connection about every ten minutes; the app resumes the same conversation with the resumption handle, and context compression keeps a session with pictures from stopping at two minutes.
- **Three tools**, in `prompts/gemini-live.md`:
  - **`app`**: every move and every piece of work, in the operator's words. It runs the same pipeline a GPT-Live hand-over does (talk level, score moves, moves, the fast reader, logline picks, the Editor's notes, picture asks, then the Agent), so writing still goes to the Agent in the background with the house skills, and the voice keeps talking while it runs (non-blocking tools).
  - **`watch`**: frames of the player on screen, about one a second, at most 768 px wide, labelled with the shot code and frame, for up to a minute after the last ask. Only while it looks, so a call stays cheap.
  - **`ask_council`**: the council (ADR 0019) on the newest locked version of the cut on screen.
- **Marks.** During a Gemini Live call each player has a Mark key; with it on, the operator draws on the picture, the marks go into the frames in red, and drawing starts frames by itself. Marks fade after 20 seconds.
- **Cost.** Billed by tokens (about $0.005 a minute listening, $0.018 talking, $0.002 watching, Google's paid tier, read 2026-12-11). The same ledger and daily warning as GPT-Live; a Gemini session is priced by its tokens.

**Consequences:** no new key (the Editor's `GEMINI_API_KEY`); a new prompt to keep in step with `prompts/live-chat.md`; the ledger's entries carry an engine and token counts. Gemini 4 Live is a preview: Google's forum has reports of it speaking a tool call instead of making it, and of empty turns. Not yet tried on a live call; the first call is the operator's, watched.

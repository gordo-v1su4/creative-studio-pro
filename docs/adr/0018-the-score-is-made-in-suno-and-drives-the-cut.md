---
status: accepted (2026-12-02)
---

# The score is made in Suno from the rough cut, and then drives the cut

Until now the score was copied by hand. GHOSTSUNO wrote the three Suno fields from a cut (`ScorePromptPanel`, `score-prompt.ts`), the operator pasted them into Suno, and brought a song back. The operator wants the app to make the score itself, and wants the music to lead: "I am very much a music drives the cut."

**How it works**

1. **The rough cut is the guide, not a lock.** It says roughly when things should start: the build, the turn, the climax, the end. It doesn't need to be a locked version. GHOSTSUNO already reads the cut's timing into the prompt; nothing new is added there.
2. **Suno makes two score takes.** The app sends GHOSTSUNO's prompt to Suno. Every request shows its credit price first and waits for the operator's click (the same rule as renders). The operator's Premier plan pays, in credits.
3. **The operator picks one, or deletes both and runs again.** Unpicked takes are deleted; nothing the app doesn't use is kept. The pick becomes the project's **score** (`production.score` / `cut.music`), stored in the studio store and then Review Room as a Score asset with versions (`BLR_TR130_SCORE_v001`), like a take (ADR 0016).
4. **Then the music drives the cut.** A **fit pass** makes a new cut from the rough cut, timed to the score. It uses the beat and section analysis the app already runs: the build, the climax and the end land on the music's sections, and cuts snap to beats. The rough cut's timings are kept as guidance, with some give, not as fixed points. The Editor (Gemini, ADR 0015) runs the pass the way it edits any copy: through moves the app can undo, with notes. The operator keeps or rejects the result, and the rough cut is never changed.

**The connection: Suno's MCP now, its API later.** Suno has no self-serve API key. Its official developer API (`api.suno.com/v0`, `sk_live_` bearer keys, webhooks signed with `Suno-Signature`) exists, and the operator has a portal account, but no plan is set on it yet. The reference lists no generation endpoint and the console can't make a key. Suno's MCP (`https://api.suno.com/mcp`) works on the operator's account today. It uses standard MCP OAuth 2.1: dynamic client registration, PKCE S256, and a refresh token, with tools such as `audio-create`, `audio-extensions-create`, `library-list` and `billing-credits`. So the server connects as an MCP client with the operator's sign-in, kept on the App VM like the Higgsfield sign-in (#127). It reads the live tool schemas instead of hard-coding them. When Suno switches on generation for the API account, the same score step moves to the API behind the same interface.

**Not chosen**
- **Resellers** (sunoapi.org and similar). They run on pooled accounts, break Suno's terms, and the music isn't the operator's to use commercially.
- **Cookie-driven self-hosted wrappers.** They break the terms and put the account at risk.

**Consequences**
- The **Score** step moves into the Cut stage's Sound tab, beside the music lane. Cut's "Score prompt" button goes.
- The App VM keeps a Suno sign-in (refresh token) on a private volume. A "Connect Suno" step signs in once, and the app says plainly when it needs signing in again.
- Trailers first. Episodes later, on the same path.
- New terms in `CONTEXT.md`: **score take** and **fit pass**.

**Amended 2026-12-02: the take is the cut's exact length.** The request first asked Suno for a soft length (`duration_strict: false`), so a song could end on an outro a few seconds past the cut. On TR120 Cut 1 (60.1 s) Take 1 came back 63.2 s, and the operator wants the music to end where the timeline ends (operator, Q14; #146). The request now sends the cut's length with `duration_strict: true` whenever Suno's schema has that switch, and GHOSTSUNO is told to land the ending on the cut's last second. The rough cut is still a guide for where the build and climax fall; only the total length is now fixed.

# One real edit pass (Editor 1, #104 / V1S-581)

Recorded on 2026-11-30 at 21:47 UTC with `bun scripts/record-editor-pass.ts`, on the operator's yes. The pass ran on a throwaway APFS copy of `data/projects`, never the real data.

**What was watched:**
- TR105, "A1 · The turning", v1: 31 entries, 60.1 s, 24 fps.
- It was locked in the copy only, and has no mix, so there is no sound.
- The low-res mp4 (1.3 MB) had the frame counter burnt in and went inline.

**The call:**
- Model: `gemini-3.1-pro-preview`, at high media resolution with high thinking.
- Tokens in: 24,212 (15,840 video and 8,372 text).
- Tokens out: 6,382 (1,057 answer and 5,325 thinking).
- It cost **$0.125** and took 50 s.
- The reply: 8 moves (all applied) and 7 notes.

**Files:**
- `request.json`: the `generateContent` body as sent. The video is replaced by a placeholder; the system instruction is the filled `prompts/editor.md`.
- `reply.json`: Gemini's reply body, verbatim.
- `cut.json`: what was watched. It holds the version's entries, the counter's per-entry codes, frame rates and lengths, and the cards and takes they name. The route test rebuilds the cut from it.
- `recording.json`: when, what and the cost.

**Scrubbing:** the API key never appears. The throwaway project root is replaced with `<projects>`. Project, cut and take ids are left in: the route test needs them, and they are from a copy.

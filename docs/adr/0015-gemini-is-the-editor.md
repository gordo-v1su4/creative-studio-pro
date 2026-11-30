---
status: accepted (2026-11-30)
---

# Gemini is the Editor: it edits a copy and leaves notes

Once a cut is assembled, the operator wants a second pair of eyes on it. That means a model that watches the whole cut, sound included, and does part of the work:
- tighten it
- drop what doesn't make sense
- move cuts
- show where a missing shot belongs
- point out takes that are technically wrong or break continuity
- suggest better visual payoffs (a late reveal, someone out of frame, a stronger angle)

We chose Google's Gemini (a Pro model through the Gemini API, pay as you go) for this role and call it **the Editor**. It watches the exported mp4 of a locked cut version natively. It doesn't need frame grabs, and one pass on a two-minute cut costs about ten cents. The voice (GPT-Live) and the Agent (Kimi) were both tried on this job. GPT-Live can't see, and Kimi has to work from a handful of stills taken from the cut, slowly. Frame-sequence preprocessing is what the operator wanted to avoid.

**How it works.** The Editor never touches the operator's cut.
- **The copy.** An **edit pass** runs on one locked version and makes a new cut from it (for example "TRL01 v004 · Editor"). It changes that copy only through moves the app can undo: trim, drop, reorder, split, speed ramp, swap to another existing take of the same shot, and insert a missing shot.
- **Its notes.** It leaves **editor's notes** as **markers** pinned to frames, which the operator keeps, reverts or denies one by one.
- **The operator's markers.** These are copied into the pass as instructions ("their foot looks weird, redo").
- **Burnt-in counter.** The mp4 it watches has the per-shot frame counter burnt in, so the operator and the Editor point at the same frames.
- **Placement and cost.** It lives in the Cut stage as **Picture · Editor · Sound · Deliver**. Each pass shows its price first and is logged.
- **Limits.** It never renders and never writes outside the app. A missing shot is a text card, and a still costs a click with its price shown first.

**Consequences:**
- A second model vendor and key (`GEMINI_API_KEY`, kept in BWS).
- New terms in `CONTEXT.md`: Editor, edit pass, editor's notes, marker.
- Export is renamed Deliver.
- The players get a frame-counter overlay that is never burnt into a deliverable.
- A council of several models was considered and left for later.

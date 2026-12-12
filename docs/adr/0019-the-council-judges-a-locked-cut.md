---
status: experimental (2026-12-11)
---

# The council judges a locked cut: three models, notes only

ADR 0015 made Gemini the Editor and left "a council of several models" for later. The operator wants it now: "it's a council, so they're all gonna give their 2 cents, and then they're gonna agree on something." Each model has its strength. Gemini is best at understanding video. Claude is probably the best writer. ChatGPT is good at understanding. So the council asks three companies' models the same question and lets them talk to each other, instead of trusting one.

**How it works.** The council judges one locked cut version, or a stretch of it, and answers the operator's question if they asked one ("does the ending land?").
- **The seats.** Gemini Pro (`gemini-3.1-pro-preview`) watches the same mp4 the Editor watches, with the frame counter burnt in and the mix if there is one. GPT Sol (`gpt-6.1-sol`) and Claude Opus (`claude-opus-5-5`) each see up to 24 stills of the stretch, each labelled with its time and shot code. Without a Claude key the project's Agent model takes the third seat, if it can take images. A seat that can't sit is reported, never quietly filled by another model.
- **Round 1.** Every seat answers at once: notes (a time, a kind, the note, a severity of 1 to 3), a score out of 10 and a summary. Each seat has its own timeout, and a seat that fails doesn't sink the others.
- **Merging.** Notes from different seats on the same entry, within a second of each other, become one note that says who raised it and how many agree.
- **Round 2.** This runs only when two or more seats answered and not every note has all of them behind it. Each seat reads the merged notes and everyone's summaries, as text only, so it is cheap. It answers agree or disagree to each note and gives a revised score.
- **The chair.** Gemini, as text only, writes the verdict: two or three plain sentences the voice can say, under 400 characters, plus what the seats agreed and where they still differ. If the chair fails, the app builds a plain verdict from the scores and agree counts.
- **Scope.** There is one more round at most, and no new notes in it. This follows the council idea it borrows from (three providers, scores out of 10, a chair, "fight scope creep"): agreement is asked for once, not chased.

**Cost: a daily budget, not a price question.** A run can start from a spoken or clicked ask with no per-run price question, as long as today's council spend is under `council.daily_usd` in Settings ($5 by default). Past that, it refuses with `OVER_BUDGET` and says the amount. Each run, failed ones too, is logged with its seats, rounds, cost and time in `council-runs.jsonl` beside the app settings, and today's spend is read from that log. By the estimate, a two-minute cut costs about $0.50 with all three seats (so about ten runs a day on the default budget).

**Limits.** The council is read-only on the project: it writes no markers, makes no copy, never renders and never writes outside the app. Its notes are words on a card. The operator acts on them, or asks the Editor for an edit pass.

**Consequences**
- A third model vendor and key: `CSP_ANTHROPIC_API_KEY`, which is optional. Claude is reached by plain fetch to the Messages API, so no new dependency is added.
- GPT Sol's price is an estimate (twice gpt-6.1-terra), and the Agent seat counts $0 because the app doesn't know its provider's prices.
- The Gemini seat watches the whole version even when a stretch is asked for, and is told to judge only that stretch.
- New terms in `CONTEXT.md`: Council, Seat, Council round.
- Not yet chosen: whether council notes can become markers on an Editor's copy, and whether the voice starts a run itself.

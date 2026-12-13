# Plan: walk a new project through with Gemini Live

Written 2026-12-13 at the operator's ask: try Gemini Live as the voice, on a **new project**, from the front door to a
cut the council judges. The code is on branch `rnd/gemini-live-council` (see `HANDOFF.md` beside this file for what
is built and what is untested). It is not on `main` or studio.v1su4.com yet, so this walkthrough runs on the
operator's Mac, on `localhost:5175`.

## Before the call

1. On the Mac: `git fetch && git checkout rnd/gemini-live-council && bun install && bun run dev`.
2. `.env.local` has `GEMINI_API_KEY` (it does: the Editor uses it) and, for the council's third seat,
   `CSP_ANTHROPIC_API_KEY` (new; add it to BWS and the vault's env table first). Without it the Agent's model sits in.
3. Settings → Live chat → **Voice: Gemini Live**. Set the daily warning (default $2) and the council budget ($5).
4. Have Claude Code open on the branch to fix what breaks between stages (one branch, one PR at the end).

Cost to expect: Gemini Live about 2.3¢ a minute of talk (watching adds about 0.2¢ a minute), so a one-hour walkthrough
is roughly $1.50. Writing on the Agent is billed by its own provider. A council run is about $0.50 on a two-minute cut.
Renders (Higgsfield) and Suno downloads still need the operator's yes on a card every time.

## The walkthrough, stage by stage

Each stage: what to say, what Gemini should do, what to note if it doesn't. Write every miss in **Findings** below
as it happens (what was said, what it did, what it should have done).

### 0. Front door (new project)
- Open the front door, start a Live chat. Say: "Let's start a new show." → it should ask "Do you have your story?"
  and act on the spoken answer.
- No story: "Pitch me three loglines about …" → `app` hands it to the Agent; the voice keeps talking; the loglines card
  lands; "the second one" builds the story from that pick.
- Check: the voice never claims a card is up before it is; it waits for the Agent's answer.

### 1. Story
- "Go to Story." "What are the scenes so far?" "Make the second scene darker." (Agent writes; Notion writes stay cards.)
- Check: moves happen at once (latency), writing runs in the background with the voice still talking.

### 2. Prep
- "Go to Prep." "What references are missing?" "Show me Kai's sheet." Turn **Mark** on, circle a detail:
  "this jacket is wrong". → frames start by themselves, it should talk about the circled area.
- Check: it says what it actually sees, names the right reference, frames stop within a minute of the last ask.

### 3. Shots
- "Open DRP zero-zero-one-zero." "Watch this take." "Is the face morphing?" "Next take." "Mark that one as the pick."
- Check: it sees the Viewer's picture (shot code and time in the frame label), picks the right take, undo works.

### 4. Cut: Picture
- "Go to the cut." "Play from the top." Stop on a frame: "this cut is weird, find a better place to cut."
- "Watch this bit" over a stretch; draw on a frame: "this frame I don't like".
- Check: frames follow playback, marks land where they were drawn (scrolling may shift them: note it), the session
  carries on past two minutes with video (context compression) and past ten minutes (resume after goAway).

### 5. Cut: Sound (the old pain point)
- "Let's do the music." → Sound opens with Score takes. "Give me a Suno prompt that's more trailer." → the Agent
  rewrites styles and lyrics (free), the voice says the change and the price question. Only "yes" after the price sends.
- "Play take one." "Play take one against the cut." "Use take two." (download credit asked first)
- Check: every step of the flow that failed with GPT-Live on 2026-12-02 works by voice.

### 6. Cut: Editor and the council
- Lock a version in Picture. "Run the Editor." (price first on the card) "Why did you drop forty-nine?"
- "Ask the council if the ending lands." → about a minute or two; the voice says the verdict in two or three
  sentences; the card in Cut → Editor shows each seat's score (round 1 → round 2) and the notes with "2 of 3".
- Check: all three seats answered (or which failed and why), the spend shows against the $5 budget.

### 7. Close
- "Be quiet." / "Speak up." (talk levels) and two quiet minutes ending the call. Check the cost line ("this chat …
  today …") against Google's usage page.

## Findings

| Stage | Said | Did | Should have | Fixed in |
| --- | --- | --- | --- | --- |
| | | | | |

## After the walkthrough

1. Fix the findings on `rnd/gemini-live-council` (Claude Code), then run the stages that failed again.
2. Decide: GPT-Live, Gemini Live, or both kept behind the switch; and the council's open questions in `HANDOFF.md`.
3. One PR from the branch to `main`. Ask the operator before tagging Greptile. Merge only on the operator's word:
   merging releases to studio.v1su4.com.

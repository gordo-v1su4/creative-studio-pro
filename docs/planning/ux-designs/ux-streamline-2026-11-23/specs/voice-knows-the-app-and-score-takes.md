# Spec: The voice knows the app + Score takes, reworked

Grilled with the operator on 2026-12-02 (Q1–Q19), after the first real Live chat call on studio.v1su4.com (TR120,
Cut 1, Sound). Terms are in `CONTEXT.md`: **Agent**, **Live chat**, **Score**, **Score take**, **Lane**, **Locked cut**.

## Problem Statement

- The voice heard the operator but didn't know the app. Asked "can we have Suno make us a track?", it had no idea
  where that lives. Its instructions name the four stages and nothing below them: not Cut's steps (Picture, Editor,
  Sound, Deliver), not Score takes, not Build mix, not Details. It has no move that goes to a Cut step or opens a
  panel, so it can't take the operator anywhere below a stage.
- The operator doesn't know what to ask it either. Nothing on screen says what the voice can do, or what More,
  Heads-up and Quiet mean.
- Revising a score is done by typing in the chat. It should be a conversation: the voice asks how the takes feel,
  rewrites, says the price and sends on a spoken yes.
- The Score takes panel looks pasted on. It floats off the right edge, in a slightly different black, not see-through
  and not joined to anything. The Agent's drop shows how it should look.
- A new request replaces the takes before it, so the operator can't go back to "the first one was best".
- Take 1 shows a plain audio bar, while Take 2 shows Suno's own preview card (art, title, player). The operator likes
  Suno's card.
- Signed in to Suno or not, the "Score · <plan>" label looks the same.
- Use this take brings in an MP3 only. The operator wants the best file (WAV) and, kept with it, a vocals stem and an
  instrumental stem, so the score can run without its vocal and bring it in later.

## Solution

**The voice knows the app (ticket A).**

- **App map.** One hand-written markdown outline of the app, read by both the voice and the typed Agent: the stages,
  Cut's four steps, what each step holds (Sound: the lanes, Score takes = Suno, Build mix = the lanes mixed into one
  file), the bar's controls (More, Heads-up talk levels) and Details. Like the repo's graph, it is a map, so neither
  model has to look anything up. A test fails if the map names a move or a control the app doesn't have.
- **Moves that get you there.** New moves: go to a Cut step (Picture, Editor, Sound, Deliver), open Score takes, open
  Build mix, open Details. Score moves work from anywhere: "let's do the music" goes to Sound and opens Score takes
  first. Her rule: **take the operator there first, then say it in a line** ("Here's Build mix. Want me to build
  it?"). Never "let me find it", never "you can click…". Anything that spends still waits for a spoken yes.
- **Cheat sheet in Details.** A "Talk to the Agent" section for the stage on screen: a few things to say ("let's do a
  mix", "make it more trailer", "use take 3"), and one line each for More, Heads-up and Quiet. It is built from the
  same map, so the sheet and the voice never disagree. It grows as the voice learns Story and Cut editing.
- **Revising the score by talking.** After takes land, she asks how they feel. The operator listens, says what's
  wrong ("not trailer enough"), and she has the Agent rewrite Suno's styles and lyrics (free). She says the change
  in a sentence and asks "Send it to Suno? It's N credits." Only on a spoken yes after the price do two new takes
  come.

**Score takes, reworked (ticket B).**

- **Drop.** The panel drops from the Score takes button at the top, joined to it with the Agent drop's curved shape,
  in the same see-through glass fading down and the same black as the app. It opens toward the empty space on the
  left, not off the right edge. Covering some picture while open is fine.
- **Suno signed in.** The Suno part of the "Score · <plan>" label gets an orange gradient while signed in; signed
  out it stays grey.
- **Takes stack up.** Each request adds its takes under the earlier ones (take 3, 4, 5…), newest on top, in compact
  rows like Suno's own list. Every row keeps Play, Play against the cut, and the BPM and length line from Suno's
  analysis. Nothing is deleted on a new request or on Use. When the operator settles on one, the app offers once to
  clear the others; only on yes do their files leave our server, and the Suno library is never touched.
- **Suno's preview on every take.** Every take shows Suno's preview card, not only the latest one. Find why Take 1
  shows a plain bar and fix it.
- **Use this take.** It downloads the WAV and Suno's vocals and instrumental stems ("two" mode). The WAV goes on the
  Music lane; the stems are saved beside it, not as extra lanes, and a small "vocals · instrumental" mark on the
  Music clip shows they're there and plays either one. The panel then folds back into its button. The download says
  its credit ("1 download credit · N left") and waits for a yes, by click or voice.

## User Stories

1. As the operator, I want the voice to know every stage, Cut step and panel by name, so that "where's Suno?" gets an answer.
2. As the operator, I want "let's do the music" to take me to Sound and open Score takes, so that I don't hunt for it.
3. As the operator, I want "let's do a mix" to open Build mix and ask before it builds, so that moving is instant and spending isn't.
4. As the operator, I want her to move me first and talk after, so that I see the app change rather than hear about it.
5. As the operator, I want her never to tell me to click something she could open herself.
6. As the operator, I want the typed Agent and the voice to read the same map, so that they never disagree about where things are.
7. As the operator, I want a test to fail when the map names something that no longer exists, so that it never goes stale.
8. As the operator, I want a "Talk to the Agent" section in Details for the stage I'm on, so that I know what I can say.
9. As the operator, I want that section to say what More, Heads-up and Quiet do.
10. As the operator, I want her to ask how the takes feel once they land, so that revising starts as a conversation.
11. As the operator, I want to say what's wrong with the takes and have her rewrite Suno's request, so that I don't type a revision.
12. As the operator, I want her to say the change and the price and wait for my yes before Suno is asked, so that nothing spends unheard.
13. As the operator, I want the Score takes panel to drop from its button like the Agent drop, so that it looks part of the app.
14. As the operator, I want it see-through, in the app's black, opening to the left, so that it doesn't run off the right edge.
15. As the operator, I want the Suno label orange while I'm signed in, so that I can see the connection at a glance.
16. As the operator, I want every request's takes to stay in a compact list, newest on top, so that I can compare all of them.
17. As the operator, I want nothing deleted until I've settled on one and said yes to clearing the rest.
18. As the operator, I want Suno's preview card on every take, so that Take 1 looks like Take 2.
19. As the operator, I want each take's BPM and length shown, so that I can judge its fit.
20. As the operator, I want Use this take to bring the WAV onto the Music lane, so that the mix gets the best file.
21. As the operator, I want the vocals and instrumental stems kept with it, without extra lanes, so that I can drop the vocal later.
22. As the operator, I want a small mark on the Music clip that shows the stems and plays them.
23. As the operator, I want the panel to fold back into its button after Use, so that the cut is clear again.
24. As the operator, I want each UI change to work at 375 px as well as 1440 px.

## Implementation Decisions

- **One map, two readers.** The app map is a markdown outline in `prompts/`, read into the voice's session
  instructions and into the typed Agent's system prompt. The cheat sheet is drawn from the map's per-stage "things to
  say" lists, not from a second copy.
- **Map honesty test.** The map marks moves and controls in a parseable way (for example `move:go_to_step`). A test
  checks each one against the voice's move list and the app's known controls.
- **New moves** join the existing steering moves (the same delegation path, the same undo): `go_to_step`,
  `open_score`, `open_build_mix`, `open_details`. Score moves (#147) stop requiring the Score panel to be open: the
  app goes to Sound and opens it first.
- **"On screen now"** also names the Cut step and any open panel, so "this" and "here" resolve.
- **Revising by voice** uses the existing free rewrite move and the existing priced "ask Suno" move with its spoken
  yes. The new part is in the instructions: after takes land, ask how they feel, and say the change before the price.
- **Score takes drop** reuses the Agent's joined drop (`JoinedDropdown`), aligned to open leftward from the button.
- **Take history.** The cut's score keeps every request with its takes instead of only the latest. Clearing the
  others is one explicit action (a question in the panel, or by voice) that removes their files from our storage.
- **Use this take** calls Suno's download for `wav`, then the "two" stems split, and stores the stems' files with the
  placed music. The Music lane still holds one file. The stems are recorded on the cut's music, so the mark can find
  them.
- **Outside-service rule.** Ticket B adds writes that reach Suno (WAV download, stems). It tests against replies
  captured from the real service (`tests/fixtures/suno/`). Its first live run is one take, watched and checked on
  Suno (including whether the stems spend anything), before it runs on every Use.
- **Realtime-model rule.** Ticket A changes a realtime voice. It ends with the operator's watched live call on
  studio.v1su4.com: "let's do the music", "let's do a mix", a revision round up to the price question.

## Testing Decisions

- Test external behaviour through the existing seams: the steering resolver (words → moves), the session
  instructions builder (map and fields filled), the score-voice planner, and the Score panel's server routes with
  captured Suno replies.
- The map honesty test sits at the instructions seam: every marked move resolves.
- UI shape tests follow the repo's existing source-read tests (agent-bar, sound-step); the look is checked in the
  browser on studio.v1su4.com, by clicking like a person, at the operator's pane size and at 375 px.

## Tickets

- **A. The voice knows the app:** map, new moves, "On screen now" names step and panel, cheat sheet in Details,
  revising by voice. Ends with the operator's watched live call. Blocked by nothing.
- **B. Score takes, reworked:** drop look and position, Suno orange, take history kept until cleared, Suno's preview
  on every take, Use = WAV + vocals/instrumental stems with a mark on the Music clip, panel folds after Use. First
  live Suno run is one take, watched. Blocked by nothing.

They touch different files (A: prompts, live steering, Details; B: Score panel, Sound step, Suno server, music
storage) and run side by side.

## Out of Scope

- A glow or glint on whatever the voice opens, so it's clear the Agent did it (operator: later).
- Twelve-part stems and MIDI (operator: not for this app).
- Gemini Flash watching the finished first cut with music, and the system prompts for that (after the cut is done).
- What the voice can do on Story and in Cut editing beyond the map (grows as we go).

## Already done in this thread (not tickets)

- V starts Live chat on the first press; a listening meter in the bar and the message box (#155, #156).
- Live chat button red while on, no focus ring (#157).
- The OpenAI key is on the App VM, so Live chat is offered on the domain.
- Playhead: solid amber tab held on its line at both ends; lane-coloured sound playheads (#158).

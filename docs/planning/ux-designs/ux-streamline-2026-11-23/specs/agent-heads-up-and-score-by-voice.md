# Spec: Agent speaks up (Heads-up) + Score listening + Score by voice

Grilled with the operator on 2026-12-01/02 (Q1–Q17), after Score 2 went live on TR120 Cut 1. Terms are in
`CONTEXT.md`: **Heads-up** (Agent), **Score**, **Score take**, **Locked cut**, **Lane**.

## Problem Statement

- The Agent only answers. When something worth knowing happens (score takes came back, a cut was locked with no
  score, a job finished, a take is the wrong length), nothing tells the operator; they find out by looking.
- Judging a score take means opening Suno's player or placing the take by hand. There is no "hear it against the
  picture" without editing the cut, and no plain "hear just the music".
- Every score move (open, rewrite with a note, play, ask Suno, use a take) needs the mouse, though the Agent has a
  live voice.
- Suno's downloads are limited (60 a month). Use this take spends one, and the panel doesn't say how many are left.
- A score take is asked for as a soft length target, so it can end seconds after the picture (Take 1: 63.2 s on a
  60.1 s cut).

## Solution

**Heads-up.** When a fixed rule fires, the Agent mark in the bar comes on (lit, no pulse, no glow), the word
"Agent" gets one soft shimmer sweep (about 1.5 s; one more if it is still unopened a few minutes later), and the hint
next to it becomes the heads-up's short line ("Agent · Both score takes are ready"); with more than one waiting it
reads "Agent · 2 heads-ups". **Nothing opens by itself: no pop-ups, no toasts, no panel unfolding** (Q18). The bar line
carries the answer itself (Q19): the one action ("Hear them"), **I'll do it** (clears it, and that kind of offer is not
made again this session; Q21) and **×**. Clicking the bar opens the chat, where the same heads-up is an Agent message
with the same three choices. Opening it marks it seen. A heads-up whose reason is gone (the takes were heard, the score
was written) drops away by itself.

**How much it talks** (Q20), from a small menu on the Agent mark or by voice ("be quiet", "only when I ask"), kept until
changed:
- **On**: heads-ups show, and are spoken when live chat is on.
- **Quiet**: heads-ups collect (the mark comes on, the count shows), but no line, no shimmer, no voice.
- **Only when I ask**: no heads-ups; it answers only when spoken to.

**Detached chat** (Q22): the chat docks as a collapsible side panel that never covers the picture, with a **Pop out**
button that moves it to its own small browser window (for a second monitor). Voice works either way. When live chat is on, the voice says the line at the next quiet moment: never during
playback, recording, or while the operator is talking. Rules decide when; the Agent model only words the line.
The Agent only suggests: anything that spends credits or changes real data still waits for a yes.

First rules:
1. Score takes came back ("Both takes are ready. Hear them against the cut?").
2. A cut was locked with no score ("Want me to write a score for v1?").
3. A job the operator asked for finished (an Edit pass, a render, a mix).
4. A choice looks off: the cut runs well over or under the project's target length; a score take's length differs
   from the cut's.

**Score listening.** Each downloaded take in the Score panel has **Play** (just the music) and **Play against the
cut**. Against the cut places the take on the Music lane for the listen, mutes the Take audio lane and plays picture
and music together from the start; stopping puts everything back and saves nothing. Placing a take for real stays its
own step. Use this take shows "1 download credit · N left this month". The request asks Suno for the cut's exact
length, so a take ends where the timeline ends (operator, Q14; this reverses ADR 0018's soft target).

**Score by voice.** Spoken moves: "open the score"; "rewrite the score: <note>" (fills the note box and runs Write
again, free); "play take 1" (just the music); "play take 1 against the cut"; "ask Suno" and "use take 2", which
repeat the price out loud ("That's 1 of your download credits, 59 left this month. Use take 2?") and wait for a
spoken yes. A take not yet downloaded plays only in Suno's own player, so the voice says "Click play on Suno's player
for take 2" instead of pretending.

## User Stories

1. As the operator, I want the Agent mark to come on when it has something, so that I don't have to go looking.
2. As the operator, I want no blinking or glow, only one shimmer across "Agent", so that the corner of an editing screen stays calm.
3. As the operator, I want the heads-up's line next to "Agent", so that I know what it is without opening it.
4. As the operator, I want a heads-up to open as a chat message with one action and Not now, so that acting on it is one click.
5. As the operator, I want a heads-up to drop away once I've done the thing, so that stale ones don't pile up.
6. As the operator, I want the voice to say it only when live chat is on and never over playback, so that it never talks over picture.
7. As the operator, I want a heads-up when score takes are back, a cut is locked with no score, a job I asked for is done, or a length looks off.
8. As the operator, I want Play and Play against the cut on each downloaded take, so that I judge the score with the picture.
9. As the operator, I want Play against the cut to mute the Take audio lane and leave nothing placed or saved, so that a listen never edits.
10. As the operator, I want Use this take to show how many download credits are left, so that I spend my 60 knowingly.
11. As the operator, I want a take to be exactly the cut's length, so that the music ends with the picture.
12. As the operator, I want to open, rewrite, play and choose score takes by voice, so that I can keep my eyes on the cut.
13. As the operator, I want every paid voice move to say its price and wait for my yes.
14. As the operator, I want each UI change to work at 375 px as well as 1440 px.
15. As the operator, I want nothing to pop up or unfold on its own, so that my work area stays mine.
16. As the operator, I want to act on or dismiss a heads-up from the bar line, so that I rarely need the chat.
17. As the operator, I want On, Quiet and Only when I ask, by menu or by voice, so that I decide how much it talks.
18. As the operator, I want "I'll do it" to stop that kind of offer for the session, so that it learns I prefer to do it myself.
19. As the operator, I want the chat docked beside the picture and able to pop out to its own window, so that it never covers the cut.

## Tickets (in order)

1. **Heads-up** (#145, V1S-615): the mark, shimmer, line with action, I'll do it and × in the bar (no pop-ups), On / Quiet / Only when I ask, stale drop-away, spoken line when
   live chat is on; rules 1–4.
2. **Score listening** (#146, V1S-616): Play / Play against the cut, download credits left on Use this take, exact-length request
   (ADR 0018 amended).
3. **Score by voice** (#147, V1S-617): the spoken moves above, building on 2. Blocked by 2.
4. **Detached chat** (#150, V1S-618): docked collapsible side panel and a Pop out window (Q22).

## Out of Scope

- Heads-ups that watch behaviour (repeated rewrites, stuck on a step) or inspect takes for defects.
- Playing an undownloaded take from the app (Suno's player only).

## Already done in this thread (not tickets)

- Write again carries the operator's note and the last version; trailers are scored as trailers (4874202).
- Sound's Take audio and Music lane On and faders are heard while playing (15c21c7).

# Operator notes, 2026-11-28 (looking at TR130 on Cut and Shots)

Said while looking at the merged Shots look 1–7 and Prep look 1–4. **Ticketed 2026-11-28** as Look fix 1–5: items 1–5 below are GitHub #62, #63, #64, #65, #66 / Linear V1S-540, 542, 544, 541, 543. Order: 1 → 2 → 3 (3 also after Prep look 5, #60); 4 → 5; the two chains can run side by side. Shots look 9 (#55) waits on all five, Prep look 6 (#61) on 1–3.

## Fixes to what is built (Shots and Prep look, before the operator's checks #55 / #61)

1. **Every stage menu reads as one shape with the bar.** The Agent drop does it (hard to see); the Shots menu did and no
   longer does; Cut's (Picture, Sound, Export) does not. The menu should look like the bar flowing down: the inward
   curve at both joins visible, no gap. Checked 2026-11-28: the shape is drawn on Cut, but since Shots look 3's
   follow-up gave the bar and menu the same tone, nothing shows where they meet, so it reads as a box hanging under
   the bar. Goes with the open "joined dropdown is not final" note in `DECISIONS.md`.
2. **In a menu, only the hovered row is filled.** Today the current view (Picture) keeps a lighter grey while another
   row (Export) shows the darker hover grey, so two rows look selected. One fill: the row under the pointer; the
   current one marked some other quiet way.
3. **Teal leftovers.** Bluish-teal backgrounds and buttons are still about (Cut's "Lock v1" and "First cut to
   score", `btn-accent`, `--color-teal-deep` fills in about 18 files). Sweep them to the graphite/neutral look.
4. **Clicking the open scene folds it.** Clicking DRP when DRP is open should close it, leaving every scene in the
   list with no shots hanging under any; today it stays open until another scene is clicked.

## To try (a switch on real material, operator picks)

5. **Hover magnify on the folded list**, like Notion's side bar or the macOS dock: the code under the pointer grows a
   little, its two neighbours a little less.

## For Cut's own visual pass (not started)

6. Cut's left column (cuts, entries) and its stage menu still carry the old look; the operator noted it but "we're not
   to the point of this cut thing". Items 1–3 apply there too.

## Added later the same day

7. **One clean gradient behind everything.** The top glow blends unbroken across the top bar and the side columns, all
   the way to the top edge; no panel or bar sits on it as its own solid band ("a little pain in the ass, but that's
   what I want"). Sent to Look fix 1 (#62), whose joined menus must still read without breaking it.
8. **Audition the top glow again.** It pulls the ground towards brown and is brightest in the centre, right where the
   Agent bar and its drop sit. Try a neutral hue, a dimmer or off-centre glow, or none at the centre. Sent to Look fix 1
   (#62) as switchable variants beside the joins.
9. **Every dropdown looks like the Agent's.** The Agent drop is right; Cut's stage menu, Shots' stage menu and Add shot
   are wrong. With the look settled, all of them (and the project menu) take the Agent drop's shape, tone and join.
   Sent to Look fix 1 (#62).
10. **Follow-ups from Look fix 1's thread, ticketed 2026-11-28 as Look fix 6–8 (#72 canvas, #73 Cut's player, #74 square pieces / V1S-550–552), each after #62 and #64:** the Shots canvas needs its own look pass; Cut's player
    wants a 16:9 picture, more room top to bottom, a thicker timeline and a thinner progress bar; the square,
    old-style pieces left on pages (the first pop-up a page opens, and others) come into the look.
11. **Agent in the bar is plain text.** No box at rest, a box on hover, a click drops it down. Sent to Look fix 1 (#62).
12. **Cut's player, more:** the buttons are the old style and the transport buttons should be bigger; the bottom
    section fatter, raised for more room top to bottom. Added to Look fix 7 (#73).
13. **Story** still "very blue and like our old look"; its styling and how it clicks through need a pass. Blue goes in
    Look fix 3 (#64); the rest is Story's own visual pass, next in the screen order.
14. **Prep** still blue (Look fix 3, #64); its cards are "hardcore gray" and want some gradient, and it should blend
    properly ("there's some funky stuff going on with that one"). For the Prep check (#61), or a ticket of its own.
15. **Margin at the bar's sides** (seen on port 5174): that server ran Look fix 5's copy, from before Look fix 1. On
    `ux-streamline` the bar runs edge to edge.
16. **The opening menu first.** "That opening menu needs to change first, please… It's so ugly." Look fix 8 (#74)
    started ahead of the teal sweep; it confirms with the operator which pop-up is meant.
17. **Timeline lanes twice as tall** (picture, audio, speed), and the audio lane should say what it is and where its
    sound goes. Added to Look fix 7 (#73).
18. **Teal never glows.** "These green, the teal stuff is getting really glowy… It should never glow." Added to Look
    fix 3 (#64).
19. **Cut's player holds still when the window is resized.** The 16:9 picture sits centred at the top; spare room goes
    to bars at the left and right, never to space above and below, and it shouldn't jump about. Added to Look fix 7 (#73).

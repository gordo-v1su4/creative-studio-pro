# Operator notes, 2026-11-28 (looking at TR130 on Cut and Shots)

Said while looking at the merged Shots look 1–7 and Prep look 1–4. Not tickets yet. Each line says where it goes.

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

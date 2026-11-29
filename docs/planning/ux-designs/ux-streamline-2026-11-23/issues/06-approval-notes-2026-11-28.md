# Approval round notes, 2026-11-28 (the operator on localhost:5175, all look fixes merged)

Said while going through every stage for the combined approval (Shots look 9 #55, Prep look 6 #61). Each line says
where it goes once the round is over.

## Story

- First look: fine for now. Then, on the levels themselves:
2. **Break up the sections** of a level's list (Scenes: acts with their scenes). Today it's one flat run of grey rows.
   Something to tell the parts apart, colour rather than a border box: for example the act headings in one colour
   (purple, or teal) and each scene's code or title in another (yellow); "that might be a little too much", so try it
   as switches on real material and pick.
3. **The level tabs** (01 Brief · 02 Acts · 03 Scenes · 04 Story beats · 05 Shot list) need a styling that fits the
   panels they open (Acts, for instance, opens a panel of its own): work out how tabs and what they open read as one.
4. **A clicked scene's info goes in the Details column**, not an inline card. Today clicking a scene opens a card
   beside the list (Scene · Title · Scene code · "The code is fixed…") while the Details column on the right says
   "Select a shot in the shots grid to see its details". The scene's title (editable), code and note belong in Details;
   the inline card goes.

## Everywhere

1. **The command palette** (⌘K, opened by the search icon on the right rail) is still in the old look: a teal
   outline on the input, a blue-grey border, a square boxed panel. It stays (pages, panels, the Agent, new project),
   so it takes the settled look: no teal outline, no border, round, tone not lines, the Agent drop's dark.

## Prep

Good overall ("the locations are great", "prompts are good"). Names white, teal when clicked: keep.

5. **Character sheet cards are too harsh when selected.** Give them a gradient, for example darkening towards the
   bottom-right corner when selected, so the open sheet isn't a hard flat block.
6. **On hold, decide later: names on the sheets.** An idea from another app: a light line drawn from one figure's neck
   to the other's across the frames, with the name on it; no borders at the left or right of a sheet, all one colour.
   Not for now ("I'll just hold on that").
7. **Folded lists keep their tree.** Folding the left column (Prep's references, and Shots' scenes, also in All) should
   only drop the names: every code stays exactly where it was, indented as a tree (kinds, then their items tabbed in),
   and the right side closes in. Today folding re-centres every code in one column.
8. **A quiet download button.** On an opened picture (and anywhere a picture is shown large), a minimal light overlay
   button that downloads the image, turning white on hover, so anyone can export a sheet or still quickly.
   Right-clicking only offers "copy image address" today.

## The top bar and its menus

- The project menu (the black drop from the crumb) is good; the curved cut-out at the joins looks good on Shots and Cut.
9. **No tick in the menus.** Drop the small mark at the left of the current row (Look fix 2's 2×12px tick, seen in
   Shots' Grid/Canvas and Cut's menus): "I don't want that little left… sign at all". The current row keeps its pale ink.
10. **Add shot's menu is not right.** In Scene view it hangs off to the left of its button and overlaps the cards; in
    All it sits off to the side too. It should drop from Add shot itself, joined like the stage menus.

## The operator's keep / skip (2026-11-28)

- **Keep:** 1 command palette (not withdrawn); 3 level tabs that fit their panels; 5 the gradient on character sheet
  cards ("that's really harsh… I really do want that gradient"); 7 folded lists keep their tree, one change on both
  Prep and Shots; 9 no tick in menus (said earlier, not withdrawn); 10 Add shot's menu.
- **Skip for now:** 2 colour to break up a level's sections ("just leave this for now… forget I said that"), 4 scene
  info in Details, 6 names on the sheets, 8 the download button.
- **10, Add shot's menu, as the operator described it:** inverted from today. It drops straight down out of the bar it
  belongs to, starting in that bar's colour, with a curve at the bottom left and the curve up into the coloured bar
  at its join, then fades down into black, more transparent, like the other menus (the Agent's goes black to purple and
  lets what's behind show a little).

## Ticketed (2026-11-28), condensed into two, one review at the end

- **Approval fix 1** (#84 / V1S-562): command palette (1), no tick (9), Add shot's menu inverted (10).
- **Approval fix 2** (#85 / V1S-563): folded lists keep their tree (7), sheet card gradient (5).
- 3 (level tabs that fit their panels) goes into the Story + bottom band round. Cut not reviewed this round (Cut
  editing tickets #75–#83 are running in Look fix 7's thread).
- The operator reviews everything together at the end, not piece by piece.
- **Merged 2026-11-28:** Approval fix 1 (`34bd3de`) and Approval fix 2 (`eca3410`) into `ux-streamline`. Cut editing's
  chain (#76–#78, #82 done; #79, #81, #80, #83 to build in one session) merges as one when its last ticket is done.

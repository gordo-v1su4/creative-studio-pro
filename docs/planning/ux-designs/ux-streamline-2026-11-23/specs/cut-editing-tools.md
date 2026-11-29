# Spec: Cut editing tools (undo, split, loop, picked entries, frames, Modify window)

Grilled with the operator on 2026-11-28, after Look fix 7 (#73, V1S-551). Terms are in `CONTEXT.md` (Cuts): **Cut**,
**Entry**, **Trim**, **Speed ramp**, **Locked cut**, **Picked entries**, **Split**, **Loop**, **Modify window**.

## Problem Statement

On Cut's player (the Picture step) the operator can trim, move and ramp entries, but:

- An edit can't be taken back. Every edit saves to the cut at once, Cmd/Ctrl+Z does nothing, and the only way back
  was to have an agent restore the cut from the project's history.
- There is no split, no loop, and no way to pick more than one entry and act on them together.
- The playhead can't be grabbed. The hand over a clip moves the clip, and the only place to scrub is a thin line
  under the picture lane.
- Dragging an entry's left edge feels wrong: the edge stays where it was, everything after it slides left, and the
  trimmed-off footage shows as a shadow over the entry before it.
- The timeline reads poorly. The selected entry's marks look clipped at the top and bottom, the waveform is a flat
  smear next to the one the operator likes in SVS Studio, and times are in seconds where an editor thinks in frames.
- The speed ramp lives in a small lane under one entry, too small to work in and wanting room a second audio track
  will need. A ramp may also need to run across several entries.

## Solution

The timeline becomes frame-based and readable. Entries have rounded corners. A hover gets a thin, light-grey round
ring. Picked entries get a thin teal ring and a teal tint in the same shape, never bold and never boxy. The waveform
is drawn in two greys like SVS Studio and plays out in amber, with no grid lines.

A frame ruler across the top of the lanes is where you scrub. The playhead has an amber tab you can grab, and
Alt-drag over the lanes scrubs too. Clicking the timecode swaps it between timecode and frames elapsed.

Clicking an entry picks it and moves the playhead to its start. Shift-click picks a run, Cmd/Ctrl-click adds or
removes one entry, and picked entries can be moved, dropped or looped together. Space plays. Cmd/Ctrl+Z undoes and
Shift+Cmd/Ctrl+Z redoes, with buttons that name the edit. S splits the entry under the playhead and L loops.
Dragging a left edge follows the pointer.

Double-clicking an entry opens the **Modify window**: a pop-up that loops the entry (or the picked run) and holds its
speed ramp, from 1× to 3×, which can run across the whole run. Keep brings it back to the cut; Cancel throws it away.
The speed lane leaves the timeline.

## User Stories

1. As the operator, I want Cmd/Ctrl+Z to undo my last edit to the open cut, so that a slip costs nothing.
2. As the operator, I want Shift+Cmd/Ctrl+Z to redo, so that I can step back and forth while deciding.
3. As the operator, I want Undo and Redo buttons in the transport row that name the edit ("Undo trim · 3"), so that I know what will change before I press it.
4. As the operator, I want those buttons greyed out when there is nothing to undo or redo, so that their state is honest.
5. As the operator, I want undo to cover trims, moves, splits, drops, take swaps, accepted suggested trims, kept music matches and speed ramps kept from the Modify window, so that every edit I make here can be taken back.
6. As the operator, I want about 100 steps of undo while the cut stays open, so that I can work freely through a session.
7. As the operator, I want undo to save the restored state to the cut as an ordinary edit, so that what I see is what is saved.
8. As the operator, I want undo disabled on a locked cut, so that a locked picture can't change behind my back.
9. As the operator, I want undo history to clear when I open another cut or version or reload, so that undo never reaches into a different edit.
10. As the operator, I want locking and unlocking left out of undo, so that freezing a version stays deliberate (Unlock exists for that).
11. As the operator, I want S to split the entry under the playhead in two at the playhead, so that I can cut an entry like a razor.
12. As the operator, I want a scissors button beside the transport keys, so that I can split without the keyboard.
13. As the operator, I want both halves of a split to play the same take with the original trim divided at the playhead, so that nothing visible changes until I edit a half.
14. As the operator, I want an entry's speed ramp divided at the split point, so that the halves play exactly as the whole did.
15. As the operator, I want a split within 2 frames of an entry's edge refused, so that I never get a sliver entry.
16. As the operator, I want split unavailable on a locked cut, so that the picture stays frozen.
17. As the operator, I want L and a Loop button to loop the picked entries, so that I can watch a passage over and over while judging it.
18. As the operator, I want Loop with nothing picked to loop the entry under the playhead, so that one key works without picking first.
19. As the operator, I want Loop to stay on and follow whatever I pick next, so that I can move through the cut auditioning passages.
20. As the operator, I want the Loop button to stay lit while looping, so that I know why playback keeps returning.
21. As the operator, I want a click on an entry to pick it and move the playhead to its start, paused, so that the big picture shows where I am.
22. As the operator, I want Space to play and pause, so that I start playback the way every editor does.
23. As the operator, I want Shift-click to pick every entry from the last one I clicked to this one, so that I can pick a run quickly.
24. As the operator, I want Cmd/Ctrl-click to add or remove one entry, so that I can adjust what is picked.
25. As the operator, I want picked entries shown with a thin teal ring and a teal tint, so that I can see at a glance what I've picked.
26. As the operator, I want a hovered entry shown with a thin light-grey ring in the same rounded shape, so that "looking at" and "picked" never look alike and nothing jumps in shape.
27. As the operator, I want to drag a picked run of side-by-side entries as one block, so that I can move a passage.
28. As the operator, I want Delete to drop the picked entries (keeping at least one entry in the cut), so that I can remove a passage in one go.
29. As the operator, I want a frame ruler across the top of the lanes that I can press or drag anywhere to scrub, so that I can move the playhead without grabbing a clip.
30. As the operator, I want an amber tab on the playhead in the ruler that I can grab and drag, so that the playhead feels like a handle.
31. As the operator, I want Alt-drag over the lanes to scrub, so that I can scrub from wherever my pointer is.
32. As the operator, I want the ruler counted in frames, with a tick per frame when zoomed in far enough and sparser labels when zoomed out, so that I edit to the frame without a dense grid.
33. As the operator, I want trims and moves to land on whole frames and snap to the playhead and the other entries' edges, so that edits line up.
34. As the operator, I want Alt held while dragging to turn snapping off (frames still whole), so that I can place an edge freely.
35. As the operator, I want to click the timecode to swap it between timecode and frames elapsed, and have that remembered, so that I read time the way I work.
36. As the operator, I want the "clip n / N · frame f / F" readout kept, so that I still see where I am inside the entry.
37. As the operator, I want the playhead 2px and amber, matching the timecode, so that it stands out without being heavy.
38. As the operator, I want entries drawn with slightly rounder corners, so that rings don't look clipped at the top and bottom.
39. As the operator, I want the waveform drawn in two greys (the peaks darker, the body lighter) with what has played painted in amber, so that sound reads in detail like SVS Studio's.
40. As the operator, I want no grid lines across the lanes, so that the timeline stays quiet.
41. As the operator, I want dragging an entry's left edge to move that edge with my pointer and leave a gap, then close the gap when I let go, so that trimming the start feels like trimming the end.
42. As the operator, I want the trimmed-off shadow kept inside the entry's own block, so that it never covers the entry before it.
43. As the operator, I want a double-click on an entry to open the Modify window for it, or for the picked run when it is one of them, so that I can work on it up close.
44. As the operator, I want the Modify window to loop the entry or run with its speed ramp applied live, so that I can tweak and replay before deciding.
45. As the operator, I want one speed curve across a whole picked run, with a mark where each entry starts, so that a ramp can carry across several entries.
46. As the operator, I want a run's curve saved as each entry's own piece and shown joined again when I reopen that run, so that the cut stays a list of entries with their own ramps.
47. As the operator, I want the Modify window only for side-by-side picked entries (tooltip otherwise), so that a ramp never jumps a gap.
48. As the operator, I want speed from 1× to 3× (speed-up only), labelled 1, 2 and 3 and snapping to quarter steps, with Alt for free values, so that no clip ever needs frames invented.
49. As the operator, I want Keep to save the ramp as one undo step and Cancel or Esc to throw it away, so that the Modify window is a safe place to try things.
50. As the operator, I want existing ramps above 3× to keep playing as they are until I press Keep on them in the Modify window, so that nothing in the cut changes silently.
51. As the operator, I want the Modify window centred over the work area (about 720px wide) and full width on a phone, so that it is big enough to work in.
52. As the operator, I want the speed lane gone from the timeline once the Modify window exists, so that the room goes to picture and sound (and later a second audio channel).
53. As the operator, I want entries that carry a speed ramp to keep their small ramp mark, so that I can see which ones are ramped.
54. As the operator, I want all of this to work at 1635×1195, 1440×900 and 375px with nothing spilling sideways, so that it works on every screen I use.
55. As the operator, I want trims, the I and O keys, playback and the Sound and Export steps to work as before, so that nothing I rely on breaks.

## Implementation Decisions

- **One pure cut-edits module** (domain layer, beside cuts and cut-stage) takes entries and returns entries:
  split at a program time, move a run, drop picked entries, trim an edge to a whole frame with snapping, and lay one
  ramp across a run or join a run's ramps back into one curve. The player calls it; nothing in it touches the DOM.
- **One undo history** (pure): a capped stack of entry lists for the open cut, each step labelled with what it did,
  with push / undo / redo. The player keeps it for the open cut and version, and each undo or redo saves through the
  existing cut edit (`edit_cut`), so no new server command or schema is needed.
- **Frames**: the cut's frame rate is 24 fps unless the takes say otherwise. Every trim lands on a frame boundary,
  and snapping to the playhead and entry edges comes after rounding to a frame.
- **Keys** go through the viewer-keys mapping: Space, Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z, S, L, Delete and Alt-drag. The
  player's key handler keeps ignoring keys while a text field has focus. I still only sets the in point.
- **Speed range** changes to 1×–3× in the speed-curve module. Clamping happens only when a ramp is kept from the
  Modify window; loading an older cut doesn't rewrite it.
- **Modify window** is a new component over the work area. It reuses the player's playback for a looping run. The speed
  lane component becomes its curve editor, stretched across the room's width.
- **Timeline lanes** after this spec: frame ruler, picture, take sound, song (when a cut has one). The speed lane is
  removed in the Modify window ticket, not before, so ramp editing is never lost in between.
- **Look**: entry corners 4px. Hover ring 1px light grey; picked ring 1.5px teal plus a teal tint (the selection
  tint), same radius. Playhead 2px amber with an amber tab in the ruler. Waveform two greys with amber for played.
  No grid lines.
- **Picking** state lives in the player (an ordered set of entry ids plus the last clicked). It isn't saved and
  clears when the cut changes.

## Testing Decisions

- Test behaviour through the highest seams, the pure modules, not the Svelte components: the cut-edits module (split
  sums, frame rounding, snapping, run moves, drops that keep one entry, ramps divided and joined), the undo history
  (labels, cap, redo cleared by a new edit), the viewer-keys mapping (each new key), and speed-curve (the 1–3 range,
  no rewrite of older ramps).
- A good test states the entry list going in and coming out, never internal state.
- Prior art: the existing cuts, cut-stage, speed-curve, viewer-keys and trim-suggest tests.
- The UI is checked by eye on TR130 at 1635×1195, 1440×900 and 375px, look only, without saving real edits unless the
  operator says so. `bun run check` and `bun test` pass (the known skills-sync failure aside).

## Out of Scope

- Beat and bar markers on the ruler (they come with the score).
- A second audio channel.
- Slowing entries down below 1× (frames would have to be invented).
- Space to play in places outside Cut (Shots and the canvas): a small separate ticket.
- Undo that survives a reload.
- Anything else in the Modify window beyond speed (it is built to take more later).

## Further Notes

- The project's ledger already holds every saved state of a cut. It was used on 2026-11-28 to put entries 3 and 4 of
  TR130's cut back, and could later back an undo that survives a reload.
- The Sound step's picture isn't held at 16:9 yet (noted on #73); it isn't part of this spec.

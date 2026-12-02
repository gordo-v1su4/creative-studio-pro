---
name: Creative Studio Pro — streamlined look (graphite)
status: built on ux-streamline; settled through Look fix 1–8 and Approval fix 1–2
updated: 2026-11-28
supersedes: the 2026-11-23 "B, Capitals" version of this file (teal selection, zinc greys, teal buttons)
tokens: src/routes/layout.css (this frontmatter mirrors it; change both together)
taste: ~/Documents/Github/agent-starter/DESIGN.md (the operator's cross-project rules this look comes from)
visual-guide: https://claude.ai/artifact/MXdsHkHjU1ZtST1f36KoMS (whiteboard: options tried, the chosen one marked)
mockups: https://claude.ai/artifact/GcSURykGvjJGXujETaqa1m (look B, 2026-11-23; layout still useful, colours superseded; sources in ./mockups)
colors:
  ground: 'oklch(.105 .003 70)'            # --color-ground
  panel: 'oklch(.155 .0032 70)'            # --color-panel
  raised: 'oklch(.193 .0035 70)'           # --color-raised
  control: 'oklch(.237 .0038 70)'          # --color-control
  selected: 'oklch(.24 .004 70)'           # --color-selected (graphite selection)
  selected-row: 'oklch(.19 .0035 70)'      # --color-selected-row
  side: transparent                        # --color-side (side columns sit on the glow)
  go: 'oklch(.269 .004 70)'                # --color-graphite-800 (.key.go, .btn-accent) + inset 0 1px 0 #ffffff12
  ink: 'oklch(.922 .0034 70)'              # --color-ink (graphite-200)
  ink-2: 'oklch(.708 .0049 70)'            # --color-ink-2 (graphite-400)
  ink-3: 'oklch(.59 .0057 70)'             # --color-ink-3
  teal: '#7dd9c8'                          # quiet text and small marks only
  teal-ink: '#cdf3ea'                      # current stage / current menu row
  teal-deep: '#1b4741'                     # legacy; no longer used as a fill
  amber: '#f5b84a'                         # timecode, notes, awaiting, in progress
  agent-purple: '#a78bfa'
  agent-purple-deep: '#2a2350'
  agent-surface: '#15122a'
  agent-tab: '#1d1736'                     # .shell-tab.agent[aria-pressed]
  needs-changes: '#ff7a6b'
graphite: 'Tailwind neutral lightness steps at hue 70, chroma .0029–.006 (--color-graphite-50…950)'
surfaces:
  ground-glow: 'radial-gradient(120% 125% at 55% 100%, oklch(.1 .002 70) 50%, oklch(.215 .007 62) 100%)'
  bar-tone: 'oklch(.115 .003 70 / .97)'
  joined-tone: 'oklch(.115 .003 70 / .97)'
  joined-tone-mid: 'oklch(.08 .002 70 / .86)'
  joined-tone-end: 'oklch(0 0 0 / .55)'
  joined-line: transparent
  joined-fade: 560px
  agent-drop-tone: 'linear-gradient(oklch(.1 .003 70 / .55), oklch(.1 .003 70 / .08))'
  canvas-link: 'oklch(.38 .005 70), 2px solid'
typography:
  body: { family: 'Geist Variable, system-ui, sans-serif', size: 13px, weight: 400, line: 1.5 }
  menu-row: { family: 'Geist', size: 12.5px }
  chrome: { family: 'Geist Mono Variable', size: 9.5–10px, weight: 400, transform: uppercase, tracking: 0.08–0.11em }
  code: { family: 'Geist Mono', size: 10.5–12px }
  headline: { family: 'Geist Mono', size: 18px, transform: uppercase, tracking: 0.22em }
radius: { control: 5px, menu: 9px (--joined-radius), join-flare: 14px (--joined-flare), palette: 12px, scrollbar: 6px }
sizes: { top-bar: 34px, control: 20px, menu-row: 28px, row: 22-24px, icon-rail: 40px + 3px gap, touch: 36px }
motion: { fast: 110ms, magnify: 140ms, base: 180ms, easing: ease-out }
---

# Design

The house look of Creative Studio Pro as built and approved on 2026-11-28. Every pick, with the operator's own
words, is in `DECISIONS.md`; the operator's taste behind it, as rules for any project, is the cross-project
`DESIGN.md` in the agent starter kit. Where this file and `layout.css` disagree, `layout.css` is what ships:
fix the one that is wrong.

## Character

A quiet production desk at night. A near-black ground under one reversed glow (black where the work is, warm
graphite rising to the two top corners), graphite greys with depth, and the picture as the brightest thing on
screen. Teal is a quiet mark, never a fill. Purple is the Agent's. Chrome is small tracked capitals; content is
plain Geist.

## Hard rules

1. **No borders, outlines or dotted lines.** Not on cards, inputs, composers, drop areas, menus or the command
   palette. Structure comes from tone.
2. **Selection is graphite** (`selected`), never teal and never a ring. Only one row is filled at a time: the one
   under the pointer or the keys. The current row of a menu is marked by `teal-ink` text alone, with no tick.
3. **Teal never fills and never glows.** It is only quiet text or a small mark: a status (approved, done, picked,
   in Review Room), the open thing's code, the current row's ink, the focus ring. No coloured box-shadow anywhere.
4. **No solid white.** The brightest text is `ink`.
5. **Nothing bold.** Weight 400; no serif; no condensed display face.
6. **Controls hug their text**, 20px chrome controls, 28px menu rows, never taller than 28px. No pills, no
   capsule chips, no circled numbers.
7. **One line, always.** Shorten, shrink or truncate with an ellipsis.
8. **Nothing reflows on click or hover.** A hover effect transforms the one element only.
9. **Sliders, playheads, markers and canvas handles are upright rectangles.**
10. **One glow for the whole screen** (`--ground-glow`); side columns have no fill of their own.
11. **Every frame is 16:9 and its picture fills it** (`aspect-ratio`, `object-fit: cover`), never letterboxed.
12. **Responsive from the start.** Each screen is checked at the operator's pane (about 1500×1180 to 1635×1195),
    1440×900 and 375px.

## Colour roles

| Role | Token | Used for |
| --- | --- | --- |
| Ground | `ground` under `--ground-glow` | Everything; panels and side columns sit on it clear |
| Top bar | `--bar-tone` | A dark band with a clean edge |
| Selection | `selected` | The one selected shot, row or tile |
| Main action | `go` + 1px top highlight | Approve, Push to cut, Lock v1, Save |
| Other buttons | `control`, `ink` | Everything else |
| Quiet mark | `teal`, `teal-ink` | Approved, the pick, the open code, the current stage and row, focus |
| Agent | `agent-purple` | Its name in the bar, the wash in its drop, Send and Talk. Nothing else is purple |
| Time and attention | `amber` | Timecode, notes, awaiting review, in progress |
| Needs changes | `needs-changes` | As text, with the word |
| Drop target, guide marks | `control` grey | A drop line, a trim handle, played audio, the speed curve |

Colour never carries a status alone: the word is always there.

## Type

- **Chrome** (stages, tabs, buttons, labels, statuses, hints): Geist Mono, uppercase, 9.5–10px, tracking
  0.08–0.11em; centred caps get 1px extra left padding and a 1px top nudge.
- **Content** (titles, shot lines, chat, prompts): Geist, sentence case, 12.5–13px.
- **Codes and numbers** (shot codes, versions, timecode, durations): Geist Mono, as typed.
- **Headline**: the chrome face at 18px, 0.22em tracking.

## The shell

- **Top bar, 34px, `--bar-tone`:** STUDIO, the project crumb, the four stages (Story · Prep · Shots · Cut), the
  Agent bar in the middle, "Review Room in step" on the right (no seconds counter).
- **Plain text at rest:** the stages, the crumb and the Agent are text with no box; hover adds the box; the
  current stage is `teal-ink` alone; while its menu is open the box goes and the button blends into the menu.
- **Work area:** a folding side list (scenes, references, cuts), the work, and a 40px right icon rail (search,
  details, info). Side columns are clear over the glow.
- **While a project opens** there is only the ground and, after a moment, "Opening the project" in small grey
  capitals; no side columns, no canvas.

## Components

- **Joined dropdown** (`JoinedDropdown.svelte`, `.jm` / `.jm-item`): one shape with its bar, tone only, starting
  solid in `--joined-tone`, a 14px inward curve at each join, fading over `--joined-fade` to
  `--joined-tone-end` with a blur. Every menu (stages, project, Agent, Add shot, Prep's Kind / Add reference /
  Found, the canvas selection bar's menus) is the top of the Agent's drop; only the Agent's adds purple.
  Rows are 28px, 12.5px Geist, one filled row.
- **Tab drop:** a menu whose bar has no tone (Add shot) wraps its button in the tone as a tab and drops straight
  down from it, flush with its right edge.
- **Command palette (⌘K):** the drop's look, 12px round, no border or ring, rows like a menu's, key hints grey.
- **Agent:** plain text "AGENT" in purple in the top bar with "Ask, or hold V to talk"; a click drops its chat.
  Its panel is a chat only: messages, one interview button, the composer; mode, model and actions fold behind
  "More". Agent text sits on the panel with no box; the operator's message is a grey bubble on the right.
- **Shot card:** 16:9 still with take marks (3×9px upright rectangles) bottom left and length bottom right;
  under it the code in Geist Mono with the version, the shot line, then status · takes in tracked capitals.
  Selected: the graphite fill.
- **Open a shot:** double-click or Enter grows the card in place to 3×2 cards and plays it; the others move aside;
  Esc shrinks it. It fits the screen without scrolling.
- **Open a reference (Prep):** grows to a block about 4 columns × 3 rows where it sits, sheet and versions left,
  details 20px to the right; the selected sheet card darkens towards its bottom-right corner.
- **Folded side list:** drops the names and keeps every code where it was, indented as a tree. The code under the
  pointer grows 1.4× (140ms) and eases back; neighbours do not grow.
- **Canvas:** shots in story order, four to a row, rows snaking; links solid graphite 2px; tiles with a diagonal
  gradient and a 1px top highlight, lighter on hover and again when selected; handles small upright rectangles;
  the board on the glow with faint tone dots.
- **Cut:** the cut list takes the scene list's look; track names read up the side in a 12px column; the 16:9
  picture holds still at the top when the window is resized.
- **Scrub bar:** thickens on hover, frame preview at the pointer, amber timecode, a rectangular playhead.

## Motion

110–180ms, ease-out. Grow-in-place, the folding list and the magnify animate briefly; nothing loops except the
voice level bars; the Agent's mark brightens (never glows) when it has something to say. Reduced motion and
touch pointers get no hover motion.

## Open

- The bottom band of Shots: option B, takes first (DECISIONS.md, 2026-12-02).
- Story: level tabs that read as one with the panel they open.
- On hold: colour to break up a level's sections, names on character sheets, a download button on large
  pictures, a clicked scene's info in Details.
- Cut's own visual pass beyond its player and list.

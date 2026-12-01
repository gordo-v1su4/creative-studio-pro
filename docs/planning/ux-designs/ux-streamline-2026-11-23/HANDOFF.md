# Handoff: streamlined Creative Studio Pro

Written 2026-11-24 so each remaining slice can be carried on in its own thread. Read this first, then the slice's
section in `PLAN.md` (same folder), which holds the dated status notes for everything already built.

## Now (2026-11-30): start here

Everything below this section is the dated record. Where it names branches or a "Next", this section wins.

**Where the code is.** `main` = `ux-streamline` = `2e783bf` on GitHub. Those are the only two branches, locally and
on GitHub; there are no tags and no other worktrees. `prototype/shots-look-v2`, `slice-6-prep-intake` and the
`claude/…` branches named further down are gone (their work is in `main`, or was superseded). Work still lands on
`ux-streamline` and goes to `main` on the operator's word. **The App VM release is not done**, and the operator is
fixing the automatic deployment from another computer (`docs/operations/hosted-studio.md`, "Releasing").

**Built and merged since 2026-11-28:**
- Cut editing (#75, tickets #76–#83), Approval fix 1–2 (#84, #85).
- Higgsfield filing (#67, #68–#71, #87).
- Live chat (#88 / V1S-565, ADR 0014): GPT-Live talks, the Agent (Kimi) works, a fast model (`gpt-5-nano`) turns
  speech into moves, the voice gets a story brief. Tickets 1–14 (#98, #89–#97, #99–#102) all closed.
- The Editor (#103 / V1S-580, ADR 0015): Gemini Pro edits a copy of a locked cut and leaves markers; Picture ·
  Editor · Sound · Deliver. Tickets E1–E10 (#104–#113) all closed.
- The retro (`fa3619f`): a realtime-model tracer ticket ends with the operator's watched live run; BWS fetch command
  in `AGENTS.md`; command allow-list and vite-watch tests.

**Open, in order of what's next:**
1. **Third watched Live chat call** (about $0.30, the operator's word): checks ticket 14. Closes #88 / V1S-565 if it passes.
2. **"Make the series" Notion run** (T5's first live write, one item, watched): needs the operator's yes.
3. **App VM release**, after the deployment fix.
4. Operator checks: Shots look 9 (#55), Prep look 6 (#61); then the bottom band + Story design round (Shots look 8, #54).
5. Ready for an agent: #45 free live smoke check, #46 Prep dev script. On hold: #42 four TR110 location sheets
   (three exist at 2K on the PC, see its comment). #28 (drift check spec) closes with #42.
6. Retro items 5–8 (not applied).
7. Grills, one at a time: Suno score stage, the from-scratch cheerleading test, dump-everything intake, tagging TR130
   takes for find-by-description. (The Gemini review and cut versions items are done as the Editor.)

**Keys** are in `.env.local` and BWS: `CSP_OPENAI_API_KEY`, `KIMI_*`, `GEMINI_API_KEY`. Look there first; fetch
with the command in `AGENTS.md`.

## Start here: the change of course on 2026-11-24 (evening)

The operator looked at the local copy beside the agreed mocks and said the app is "a mix of a hot mess": new pieces around old screens, wrong names, and stale test material. Everything below this section is still true as a record of what was built, but **the way of working has changed**. Read this section first; it wins where it disagrees with the rest.

### Next session starts here (2026-11-28): Story, then the rest

**Done 2026-11-27.** The visual pass ran from references (Inspo board https://claude.ai/artifact/59Kg9Tv9p6aW9eSExK2ffT) and prototypes on real material (branch `prototype/shots-look-v2`: `prototypes/shots-v2/`, `prototypes/prep/`). Every choice and rule is in `DECISIONS.md` ("the visual pass, from references" onward): graphite, one top glow, one side tone, lists that fold to codes, open by growing in place (Prep: a block with the other cards around it), glass Agent bar, right icon rail, joined dropdowns drawn as tone only (line still to workshop), every thumbnail filling a 16:9 frame at any window size, an open card fitting on screen, and **375px checked with every screen**.

| Screen | Tickets | State |
| --- | --- | --- |
| Shots | Shots look 1–9 = GitHub #47–#55 / V1S-525–533 | 1–6 merged into `ux-streamline` (1 `d63a26b`; 2 `9a33210`; 5 `0016d41`; 3 `68abb8d`; 6 `7e26a05`; 4 merge plus fix `96a6255`, where I in the Cut player no longer also opens the details), each checked at 1440 and 375. 7 merged (`e546dd1`): double-click or Enter grows a shot in place and folds the scene list, Esc shrinks it. **8 (the bottom band) is on hold until the band gets its own design round**; 9 is the operator's check. Noted in review: clicking a shot in the scene list selects it only in the list (Outline's `selectedShotId`/`onSelectShot` not wired yet); opening TR130 lands on "Unplaced" (Main holds one shot) rather than the first scene. |
| Prep | Prep look 1–6 = GitHub #56–#61 / V1S-534–539 | 1 done: slice 6 reviewed (comment on #56), nothing merged from `slice-6-prep-intake`. 2 merged (`c0c15a2`): the reference grid, work bar and card, plus slice 6's intake rules and commands carried over by hand. 3 merged (`fd9b33e`): the left column lists references by kind and folds to codes. The old "Save workspace" strip above Prep is gone (`f728c6e`). 4 merged (`b52d7fa`): double-click opens a reference as a block (sheet, version strip, details beside it, "Remove reference…" that asks first and trashes the Notion page, restorable 30 days); on TR130 every reference reads "used in 0 scenes", which is right (TR130 has no scenes of its own and reads its references from TR110). 5 merged (`5d256eb`): a "Found in the story" line under the work bar, adding asks first (Notion first); TR130 shows none, checked on a stand-in TR110. 6 is the operator's check. |

**End of 2026-11-28.** On `ux-streamline`, not pushed: Shots look 1–7, Prep look 1–5, Look fix 1–8, Approval fix 1–2 (#84, #85), Cut editing #75–#83 (merged `f23fe0b`, not yet clicked through by the operator), the taste guide (`DESIGN.md`), the retro (`ee65f8f`), and `seedance-higgsfield` removed from the repo and the vault (`65381aa`; the vault edits are uncommitted there). **Next:** the operator clicks through Cut editing on localhost:5175, then a PR from `ux-streamline` to `main` (the operator's word, 2026-11-28). Then the bottom band + Story round, then the voice Agent (`CSP_OPENAI_API_KEY` is set in `.env.local`, named in `.env.example`, in BWS). Loose ends: the Sound step's picture isn't held at 16:9; canvas link rehooking untested on real shots; the operator to remove the synced `seedance-higgsfield` skill from their claude.ai account (Settings → Skills).

**Order agreed with the operator (2026-11-28):**
1. Finish the look fixes: all merged 2026-11-28.
2. One combined approval of the finished look: Shots look 9 (#55) and Prep look 6 (#61) together.
3. Then one design round for the rest: the bottom band with the takes (Shots look 8, #54, on hold until then) and Story's own pass (styling and how it clicks through), done together, then built. That finishes the visual pass.
4. Then the Agent itself, not touched yet: which LLM the in-app Agent runs on (Kimi today, temporary), and live voice with OpenAI's realtime voice API, the Agent answering in its own voice under a master prompt that keeps it to the house structure (see "Voice, open for the voice slice" below; it reopens ADR 0009). Starts with `/grill-with-docs`, then spec and tickets. **Leaning (operator, 2026-11-28): the hybrid.** OpenAI's realtime voice model only talks (quick, live, interruptible); for real work it calls the house Agent (Kimi, unchanged, with its skills and deterministic steps) as a tool and speaks the result. Billing to confirm in the grill against OpenAI's current prices: metered by audio and text tokens, no per-minute rounding, spoken output dearest, cost growing with a session's length. The key is ready: `CSP_OPENAI_API_KEY` is in `.env.local`, `.env.example`, BWS and the vault's env table (2026-11-28); no code reads it yet and the hosted app doesn't have it.

**Operator notes 2026-11-28** (joined menus, one fill per menu, teal leftovers, open scene folds, hover magnify, Cut's pass): `issues/05-operator-notes-2026-11-28.md`, ticketed as Look fix 1–5 = GitHub #62–#66 / V1S-540–544. 4 merged (`1d021c2`). 1 merged (`0dd5c78`): dark bar edge to edge, every dropdown in the Agent drop's look, the settled glow, the Agent plain text at rest (DECISIONS.md). 2 merged (`d2acb41`): one filled row per menu, the current row marked by the current stage's pale ink and a short tick; 5 merged (`e9a5782`): the folded list's hovered code grows alone (1.4×). 3 merged (`03ec2d8`): teal fills gone, nothing glows, Story and Prep off the blue; teal kept only as status text, the open thing's code, the current row's ink and focus rings (DECISIONS.md). Look fix 6–8 ticketed (#72 Shots canvas, #73 Cut's player, #74 last square pieces; V1S-550–552), each after 1 and 3; 8 merged (`5c437cf`, plus `0a846f9`: Cut's track names read up the side): no canvas on a reload, Cut's list and the canvas rail in the scene list's look. 7 merged (`4fde724`): Cut's picture 16:9 by CSS alone (holds still, bars at the sides), lanes about twice as tall, a 3px progress line, bigger transport keys, the audio lane named; not done: the Sound step's picture is not yet held at 16:9. 7's follow-up merged (`453a503`: taller lanes, amber playhead, flat deck). 6 merged (`6d611c6`, operator: "6 is good"): canvas in the settled look, solid 2px graphite links, shots laid out in order; rehooking links on a lined board is unit-tested only, not tried on real shots. **All look fixes are merged.** Look fix 7's thread went on to grill how Cut's timeline is edited (click picks, Space plays, double-click opens an entry's pop-up, speed 1–3×) toward a spec of its own. The two operator checks (#55, #61) now wait on these.

**Next:** this thread is the orchestrator. Tomorrow: review Shots look 2, ask to merge 2 and 5, start the next unblocked tickets (Shots 3/4/6, Prep 1), then the visual pass on **Story**, then the bottom band's design round, then Canvas, Cut, Settings. Same way of working: reuse the chosen look, offer only what is new to the screen as switches on real material, record each choice, ticket in both trackers.

**Also from today:** #42's locations: gym, party house and rooftops already exist at 2K on the PC (the operator's own pictures; sent by the parent thread); the house-party hallway prompt and Mara's dorm prompt are in `issues/42-location-prompts.md`. Renders happen in Claude through the Higgsfield connector with Unlimited only; the connector here was still on the lite account. Reference pictures mostly live on the Windows PC: `ssh -p 2222 gordo@100.73.126.36` (read only).

### Tomorrow (2026-11-27): the visual pass, from references

- The UX (how the app acts) is settled. Next is how it looks and responds: colours, boxes or no boxes, spacing, how one step leads to the next, animation, screen by screen in the screen order (Shots first).
- **Start from references, not a blank page.** The operator wants patterns borrowed from products that already look great (the Inspo archive: recommend / search_screens / get_screen), filtered by their taste (black/neutral, no borders, compact one-line controls), shown side by side; they pick, we adapt. Not copying, and no days of tiny decisions. Expect a whole-app review afterwards that may change things. **Learned 2026-11-27:** Inspo holds websites, mostly marketing homepages, so it serves page-level looks only; app layouts came from the operator's own references (TradingView) and prototypes on real material. For the remaining screens, start from the chosen Shots look and offer only what is new to the screen.
- **Also tomorrow: go over the image work with the operator.** The model rules (2.6 Sunburst for new, Nano Banana Pro for alterations, no high-frequency words, no reference for Scenecraft locations, one reference at most; one rough reference plus a fix-it prompt beats several), what else belongs in `agent-skills/PROMPTING-GUIDE.md`, #44's two open notes (Castkit's two references; the Scenecraft writer still sees sources), and how to resume #42 (the four TR110 locations; the operator is digging out existing high-res gym pictures).
- **From the retro (2026-11-27):** #45 / V1S-523 free live smoke check (Higgsfield + Agent model), #46 / V1S-524 dev script to drive Prep; both ready-for-agent, not started.
- Each choice goes in `DECISIONS.md`; each approved screen becomes a ticket in both trackers. Open leftovers: the selection colour (green goes; neutral grey proposed) and the screens still in the old square, bordered style.
- Done today (2026-11-26): #41 CLI hang (`32f5388`), #43 Upscale dropped (`52774e8`), #44 GPT 2.5 retired, 2.6 Sunburst default, one reference at most, Scenecraft masters text-only, 2.6 wording check (`a75fa40`). Location renders (#42) on hold. Nothing pushed.

### Next session starts here (2026-11-25)

- **Drift check: decided (ADR 0012), specced and ticketed (2026-11-25).** Spec `specs/drift-check.md` = GitHub #28 /
  Linear V1S-506. Work the tickets the way `AGENTS.md` ("From idea to built") says: one session per ticket whose
  blockers are closed, both trackers updated as it goes. Built in Prep's turn of the screen order.

  | Ticket | GitHub | Linear | Blocked by |
  | --- | --- | --- | --- |
  | 01 Keep the Notion trash queue across a re-check (bug), **done `f1c09e2`** | #29 | V1S-507 | none |
  | 02 Adding a reference in Prep writes Notion first, **done `e5bf3a2`** | #30 | V1S-508 | none |
  | 07 Keep the full-size sheet, send 2K, **done `dea5582`, merged `c5e7d9f`** | #31 | V1S-509 | none |
  | 03 The drift check in the Agent chat, with "add to Notion", **done `87d5e56`** | #32 | V1S-510 | 02 |
  | 04 Mark a stray sheet as old, **done `7bb1d28`, merged `753c2d6`** | #33 | V1S-511 | 03 |
  | 05 Link a stray sheet to its Notion reference, **done `b1d7bdf`, merged `e0340f5`** | #34 | V1S-515 | 04 |
  | 06 A rename in Notion is caught, **done `764fd72`, merged `8f72f66`** | #35 | V1S-516 | 04 |
  | 08 Undersized picture: upscale (price first) or remake, **done `637e604`, merged `d702640`** | #36 | V1S-512 | 03, 07 |
  | 09 The check runs by itself; Prep shows each reference's standing, **done `07396c1`, merged `e600a1d`** | #37 | V1S-513 | 03 |
  | 10 Answer several items at once, **done `6abd78c`, merged `bffddc1`** | #38 | V1S-514 | 03 |
  | 11 Bring in TR110's sixteen, fix the three strays (ready-for-human, real writes), **done 2026-11-25; four small sheets moved to #42 / V1S-520** | #39 | V1S-517 | 05, 08, 10 |

  Also from Drift 01's review: #40 / V1S-518, a series re-check keeps every app-owned field and loses no write made meanwhile, **done `4d973c9`**.

  Open from ticket 11: #42 / V1S-520, new 2K sheets for four TR110 locations, **on hold (operator, 2026-11-26)**: Campus gym was rendered twice (GPT 2.5, then Nano Banana Pro; 4.25 credits; both kept as saved versions in Prep, neither sent to Review Room) and the operator is digging out existing high-res gym pictures; the other three are untouched. When it resumes: a new Scenecraft plate on ChatGPT 2.6 Sunburst, not a copy of an old picture. #44 / V1S-522, retire GPT Image 2.5 (Prep's default today) and keep high-frequency words out of 2.6 prompts, not started. Done: #41 / V1S-519 (`32f5388`), Higgsfield CLI calls no longer hang; #43 / V1S-521 (`52774e8`), Upscale dropped. The Higgsfield CLI on this Mac is now signed into the operator's own account (Private workspace).

  Still to ticket: one per approved audition screen (`issues/01`–`03`).
- **Voice, open for the voice slice:** the operator now wants the voice Agent to answer with its own voice model
  under a master prompt that keeps it to the house structure, free to talk creatively ("does this sequence work
  together? let me watch it"), cost and quality to be tried. That reopens ADR 0009. Look at OpenAI's realtime API
  and Trigger.dev's realtime voice support then, not before.
- **Auditions are the mocks now**, built on TR130's real material, in the old session's scratchpad (`cards/`:
  `shots.html`, `story.html`, `prep.html`, served by a temporary `look-preview` entry in `.claude/launch.json`,
  since removed). The scratchpad may be gone; the decisions are in `issues/01`–`04`. If the files are gone,
  rebuild from those notes, not from memory.
- **Nothing was built in the app yet.** Don't send TR110's sixteen references or the three
  stray Review Room sheets (Lucian Vale, Bryson, Kai's sunglasses) by hand; ticket 11 (#39, V1S-517) does that.

### How to work now

- **One screen at a time, finished completely before the next.** Finished means: it works, it matches its mock on the canvas (https://claude.ai/artifact/GcSURykGvjJGXujETaqa1m), it shows the right names, and the operator has looked at it with real TR130 material and said yes. No more wrapping new chrome round an old screen and calling the slice built. Their words: "this whole mix and match thing was not the best approach."
- **Issues, one at a time, live in `issues/` beside this file.** The first is `issues/01-shots-grid.md` (the Shots grid against its mock, with what differs today and when it is done).
- **Order:** Shots (grid, takes, viewer), Prep, Story, Canvas, Cut, Settings. New features (the render queue's remaining steps, voice) wait for the screens they live on.
- **The main session orchestrates; subagents build.** The operator asked that the main session only plan, brief, review and report, and that implementation go to subagents or sessions on Opus 5.5 at medium effort. Check their report against the diff and in the browser before telling the operator it is done.
- **Say plainly when a screen does not yet look like its mock.** "Built" in the status notes below meant "works and tested", and the operator read it as "looks like the mock". That gap is what caused the surprise.
- Still true: no release and no push to `main` without their word; no PR unless they say so; never change real data on Hosted Studio.

### The real material is now on this Mac

- **TR130 — Teaser Trailer** (`?project=01a2067a-6cdc-7d1f-b28c-19429297cb80`) was copied down from Hosted Studio on 2026-11-24, one way, read only on the server. 57 shots, 120 takes (all files in its own folder), one cut. **Judge every screen with this project**, not with "Blood Rush — Teaser Trailer", which is the old TR100 source pool the operator calls garbage.
- **It is connected to the real TR130 in Review Room.** A pick or a review made locally changes Review Room. Look; do not press.
- The series record and its reference cache (`data/series/`) were refreshed from the server too (the local character sheets were out of date). What was replaced is in `data/series/archive/before-hosted-copy-2026-11-24/`.
- **TR110 and TR105 are here now** (copied down on 2026-11-24 at the operator's word, one way, read only on the server: TR110 `01a1f301…` 264 files 3.0 GB, TR105 `01a1df26…` 160 files 539 MB). TR130's references come from TR110's Prep (`story_plan.prep_source_project_id`), which points at TR105, which points at The Late Shift; the whole chain is on this Mac. Both open in the local app. Like TR130, they are connected to the real Review Room: look, do not press.
- **This Mac's series record is behind Review Room**: Review Room's series project holds Lucian Vale, Kai's sunglasses and a Bryson sheet that `data/series/3fc8…json` does not list. Found read only on 2026-11-24 (`GET /changes`).
- **The route to the server** is in the vault note `04-Projects/Proxmox Home/Tailscale Agent Access.md`: Tailscale SSH, `gordo@app-vm`, data at `/opt/creative-studio-pro/data/`. Tailscale has to be running on this Mac, and the first connection asks the operator to approve a check in the browser. The LAN address refuses this Mac's key.
- The operator has not confirmed the current sheets look right here (grey background, headshot on the far right, headless body not scaled up).

### Names (the operator's rule; the display is fixed, see below)

- A shot is `BLR_TR130_DRP_0010`: show, trailer (`TR` stands where `EP` would), scene code, shot number in four digits counting in tens. A take adds `_v001`. These already exist for 56 of TR130's 57 shots, but **only in the Review Room connection** (`project.review_room.shots[card_id].code`, and `asset.review_room.code` / `.version`); the cards have no `scene_code` or `shot_number`, so the app showed "01" and file names.
- **Scene codes are set in Review Room and must never be changed**: `DRP MRN SUN KAI VHV RMT TER PTY PCK RFS CAM`.
- **Decided 2026-11-24: a shot is its code plus one line, nothing else.** The code is its only name; under it sits the shot line (what happens), stored as the card's `title`. On TR130 the cards also carry `beat` (the same text on 56 of 57) and `purpose` (copy history: "TR130 shot from the TR110 v004 rebuild (was …)"). Neither is shown as a name or a description; that double and triple labelling is what made names confusing. The 57th card is the whole trailer as one video ("TR130 TRL01 v001 (2-35) exact mix"), the unsplit-video naming case below.
- **Way of working, decided the same evening:** look and behaviour are built together, one screen at a time, to its mock, judged on TR130. No "structure first, style later".
- A scene is shown one way everywhere: `DRP · The sealed drop and the hood`. The board group's name "TR130 01 · …" (the "01" is only the scene's order) means nothing to the operator and is not shown.
- **Done on 2026-11-24 (`176495e`), display only, nothing written to the project.** `shotCode`, `shortName` and `takeName` in `src/lib/domain/shot-card.ts`; `sceneLabel` and `shotListAsItStands` in `src/lib/domain/story-levels.ts`. On TR130 the grid cards and the outline show `DRP_0010` (the full code on hover and in the card's spoken label), the takes band, viewer header, review block and Details show the full code, the viewer's takes list shows `BLR_TR130_PCK_0010_v001` or `BLR_TR130_PCK_0010 Take 2` with the file name beneath, scenes read by code and title, and the Story page's shot list shows the 57 board shots under the 11 scenes. Checked by the main session on the grid and outline; the rest is the subagent's report.
- Left as they were: take chips and takes-band thumbnails are too small for a full name and keep `v001` / `T2` with the name on hover; the Story bar and outline still say "Shot list · 57 proposed" and acts read "0s" (level state was not touched); the Cut stage (`SequencePlayer`, `CutOutline`) still uses the old labels; phone width was not checked.
- Not settled: what a take that is not yet stored in Review Room shows for its version, and how a single longer video that covers several shots without being split is named. Follow what Review Room shows.

### The Story page: proposed, liked, not yet approved in so many words

The operator finds five levels (Brief, Acts, Scenes, Story beats, Shot list) "a little convoluted"; of the proposal below they said "this looks a lot clearer" and asked for it to be fleshed out before it is built.

- **Three steps instead of five: Brief, Scenes, Shot list.** Acts become plain headings over the scenes. Story beats stop being a step: by the glossary and the story-interview skill they are the season's Save the Cat moments from the Bible, and a scene carries them; show them on the scenes that carry them.
- Each scene shows its code, its name, a line or two on what happens (its Action), and the story beats it carries. Approving Scenes locks scene codes; approving the Shot list locks shot numbers.
- The shot list is the board's shots, by scene, with their names. In TR130 the plan holds no shots and no beats; its 57 shots are board cards whose group is the scene's group.
- The Bible (Notion, imported as read-only text in `story_plan.source`) should fill the brief and each scene's "what happens" as a draft for the operator to approve. It must not rename scenes or change codes. TR130's brief is empty and its acts carry placeholder text.
- **Do not carry the story across from TR110.** The operator said so explicitly. TR110 has 26 written beats and no scenes; TR130 has 11 scenes and no beats; leave it that way.
- To flesh out: how levels and approvals in `src/lib/domain/story-levels.ts` and `production.story_levels` change, what happens to episodes (which may keep all five), and a mock of the three-step page agreed before it is built.

### The look: what was decided today and what is still open

- **The Agent's panel is decided and built** (`0935565`): a chat and nothing else, a purple wash rising from the composer, the word "Agent" in muted purple, no pink, no boxes, everything else behind "More". `DECISIONS.md` ("the Agent chat's look, decided again") has the rules; the mocks still show the earlier pink version. It has not been seen with a real conversation in it.
- **The selection green goes.** The dark green selection fill (`--color-selected`, `#10221f`, taken from Review Room) clashes with the teal; the operator regrets pointing at Review Room for it. Proposed and not yet chosen: a neutral grey fill, teal kept for the pick, approved and the main button. Show options on a mock before changing the token.
- **No outlines, no boxes, rounded not square.** Every screen not yet rebuilt still has the old square, bordered, blue-green style: most of Story below the plan, Prep, the canvas's left panel and its Seed, Voice and Scene cards, Settings. That is unfinished work, not a design choice.
- The Story page does not make its steps obvious; the operator only understood it once it was spelled out.
- Earlier-round mocks (options A, B, C) exist only in an old session's scratch folder and may be gone; the canvas holds the seven agreed look-B screens. Cut was never on the canvas.

### Where the code stands

- `ux-streamline` was pushed to GitHub for the first time on 2026-11-24 at `12a751b` (a backup; no PR, `main` untouched at `337de5e`, nothing released). Anything committed after that is local until pushed again.
- **Slice 7 (Cut) was merged into `ux-streamline` by its own session** (`6c651bb`, `12a751b`). Nobody has reviewed that merge; its session says lock, mix, export and QC were not pressed for real. Review it when Cut's turn comes.
- **Slice 6 (Prep intake) is on `refs/heads/slice-6-prep-intake`**, five commits, unmerged and unreviewed; its session says only stand-ins have sorted anything, not the real model.
- **Slice 8 (render queue) is paused** with steps 1 to 4 and 9 built (see its status note in `PLAN.md`): a take marked Needs changes can be queued and its prompt change approved, draft mode and Finalize are gone, and nothing can be priced or sent yet.

### Questions waiting on the operator

1. Three-step Story page: go ahead as described?
2. Selection colour: which option, once shown.
3. Copy TR110 and TR105 down so Prep can be judged?
4. Unstored takes and unsplit grouped videos: how are they named?
5. Does the operator want `ux-streamline` pushed after each piece from now on? They said "I thought we were pushing as we went."

## What to read, in order

1. This file: where things stand, the rules, and your slice's section below.
2. `PLAN.md`: the eight slices, their steps and "Done when", and a status note under each for what is built.
3. `DESIGN.md`: the look (ten hard rules, tokens, components). `SPEC.md`: the 70 user stories and decisions.
   `DECISIONS.md`: why. `mockups/`: the agreed screens (also https://claude.ai/artifact/GcSURykGvjJGXujETaqa1m).
4. Root `CONTEXT.md` (glossary: Shot, Take, Pick, Selection, Cut, Stage, Viewer, Render…) and `docs/adr/0007`–`0011`.
5. `docs/operations/hosted-studio.md`, "Releasing".

## Where things stand (2026-11-24)

| | |
| --- | --- |
| Working branch | `ux-streamline`, local only (never pushed as a branch) |
| Branch tip | slice 4's five commits (`a83b2d0` to `d2a140f`), the slice 8 design merged in (`7e385ac`), then slice 8's first steps (`a168df8`, `73b884e`, `40c5c83`) |
| `main` on GitHub | `337de5e` |
| Hosted Studio (studio.v1su4.com) | gateway and app both at `337de5e`; rollback image `rollback-a1482a7` |
| Not released | everything after `337de5e`: `d81b3cc` (take chips on the card, picks that are kept and resent, the link back) and all of slice 4 |
| Review Room (`review-room-svelte`) | `main` at `43b2512` on GitHub; the local checkout was pulled to it on 2026-11-24 (the operator's phone work is in it). Its live refresh of the owner workspace is on `main` (`src/lib/live-refresh.ts`). Every local branch there is already in `main` |
| Other branches here | none with work of their own: `claude/gracious-easley-99511a` (the slice 8 design, with its worktree) is merged into `ux-streamline` |

Slices 0 and 1 are done and live. Slices 2 and 3 are mostly done and live. Slice 4 is built and verified on the
local test copy, not released. Slices 5 and 6 are not started here; slice 7 is built and merged (see its section below). Slice 8 is designed and steps 1 to 4 are built (rules, render providers, the prompt
change, "Queue re-render" in the viewer up to Approve): see its status note in `PLAN.md`. Slice 6 (Prep intake) was
started on 2026-11-24 in a thread of its own, in its own worktree.

## Rules that are not written anywhere else

- **Releases need the operator's explicit word each time** ("release it"). "Keep going" is not that word; a release
  attempted on it was blocked. Build, verify, commit on the branch, and say what is unreleased.
- **How a release goes** when asked: fast-forward `main` to the branch tip, push (the Vercel gateway deploys itself),
  then `scripts/release-studio.sh <commit>` for the app on the App VM, check it in a signed-in browser, then record it
  in `proxmox-home/docs/creative-studio-pro-hosting.md` (pull that repo first; its AGENTS.md allows pushing to its `main`).
- **Review Room merges are production deploys** (app and database functions) and its repo has its own rules. Build on a
  branch in a separate worktree there; never push without the operator's word.
- **The operator's wishes, in their words:** "finish 3 and start 4 dont ask to continue", "just go through them all",
  "you can work in parallel if it makes sense", and "each slice should open a new thread" with a handoff. So: do not
  end a turn on "shall I continue?"; when a slice is finished, write its status into `PLAN.md`, update this file, and
  open the next slice in a new thread.
- **Never against real data without being asked:** on Hosted Studio only look. Do not press anything that changes a
  project, sends to Review Room, or spends credits (Confirm in "Make a take", Push to cut, the review keys).
- **The local copy is a test copy, but it is connected to the real Review Room.** A pick or a review made locally
  changes Review Room. Put anything you change back.
- A command whose text contains the words of a `trail` command (for example a sentence with "skills" next to "on")
  is blocked by a hook; reword the sentence.

## How to verify (every part, before it is called done)

- `bun run check` (0 errors; 2 old warnings), `bun test`, `bun run check:env`, `bun run build`, then `graft build`.
- Two tests fail on this Mac for reasons outside the code and are not yours to fix: "the text card is a 1080p video…"
  (the local ffmpeg has no `drawtext`) and "this repo is in step with the vault". Any third failure is yours.
- In the browser: start `csp-dev` from `.claude/launch.json` (port 5174) and walk the change through at 1440px and at
  phone width. Project "Blood Rush — Teaser Trailer" (`?project=01a0f10b-cee6-7765-bdb9-d1de0d611a5d`) has 82 shots,
  takes and seven cuts; "Blood Rush · The Late Shift" (`01a14bbe-8e15-7ae0-ba2d-2c1ee13a198b`) has Ghost-written prompts
  and shot specs.
- New rules go in pure functions under `src/lib/domain` or `src/lib/media`, written test-first. Source-level rule
  tests live in `tests/ui/`; `tests/ui/look-rules.test.ts` checks every component in `src/lib/ui/shots` and
  `src/lib/ui/shell` for the look's mechanical rules, so a new component there is covered automatically.

## The map of what was built (so you do not rediscover it)

- Shell: `src/routes/+page.svelte` (top bar, stages, outline, dock, the Review Room check), `src/lib/domain/stages.ts`,
  `next-line.ts`, `src/lib/ui/shell/Outline.svelte`, `ProjectMenu.svelte`.
- Shots grid: `src/lib/ui/ProductionWorkspace.svelte` (grid, bands, Details portal into the dock, viewer),
  `src/lib/ui/shots/ShotCard.svelte`, `TakesBand.svelte`, `SelectionStrip.svelte`, `Viewer.svelte`,
  `PromptSections.svelte`, `MakeTake.svelte`, `ShotBrief.svelte` (Details on the canvas).
- Canvas: `src/lib/ui/nodes/StoryCardNode.svelte` draws `ShotCard` with a floating action bar.
- Rules: `src/lib/domain/shot-card.ts`, `selection.ts`, `drops.ts`, `viewer-keys.ts`, `prompt-sections.ts`,
  `make-take.ts`, `merge-production.ts`, `review-poll.ts`, `review-notes.ts`, `review-room-links.ts`;
  `src/lib/media/strips.ts`, `stills.ts`, `timeline-open.ts`, `waveform.ts`.
- Review Room: `src/lib/ui/review-room-state.svelte.ts` (shared state and the outbox), the route
  `src/routes/api/projects/[projectId]/review-room/+server.ts` (actions `pull`, `review`, `current`, `notes`,
  `link_back`), `src/lib/server/review-room.ts` (client), `review-room-takes.ts` (`pullTakes`).

## Slice by slice: what is left

### Slices 1 and 2: leftovers (small; fold into another thread or take last)

- A shot whose pick is a still cannot join a selection. This is a stated rule (`playItemFor` in
  `src/lib/domain/slate.ts`, tested as "benched shots and still picks are skipped"), so changing it is the
  operator's call; they have not asked.
- Canvas: references as canvas cards linked to the shots that use them (PLAN slice 2 step 5); Space or a double-click
  does not open the viewer from the canvas; the canvas's side panel and its Seed, Voice and Scene cards still have
  the old look; the old Animate window (with its session cap) still opens from the card's bar beside the new
  two-step block.
- Pricing a take fails on Hosted Studio: the server image has no Higgsfield CLI. Outside the plan; see slice 8.

### Slice 3 · Review Room: what is left

1. **Release `d81b3cc`** when the operator says so, then on Hosted Studio check: take chips on a card with two takes
   (hover only; do not click), and that TR130 gained `review_room.link` after the first check (the link back writes
   one address per locked folder, about 70 requests, once).
2. **Done in Review Room's own thread (2026-11-24):** an open owner workspace there now follows changes made
   elsewhere without a reload. It is on that repo's `main` and deployed, by that thread's report; this file's author
   has confirmed only that `src/lib/live-refresh.ts` is on `origin/main` there, not the behaviour.
3. **Unwatched:** a link from this app landing on its version after Review Room's sign-in (the browser was never
   signed in to Review Room). **No real note has been seen** come through the viewer; none of the shots tried had one.
4. Episodes of a series get no Review Room link and no link back: their Review Room project id is in the series
   record, not on the project (`shotRoomLink` and `folderLinks` in `src/lib/domain/review-room-links.ts` read
   `project.review_room` only).

### Slice 4 · Front door and story plan: built, not released

Five parts, each with a dated status note in `PLAN.md` (what was built, what was checked, what was not). In short:

- Rules: `src/lib/domain/story-levels.ts` (levels, approvals, name locking), `story-propose.ts` (what the Agent may
  put into a plan), `front-door.ts` (what a start means). Approvals live in `production.story_levels`; the lock is
  in the gateway (`approveStoryLevel`, and `saveProduction` refuses a changed code).
- Screens: `src/lib/ui/StoryPlan.svelte` (one level at a time), `src/lib/ui/story/` (`FrontDoor`, `BriefSheet`,
  `Pitch`, `AgentActions`, `agent-work.svelte.ts`), levels and Unplaced in `shell/Outline.svelte`, Notion in
  `settings/NotionSettings.svelte`. Gone: `NewProjectFlow`, `BriefPanel`, `TrailerHousePanel`.
- Server: plan actions `approve_level`, `propose`, `begin`; trailer-house action `pick`;
  `src/lib/server/story-propose.ts`; `/api/settings/notion`; `getNotionToken()` is now async.

What is left:

1. **Release it** when the operator says so. Before or at release: no real model call has been made through any
   of this (drafting the brief, pitching, the teaser, proposing each level, the interview without a lock); try one
   project end to end with the real model first. Also never tried: a real file, folder or song dropped on the
   front door, starting from a Notion link, entering a real Notion key, and approving the shot list of a trailer
   connected to Review Room (tests cover each with stand-ins).
2. **Step 6, the operator's:** publish the series template as a public Notion page and paste its address into
   Settings → Notion. The front door says "not published yet" until then.
3. **Outside this repo, at release:** the Notion key can now live in the app settings file on the App VM, with
   `NOTION_TOKEN` as fallback. Record that in `proxmox-home` and the vault note's env table (not done; both are
   outside this checkout).
4. Not built: the front door has no Agent of its own before a project exists (the dock belongs to the open
   project); a code freed by removing a scene is not remembered; episodes imported from a series keep their own
   codes and show no levels; the Settings page still carries the old look (the Agent's dock was restyled on 2026-11-24: purple wash, no pink, no boxes; DECISIONS.md has the rules, and the mocks in `mockups/` still show the earlier pink version); the teaser's video
   model and aspect are fixed, and the Trailer House panel's character image and live prompt highlighting were
   not carried over.
5. Checking tip: buttons that call the model run at once, and the local copy has a model configured. The checks
   here installed a stand-in for `fetch` in the page first; a reload or a code change removes it.

### Slice 5 · Voice: not started (needs slice 4's front door)

Steps in `PLAN.md`; ADR 0009 (voice is a layer over the Agent: speech becomes ordinary chat text). The mock uses
"hold V to talk" because Space plays. The Agent's chat is `src/lib/ui/chat/AgentChat.svelte`; when docked it waits for
"Start the interview" instead of calling the model on every project change. A key for the voice provider is a new
setting: document it in `.env.example`, the vault note and proxmox-home before the slice is called done.

### Slice 6 · Prep intake: not started (independent of 4 and 5)

Steps in `PLAN.md`. `src/lib/ui/PrepWorkspace.svelte` is the screen; the mock is `mockups/Prep.html` (every thumbnail
the same 16:9 size; a "Found in the story" row). The drop rules already know a picture on a reference is a source
image (`dropMeaning` in `src/lib/domain/drops.ts`, kind `source-image`); nothing calls that branch yet.

### Slice 7 · Cut: built and merged into `ux-streamline`, not released

Mocked (`mockups/Cut.html`, agreed 2026-11-24), built on `claude/laughing-haibt-7a8ce2` and merged into `ux-streamline`
the same day at the operator's word: see slice 7's status note in `PLAN.md`. Left: one real lock, mix, export and QC
through the new screens on a project the operator names; Details on a phone.

### Slice 8 · Re-render queue: steps 1 to 4 and 9 built; nothing can be priced or sent yet

Designed with the operator on 2026-11-24 in three rounds of questions. Read, in this order: decisions 27 to 40 and the facts under them in `DECISIONS.md`; slice 8 in `PLAN.md` (ten ordered steps and a "Done when"); stories 56 to 70 and the implementation decisions in `SPEC.md`; "Rendering" in the root `CONTEXT.md`; `docs/adr/0011`.

The design in one paragraph: a take marked Needs changes offers "Queue re-render" with one box for what to change. The re-render reuses that take's still, references and settings; the Agent rewrites only the prompt, with the skill that wrote it, and the operator sees the change highlighted and approves it. Everything approved is priced together and sent on one Confirm. Each render is a run on the operator's Trigger.dev, so it finishes with the browser closed; this app does the provider's work. A finished re-render is another take, here and in Review Room, awaiting review, never the pick. The Queue view (third view of Shots) is a sortable table, one line per render, saying where and how each was made.

Steps 1 to 4 and step 9 (draft and Finalize are out of the app) are built (status note in `PLAN.md`, with what was decided on the way, what was walked in the browser and what was not, and what about fal.ai is untried). To try the block in the browser without touching Review Room, make a throwaway local project with a video take whose `review_status` is `needs_changes` and no `review_room`, and delete its folder afterwards. What needs the operator:

- **Step 6**: creating the Trigger.dev project and its production key (the dashboard asks only for a name; they are signed in at `trigger.v1su4.dev`). Do not create it for them without their word.
- **The fal.ai key**: they add `FAL_KEY` to the environment file themselves, later. Until then fal.ai is listed as not set up.
- **One real Confirm** at the end, to prove a render end to end. It spends credits: ask first.
- **Step 10** (Higgsfield on Hosted Studio): on their urgent list, deliberately not part of this slice's "Done when".
- **A mock of the Queue view** agreed before step 5 is built.

Things that will trip you:

- "Make a take" refuses a shot whose pick is a video, and a video take does not record the still it started from. Re-render cannot be built on `stillOf` in `src/lib/server/animate.ts` as it stands; the render record must carry the still and references (step 1), and older takes fall back to their Higgsfield job id.
- `applySettleGeneration` in `src/lib/domain/animate.ts` makes a finished take the pick. A re-render must not (decision 34); `pushTake` already stores a take that is not the pick without making it current in Review Room.
- The app no longer sends `draft` or offers Finalize (step 9, done). No render has been sent since, so the first real send is also the first proof that the CLI takes a Seedance 2.5 request without the flag.
- The Higgsfield CLI has no seed setting. Nothing can promise that a second render matches the first.
- Trigger.dev tasks share no files with the app and are built and deployed only on the App VM (`scripts/deploy-trigger-vm100.sh` in `review-room-svelte`). Keep the SDK, the build package and the CLI on the platform's version (4.8.8 on 2026-11-22); the runbook lists what broke before.
- Pindeck and Stack Structure show live runs with React hooks; this app is Svelte, so the way to subscribe has to be read from Trigger.dev's documentation.
- Costs come in two units, credits and dollars. Never add them.
- `tests/ui/look-rules.test.ts` covers `src/lib/ui/shots` and `src/lib/ui/shell` automatically; put the Queue view's components there.

The ADR number: `0011` was free on `ux-streamline` and on `main` when this was written; if another slice has taken it by the time this merges, renumber this one and its mentions.

## Threads

One thread per slice. When a slice is done: status into `PLAN.md`, update "Where things stand" here, then open the
next. Slices 6, 7 and 8's design do not depend on slice 4 and can run beside it, each in its own worktree; whoever
merges second resolves `src/routes/+page.svelte` and `ProductionWorkspace.svelte`, which most slices touch.

# UX streamline — decisions so far

> Append only. Parallel sessions merge this file with git's union merge, which keeps both sides' lines, so a change to an earlier pick goes in as a new dated entry at the end, never an edit to the old line.

Status: four rounds settled on 2026-11-23 and a fifth, for the re-render queue, on 2026-11-24. What is built is recorded in `PLAN.md`. Branch: `ux-streamline`. This file is the running record of how each decision was reached; the result is in `DESIGN.md`, `SPEC.md` and `PLAN.md`.

Mockups (private canvas): https://claude.ai/artifact/GcSURykGvjJGXujETaqa1m — front door, logline pitch, story plan, Prep, Shots, Canvas, Viewer. Sources in `mockups/`.

## Goal

Make the app easier to follow from an idea to the story plan and shot list, and make its link to Review Room visible. Keep the colours, the Agent chat, the canvas, and shot cards that hold text, image, video and takes. Playback and quick preview with no perceptible wait is requirement number one.

## Settled in round 1

1. **Four stages.** Story · Prep · Shots · Cut replace the seven workflow tabs. Board becomes a Grid/Canvas toggle inside Shots. Sound and Export become steps inside Cut. Series, Watch, Library, Runs, Settings, Publish and New project move into one project menu.
2. **One shell.** Story plan outline on the left, the work in the middle, the Agent docked on the right (collapsible, no modal). A viewer opens over the middle on spacebar from any shot or take.
3. **One front door.** Starting a project is a single drop-anything screen. The Agent drafts the brief and proposes the story plan level by level (brief, acts, scenes, story beats, shot list); the operator approves each level. The brief is no longer a form that must be locked first. S0–S10 stage and gate labels shrink to one plain "Next:" line.
4. **Review in both apps, kept in step.** Statuses, picks and exclusions can be set here or in Review Room. Sync is automatic (no "Sync reviews" button). Every shot shows its Review Room state and opens there with one click, which needs deep links in `review-room-svelte`, so that repo is in scope.
5. **Look.** This app's colours with Review Room's shape language: Inter in sentence case at 13–14px, softer corners, resizable panes, Review Room's status colours, mono type only for shot codes. This supersedes the founding DESIGN.md's 2px corners and uppercase mono labels.
6. **Playback bar.** Hover-scrub on any thumbnail with no wait; spacebar opens the take playing in under 100ms; arrow keys step shots and takes; a selection plays without gaps.

## From the operator, after round 1

- The selection preview (select clips, order them, swap takes, play, push to a cut) is liked and stays; it must get easier to use.
- Playing a long timeline of clips has been the weak spot (slow load). The 480p proxies (`51d3b97`, `bea917a`) and the pinned ffmpeg build (`aa49837`) helped.

## Facts that shape the plan

- Review Room is at `review.v1su4.dev`. Project, folder, asset and version are client state, not in its URL: no deep links today.
- Review Room has no webhooks. This app polls `GET /api/v1/projects/{id}/changes`.
- Review Room media URLs for outside apps are signed and expire in about 10 minutes.
- Hosted Studio serves every request, media included, through the Vercel gateway to the App VM with caching disabled (`docs/operations/hosted-studio.md`).
- Shot thumbnails request the `medium` variant (about 1,800px) for 300px cards.
- The top bar holds about 20 controls; the stage tabs overflow at 1440px.

## Settled in round 2

7. **Look confirmed.** The mockup canvas is the base: this app's colours, Inter in sentence case, soft corners, amber for anything Review Room.
8. **Build order.** (1) The shell plus Shots with the viewer, keys and selection strip. (2) Review Room state, automatic sync and deep links. (3) The front door and story plan levels. (4) Cut, with Sound and Export as steps.
9. **Selection strip.** A strip docked at the bottom of Shots: click a shot to add it, drag to reorder, up/down swaps the take in place, Space plays, one button pushes it to a cut. Assemblies move under Cut.
10. **Shot cards lose their face tabs.** A card shows the pick, and its takes when selected. The shot spec and prompts open in a Details tab in the right dock.
11. **Sync conflicts.** The latest change wins, per shot. This app checks Review Room every 10 seconds while a project is open and when the window regains focus, and marks a shot briefly when a change arrives from there. See ADR 0008.
12. **Review Room additions.** Links that open a given folder, shot or version; an "Open in Creative Studio Pro" link on locked folders; a way for this app to read a shot's notes. Restyling Review Room waits.
13. **Names.** The four stops are stages; the full-size player is the viewer; S0–S10 steps are gates and appear only in Runs.

## More facts

- A timeline plays from GPU frame banks (`src/lib/media/gpu/clipBanks.ts`): each clip's proxy is downloaded whole and decoded into GPU memory (1.5 GB budget) before it can play. Once loaded it is instant; the wait grows with the number of clips.
- An ordered selection already exists in code as `ReviewSequence` (`src/lib/ui/review-sequence.svelte.ts`); the selection strip builds on it.

## Settled in round 3

14. **Swapping a take in the selection auditions it.** The shot's pick, and Review Room's current version, change only with "Make pick". A pushed cut keeps the auditioned takes. The selection's order is the strip's order; boxing shots on the canvas adds them in reading order.
15. **Unplaced footage.** Groups that are not scenes sit in an "Unplaced" section under the story plan in the outline; dragging a shot onto a scene places it.
16. **A timeline plays before it is fully loaded.** It starts when the first clips are ready, loads ahead of the playhead, and keeps proxies in the browser so a second open is instant. The viewer plays one take straight from its proxy. Jumping far ahead may show the still for a moment.
17. **Making a take.** Prompt, "Get price" and a separate Confirm live in the Details tab. The Agent prepares; it never confirms a spend.
18. **Idea tools become Agent actions** on the front door ("Pitch three loglines", "Quick teaser"); Trailer House is no longer a panel.
19. **Scope.** Prep only moves into the new shell, with references in the outline. Desktop is built first, but every screen must hold up at phone width.
20. **Landing.** Each slice merges to `main` and deploys to Hosted Studio once verified, replacing the old screens in place.

## Look, second pass (replaces decisions 5 and 7)

The first mockup was rejected on 2026-11-23. The rules now:

- **Black, neutral greys.** Zinc or neutral, never slate, never green or teal tints. Darker than the first pass.
- **No borders, no outlines, no dotted lines.** A thing is selected or it is not: selection is a tonal fill. Where a division is unavoidable, one hairline at low opacity.
- **No pills.** Review status is shown without a capsule or a dot-in-a-capsule.
- **No circled step numbers.**
- **Compact controls.** 28px tall at most on desktop (Review Room's control height), little vertical padding.
- **One line, always.** No label may wrap; shrink, shorten or truncate instead.
- **Readable primary action.** Dark text on a light button.
- **Pink and purple, sparingly.** Hints of pink and purple stay, strongest around the Agent (its name, its composer, its send button), plus the playhead and the pick. Nothing else is coloured except review status.
- **Panels on black.** Outline, work area and dock are separate rounded surfaces on a black ground with small gaps (Frame.io's structure). Review status is coloured text: amber awaiting, blue in progress, red needs changes, white approved.
- **Fonts.** Geist for the interface, Geist Mono for codes, Archivo Narrow for titles (Pindeck's set).
- **References.** Frame.io first, T3 Chat for restraint, Review Room for button proportions.
- **Responsive and phone-friendly from the start.**


## Look, third pass (feedback on the second, 2026-11-23)

The second pass was "closer" but still not polished. Added or changed rules:

- **Base is black with zinc greys; the colour is teal**, used as it was in the app before. Purple is allowed for the Agent only. No pink. No gradients as decoration.
- **No solid white**: no white buttons, no large white numbers or titles. Primary actions are a muted teal fill.
- **No heavy type.** Titles are not bold. Small tracked capitals (as in Stack Structure) are welcome. The front-door headline gets a different, lighter display face.
- **Buttons hug their text.** Shorter than the second pass; Review Room's are the reference.
- **Nothing reflows on click.** Selecting a shot must not move the rest of the page.
- **No outline on the Agent composer**, animated or not.
- **Sliders and playheads are tall rectangles, never balls.** Note markers too.
- **The scrubbable timeline is the most important control.** Hovering the play bar thickens it and previews low-res frames; the played part is teal, brightest at the playhead and darker behind it (Review Room's scrubber already does this). Timecode stays amber.
- **Takes need a real design**, not a strip that extends the card.
- Reference gathered: Linear (density, restraint), T3 Chat (inset panel, tonal composer), Frame.io (structure, hover-scrub), Review Room (scrubber, teal buttons), Stack Structure (tracked capitals, rectangular sliders).

## Product needs raised with the look

- **Names are fixed early and never change.** As soon as a level of the story plan is approved, its Review Room names are assigned (scene codes with scenes, shot codes with the shot list, reference names in Prep), and that one name is what every screen shows from then on.
- **The Notion template is public.** The series template is published as a public Notion page that anyone can view and duplicate. From the front door the operator can start from a fresh copy or ask the Agent to set it up, and there is a place in Settings to enter a Notion key.

## More product needs (raised 2026-11-23, not yet grilled)

- **Two ways in.** The front door asks one question and then opens up. With an idea: the operator drops whatever they have (a Notion series, a show folder, images, video, a song) and the Agent assembles it. Without one: the Agent leads, pitches three loglines, pitches three more if none fit, and carries on to a quick teaser so the idea can be seen before any characters are built. Example phrases show what can be asked. Small, simple animations are welcome.
- **The Agent leads.** It gets straight to work rather than asking what the operator wants to do. Its chat stays docked at the side throughout.
- **Voice.** The operator can talk to the Agent instead of typing, through OpenAI's voice API.
- **Dump and sort in Prep.** The operator drops every reference image at once. The Agent works out what each one is (character, location, prop), makes standard character sheets from plain headshots with the CastKit skill, and accepts sheets already in the house format. Each character's headshot shows in the right-hand panel.
- **The canvas must be visible and useful.** Images and shots can be laid out, connected and later fed into prompts.
- **Drag and drop everywhere.** Anything can be dropped anywhere it makes sense: into the outline, onto a scene, onto a clip to nest it in a group. Selecting shots and pressing G groups them. Every such action should be guessable without being taught.

## Look chosen: B, Capitals (2026-11-23)

Of the three options the operator chose B. Its rules, on top of the third-pass list above:

- **Chrome in small tracked capitals**: stages, tabs, buttons, labels, section headings and review statuses are set in Geist Mono, uppercase, about 9.5px with wide tracking. Content (titles, descriptions, chat) stays in Geist, sentence case, regular weight.
- **One display face**: Instrument Serif, regular, only for the front-door headline and logline titles.
- **Colour roles**: teal `#7dd9c8` for the brand, the pick, approved, section headings and codes; deep teal `#1b4741` with pale teal text for primary buttons; purple `#a78bfa` only for the Agent's name, voice and send button; amber `#f5b84a` for timecode, notes and awaiting review; red for needs changes; blue for in progress.
- **Surfaces**: black ground; panels `#0c0c0e`; raised `#141417`; selected `#1e1e22`; 10px panel corners, 5px controls; 3px gaps between panels.
- **Sizes**: 34px top bar, 20px controls, 22–24px rows.
- **Takes on a frame**: small upright rectangles, one per take, teal for the pick.
- **Scrub bar**: 8px on hover with a strip of low-res frames above it and a frame preview at the pointer; played part teal, brightest at a rectangular playhead; notes are amber rectangles.

Seven screens are mocked in this look on the canvas: front door, logline pitch, story plan, Prep, Shots, Shots on the canvas, Viewer. Each was rendered and checked locally before publishing. Cut (with Sound and Export) is not mocked yet.

## Look B, revisions after the first seven screens (2026-11-23)

- **No serif.** Instrument Serif is dropped. Headlines are Geist Mono capitals, about 18px, wide tracking, regular weight. Logline titles are Geist, 14px, medium.
- **Selection is teal, never grey.** Anything selected or current gets a dark teal fill (`#10221f`) with pale teal text. The Agent's own tab uses a dark purple fill.
- **Button text is optically centred**: controls are flex-centred with a 1px top nudge and 1px extra left padding to offset the tracking.
- **The Agent chat carries the Charm colours** (as in Charm's Crush and Bubble Tea): pink for the Agent's name and the prompt mark, purple for emphasis and its proposals, teal for codes and for the operator's messages; a row of slashes in the header. It is voice and text.
- **Prep**: every reference thumbnail is the same 16:9 size. A "Found in the story" row lists characters, locations and props the script names that have no image yet, each addable in one click.
- **Prompts are shown in their skill's sections**, not as a paragraph: Ghost's sections for video (Scene, References, Characters, Space, First frame, Timeline, Physics, Camera, Light, Sound, Locks), ONE SHOT's block order for images, with the QC result beside the title.
- **Viewer**: picture and audio lanes (frame strip, scrub bar, waveform) share one tall rectangular playhead; the played part of the waveform is teal.

## Skills are the defaults (raised 2026-11-23)

Every reference, image prompt, video prompt and score prompt the app writes comes from the ONE SHOT skills and Joey's skills held in `agent-skills/` (CastKit for character sheets, SceneCraft for locations, Ghost for video, ONE SHOT image prompts, Fresh Idea for pitches, GhostSuno for score), in each skill's own format and section order. This restates ADRs 0003 and 0004 as a UI rule: the interface shows and edits prompts by those sections.

## Settled in round 4 (2026-11-23)

21. **Voice is a layer, not a second Agent.** OpenAI turns the operator's speech into text and reads the Agent's replies aloud. The thinking stays on the project's model provider. Talking is a Talk button, or holding V (Space stays play). See ADR 0009.
22. **When names lock.** Approving the brief fixes the show code and the trailer or episode code. Approving scenes fixes scene codes. Approving the shot list fixes shot codes. A reference's name fixes when its sheet is made. Before that a name is editable; after it only the title can change.
23. **One operator, one Notion key, Notion optional.** The key is entered in Settings and never shown again. The series template is a public Notion page anyone can duplicate. A project can live entirely in the app; writing to Notion is offered when a key is present. See ADR 0010.
24. **What a drop means.** A clip dropped on a shot becomes another take of that shot. A shot dropped on a scene moves there and keeps its code. An image dropped on a reference becomes one of its source images. G groups the selected shots; a scene is a group with a scene code. The word "collection" is not used.
25. **Found in the story.** A character, location or prop the story names can be added with no image; the Agent can make its reference from the reference spec alone, behind the usual price and confirm.
26. **Cut is mocked when its slice comes up.** It reuses the viewer's lanes with a music lane added.

The design tree is now fully settled. The written spec and plan are `DESIGN.md`, `SPEC.md` and `PLAN.md` beside this file.

## Settled in round 5 (2026-11-24): the re-render queue, slice 8

Asked for by the operator that morning: "there should be a choice when you say needs revision on the right panel, to say 'add to queue for re-render' and we come up with a system to queue files and ai write the new prompt changes and just have it queued for rerendering it would then show complete in the render queue and where/how it was rendered ie. (higgsfield, fal.ai, local or cloud comfyui)". Settled in three rounds of questions the same day. The terms are in the root `CONTEXT.md` under "Rendering".

27. **A re-render remakes the video only, by reuse.** It sends the earlier take's request again: the same still, the same references, the same length and sound. Only the prompt changes, and nothing new is attached. This is what "Reuse" does in Higgsfield's own history, which is how the operator works today. Remaking the still is not part of it.
28. **Where it starts.** A take whose status is Needs changes shows "Queue re-render" in the review block of the right-hand panel, with one box: "What do you want to change?". It is offered wherever the status was set, here or by a client in Review Room. Nothing is ever queued by itself.
29. **The Agent writes the prompt change with the skill that wrote the prompt.** It reads the skill itself (Ghost for a video prompt), not its memory of it, and keeps the skill's sections in the skill's order. It works from the requested change, the shot's open notes from Review Room with their timecodes, the prompt by section and the shot spec, and changes only what they ask for. The skill's check runs on the result. A prompt that is not written in sections (older takes) is edited as it stands. The Agent changes the prompt only, never the settings.
30. **The prompt change is seen and approved before anything renders.** What was added is highlighted and what was taken out is shown struck through, word by word: a light highlight, not a line-by-line diff. The operator can edit any section, then approves. With no requested change and no notes there is nothing to go on, so the entry offers two choices: type a change, or "Render again unchanged".
31. **One price and one Confirm for everything approved.** The operator approves prompt changes while reviewing, then asks one price for all approved entries and confirms the total once. The total is shown per render provider, credits and dollars apart. Nothing is spent without that Confirm, which keeps decision 17; there is no standing cap. A provider that costs nothing still waits for the same Confirm.
32. **Render providers.** Higgsfield with Seedance 2.5 is where every entry starts. The operator can change the provider and model on an entry before approving it; the Agent never chooses. fal.ai is listed with Seedance 2.5 for video, and with Nano Banana Pro and GPT Image 2 for stills, which stay unused until stills can be re-rendered; it works once its key is set. SwarmUI on the desktop is listed as a placeholder that cannot be chosen yet. Cloud ComfyUI is on hold. A provider that is not set up is listed with the reason.
33. **There is no draft mode.** Higgsfield no longer finishes a 480p draft at 1080p from the same render, so Finalize and the seven-day draft window leave the app. Resolution is a plain choice of 480p, 720p or 1080p with the price shown for the one chosen; first renders and re-renders start at 480p. A higher-resolution take is a new render and will not match the 480p one, because the model gives no way to keep the seed. Open, for later: carrying a 480p take's motion to 1080p by attaching it as a video reference, which the operator has seen work sometimes.
34. **A finished re-render is another take, in both apps.** It is stored in Review Room at once as the shot's next version, awaiting review, and shows as another take on the shot here. It does not become the pick; the pick and Review Room's current version move only with "Make pick". The take it answers keeps Needs changes. "Make a take" keeps making its result the pick, as it does now.
35. **The render queue is a view in Shots.** It is the third view beside Grid and Canvas, belongs to the project, and lists every render the project sends, those from "Make a take" included, so "where and how" has one place. It is a sortable table, one line per render that never wraps, in the manner of Pindeck's table view and a Deadline render queue, built with TanStack Table. A list across projects is left out.
36. **What a line says.** Shot code and the take's version, state, render provider and model, resolution, length, sound, cost, when it was sent and how long it took, and the provider's answer code where it gives one. Opening a line shows the prompt as sent with the change highlighted, the requested change, the notes it answered, the still and references attached, the job id, and the provider's full error text. The answer code is coloured from the look's own palette: teal for 2xx, amber for 4xx, red for 5xx. Where a provider gives no number its status word is shown in the same colours.
37. **Failure.** A failed line stays, with the code and the reason, and offers "Try again", which asks for a new price and a new Confirm. Nothing retries a send by itself, because a retry can spend. A render refused for its content goes back to "To approve" so the prompt can be changed. A refund is shown only when the provider reports one.
38. **The queue runs on the server, on Trigger.dev.** Confirmed renders finish and land with the browser closed. Each render is a run on the operator's own Trigger.dev (`trigger.v1su4.dev`), in a project of its own beside Pindeck, Stack Structure, Review Room and Splitter Pro; the operator ruled out doing without it. The task keeps time and order; this app does the provider's work and stays the only writer of the project. See ADR 0011.
39. **Higgsfield on Hosted Studio.** The Higgsfield CLI will run on the App VM under the operator's plan, because plan credits are why Higgsfield is the default. Not now: it is on the operator's urgent list. Until then the queue is built and tested on the local copy, and Hosted Studio lists Higgsfield as not set up there. It is a smaller job than it looked: Stack Structure already runs the CLI on that VM with no interactive sign-in, by shipping the CLI's package in its image and handing it the sign-in file as a secret.
40. **Small rules.** One open re-render per take; queueing it again opens the one already there. Everything confirmed is sent as fast as each provider's limit allows. Removing an entry before Confirm costs nothing; after sending, Cancel is offered only where the provider supports it.

Facts found while settling this:

- Higgsfield keeps the whole request on every job (prompt, attached media with their roles, length, resolution, sound), and its media options accept the id of an earlier upload or job. So a take with a Higgsfield job id can be re-rendered with the same images, including takes brought in from the operator's history.
- Seedance 2.5 on Higgsfield accepts no seed. The CLI still lists a `draft` setting and a `draft_job_id`, and a price check with `draft` on was accepted on 2026-11-23; the app stops sending both (decision 33).
- A video take does not record which still it started from, and "Make a take" refuses a shot whose pick is a video. The render record has to carry the still and the references from now on.
- fal.ai answers a price before sending (`GET /v1/models/pricing`, in dollars), reports the balance, runs long jobs through a queue (`queue.fal.run`: submit, status, result, cancel) and answers with ordinary HTTP status codes. Its Seedance 2.5 endpoints are `bytedance/seedance-2.5/us/image-to-video` and `…/reference-to-video`; the image models are `fal-ai/nano-banana-pro` and `openai/gpt-image-2`. Nothing there is called "2.6".
- SwarmUI on the desktop takes a whole ComfyUI workflow through its own API (port 7861) and needs no key: `scripts/mvvm_gen/swarm_raw.py` in the music-video-vending-machine repository and `src/trigger/localGeneration.ts` in Stack Structure show the connection.
- Trigger.dev tasks run in their own containers on the App VM and share no files with any app. Pindeck's tasks report back to their app over HTTP with a bearer token, and a stale report is refused; that is the pattern ADR 0011 copies. The runbook is `proxmox-home/docs/triggerdev-vm100-runbook.md`.
- Stack Structure already sends paid Higgsfield work from a Trigger.dev task (`higgsfield-nano-banana-pro-grid` in its `src/trigger/higgsfield.ts`): the CLI's package is copied into the task image (`additionalFiles` in its `trigger.config.ts`), the sign-in reaches the CLI as a file named by `HIGGSFIELD_CREDENTIALS_PATH`, written from a secret (`src/lib/higgsfieldGateway.ts`, near line 196), the task sits on a `paid-generation` queue limited to one at a time, and it never retries by itself ("a paid provider request must never be duplicated by an automatic retry").
- On the Trigger.dev dashboard (looked at on 2026-11-24, nothing changed): the organisation is `v1su4-91d9` with four projects (Pindeck, Project Stack Structure, Review Room, Splitter Pro); a new project asks only for a name; Stack Structure's production environment allows 300 runs at once, with its own queues limited to 1 to 3.
- Pindeck's table view is hand-written today (`src/components/pd/TableView.tsx`: click a heading to sort, a header that stays put, 32px rows, chosen columns); it does not use TanStack Table. TanStack's current Svelte package supports Svelte 5.

Not asked, so assumed, and easy to change: a re-render leaves the shot's own video prompt alone (each take shows the prompt it was made with); the old Animate window with its session cap is not touched by this slice.

## 2026-11-24: asked for, not yet decided

- **Where am I.** Looking at Hosted Studio on 2026-11-24 the operator found the top of the screen confusing: "the title's at the top and where we're at and what sub-menu. That needs to be kind of clarified visually." It concerns the shell (project title, stage, and the views inside a stage such as Grid and Canvas), not slice 8. Not designed.
- **One thread per slice.** The operator asked that each slice be carried on in its own thread, started from a written handoff (`HANDOFF.md`).
- **Takes.** The operator's requirement, in their words: "we have to be able to see and select between the takes easily on the app and the 'current' take choice must update live between the two, or sync at changes." Built so far: take chips on the shot card, a pick that is kept and resent until Review Room has it, and Review Room's current version followed here within ten seconds. Open: Review Room's own screen following a change made here without a reload.


## 2026-11-24: the Agent chat's look, decided again

The operator looked at the chat in the app and at every earlier mock of it side by side, and chose this. It replaces "The Agent chat carries the Charm colours" above and is the one exception to "No gradients as decoration".

- **No pink anywhere.** "Let's not make a lot of colours with this. It's too busy with all these colours."
- **Purple is the Agent's only colour, and it shows in three places:** a wash that rises from the composer and fades to black about halfway up the panel, the word "Agent" over its messages (a muted purple), and Send with the talk button.
- **Everything else in the chat is grey**: the operator's message is a grey bubble on the right, codes are plain, tabs and mode buttons are grey. No teal in the chat except a proposal's main button.
- **No boxes.** The Agent's text and its proposals sit on the panel with nothing drawn round them, all lined up on the left edge. No borders, no pattern behind the text, no row of slashes.
- **The panel is a chat and nothing else.** "Why is there so many things in this chat menu? There's too much stuff in that chat window." What shows: the messages, one button to start or continue the interview, and the composer. The mode (Brief, Story), Focus, Close, the model and the Agent's actions (pitch three loglines, quick teaser, draft the brief, propose a level) are folded behind one "More" at the top right. What the Agent says about an action it is running still shows without opening it. The old header (wordmark, path, model) and the line under the composer ("Enter sends", version, status) are gone.
- Teal instead of purple was looked at and not chosen.

## 2026-11-24: decided while building slice 4

- **Level approvals live on the production** (`production.story_levels`): when each of the five levels was approved, plus the show code and project code the brief fixed. Scene codes stay on the story plan's scenes; a shot's code is on the shot (`scene_code` and `shot_number`).
- **The lock is enforced in the gateway**, not in the screens: approving is one command, and every whole-project save keeps the approvals, restores a fixed code that is missing and refuses one that is changed.
- **Approving is repeatable.** Something added to an approved level waits, and approving the level again names only what is new. Nothing is named the moment it is typed, so a scene called "New scene" is not stuck with `NSC`.

## 2026-11-27: the visual pass, from references (Shots first)

- **References pulled from Inspo** (board: https://claude.ai/artifact/59Kg9Tv9p6aW9eSExK2ffT): Diffusion Studio (one flat surface, panels told apart by tone), Frame.io (card = still, name line, grey meta line; grey fill for the current row), Poster (picture brightest, tiny mono captions), Design Maestro (command-list rows, grey selected row, shortcut right-aligned), Oz Gultekin (Geist with mono index labels). Inspo holds websites, so these are marketing pages with app shots in them, not app screens.
- **Raised by the operator, liked, not yet chosen (TradingView, seen 2026-11-26):**
  - **A dropdown that grows out of its button.** Open, the trigger and its menu are one outlined shape: the line runs from the bar, curves inward where the menu is wider, wraps the menu and comes back to join the bar. Collapsed, it is the plain bar again. "Very cool, really cool actually."
  - **A right-edge icon rail**: small icons that either open a menu or panel or just take you somewhere, which keeps a dense screen easy to find your way in. (Matches the 40px right strip already chosen for Shots in round four.)
  - **The Agent as a clear glass bar** that drops down into its panel the same joined way.
  - Note: TradingView draws the joined shape with a 1px line, which DESIGN.md's rule 1 (no borders) forbids. Both a line and a tone-only version are in the prototype; whichever is chosen becomes the rule's one stated exception or stays tone only.
- **Prototype:** three Shots layouts on TR130's real stills with live switches (selection fill, menu edge, Agent place, depth). A: one surface with outline, grid and band (Diffusion). B: a two-column grid beside a big viewer, scenes in a joined dropdown (Frame.io). C: every scene as a wall of stills, scene codes on the rail (Poster).
- **After the first three layouts (operator, same day):**
  - **Selection is graphite** (`oklch(.24 .004 70)`), not the proposed `#1c1c21` and not the old green. "Lifted" was liked but too see-through; a solid lifted grey stays on the switches for one more look.
  - **Only the shot gets the fill.** The open scene above it is shown by brighter text and a teal code, never a second filled row (two filled rows stacked read as two boxes).
  - **One layout, not three.** A, B and C are the same screen with columns that open and fold, as in Review Room: scenes | grid | viewer | icon rail.
  - **The scene list folds to codes.** Folded, it shows each scene's three-letter code and the open scene's shot numbers, with the name in a tooltip; it can be stepped through either way. Opening a shot folds it automatically.
  - **A shot must be watchable big.** Two ways being tried: the viewer slides in from the right (and the scene list folds), or a double-click grows the card in place to six cards' size and pushes the others aside. Hover still plays the small card.
  - **One background glow for the whole screen**, not one per panel, so no section looks cut off (as in Review Room). The warm graphite glow in the middle was liked; its position is being tried (top, top right, centre, bottom, none).
  - **Dropdowns drop out of the bar's own line**: the line leaves the bar with an inward curve, runs round the menu and curves back in. The Agent's glass panel and the Shots tab's menu both do this. "I love that a lot, it just needs a little more finessing."
  - **The icon rail stays plain**: no colour on hover or selection beyond the grey fill.
  - The single letter after a card on the picture wall was the status initial ("A" for Awaiting); dropped.
- **Shots look chosen (operator, 2026-11-27), on prototype v2:**
  - **Glow: top.** One radial glow from the top centre (warm graphite `oklch(.25 .011 62)` fading to the ground `oklch(.105 .003 70)` by about 72%) behind the whole screen; panels sit on it without their own backgrounds, so nothing looks cut off.
  - **A shot opens by growing in place.** Double-click (or Enter on the selected shot) grows the card to six cards' size (three columns by two rows), playing with controls, and the other cards move aside with a short animation; double-click or Esc shrinks it. The sliding viewer column was not chosen for Shots.
  - **Bar line: tone only.** The joined dropdown keeps its shape (inward curves where it leaves and rejoins the bar) but is drawn as a tone, with no line. DESIGN.md's rule 1 (no borders) stands with no exception.
  - **Selection: graphite** (`oklch(.24 .004 70)`).
  - **One side tone.** Every side surface (scene list, icon rail, takes band, viewer) uses one and the same shade over the glow (`--side`, black at 16%), never a slightly different one per panel; with no borders, a mismatch reads as a seam (operator, 2026-11-27).
  - **The joined dropdown is not final.** "This is how I like it for now"; whether it reads without the line, wants the line, or is dropped is still to be workshopped in context. Built tone only, with the line switchable by one token.
- **The bar and its menus share one tone, fading down (operator, 2026-11-27, on TR130 with the Agent bar built; TradingView again: "it stays attached but we have to match the color").** The top bar now has a tone of its own (`--bar-tone`, nearly solid) instead of sitting see-through on the glow, and every menu joined to it (Agent, stage views, project menu, Add shot) starts in exactly that tone where it leaves the bar, then fades early and ends clear (`--joined-tone-mid` a third of the way down, `--joined-tone-end` at the bottom), its blur softening the stills behind. **No outline** ("no border line", "no outline"): this settles "the joined dropdown is not final" for now, tone only. The bar itself is not blurred, because a blurred parent stops its menus' own blur.
- **The Agent is a glass bar in the top bar (Shots look 3)**, its chat dropping out of it; no Agent column on the project screen. The details column stays for the shot's details until the right icon rail (Shots look 4) takes it.
- **Ticketed (2026-11-27):** Shots look 1–9 = GitHub #47–#55 / Linear V1S-525, 526, 530, 527, 528, 531, 532, 529, 533 (in ticket order). Start: 1 (#47), then 2, 4, 5, 8 in parallel where files allow, then 3 and 6, then 7, then the operator's check (9). Prototype kept on branch `prototype/shots-look-v2` (`eb6cc14`, `prototypes/shots-v2/`).
- **The bottom band still needs its own look pass** (operator, 2026-11-27: "we didn't really talk too much about the bottom bar"). Shots look 8 (#54 / V1S-529) is on hold until then; a coming round designs it.

## 2026-11-27: Prep, the visual pass

- Prep takes the Shots look as it stands (graphite, one top glow, one side tone, a list that folds to codes, open by growing in place, glass Agent bar, right icon rail) instead of a new round of references; only what is new to Prep is offered as options. Prototype: `prep.html` beside the Shots prototype, on TR110's 38 references (10 characters, 25 locations, 3 props; 12 need a sheet). No bottom band on Prep until the band is designed.
- **Prep look chosen (operator, 2026-11-27): cropped cards, code first, open with details.** A card's picture fills its 16:9 frame; an open reference shows the whole sheet.
- **An open reference takes its own full-width row where it sits.** The cards before it stay put and the ones after it move down together; no back-filling (the operator found cards sliding in from the side and from below confusing).
- **Versions are managed on the open reference.** Hovering a version gives "Use this" and "Set aside" (dimmed and kept, as Review Room keeps set-aside versions; "Restore" brings it back). A "+" tile at the end of the strip adds one: upload a picture, a change of clothes, or a new look from a prompt; a new version is only used on "Use this".
- **Removing a reference** is a quiet "Remove reference…" at the foot of its details, with a line saying what it removes (Notion's References and Prep; the sheets stay in Review Room) before it does it.
- **Add reference** is a menu (Character, Location, Prop), and sheets can be dropped anywhere on the page for the Agent to sort; new references go to Notion first (drift ticket 02). Clicking an item in "Found in the story" adds it.
- Open from the operator: Bryson's second look is to be set aside. A real data change, done in the app once Prep is built, not by hand.
- **Every thumbnail fills its 16:9 frame, never letterboxed** (operator, 2026-11-27). Sheets, stills and takes are all 16:9, so every frame (cards, version strips, takes, the scene strip, an open sheet) is 16:9 and its picture fills it edge to edge (`object-fit: cover`), and every frame keeps its 16:9 shape at any window size (`aspect-ratio`, never a fixed height); a picture a few pixels off 16:9 (1678×937, 2048×1143) loses those pixels rather than showing black bars on any side. Supersedes "Sheet: whole" for Prep.
- **Phone width is checked with every screen, not in a pass at the end** (operator, 2026-11-27: "make sure things are responsive enough that it doesn't look funky, or hide things or cut things off"). Every ticket's check includes 375px wide: nothing spills past the screen sideways, no label wraps (it shortens or truncates), long rows such as "Found in the story" or a version strip scroll inside themselves, side columns fold away, and an open card stacks picture, versions, then details. A layout grid on a narrow screen uses `minmax(0, 1fr)` so a one-line item can never push the page wider. The Prep prototype holds this at 375px.
- **An open card fits on the screen without scrolling** (operator, 2026-11-27: "I have to scroll down and scroll up … I liked the way it was before"). Its 16:9 frame takes the column's width only up to a cap that keeps the whole card on screen (in the prototype, width `min(100%, 56vh × 16/9)`), so it stays 16:9 with no bars and never pushes the details or versions below the fold. Applies to Shots' grown shot too.
- **The details sit right beside the open picture**, 20px from it, not pinned to the far edge (operator, 2026-11-27: "big gaps in between the info text"): picture and versions on the left, details on the right, top-aligned; on a phone they stack.
- **Reversed the same day: an open reference grows to a block inside the grid, with the other cards around it** (operator: "what happened to the version where … they were on the left side and on the top … why did we have to go the whole length of the thing again? I can't see things on the bottom"). This replaces "takes its own full-width row" above. The open card spans about four columns and three rows where it sits (picture and versions on the left, details on the right), and the next cards in order fill the space beside it; the earlier cards stay where they were. It fits on screen without scrolling. On a phone it takes the full width and stacks.

## 2026-11-28: The top bar, its menus and the glow (Look fix 1, #62 / V1S-540)

Picked by the operator on TR130 from switches tried live (`?join=`, `?glow=`, `?agent=`, since removed). This settles "the joined dropdown is not final" and supersedes "Glow: top", "One side tone" (black at 16%) and "The bar and its menus share one tone, fading down" above.

- **Why the old join didn't read:** the bar and what lay under it were the same dark, so the inward curves at the joins had nothing to show against and a menu read as a box under the bar.
- **A dark top bar with a clean edge** (`--bar-tone`, `oklch(.115 .003 70 / .97)`; operator: "it has to be dark up there"). The operator first asked for the glow to run unbroken behind the bar to the top edge, tried that (menus as dark drops, glass drops, or a dark tab with the button), then chose the dark bar.
- **The glow is reversed, like Review Room:** black where the work is and all along the bottom, with warm graphite rising only towards the two top corners (`--ground-glow`). A warm rim on every side, then in all four corners, read as a border (operator: "I don't want the whole thing bordered like this", "get rid of the bottom 2 so it goes down to black"). The old top-centre spotlight lit the Agent's bar and drop and pulled everything brown.
- **Side columns have no shade of their own** (`--color-side` is clear), so the glow runs unbroken behind them.
- **Every joined menu runs from its bar's colour to a see-through black**, tone only, no outline, with a 14px inward curve at each join (`--joined-flare`). Every menu, from the top bar (stages, project, Agent) or from a bar inside the work (Add shot, Prep's), starts solid in the bar's tone; a see-through start was tried for Add shot and let the stills behind show through its first rows. Operator: "it goes from the color, so it blends in, and then to the black, kind of see-through".
- **Every dropdown is styled as the Agent's drop** (operator: "I think we should have them all styled the same now that we have it settled… The agent dropdown is correct"): the same shape, join, tone and fade, the fade measured over the Agent's 560px (`--joined-fade`) and carrying its dark layer (`--agent-drop-tone`), so a short menu (a stage's views, Add shot, the project menu, Prep's) is the top of that same drop. Only the Agent's adds the purple.
- **The Agent is plain text at rest,** like the stages and the crumb: no box until hovered, then the same box as theirs; clicking drops it (operator: "Agent should not have a box around it. It should just be plain text"). It is the only purple thing in the bar.
- **Stages and the project crumb behave like the Agent's bar:** the current stage is its colour alone, with no box; hovering adds the box; while its menu is open the box goes, and the button blends into the menu.
- **Review Room's line has no seconds counter:** it says "in step" (operator: "get rid of that number that's counting"; it also shifted the bar as the digits changed).
- Raised alongside, not done here: Cut's player (16:9 picture, more room top to bottom, a thicker timeline, a thinner progress bar) and the pieces that are still square (the first pop-up a page opens with, the old left-menu parts).

## 2026-11-28: One filled row in a menu (Look fix 2, #63 / V1S-542)

From the operator on TR130: the current row (Cut's Picture) kept a lighter grey while the hovered one took the hover grey, so two rows looked selected.

- **Only the row under the pointer, or the one the keys are on, is filled.** The current row is never filled: its text takes the accent's ink (`--color-teal-ink`, as the current stage's does), so it stays clear with the pointer off the menu (the 2×12px tick it first had was dropped in Approval fix 1).
- **The pointer and the keys share one fill** (`JoinedDropdown.svelte`): once the keys are in a menu, moving the pointer moves the focus to the row under it; pressing up or down lets the row under a still pointer go (`.jm-keys`).
- Every `.jm-item` menu gets it from `layout.css`: the stages' views, the project menu, Add shot, and Prep's Kind (which now marks its current kind), Add reference and Found.

## 2026-11-28: Palette, no tick, Add shot from its button (Approval fix 1, #84 / V1S-562)

From the operator's approval round on TR130.

- **No tick on a menu's current row** (operator: "I don't want that little left… sign at all"). This replaces Look fix 2's 2×12px tick: the current row is marked by the accent's pale ink alone, and only the hovered row (or the keys') is filled.
- **The command palette (⌘K) takes the drops' look:** round (12px), no border, no teal ring or caret, no lines between input, list and keys; the bar's tone fading to see-through black with the Agent's dark layer and blur, rows like a menu's (28px, one filled row, grey key hints on the right).
- **Add shot drops from its own button.** Its bar has no tone of its own, so the tone wraps the button as a tab and the menu drops straight down from it, flush with the button's right edge, curving up into the tab at its left join, round at the bottom; it starts in the bar's tone and fades to see-through black like every joined menu (`JoinedDropdown`'s `tab`). The same in Scene and All, at desktop and phone widths.

## 2026-11-28: No canvas on a reload (Look fix 8, #74 / V1S-552, first part)

The operator's "ugly opening pop-up" was the dotted canvas with a dashed "Start a project" box that every reload showed before the project arrived (the canvas was the view until the saved one was restored).

- **While a project opens there is only the ground** and, if it takes a moment, "Opening the project" in small grey capitals, halfway down and starting in line with the Agent's purple mark in the top bar (operator: "in line, justified with that"); on a phone it sits on the screen's centre.
- **No side columns while it opens:** the old left column ("No project open") and the canvas rail stay away until the project is there.
- **The canvas starts closed** and opens only when it is the saved view, or when there is none.

## 2026-11-28: The last old left menus (Look fix 8, second part)

- **Cut's list of cuts** takes the scene list's look: grey headings (no teal), the open cut and the version on screen marked by their text (the version's number in the accent), and only the entry on screen filled, so it has one filled row like every menu.
- **The canvas rail** (layers, groups, assemblies, cuts, bin, its side handle) drops its bluish greys, outlined boxes, teal gradient and the handle's glow: grey type, 24px rows with round corners, the group on show the one filled row, a tonal "+ new".
- **Cut's track names (PIC, AUD, SPD) read up the side** in a 12px column instead of 24px, to give the lanes the room (operator: "rotate it so it's spelling vertically. So we take up less space"). Done here on the operator's word, in the timeline's label column only (Look fix 7 owns the rest of the timeline).

## 2026-11-28: No teal fills, nothing glows (Look fix 3, #64 / V1S-544)

From the operator on TR130: the old teal and blue-teal fills and buttons were still about, Story was "very blue and like our old look", Prep still blue, and "the teal stuff is getting really glowy… It should never glow."

- **Buttons are graphite.** The go button (`.key.go`: Approve, Push to cut, Lock v1, First cut to score, Save) and `.btn-accent` are a lighter graphite (`--color-graphite-800`) with the 1px top highlight, never a teal fill.
- **Story and Prep sit on the glow.** Their work column had a blue-black panel (`#0b0d11`); it has no background now, like Shots. The old slate-teal greys across the stages are the graphite greys at the same lightness.
- **Teal is only quiet text or a small mark:** a status (approved, done, picked, in Review Room), the open or selected thing's code, the current row's ink (Look fix 2), and the focus ring. Story's act headings and its unselected scene codes are grey.
- **In progress is amber, not blue** (the old `#7fb2ff`), on Story, Prep, Shots and Cut.
- **Nothing glows:** no coloured box-shadow anywhere on the stages; the Agent's purple mark brightens instead of glowing when it has something to say.
- **Marks that only show where something goes** (a drop line, a trim handle, played audio, the speed curve) are grey, not teal. A drop target takes the control grey, so the selected row stays the one graphite fill.

## 2026-11-28: look fixes

- **Hover magnify on the folded list: a single code (operator, 2026-11-28, Look fix 5, #66 / V1S-543).** Folded to codes, the code under the pointer grows (1.4×) and eases back when the pointer leaves, like Notion's side bar or the macOS dock. The dock version, where the two neighbours also grow a little, was tried and not chosen. Only the code is scaled, so no row and no grid column moves. It is always on, with no switch; pointers that can't hover don't get it, and reduced motion keeps it still.

## 2026-11-28: The Shots canvas (Look fix 6, #72 / V1S-550)

Picked by the operator on TR130 from switches tried live (`?node=`, `?link=`, `?sel=`, `?order=`, since removed).

- **A group's shots are lined up in story order and linked one to the next** (operator: "they should already be lined up and then connected from the one to the next… not sitting on top of each other"). Four to a row; the rows **snake** (every other row runs right to left), so the link at a row's end drops straight down instead of cutting across the board. Rows that all read left to right were tried and not chosen. The saved places on the board are kept, not overwritten.
- **The links edit the order** (operator: "how do I unhook these… you actually can't"). Click a link: Unhook in its middle (or Delete) takes the next shot out of the order, and it waits unlinked at the end of its group; dragging a link's end onto another shot, or drawing from one shot's handle to another, puts that shot straight after it. A project never wired from the start of the story is taken to be in its card order, which the first edit writes down (`orderLinks`, `takeOut`, `putAfter` in `spine.ts`).
- **Links are one solid graphite, 2px: the lighter tone of a selected shot's tile** (`oklch(.38 .005 70)`; operator: "the same color as the background of the cards when they're selected… cleaner… solid… a step down with the thickness"). Tried first, after "much bigger, really hard to see": a lighter grey, purple, a travelling dash, a wide band, then purple graded along the link (to pink; see-through to solid; dark to light). Never white.
- **Shots lift off the ground**: a graphite tile, a diagonal from lighter top-left to dark with a 1px top highlight; hovered a little lighter, selected lighter again (operator: "a diagonal gradient, light to dark… lighter when it's selected"). The bare card with no tile was tried. Selection stays the tile alone; dimming the others was tried and not chosen.
- **The board sits on the glow** with faint tone dots; zoom keys, the drag-box, link ends, Unhook, and the scene, seed and voice cards are tone with no lines or glow; handles are small upright rectangles.
- **The selection bar is the top bar's dark tone**, its keys the shell's chrome, and "Add to assembly" and "Move to" drop out of it as the Agent's drop does (JoinedDropdown); the old boxed menu and the bordered picker are gone. On a phone the count and "Move to new group…" give way so the bar fits.

## 2026-12-02: the bottom band, Takes | Scene (Shots look 8, #54 / V1S-529)

- **Option B, takes first (operator, 2026-12-02).** Tried on TR130 against equal halves (A) and the scene as a lane over the takes (C). The takes lead with two thirds of the band and 16:9 frames 112px tall, each with its version and length under it; the open scene takes the last third. Narrower than 720px the two stack, the scene a slim 40px lane on top and the takes (76px) under it, each scrolling or fitting inside itself.
- **Clicking a take only watches it.** The shot shows that take, nothing is saved; the watched take is at full strength, the others dim, the pick says PICK in small teal ink. "Make pick" sits on the take itself on hover (always shown on a touch screen for the watched take), and P makes the watched take the pick (round four).
- **The right third is the open scene in order** (in All, the selected shot's scene), each shot as wide as it is long, always fitting its width; the selected shot at full strength with its number in teal ink, numbers dropped on slots too narrow for them. Click selects, shift-click gathers. Play scene is the one go button ("Play 2" with two gathered); Push to cut beside it saves what Play would play. The hand-made Selection strip, its drag-to-reorder and Clear are gone.
- **The scene slots are not 16:9:** a slot's width is its shot's length, so its picture fills it edge to edge (`object-fit: cover`) and loses what does not fit. The one exception to the 16:9 frame rule, accepted with B.
- **Review fixes (2026-12-02).** Push to cut leaves out shots with nothing that plays (a still pick, a benched shot) and says which ("Pushed as Cut 3 · left out DRP_0030"); with nothing playable it and Play scene are off. P has the Make pick button's checks (not while busy or unsaved, never an excluded take). An excluded take keeps its faint picture and struck version. **Gathering on a phone:** with no shift key, holding a shot in the scene strip for half a second gathers it (or takes it out again).

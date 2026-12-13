# Creative Studio Pro

A production studio for short films and trailers: story beats are generated as images and video, reviewed on a board, assembled into cuts, given sound, and finished.

## Language

### Workspace

**Stage**:
One of the four stops a project moves through, in order: Story, Prep, Shots, Cut.
_Avoid_: Tab, step, phase, workspace

**Gate**:
One numbered checkpoint (S0 to S10) of the Agent's pipeline; it is recorded with its run and is not a stage.
_Avoid_: Stage (for this), stage gate

**Viewer**:
The full-size player that opens over the work from any shot or take: a take is played there, compared with the shot's other takes, picked, excluded and given its review status.
_Avoid_: Lightbox, quick look, preview, player (alone)

### Story

**Structure**:
The storytelling template a project follows (a TV episode's acts, Save the Cat, Three-Act…), made of named, empty sections.
_Avoid_: Format, framework, beat sheet

**Section**:
One named slot of a structure, such as Act 2, Tag, Catalyst or All Is Lost; it holds story beats but is not one. In a trailer, a section holds scenes.
_Avoid_: Beat, act (unless the structure calls it that)

**Story beat**:
One thing that clearly happens in this story. In a season or film it sits in one section and plays out over one or more scenes (roughly ten to fifteen in all); in a trailer it sits inside one scene and is covered by one or more shots.
_Avoid_: Beat (alone), plot point, moment, story point, musical beat

**Musical beat**:
One pulse of a song's rhythm, found by beat tracking (Essentia), that cuts can snap to; it has nothing to do with story structure.
_Avoid_: Beat (alone), story beat, hit

**Target length**:
The running time an episode is being made to, set per episode and defaulting to the series format; it decides how much screen time each scene is owed.
_Avoid_: Runtime, episode length, duration (in prose)

**Scene**:
A run of shots in one place and time, belonging to one episode; it is titled by name only, and its order and scene code are kept beside the name. In a trailer, a scene is one story chunk inside a section (TR110 01 · The sealed drop and the hood), holds story beats and may cross places; naming it with a scene code on the Story tab is what gives it its board group and its own Review Room folder (`010 DRP`).
_Avoid_: Sequence, group (in prose), P01-style titles

**Action**:
What happens inside one scene, moment by moment, in the order it plays.
_Avoid_: Story beats (for this), breakdown, beat-by-beat

**Dialogue**:
A scene's spoken lines in order, each with its speaker and delivery; every line is spoken in exactly one shot, word for word.
_Avoid_: Script, screenplay, lines (alone)

**Voiceover**:
A spoken line heard over the picture that the speaker does not deliver within the depicted scene. Narration is voiceover that tells or comments on the story.

**Episode outline**:
An episode's main story points in order, each marked with its section, written before its scenes are fleshed out.
_Avoid_: Synopsis, treatment

**Story plan**:
A project's story laid out in order as sections, scenes and story beats; the Agent proposes each level and the operator approves it before the next. It ends where the shot list begins.
_Avoid_: Breakdown, outline (alone), treatment

**Story pass**:
The conversation, with any model, that turns an idea or a rough story into the filled Notion template: season story beats, episode outlines, and scenes for the episode being made.
_Avoid_: Story interview (as the name of the step), writing session

**Freestyle**:
Making a show outside the app, in a free conversation with any model: story, references, prompts and renders together, before any Notion page exists.
_Avoid_: Going rogue, side session

**Show bundle**:
The folder a freestyle leaves behind: one manifest of the show's story, references, episodes, scenes, shots, prompts and render ids, plus free-form notes.
_Avoid_: Export, dump, handoff folder

**Import**:
Bringing a show bundle into the app: it fills the series' Notion template, connects the series and lands existing renders as takes; it can run again, adding what's new without overwriting or removing anything.
_Avoid_: Inject, sync (for this), upload

**Show folder**:
A show's tracked folder under `shows/`, started by copying `shows/_template`; it is the show bundle, holds only text and ids, and every freestyle chunk is committed to it.
_Avoid_: Project folder (that is the app's own store), workspace

**Quick teaser**:
A teaser made in one push with no questions: from a show folder or just a logline and whatever images exist, the Agent writes one teaser prompt, shows the price and renders a draft that lands as a montage take.
_Avoid_: Fast path, one-click trailer

**Style image**:
An image attached for its world, light or texture rather than its content (a found picture that isn't of anything in the show); the prompt never describes it.
_Avoid_: Mood board, Pinterest image, inspo

**Look pool**:
A curated set of reference images for lighting, grade, grain and faces, house-wide and per show, attached to image prompts so any model lands the house look.
_Avoid_: Style refs (alone), moodboard, LoRA (that is a separate, trained thing)

**Location pack**:
A location's main plate plus its coverage angles (reverse, left, right, high), and for places that recur a lot an orbit video, so every side of the place is fixed before shots are made.
_Avoid_: Location set, 360 (alone), environment plates

**Production rules**:
The lessons a show has learned (look, words, render settings, how references are used), kept on its story page and followed by the Agent; one that holds for every show is promoted to the house rules.
_Avoid_: Notes, preferences, style guide

**Fit to length**:
The Agent writing the shots a scene still needs to fill its share of the episode's target length, from the scene's action, dialogue, story beats and references.
_Avoid_: Auto-fill, generate shots

### Board

**Shot**:
One continuous piece of picture, shown as a card on the board; the smallest unit the story is built from.
_Avoid_: Beat, card (in prose), slot, clip

**Shot spec**:
The fields a shot is written as (size, angle, who is in frame, action, dialogue, place, light, camera move, duration); once approved, its image and video prompts are written from it to the ONE SHOT standard, and a prompt edited by hand afterwards is kept.
_Avoid_: Shot fields, shot recipe, shot sheet

**Shot list**:
A project's shots in spine order, each with its shot code and shot spec, whether or not it has a take yet.
_Avoid_: Shot plan, storyboard, breakdown

**Take**:
One generated clip or still attached to a shot; a shot can hold several.
_Avoid_: Asset, alternate, version

**Montage take**:
One generated clip that holds several shots joined by hard cuts (a hyper-cut teaser or moment); it lands on its scene and can be split into separate shots later.
_Avoid_: Multi-shot clip, cut-up take, sequence

**Stitched take**:
A new take on a shot, joined from spans of that shot's own takes (the beginning of one, the end of another); it gets the next version number and leaves the takes it came from untouched.
_Avoid_: Comp, composite, merged take

**Scene split**:
The division of a montage take at detected shot boundaries. The resulting takes cover the source in order, with every source frame appearing exactly once. Removing frames is a trim.

**Pick**:
The take currently chosen to represent its shot; it is the shot's current version in Review Room, and takes still in the running stay beside it until the others are excluded.
_Avoid_: Selected take, active take

**Spine**:
The story order of the shots, set by how they are connected on the board.
_Avoid_: Timeline, master cut, sequence

**Group**:
A named set of shots on the board, made by selecting shots and grouping them. A scene is a group that has a scene code; a group without one holds unplaced shots.
_Avoid_: Collection, bin, folder, stack

**Missing shot**:
A shot on the board with no take yet; wherever it is played or cut it shows as a plain text card with its shot code, order and story beat, for its planned length.
_Avoid_: Placeholder, gap, empty card

**Benched**:
A shot that keeps its place on the spine but is skipped wherever the spine is played or assembled.
_Avoid_: Deactivated, disabled, hidden

**Selection**:
The shots gathered to be played together before anything is kept, in the order they are arranged (boxing shots on the board adds them in reading order: rows top to bottom, left to right). Each plays its pick unless another of its takes is auditioned there, which never changes the pick.
_Avoid_: Sequence, playlist

**Assembly**:
A saved, named canvas of scenes, each dragged in from the groups as one node showing four glimpses of the scene (its opening, middle and end); the reading order of the nodes is the scene order, and playing them runs each scene's shots in story order with benched shots skipped. Pushing what plays makes a cut. It never moves a shot out of its scene.
_Avoid_: Composite, comp, pre-comp, sequence, cut (it holds scenes, not takes)

**Cut view**:
A cut opened on the board: its shots, each once, laid out in the order the cut first plays them, so the edit can be reworked and pushed again. It never moves a shot out of its scene, and positions in it are not saved.
_Avoid_: Cut group, selects

### Cuts

**Cut**:
A saved, named, ordered set of takes with their own trims and speed ramps, made by pushing a selection; later edits on the board never change it.
_Avoid_: Comp, pre-comp, sequence, edit, timeline

**Push**:
Taking a snapshot of a selection — its order, takes, trims and ramps — and saving it as a new cut.
_Avoid_: Export, send, commit

**Trim**:
The kept span of a take, from its in-point to its out-point.
_Avoid_: Clip range, cut points (in prose)

**Speed ramp**:
A curve over a trim, or across a run of entries, that speeds parts of a take up, to at most three times; never slower than real time.
_Avoid_: Retime, time remap, speed curve (in prose)

**Locked cut**:
A cut whose picture is frozen for sound; it can no longer be trimmed, ramped or reordered.
_Avoid_: Final cut, frozen cut, published cut

**Entry**:
One place in a cut where a take plays, with its own trim and speed ramp; the same take can be in a cut more than once.
_Avoid_: Clip (in prose), shot (a shot is on the board)

**Picked entries**:
The entries clicked on a cut's timeline to act on together (loop, move, drop); shift-click picks a run, Cmd/Ctrl-click adds or removes one.
_Avoid_: Selection (that is the board's), selected clips

**Split**:
Cutting one entry in two at the playhead; both halves play the same take, one ending and the other starting where the playhead stood.
_Avoid_: Razor, blade, cut (a cut is the whole edit)

**Loop**:
Playing the picked entries, or the entry under the playhead, over and over until it is turned off.
_Avoid_: Repeat, cycle

**Modify window**:
The pop-up a double-click on an entry opens, for that entry or the picked run, to change them up close: it loops them and holds their speed ramp, which can run across the whole run; Keep brings the change back to the cut. More kinds of change may join it later.
_Avoid_: Entry room, clip editor, inspector, edit view, cut view (that is the board's)

**Editor**:
The model that watches a locked cut version and makes its own copy of it, tightened, with editor's notes. It works only on that copy, never on the operator's cut.
_Avoid_: Reviewer, critic, review (Review Room and a take's review status own that word)

**Edit pass**:
One run of the Editor on one locked version. It makes a new cut (for example "TRL01 v004 · Editor") from that version, changed only by moves the app can undo, with missing shots where footage is needed.
_Avoid_: Review, critique

**Editor's notes**:
The Editor's notes on its copy, pinned to entries and frames. Each one says what it changed and why, or what it suggests without changing. The operator keeps, reverts or denies each one.
_Avoid_: Review notes, comments, feedback

**Marker**:
A flag at one frame of a cut's timeline, saying what is there. It has a kind: a note, a change the Editor made, a technical problem in a take (morphing, artifacts, a bad render), or a continuity break (wardrobe, props, screen direction). Every editor's note is a marker.
_Avoid_: Comment, pin, flag (in prose)

**Council**:
Three models from three companies that judge one locked cut version together and agree on notes (R&D, ADR 0019). Gemini watches the cut; the other seats see stills of it. It only leaves words: a spoken verdict, the notes it agreed on and where it still differs. It never edits the cut, renders, or writes to the project.
_Avoid_: Panel, jury, review board, second opinion (the Editor is one model and makes a copy)

**Seat**:
One model's place on the council: Gemini Pro (watching the mp4), GPT Sol (stills), and Claude Opus (stills), or the project's Agent model in Claude's place when there is no Claude key. A seat that can't sit is reported, never quietly filled by another model.
_Avoid_: Member, delegate, judge (in prose)

**Council round**:
One pass of every seat over the same cut. In round 1 each seat gives its notes, a score out of 10 and a summary; notes on the same moment are merged. Round 2 runs only where they don't all agree: each seat reads the merged notes and says agree or disagree to each, and scores again. Then the chair (Gemini) writes the verdict.
_Avoid_: Pass (an edit pass is the Editor's), iteration

**Score**:
The project's song: the music the Agent's first cut is made to. The Agent chooses the shots, their order and how many beats each holds; code puts every cut on a beat.
_Avoid_: Soundtrack, track, music bed (in prose)

**Score take**:
One of the songs Suno returns for a score request (two per request). The operator picks one as the score, or deletes both and asks again; unpicked takes are not kept (ADR 0018).
_Avoid_: Variation, option, candidate

**Fit pass**:
The Editor's pass that makes a new cut from the rough cut, timed to the score: build, climax and end on the music's sections, cuts on beats, with the rough cut's timings as guidance, not fixed points (ADR 0018).
_Avoid_: Re-sync, conform, beat-match (in prose)

**Temp score**:
An existing song used to audition the pacing and mood of a cut before its score is decided.

**Song cue**:
A chosen passage of a song placed at a specific point in a cut. The same passage can return later as a separate cue.

### Agent

**Agent**:
The single in-app assistant that reasons about the story, drafts beats and prompts, and makes judgment calls inside the app's rules; measurable work is never left to it.
_Avoid_: NERATE, Stage Agent, assistant, copilot, bot

**Live chat**:
A spoken session with the Agent that the operator turns on and off. Its voice talks and steers the app; real work (pitches, prompts, story writing, judging the cut) is done by the Agent, the same one the operator types to. Nothing runs or bills while it is off. Its voice is GPT-Live, or Gemini Live, which can also watch the player and see the operator's marks (ADR 0020, experimental).
_Avoid_: voice mode, voice agent, call, second Agent

**Mark**:
A stroke the operator draws on the player's picture during a Gemini Live call, so the voice sees what "this right here" means. It fades after 20 seconds. Not a **marker** (those sit on a cut's timeline).
_Avoid_: annotation, circle (in prose), pin

**Heads-up**:
Something the Agent wants to tell the operator without being asked: a result is ready, a next step is open, or a choice looks off. The app's rules decide when one is due and the Agent words it; it waits, shown on the Agent's mark, until the operator opens it, says "not now", or it no longer applies. It only ever suggests: any spend or real-data change still waits for the operator's yes.
_Avoid_: Notification, nudge, alert, note (notes are the Editor's and markers')

**Model provider**:
Where the Agent's language model runs, chosen as an app default with a per-project override that locks once the project has run.
_Avoid_: Backend, LLM service

**Raycast bridge**:
The operator's personal model provider, routing the Agent through Raycast on the home desktop or the M3 laptop; only offered when it is connected.
_Avoid_: Bridge (alone), M3 bridge

### Stills

**Hold**:
A take made from a still by holding it for a set length, optionally with a slow push-in or fade.
_Avoid_: Freeze frame, still video

**Animate**:
Making a video take from a still by sending it to a video model as the start frame.
_Avoid_: Image-to-video (in prose), I2V

### Media

**Hosted Studio**:
The one home of every real project (studio.v1su4.com); a local copy of the app is only for testing code, on throwaway projects, and no project moves between them. Neither one holds media: a test copy reads and writes the same studio store and Review Room, so every computer sees the same files.
_Avoid_: Production (for the place), the server, the live one

**Review Room**:
The separate app where every take's media is stored and reviewed; this app refers to those files and keeps no copies of its own.
_Avoid_: RustFS, bucket, media server (in prose)

**Studio store**:
This app's own storage on the server, where a file that is not yet in Review Room waits (a render or drop on a shot with no code yet, a Prep source picture). It also keeps each file's poster, frame strip and small playback copy, made once when the file arrives. A file leaves it as soon as Review Room holds it; no computer, the App VM included, keeps media of its own.
_Avoid_: Temp bucket, local files, cache, the App VM

**Unstored take**:
A take whose file is in the studio store, not yet in Review Room, because it has no shot code or place in the series tree; it becomes stored the moment it gets one.
_Avoid_: Draft take, local take, pending

**Series tree**:
The folders for one series (series, then episode, then scene) that this app creates in Review Room; its shape is decided here, never there.
_Avoid_: Folder structure, hierarchy

**Locked folder**:
A Review Room folder that belongs to a series tree, shown yellow there; media can be added inside it there, but it cannot be renamed, moved or deleted there. Every other change inside it (a new version, a delete, a rename) comes from this app, through its sync or the drift check.
_Avoid_: Read-only folder, synced folder

**Shot code**:
A shot's permanent production ID: show code, episode code, scene code, shot number (e.g. `BLR_EP101_PAR_0020`); a take of it adds its version (`_v003`). A shot gets it when it is added to the board, and keeps it wherever the shot later moves. It is the shot's only name: every screen shows the code (or `PAR_0020` where the whole code does not fit), with the shot's line beneath it.
_Avoid_: Shot name, shot title, asset code, clip ID

**Shot line**:
One plain line under a shot's code saying what happens in it, such as "The knock". It is never shown as a name, never stands in for the code, and is not a story beat. Stored as the card's `title`.
_Avoid_: Title, name, beat, description, purpose

**Show code**:
The three letters that name a series in every code, such as `BLR`.
_Avoid_: Prefix, project code

**Episode code**:
`EP` plus the season and the two-digit episode number, such as `EP101` for season 1, episode 01.
_Avoid_: EP01 (in codes)

**Trailer code**:
`TR` plus a number that names one trailer of a show, such as `TR110` or `TR120`; it stands where the episode code would in its shot codes, and the trailer's title carries its length and style. Wherever a name's parts are spelled out, that part is labelled **Episode** (show, episode, scene, shot, take), trailers included: a trailer is treated as an episode of its own.
_Avoid_: TR60 (length is not the number), trailer version

**Scene code**:
A three-letter mnemonic for a scene, unique within its episode, such as `PAR` for the parking lot; the scene's story order (`010`, `020`…) travels beside it, never inside it.
_Avoid_: Sequence code, scene number (for the letters)

**Reference**:
A named image, made to the ONE SHOT standard, that locks how a character, location or prop looks in every shot that uses it; its exact name is printed on the image and written the same way in every prompt. A location's reference also carries the look and grade. Its name comes from Notion's References and is plain and minimal; a character's is their full first and last name, exactly as printed on the sheet. Changing the name makes a new reference, with a new code and a new sheet.
_Avoid_: Ref (in prose), sheet (alone), asset, look reference

**Prep**:
The step before shots where the references an episode needs are listed, given source images and made, each from an approved reference spec.
_Avoid_: Setup, pre-production, asset prep

**Reference spec**:
The facts a reference is made from that its source images cannot show: for a character the exact name, age, height in cm, build and the hand-off parts (owned element, owned colour, powers, lock); for a place or prop what it is. The operator's notes on changes from the pictures go with it. It never describes the source images: the prompt is written in one pass from the ONE SHOT skill, the images themselves and these facts, and the price card is the only approval.
_Avoid_: Sheet spec, character brief, description

**Drift check**:
A comparison of the series' references in Notion, in each project's Prep and in Review Room's reference folders, listing anything found in one and not the others, with a choice for each: add it to Notion, link it to an existing reference, or mark it as old. Nothing changes without the operator's yes.
_Avoid_: Sync, audit, reconcile

**Old (reference)**:
Before 2026-12-01: a sheet in Review Room that no Notion reference used any more, flagged and kept as history. Since ADR 0012's amendment such a sheet is deleted instead; one still flagged old is offered only for deletion.
_Avoid_: Deleted, retired, stale

**Source image**:
A picture a reference was made from (an earlier sheet, a photo, a test still); it is kept with the reference but never attached to a shot, and source images can look very different from each other.
_Avoid_: Original, input image, candidate

**ONE SHOT standard**:
The one way every reference, image prompt and video prompt is made, in every project, as the ONE SHOT skills define it: the same panels, positions and style.
_Avoid_: House style, template (alone), preset

**Handle**:
A short `@` name for a reference (such as `@Kai`) that is swapped for the reference's exact name, its image number and its attachment before a prompt is checked or sent.
_Avoid_: Alias, tag, mention

**Archived**:
A project or Review Room asset set aside: hidden from everyone's lists but kept whole (files, takes and codes unchanged), and brought back by unarchiving.
_Avoid_: Deleted, removed, hidden (as the name of the state)

**Deliverable**:
A finished export (an episode cut, a teaser, a trailer) kept in the `_Deliverables` folder of its episode, or of the series when it spans episodes; it has its own code, such as `BLR_EP101_EPC_v002` or `BLR_S1_TRL01_v003`.
_Avoid_: Final, export (as a noun), master

**Misfiled**:
Media in a series tree whose name or folder does not match any shot; it stays visible and flagged until someone confirms where it belongs.
_Avoid_: Rejected, invalid, orphan

**Grid**:
One 16:9 image holding a scene's stills in a square layout of 16:9 panels (2×2 keyframes for up to four approved shots; older grids 3×3), generated together for continuity and then split into still takes; spare panels hold closer angles, wide shots render alone instead, and the grid stays attached to its takes as a reference.
_Avoid_: Contact sheet, storyboard, collage

### Rendering

**Render**:
One request sent to a render provider to make a take, from the moment it is asked for until it comes back as a take or fails.
_Avoid_: Generation, job, run (a run is the Agent's pipeline)

**Render provider**:
Where a render is made: Higgsfield, fal.ai, or SwarmUI on the desktop. Each render names its provider and the model used there.
_Avoid_: Provider (alone; the Agent's is the model provider), backend, engine

**Render queue**:
A project's list of its renders, one line each, from waiting for approval through sent and rendering to done or failed; it says where and how each was made.
_Avoid_: Job list, runs, history, render farm

**Re-render**:
A new take of a shot made by sending an earlier take's request again (the same still, references and settings) with a changed prompt, to answer review. It is added beside the take it answers and never replaces it.
_Avoid_: Retake, regenerate, redo, revision

**Requested change**:
The operator's own words on what a re-render must change, typed when it is queued.
_Avoid_: Note (those are the reviewers', from Review Room), comment, feedback

**Prompt change**:
The Agent's edit to a take's prompt for a re-render, written with the skill that wrote the prompt and shown as what was added and what was taken out; the operator approves it before anything is rendered.
_Avoid_: Diff, patch, rewrite

**Higgsfield project**:
A show's one project on Higgsfield (Bloodrush for `BLR`), where that show's renders are filed. The operator makes it in the web app and keeps it private, and links it in the show's settings; inside it, this app makes a folder per episode or trailer code, each with `References` and `Shots`, and a folder per scene code inside `Shots`. Review Room stays the place takes are stored and reviewed.
_Avoid_: Higgsfield folder (for the project), workspace, mirror

**Filing**:
Putting a render that Higgsfield already keeps into its show's Higgsfield project, so it sits in an organised folder there instead of the main pool of everything ever run. It copies nothing and costs nothing, and this app never reads the folders back. A take is filed when it reaches this app, whether the app or Claude in a chat rendered it.
_Avoid_: Sync, upload, mirror, back up

**Higgsfield name**:
The name Higgsfield gives a render's file (`hf_20261014_063259_<job id>.mp4`), carrying its render time and job id. Files are renamed to the shot-code scheme in Review Room, but the Higgsfield name stays in each file's metadata for good, and Review Room shows it. Inside the Higgsfield project, items keep their Higgsfield names and the folders carry the meaning.
_Avoid_: Original name, raw name, source file name

**Not filed**:
A take whose filing has failed or not happened yet. The take itself is whole and usable; only filing is tried again, never the render.
_Avoid_: Failed (that is a render's state), unsynced

### Finishing

**Draft**:
A take rendered at 480p first, for review. A higher-resolution take of the same shot is a new render and will not match it frame for frame.
_Avoid_: Preview, proxy, temp; finalize (a draft can no longer be finished at full resolution from the same render)

**QC report**:
The automatic check of a rendered cut, run after every export and on demand on any rendered cut: picture (a contact sheet, one frame per entry plus the first and last second), sound present (gaps and loudness), song sync, lip sync against each take's own sound, and length against the plan, each pass, warn or fail with timecodes. A cut is not done until its QC report passes; the report rides into the deliverable's notes in Review Room.
_Avoid_: Review (that is a person's decision), audit, lint

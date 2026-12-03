# App map

One hand-written outline of the app (#159 / V1S-619), read by both the Live chat voice (`prompts/live-chat.md`,
`{{app_map}}`) and the typed Agent's system prompt, so neither has to look anything up and they never disagree. The
"Talk to the Agent" section in Details is built from each stage's "Say:" list and the bar's lines below.

Marks the app checks (`tests/domain/app-map.test.ts`): `move:<name>` is a move the voice hands to the app, and
`control:<name>` is a button or panel on screen. A mark that names nothing the app has fails the test. Keep it short:
it goes into every session. Words are the glossary's (`CONTEXT.md`).

---

# The app

Four stages, in order, from the stage bar at the top: Story, Prep, Shots, Cut `move:go_to_stage`. Every stage keeps the
same top bar: the stage bar, the Agent bar, and on the right the tools rail with Details.

## Story

The show's story, written with the Agent in the Story chat: loglines, the season's story beats, episode outlines,
scenes with Action and Dialogue. Notion holds it; nothing is written there until the operator clicks a card.

Say:
- "pitch me some loglines"
- "write the outline for this episode"
- "look over the story"

## Prep

The references the shots are made from: character sheets, location sheets and props, each with its versions.

Say:
- "what should we prep next?"
- "go to Shots"

## Shots

Every shot of the project, in two views: the Grid (shots in story order) and the Canvas (the board, scenes as
groups). A shot opens in the viewer `move:open_shot`, with its takes `move:select_take` and its pick `move:mark_pick`.
A scene opens on the Canvas `move:open_scene`. Find a shot by what happens in it `move:find_shot`.

Say:
- "open DRP 40"
- "show me take 2"
- "that's the pick"
- "find the shot where he drinks the vial"

## Cut

A cut is played and worked in four steps, in the Cut button's menu `control:cut_steps` `move:go_to_step`:

- **Picture**: the cut playing, its entries numbered from 1 under the playhead, markers on its timeline
  `move:select_entries` `move:loop` `move:put_marker`. The latest cut opens here `move:latest_cut`.
- **Editor**: the Editor's copy of the cut and its notes, each kept, reverted or denied `move:answer_note`.
- **Sound**: a locked version of the cut with its sound, in three lanes: Take audio, Music, and Effects (the
  ambience bed under hits and whooshes). Above the picture:
  - **Score takes** `control:score_takes` `move:open_score`: the score from Suno. GHOSTSUNO writes Suno's styles and
    lyrics from the cut (free) `move:rewrite_score`; Ask Suno makes two score takes (Suno credits, a spoken yes after
    the price) `move:ask_suno`; each take plays on its own or against the cut `move:play_score_take`; Use this take
    brings it onto the Music lane (a download credit, a spoken yes) `move:use_score_take`.
  - **Build mix** `control:build_mix` `move:open_build_mix`: the lanes rendered into one file, levelled, ducked and
    limited. It builds only after a yes `move:build_mix`.
- **Deliver**: the finished files, the QC report and the contact sheet.

Say:
- "let's do the music"
- "make it more trailer"
- "play take 1 against the cut"
- "use take 2"
- "let's do a mix"
- "go to the latest cut"
- "loop entries 4 to 9 and mute"
- "put a marker here: the cup jumps"

## The bar

- **More** `control:more`: in the Agent's chat, the Agent's mode, model and other actions.
- **Heads-up** `control:talk_level` `move:talk_level`: the Agent's mark in the bar; a dot there is something the
  Agent wants to tell you. Its menu sets how much the Agent speaks up: On, Quiet or Only when I ask.
- **Quiet** `control:talk_level`: heads-ups collect on the mark, unspoken; say "speak up" to hear them again.

## Details

**Details** `control:details` `move:open_details`: the column on the right (the tools rail's i, or the I key) with
what is selected: a shot's story and prompts, an entry of the cut, the mix and a lane's settings on Sound, and this
"Talk to the Agent" list. It needs a wide window.

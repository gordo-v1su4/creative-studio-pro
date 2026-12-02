<!-- graft:start -->
## Graft — repo context graph

This repo is indexed in `graft/`: small linked markdown nodes that explain each
system and carry exact file:line spans, kept in sync with the code through git.

For ANY task here — understanding how something works, finding where code lives,
or scoping a change — get context from the graph before grepping or opening
source files. Re-ask freely (it's cheap) and reuse literal identifiers you
already have (symbol, error string, file name) as the query. New to this repo?
Run `graft map` first — a token-budgeted orientation (dir clusters, hubs,
hotspots), no LLM, no key.

- Run `graft ask "<your question>" --source` → ranked nodes with the relevant
  code spans inlined (each hit's ≤8-line crux by default; `--full` for whole
  definitions when the crux isn't enough). Match the tool to the task shape:
  for understanding or editing, the top node IS the answer — cite its
  `covers:` file:line spans and edit straight from `--source`. For
  exhaustive tasks ("every occurrence / every caller of this pattern"), ranked
  results are top-N, not complete — run `graft grep "<literal>"` instead
  (exhaustive over indexed files, grouped by enclosing symbol), falling back
  to raw `grep -rn` only for unindexed files.
- `graft skeleton <file>` → every definition's signature + span, ~10× cheaper
  than reading the file; use it to skim an API surface.
- `graft callers <symbol>` gives precomputed, exact edges — who calls this.
  Add `--direction out` for what it calls, or `--depth N` to walk
  transitively for the full blast radius. For structural questions, skip
  ranking and use this directly.
- Or browse: `graft/INDEX.md` lists every node; follow the links.
- Monorepos and folders of multiple repos rank fairly across sub-projects —
  hits carry `[scope/]` labels naming which one they're from. Narrow with
  `graft ask "<task>" --in <scope>/` once you know where you're working.

If a returned span is truncated ("+N more lines"), open the file at that exact
range before finalizing. Only open source files when a node genuinely lacks a
needed detail, and then at the exact file:line the node points to — never
re-read whole files.

After big code changes, refresh the graph with `graft build` (deterministic,
no API key, $0).
<!-- graft:end -->

## Workflow

**Work lands on `ux-streamline`** (see "Streamlined UI in progress" below), with
no PRs. Pushing to `main` and releasing to the App VM happen only on the
operator's word in the thread they are talking to, each time. A small fix
needs no ticket; anything built from a spec does (below).

**From idea to built, the same way every time:**

1. `/grill-with-docs` on the idea. It does the domain modelling itself
   (`CONTEXT.md`, ADRs); there is no separate step.
2. `/to-spec`, then `/to-tickets`, in that same thread, without clearing.
   Each ticket is published to **both** GitHub and Linear
   (`docs/agents/issue-tracker.md`).
3. The thread that made the tickets becomes the **orchestrator**. It builds
   nothing itself, and it is the only thread that merges into `ux-streamline`
   and the only one that pushes `main` (a push to `main` is a release).
   Small tickets on the same files are condensed into one, or worked as a chain
   in one session (a commit and a tracker update per ticket); a session per
   ticket is for real slices. Tickets that touch the same files run one after
   another; only separate files run in parallel, each in its own worktree
   (`/to-tickets` names each ticket's likely files). It reviews each diff before
   merging (`CODING_STANDARDS.md` holds the review rules), removes the session's
   worktree once its branch is merged, and the operator reviews the finished lot
   together at the end. In a
   turn the operator started, it opens the next unblocked work; in a turn a
   session's report started (the app refuses to start sessions there), it ends
   with one question offering to.
4. Each ticket session follows `.agents/skills/implement/SKILL.md` on its
   ticket (`/implement` itself starts only when the operator types it). It
   comments on both trackers when it starts and at every stopping point, and
   closes both with the commit hash when done, ticking the ticket in its plan.
   A ticket that adds a write to an outside service (Higgsfield, Notion, Review
   Room) tests against replies captured from the real service
   (`tests/fixtures/`), and its first live run is one item, watched and checked
   on the service, before any batch.
5. **A stopping point opens a new thread; it never ends in a question.** When a
   ticket session finishes, runs low on room, or reaches a natural break, it
   writes where it stands on the ticket (both trackers) and hands the rest to
   a new session. Nothing to do lives only in the handoff
   (`docs/planning/ux-designs/ux-streamline-2026-11-23/HANDOFF.md`; the root
   `HANDOFF.md` is the older S1/S2 runtime record): the handoff points
   at open tickets, and the tickets are the to-do list.
6. **When a spec's last ticket closes, the orchestrator offers `/retro`** in
   that same thread, before it ends, while all the evidence is still there.
   Also offer it at the end of a long working day, or when the same kind of
   mistake has happened twice. The operator starts it by typing `/retro`.

Anything that changes real data (Notion, Review Room, Hosted Studio) or spends
credits needs the operator's word each time. A session for another project
works in its own checkout or worktree, never this folder.

**Streamlined UI in progress.** Until its plan is finished, work lands the way
`docs/planning/ux-designs/ux-streamline-2026-11-23/PLAN.md` says ("How the work
lands"): on `ux-streamline`, merged to `main` a slice at a time.

**The operator reviews on `localhost:5175`**, the dev server for `ux-streamline`
in this checkout. A worktree session runs its own dev server on another port and
names that port when it reports. The browser pane is shared with the operator: a
size set for a check shows on their screen, so reset it straight after, judge
at their own pane size too, and leave the app on the stage it was on.
Cut's steps (Picture, Editor, Sound, Deliver) sit in the Cut button's menu, and
Sound needs a locked version: `bun run seed:sound` loads a local test project
that has one (`docs/operations/hosted-studio.md`, "The sound seed project").

**Publishing.** A push to `main` releases the app on the App VM, which serves
`studio.v1su4.com` and signs the operator in itself (ADR 0017). Watch the run in
GitHub Actions ("Deploy to App VM"; it deploys only after the tests and the
type check pass on the runner); by hand only as a fallback:
`docs/operations/hosted-studio.md`, "Releasing".

Backend and hosting URLs come from environment variables in `.env.local`
(git-ignored); never hardcode or commit them.

**Every env variable is documented before a chunk is done.** A value lives only
in BWS (`hermes_keys`) and `.env.local`/`.env`. Its name goes in `.env.example`;
secret-like names (`…KEY/TOKEN/PIN/SECRET/PASSWORD`) also go in the env → BWS
table of the Hermes vault note `04-Projects/Creative Studio Pro/README.md`, and
proxmox-home documents where it is and how it works. `bun run check:env` checks
the names (never values); it runs as the git pre-commit hook (`.githooks`, set by
`bun install`) and as a Claude Code Stop hook. Look in `.env.local` before asking
the operator for a key; to fetch one from BWS, run from the repo root:
`node ~/Documents/Github/proxmox-home/shared/bin/agent-secrets.mjs run --secret=NAME -- python3 scripts/env-from-bws.py NAME`.
Where BWS keeps a value under another name, pass `APP_NAME=BWS_NAME` (e.g.
`KIMI_API_BASE=CREATIVE_STUDIO_PRO_KIMI_API_BASE`); the vault note's "Additional
origin mappings" lists them.

## Agent skills

### Issue tracker

Every ticket is a pair: a GitHub issue (`gordo-v1su4/creative-studio-pro`, `gh` CLI) and a Linear issue (team `V1S`, project `P-V1S-12`), each linking the other, and every change is written to both. See `docs/agents/issue-tracker.md`.

### Triage labels

Five canonical roles mapped to GitHub labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout: root `CONTEXT.md` (when present), `docs/adr/`, plus `docs/AGENT-HANDOFF.md` / `HANDOFF.md` for runtime contracts. See `docs/agents/domain.md`.

### Skills install (Matt Pocock / beatsmaxxer pattern)

Canonical skills live in `.agents/skills/` (committed). Lockfile: `skills-lock.json`. After clone: `bun install` runs `skills:link` (`.claude/skills` junctions on Windows). Refresh from lock: `bun run skills:install`. Add skills: `bunx skills@latest add mattpocock/skills --copy -y --agent cursor` then `bun run skills:link`.

### Toolchain

**bun** / **bunx** for JS/TS; **uv** for Python. Never npm, npx, pip.

### The app's Agent skills (ONE SHOT, app-owned)

`agent-skills/` holds the five ONE SHOT Community Edition skills (`live-action-studio`, `oneshot-image-prompts`, `ghost`, `fresh-idea-community`, `ghostsuno`). They are the in-app Agent's logic for references, image prompts, keyframes, video prompts, fresh ideas and score prompts (ADRs 0003, 0004), read through `src/lib/server/agent-skills.ts`. **This copy is the app's own:** edit it here when the app needs a change; it is not synced from the vault and changes are not pushed back. Ghost writes every video prompt: Fit proposes shot specs and writes prompts with Ghost, checked by the Ghost QC (`src/lib/domain/ghost-qc.ts`) instead of the Seedance linter (V1S-375). The Teaser panel still reads the Seedance format and linter until it moves too. `agent-skills/PROMPTING-GUIDE.md` (the CodeOneshot blog condensed into rules) is read with the skills by the Prep writer and Ghost. Character sheets get a proportion check when they land (`scripts/panel_scale_check.py`): the front panel must be the rear body zoomed in evenly (any zoom, no stretch), and a source photo can be checked against the rear body the same way.

### Prompt skills (global)

`nano-banana-pro` and `seedance-teaser-trailer` come from the Hermes vault (`10-Infrastructure/Agent Skills/skills/`), which Syncthing carries to every machine. `.agents/skills/` holds a copy because the Teaser panel reads the teaser skill's Seedance formats, and the app lints with `src/lib/domain/prompt-lint.ts` (copied from `nano-banana-pro`'s linter). **Edit these in the vault, not here:** then run its `sync-skills.ts` and `bun run skills:sync` here (`--check` only reports drift; `tests/domain/skills-sync.test.ts` fails on drift when the vault is present). Installing them on a machine, and cleanup: the vault note `10-Infrastructure/Agent Skills/Prompt Skills Runbook.md`.

### Repo-specific skill

Windows Raycast Creative Room: `.agents/skills/raycast-creative-room-windows/SKILL.md`.

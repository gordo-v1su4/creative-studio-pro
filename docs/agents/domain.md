# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

## Before exploring, read these

- **`CONTEXT.md`** at the repo root, or
- **`CONTEXT-MAP.md`** at the repo root if it exists: it points at one `CONTEXT.md` per context. Read each one relevant to the topic.
- **`docs/adr/`**: read ADRs that touch the area you're about to work in. In multi-context repos, also check `src/<context>/docs/adr/` for context-scoped decisions.
- **`docs/AGENT-HANDOFF.md`** and **`HANDOFF.md`**: runtime setup, S1/S2 gates, Creative Room, and bridge contracts for this app.
- **`docs/planning/`** — PRD, UX, architecture spine, epics ([README](../planning/README.md)).
- **`docs/implementation/`** — build specs and epic context.
- **The operator's own reference pictures** (2K location, character and prop sheets) mostly live on the Windows PC, not in this checkout. Before writing an image prompt or asking for references, search there read only: `ssh -p 2222 gordo@100.73.126.36` (port 22 is closed; route in the vault note "Tailscale Agent Access"), starting with `Documents/Github/creative-studio-pro/data/projects/*/files/trailer/refs/` (numbered `NN-…-2k.png`), `…/files/references/locations/sources/` and `Downloads/`. For PowerShell beyond one simple command, `scp` a `.ps1` to `%TEMP%` and run it with `-File`; inline quoting breaks over ssh.

If any of these files don't exist, **proceed silently**. Don't flag their absence; don't suggest creating them upfront. The `/domain-modeling` skill (reached via `/grill-with-docs` and `/improve-codebase-architecture`) creates them lazily when terms or decisions actually get resolved.

## File structure

Single-context repo (this repo):

```
/
├── CONTEXT.md
├── docs/adr/
│   ├── 0001-event-sourced-orders.md
│   └── 0002-postgres-for-write-model.md
├── docs/AGENT-HANDOFF.md
└── src/
```

Multi-context repo (presence of `CONTEXT-MAP.md` at the root):

```
/
├── CONTEXT-MAP.md
├── docs/adr/                          ← system-wide decisions
└── src/
    ├── ordering/
    │   ├── CONTEXT.md
    │   └── docs/adr/                  ← context-specific decisions
    └── billing/
        ├── CONTEXT.md
        └── docs/adr/
```

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `CONTEXT.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding:

> _Contradicts ADR-0007 (event-sourced orders), but worth reopening because…_

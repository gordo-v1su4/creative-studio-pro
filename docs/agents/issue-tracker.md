# Issue tracker: GitHub and Linear, both written

Every ticket lives in **both** trackers, and the agent writes every change to both in the same step. Neither copies
from the other. They are kept the same by hand, so a change written to only one of them counts as a broken ticket.

| | GitHub | Linear |
| --- | --- | --- |
| Where | `gordo-v1su4/creative-studio-pro` (`gh` CLI, inferred from `git remote -v`) | team **V1su4** (`V1S`), project **Creative Studio Pro — series production** (`P-V1S-12`), through the Linear MCP tools |
| Labels | the five triage labels in `triage-labels.md` | the same five names, plus a type label (Feature, Improvement, Bug) |
| Status | open / closed, plus the triage label | Todo → In Progress → Done (Canceled when dropped) |
| Blocking | "Blocked by #N" in the body (GitHub has no native link) | native blocked-by relation |

## The pair

- **Create**: the GitHub issue first, then the Linear issue with the same title and body, the line
  `GitHub: <url>` at the top of its body, and the GitHub issue edited so it carries `Linear: V1S-<n>`. A ticket
  that is in only one tracker is not created yet: finish the pair before doing anything else.
- **Title**: the same in both. The body may name the ticket by either id.
- **Start**: comment "Started in <session name>" on both; Linear status to In Progress.
- **Progress**: at every stopping point (a commit, a hand-off to a new session, being blocked), one comment on both
  saying what is done, the commit hash, and what is left.
- **Done**: close the GitHub issue with a comment carrying the commit hash; Linear status to Done with the same
  comment. Then tick the ticket in the plan it came from (`PLAN.md` or the spec).
- **Changed scope**: edit the body in both, and say in a comment on both what changed and why.

## Writing ticket bodies

- **GitHub references in Linear bodies are written in full**: `gordo-v1su4/creative-studio-pro#57` or the issue URL. Linear links a bare `#57` to another repository's pull request.
- **Every UI ticket's acceptance criteria include a 375px phone check** beside 1440px: nothing spills sideways, no one-line label wraps, long rows scroll inside themselves (`DECISIONS.md`, the visual pass rules).

## GitHub commands

- Create: `gh issue create --title "..." --body "..." --label ready-for-agent` (heredoc for long bodies)
- Read: `gh issue view <n> --comments`
- List: `gh issue list --state open --json number,title,labels`
- Comment: `gh issue comment <n> --body "..."`
- Labels: `gh issue edit <n> --add-label "..." --remove-label "..."`
- Close: `gh issue close <n> --comment "..."`

GitHub shares one number space across issues and PRs: resolve a bare `#42` with `gh issue view 42`.

## Linear

Use the Linear MCP tools: `save_issue` (create and update; team `V1S`, project `P-V1S-12`), `save_comment`,
`list_issues`, `get_issue`. Statuses and labels are listed above; they were read from the team on 2026-11-25.

## Clearing done issues (the free 250-issue limit)

The workspace is on Linear's free plan: once 250 issues count, Linear refuses new ones. Archived and trashed issues
don't count. The Linear MCP can't archive or delete, so `scripts/linear-clear-done.ts` does it through Linear's
GraphQL API with the write key `CLAUDE_LINEAR_API_KEY`. The value is in BWS `hermes_keys` and `.env.local`; it is never
printed or committed. If `.env.local` lacks it, run this from the repo root:
`node ~/Documents/Github/proxmox-home/shared/bin/agent-secrets.mjs run --secret=CLAUDE_LINEAR_API_KEY -- python3 scripts/env-from-bws.py CLAUDE_LINEAR_API_KEY`.

- `bun --env-file=.env.local scripts/linear-clear-done.ts` is a **dry run**. It counts the workspace against the limit
  and lists every Done and Canceled issue in team V1S (all pages), then writes nothing. It is safe to run at any time.
- `--archive` archives them. Archived issues can be restored and stop counting toward the limit, so this is the usual
  choice. `--delete` moves them to Linear's trash, which keeps them for 30 days. Either way the script recounts afterwards.
  **A write runs only on the operator's word, each time**, since it changes real data.
- Linear archives or trashes an issue's sub-issues along with it. So a closed issue that still has an open sub-issue is
  kept, and the script names it.
- When Linear refuses a new issue for the limit, run the dry run, report the count, and ask the operator for the write.
- Tests replay a captured read in `tests/fixtures/linear/` (titles replaced). To refresh it, run
  `bun --env-file=.env.local scripts/linear-capture-closed.ts`, which only reads.

## Pull requests as a triage surface

**No.** Work commits to the branch; there are no PRs to triage.

## When a skill says "publish to the issue tracker"

Create the pair, as above.

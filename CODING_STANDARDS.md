# Coding standards

For a reviewer reading a diff. Each rule below needs judgement, so flag a likely breach and quote the hunk.
Formatting, types and env names are left to tooling (`bun run check`, `bun run check:env`).

## Writes to an outside service stop on the first write they cannot confirm

A loop that writes to an outside service (Higgsfield, Review Room, Notion, a render provider) stops the whole run
at the first write whose result it cannot confirm, and reports where it stopped. It never retries a structural step
(making a folder, a project, a page) once for each item it is filing.

Why: the first real Higgsfield filing run could not read the id of a folder it had just made, treated that as one
failed take, and made another folder for the next take. It left 36 empty folders on the show's project.

## No placeholder records or blank fields to make a check pass

Never add a placeholder record, or a field with an empty value, so that a check, filter or test matches. Change the
check, or give the record its real value.

Why: grid stills were given an empty `generation` so that a provider test would match them, and that blanked their
prompt in Review Room.

# Coding standards

For a reviewer reading a diff. Each rule below needs judgement, so flag a likely breach and quote the hunk.
Formatting, types and env names are left to tooling (`bun run check`, `bun run check:env`).

## Writes to an outside service stop on the first write they cannot confirm

A loop that writes to an outside service (Higgsfield, Review Room, Notion, a render provider) stops the whole run
at the first write whose result it cannot confirm, and reports where it stopped. It never retries a structural step
(making a folder, a project, a page) once for each item it is filing.

Why: the first real Higgsfield filing run could not read the id of a folder it had just made, treated that as one
failed take, and made another folder for the next take. It left 36 empty folders on the show's project.

## A call to an outside service has a timeout, and only a definite refusal changes stored state

Every call to an outside service (Suno, Higgsfield, Review Room, Notion, a render provider), reads included, gives
up after a set time. Only a definite refusal from the service (an `invalid_grant`, a 401 on a fresh token, a 404 for
the thing itself) may drop or rewrite what the app keeps about it: a sign-in, a stored id, a status. A network
error, a timeout or a 5xx leaves stored state as it was and reports an error.

Why: Score 1's Suno sign-in had no timeout, so one hung call blocked every Suno step, and it read a passing network
error or 5xx as "signed out" and deleted a working sign-in (PR #136).

## No placeholder records or blank fields to make a check pass

Never add a placeholder record, or a field with an empty value, so that a check, filter or test matches. Change the
check, or give the record its real value.

Why: grid stills were given an empty `generation` so that a provider test would match them, and that blanked their
prompt in Review Room.

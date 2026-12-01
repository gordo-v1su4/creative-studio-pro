---
name: implement
description: "Implement a piece of work based on a spec or set of tickets."
disable-model-invocation: true
---

Implement the work described by the user in the spec or tickets.

Use /tdd where possible, at pre-agreed seams.

Run typechecking regularly, single test files regularly, and the full test suite once at the end.

Once done, use /code-review to review the work.

Commit your work to the current branch.

An operator quote in your brief is their go-ahead for the steps it names: carry them through. Stop to ask only for spend, a permanent delete the quote doesn't name, or a change that could take the site down or lock the operator out.

Report your branch and commit to the orchestrator, which merges and pushes `main` (a push to `main` deploys).

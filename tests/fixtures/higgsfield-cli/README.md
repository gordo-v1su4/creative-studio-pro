# Higgsfield CLI reply fixtures

One file per `higgsfield` CLI call the app makes (`run([...])` in `src/lib/server/higgsfield*.ts`). The shared
fake, `tests/helpers/higgsfield-cli-fake.ts`, answers only in these shapes: tests choose values (ids, names,
`status: 'failed'`), and any reply whose keys or nesting differ from its fixture throws. This exists because the
filing tests once answered a folder create with an invented `{ id }`; tests passed and the first real run made 36
empty folders.

Each file holds `_source`, `_command`, the `reply`, and optionally `_optional` (paths such as `results[].folder_id`
that the CLI may leave out) and `_open` (paths such as `params` whose contents vary by model and are not checked).

- `_source: "live, <date>"`: a real reply, scrubbed.
- `_source: "binary strings + ...; not yet seen live"`: a write call. Its shape comes from the CLI binary's type
  strings and from what the code parses; nobody has seen a real reply yet.

## Re-capturing a read fixture

Read calls change nothing, so they are safe to run: `project list`, `project folders list`, `generate list`,
`generate get`, `account status`. Run the `_command` with `--json --no-color` (exactly as `cliRunner` does), then
scrub it: every id becomes a `00000000-0000-4000-8000-…` placeholder, names, prompts and URLs become placeholders,
the email becomes `operator@example.invalid`, credits become 0. Keep every key and every level of nesting; shorten
lists to one or two items. Set `_source` to `live, <today>`. `tests/server/higgsfield-cli-fixtures.test.ts` checks
that ids and email are scrubbed.

## Replacing a write fixture

Never run a write call (`folders create`, `assets add`, `upload create`, `generate create`, or anything that
deletes, moves or spends) just to capture it. The first time the app makes that call for real, with the operator
watching, save its reply here in place of the guess, scrub it as above, and set `_source` to `live, <date>`. If the
real shape differs, the code that parses it changes in the same commit.

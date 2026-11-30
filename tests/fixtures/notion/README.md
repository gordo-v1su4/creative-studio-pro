# Notion API reply fixtures

Replies from the real Notion API (`@notionhq/client`), one file per call the story writer makes through
`createNotionApi` (`src/lib/server/notion.ts`). The shared fake, `tests/helpers/notion-fetch-fake.ts`, answers the
real client's HTTP calls with these, so a test goes through the same parsing the app does. Tests choose ids; the
shape is the captured one.

Each file holds `_source`, `_call` and the `reply`.

- `database.json`, `data-source.json`: read calls, captured live and scrubbed.
- `page-beat.json`, `page-scene.json`: pages captured live through `pages.retrieve`. `pages.create` and
  `pages.update` answer with the same page object; nobody has captured one of those yet. The first live card write
  (one card, watched) replaces the guess: save its reply here, scrub it, and set `_source` to `live, <date>`.
- `error-not-found.json`: what the client throws for a page the integration cannot see (`code`, `status`,
  `message`, `body`), captured live with a made-up page id.

Scrubbing: every id becomes a `00000000-0000-4000-8000-…` placeholder, every text becomes `Placeholder text`,
request and integration ids are replaced. Template names (properties, sections, select options) stay. Lists are cut
to two items. Never run a write just to capture its reply.

## template-v3/

The blank Series Template's five data sources and its Episodes database, read once with `dataSources.retrieve` and
`databases.retrieve` (read-only, 2026-11-29), scrubbed the same way (select option ids included). They are what
`src/lib/domain/notion-template-v3.ts` was copied from, and `tests/helpers/notion-template-fake.ts` answers with
them when the app makes a series (Live chat 5, V1S-570). `databases.create` answers with the same database object
as `databases.retrieve`; nobody has captured a create yet. The first live series (one, watched) replaces that guess.
- `children.json`: `blocks.children.list` on the Creative Studio Pro page (its child pages are the series), captured
  read-only 2026-11-30 and cut to one paragraph and one child page. The "is this show already in Notion?" check
  reads it (V1S-570); tests set the page titles.

# Hosted editable studio

`studio.v1su4.com` is the app itself, on the App VM, behind the App VM's Caddy edge (ADR 0017): Porkbun A record
`studio` → `136.28.79.31` (DNS-only) → `caddy-edge` → loopback `127.0.0.1:18110`. The app signs the one operator in
(email and password, a signed 30-day session cookie) and refuses everyone else: signed out, a page goes to
`/sign-in` and an API call or a write gets 401. Only the built client assets (`/_app/…`, code with no data or keys)
answer anyone, because adapter-node serves them before the app's hook. The studio's own maintenance scripts, run in
the container against its listener, send the operator token as `x-csp-gateway` instead of signing in. A push to
`main` releases it ("Releasing" below). Until 2026-12-01 the domain was a Vercel gateway with Vercel Authentication;
proxmox-home `docs/creative-studio-pro-hosting.md` records the cut-over.

The app's ledger, Prep state and series cache live outside the container image, under
`/opt/creative-studio-pro/data`. **No computer keeps media** (ADR 0016, #119): a take on a coded shot is in Review
Room, and every other file is in the studio store (the app's RustFS bucket, through the media gateway). A project's
old `files/` folder was moved off the App VM on 2026-12-01: each of its paths is recorded in the project's
`stored_files` (ledger event `project.files_stored.v1`) as a studio-store key or the Review Room version holding the
same bytes, and the media route serves it from there. `scripts/media-off-computers.ts` (report / move / verify) and
`scripts/media-proof.ts` (every take, poster, strip and moved file asked for over HTTP with byte ranges) did it; run
them again, bundled, inside the container if a `files/` folder reappears. Posters, strips and playback copies are
made into the studio store on first ask (#118); `video-posters/`, `video-proxies/`, `video-strips/` and
`reference-variants/` are no longer kept. Hosting does not automatically publish existing Prep files to Review Room.

**A test copy holds no media.** A copy on the Mac or the PC runs with a project's JSON only (`ledger.jsonl`,
`prep.json`, `canvas-layout.json`); it reads takes from Review Room and other files from the studio store through
the same route, and anything it adds goes under the bucket's `tests/` prefix. On 2026-12-01 every file in the Mac's
and the PC's `data/projects/*/files` whose sha256 Review Room or the studio store holds was deleted, with their
poster/strip/proxy caches. The files found only on one computer (16 TR110 files on the Mac, 790 on the PC, mostly
TR100 pool Higgsfield review renders, refs and inboxes) were deleted on the operator's word: their sources are in
Higgsfield. Both computers' project folders now hold JSON only. The App VM's old folders sit renamed as `files.aside-20261201` (and
`video-*.aside-20261201`, `reference-variants.aside-20261201`) until their removal on 2026-12-08.

## Working locally

A fresh clone opens and plays a real project with its JSON only (GitHub #123). One way, read only: nothing goes back.

1. `bun install`, then `.env.local` from BWS (`AGENTS.md` has the fetch command): `CSP_STUDIO_ORIGIN=CREATIVE_STUDIO_PRO_HOSTED_ORIGIN`,
   `CSP_OPERATOR_TOKEN=CREATIVE_STUDIO_PRO_OPERATOR_TOKEN`, `CSP_REVIEW_ROOM_URL`/`CSP_REVIEW_ROOM_API_KEY` and the
   three `CSP_MEDIA_GATEWAY_*` (for playback), and `CSP_PROJECT_ROOT=<this folder>/data/projects`.
2. `bun run pull-project TR130` (an id or a code; `--all` for every project). It GETs, with the operator token as
   `x-csp-gateway`, `GET /api/projects/<id>/export/<file>` for `ledger.jsonl`, `prep.json`, `canvas-layout.json` and
   `series.json` (the series record it needs), and writes them into `data/projects/<id>/` and `data/series/`, with a
   `pulled.json` mark. No media and no `files/`.
3. `bun run dev`: takes play from Review Room, every other file from the studio store, as on the App VM.

### The sound seed project (#137)

`bun run seed:sound` writes (or resets) one local test project, `sound-seed`, into `CSP_PROJECT_ROOT` (bun reads
`.env.local`; default `data/projects`), so Cut → Sound can be checked without locking a version of a real project.
It has four takes (two with sound), a cut whose v1 is locked, a 120 bpm song with beats and sections, an ambience bed
and three placed effects, all from `tests/fixtures/sound-seed/` (`make.sh` rebuilds them with ffmpeg). Its media sit in
the project's own `files/` folder, with no studio-store key and no Review Room or Notion link, so nothing in it goes
out. A rerun replaces only that folder, and refuses a `sound-seed` folder it did not write. Open
`<dev server>/?project=sound-seed`, then Sound from the Cut button's menu. The Sound step's own actions still reach
out like on any project: Build mix stores its mix in the studio store (a reset drops the project's pointer to it, not
the object), Suggest effects asks the Agent's model, and Generate effect spends credits. Leave them unpressed unless
the check needs them; looking at the lanes needs none of them.

A pulled project is read-only in the copy: the top bar says "pulled · read-only", and every change to it (any API
call but GET under `/api/projects/<id>`, and under `/api/series/<id>` for its series or naming it as `project_id`)
answers 409 `READ_ONLY_COPY`, so a copy never writes its stale state to Notion or Review Room. Pull again to refresh; if its files or its series record
changed here since the pull, or the copy holds a project it never pulled, the pull asks first (`--yes` replaces without
asking). A pull never writes to Hosted Studio, and its ledger is read to the last whole line.

Server tools that still write or read a project's `files/` on disk (Prep made/checks/references/intake, sound and
effects, editor and counter-cut clips, slates, split shots, stills, teaser renders, previous frame) are not yet moved:
they recreate a `files/` folder for new work and cannot open moved files.

Caching, decided 2026-11-23 (set by the origin's hook since ADR 0017): nothing is kept on the way. The signed-in
browser may keep derived media only: a take's 480p proxy (`?proxy=1`), poster (`?poster=1`) and frame strip
(`?strip=1`), and a picture's thumbnail (`?variant=`), each on a project file. Those keep the app's own
`Cache-Control` (`private`, a day at most; an hour for thumbnails); errors carry no such header and are not kept.
Everything else (pages, project data, original files) gets `private, no-store` from the origin's hook. Before
this, every hover and every cut reopen downloaded its media again at 0.2–1.6 s a file. Missing sign-in settings
fail closed (503). Provider, Notion and Review Room keys live only on the origin.

| Origin setting | Canonical BWS record in hermes_keys |
| --- | --- |
| `CSP_OPERATOR_EMAIL` | none (not secret; the operator's email, as in Review Room) |
| `CSP_OPERATOR_PASSWORD` | existing `PROXMOX_HOME_SHARED_OPERATOR_APP_PASSWORD` |
| `CSP_SESSION_SECRET` | `CREATIVE_STUDIO_PRO_SESSION_SECRET` |
| `CSP_OPERATOR_TOKEN` (API bearer; scripts' `x-csp-gateway`) | existing `CREATIVE_STUDIO_PRO_OPERATOR_TOKEN` |
| `CSP_REQUIRE_GATEWAY` (hosted: sign-in required) | `CREATIVE_STUDIO_PRO_REQUIRE_GATEWAY` |
| `CSP_PROJECT_ROOT` | `CREATIVE_STUDIO_PRO_HOSTED_PROJECT_ROOT` |
| Adapter-node `ORIGIN` | `CREATIVE_STUDIO_PRO_HOSTED_ORIGIN` |
| `CSP_OPERATOR_ID` | `CREATIVE_STUDIO_PRO_OPERATOR_ID` |
| `KIMI_API_BASE` | `CREATIVE_STUDIO_PRO_KIMI_API_BASE` |
| `KIMI_MODEL` | `CREATIVE_STUDIO_PRO_KIMI_MODEL` |
| `CSP_REVIEW_ROOM_URL` | `CREATIVE_STUDIO_PRO_REVIEW_ROOM_URL` |
| `CSP_SPLITTER_URL` | `CREATIVE_STUDIO_PRO_SPLITTER_URL` |
| `SPLITTER_APP_ACCESS_PIN` | existing `STACK_STRUCTURE_IMAGE_SPLITTER_ACCESS_CODE` |
| `BODY_SIZE_LIMIT` | `CREATIVE_STUDIO_PRO_BODY_SIZE_LIMIT` |
| `CSP_MEDIA_GATEWAY_URL` (origin/local) | existing `PROXMOX_HOME_MEDIA_API_PUBLIC_BASE_URL` |
| `CSP_MEDIA_GATEWAY_TOKEN` (origin/local) | existing `PROXMOX_HOME_MEDIA_API_TOKEN` |
| `CSP_MEDIA_GATEWAY_BUCKET` (origin/local) | `CREATIVE_STUDIO_PRO_MEDIA_GATEWAY_BUCKET` |

Reference uploads, attachments and generated Prep sheets use the existing RustFS
image pipeline. Character and location working sheets are PNG, downscaled to a
maximum long edge of 2048px without upscaling. Imported/generated source versions
remain intact. The optional existing-sheet migration keeps SHA-256-verified
backups under `files/prep/originals/` and updates only the working file and its
cache version: `bun scripts/normalize-reference-sheets.ts <project-id> <origin-url>`.
Run it before thumbnail warming for an existing project. For maintenance, capture
identities first with `bun scripts/snapshot-reference-sheets.ts <origin-url>`,
stop the hosted writer, then pass each saved JSON path as the normalizer's third
argument in a one-off container with the same data mount and private environment.
The normalizer also backs up Prep metadata before changing working-file pointers.

The existing RustFS Sharp `/process-image` service keeps the same layout as
Pindeck: `media-uploads/YYYY/MM_DD/<content-sha256>/original/`, `preview/`,
`low/` (320px WebP), and `high/` (1280px and 1920px WebP). Originals retain
their bytes. New versions use new content keys, never overwrite another project's
images, and do not change source take selections or Review Room ownership.

Compact views request `?variant=small|medium|large` through the authenticated
Studio file/reference route. Full-size preview and generation URLs stay original.
Existing references backfill on the first variant request. Manifests and downloaded
variants are a disposable cache beside the project root in `reference-variants/`;
the cache checks source size/mtime and shares in-flight conversions. A service
outage keeps an import but leaves variants pending for a later read to retry.
Local instances without gateway configuration retain original-image behavior.

To warm an existing project's current sheets, run inside the configured Studio
container: `bun scripts/warm-reference-thumbnails.ts <project-id> <origin-url>`.
Use that container's internal listener as the origin URL. This reads reference
files and prepares the disposable cache; it does not edit the project or its Prep
selections. The script reports original and medium-thumbnail byte totals.

Build an exact commit with `infra/studio/Dockerfile`; exclude secrets and data.
Do not set `CSP_PUBLIC_SITE=1` on the origin (it turns the app into the read-only watch site). Local behavior is
unchanged when `CSP_REQUIRE_GATEWAY` is unset: a local copy has no sign-in.

App VM owns `/opt/creative-studio-pro/compose.yaml`, mode-600 `private.env`, and
the dedicated `data/` bind mount. Compose project `creative-studio-pro` binds
loopback port 18110. The Caddy edge routes the origin to that listener. This is
a Compose-owned Docker workload, visible through the existing Hawser environment;
do not call it a Dockhand Internal stack until it has been explicitly adopted.
The healthcheck expects anonymous API denial, not an unprotected library.

Before activation, verify copied file SHA-256, project version, Prep selections,
anonymous origin read/write denial, custom-domain sign-in, authenticated reads,
a reversible write and a real browser session. Stop the hosted writer before
restoring data; never overwrite a newer hosted ledger with a workstation copy.
Roll back the image without replacing its persistent data volume.

## Releasing

A push to `main` releases the app (`.github/workflows/deploy-app-vm.yml`). The job
runs on this repository's own runner on the App VM (label `creative-studio-pro-production`, environment
`production-app-vm`, `main` only), so no credential is stored in GitHub. It archives the exact commit into
`/opt/creative-studio-pro/releases/` and runs `scripts/release-on-vm.sh`, which matches the checksum, builds the
image, keeps the running image as `rollback-<its commit>`, switches `:production`, and checks health, an anonymous
401 from the origin, and the signed-out domain (API 401, a page 302 to the app's `/sign-in`). If a check fails it puts the
previous image back and the run fails, red in GitHub's Actions tab. It never touches `data/`. Pushing to `main` is
on the operator's word, every time.

By hand (the runner is down, or a re-release), on the operator's word:

```bash
scripts/release-studio.sh <commit>
```

The commit must be on `origin/main`. It copies the archive over Tailscale SSH (`gordo@app-vm`; override with
`CSP_RELEASE_HOST`) and runs that commit's own `release-on-vm.sh` there. Tailscale SSH often asks for an
additional check first (about every 12 hours); the script then stops with "cannot reach … nothing was released":
run `ssh gordo@app-vm true`, open the link it prints, approve, and run it again. Read the script's own exit code,
not a piped one: `… | tail` hides a failed release. A commit that is already the production image is a no-op.

Roll back by hand: `sudo docker tag creative-studio-pro:rollback-<commit> creative-studio-pro:production && sudo
docker compose up -d` in `/opt/creative-studio-pro`.

Afterwards: check the change in a signed-in browser on the custom domain, then record the release in
`proxmox-home/docs/creative-studio-pro-hosting.md` (pull that repo first).

Provider errors the origin answers with 502 reach the browser as the edge's own
HTML page, not the app's JSON; a screen that calls such a route must cope with
an answer that is not JSON.

## Higgsfield

The image carries the Higgsfield CLI, pinned and checksum-verified (`infra/studio/Dockerfile`, stage `higgsfield`;
bump the version and both checksums from the release's `checksums.txt` together). The app reaches Higgsfield only
through it (`src/lib/server/higgsfield.ts`).

**Renders are off.** Nothing renders on Higgsfield without Unlimited, and credit-paid jobs are forbidden even after a
yes. No route the app can call submits with Unlimited on (#127, 2026-12-02): the CLI has no such param, and Higgsfield's
MCP server, which takes `use_unlim`, answers "Unlimited generations aren't available on this account" for every model
the app uses. So the real CLI runner refuses `generate create` and anything else that could spend, before the CLI
starts (`RENDERS_OFF`); price quotes, job reads, uploads and project filing still work. The render queue lists
Higgsfield as ready with the account, plan and that note. Render from the Higgsfield web app with Unlimited on.

**Sign-in.** It is not in the image or in git. `compose.yaml` mounts `/opt/creative-studio-pro/higgsfield/` (owner
`gordo`, uid 1000 like the container's `bun`, mode 700) at `/home/bun/.config/higgsfield`; it holds
`credentials.json` (mode 600) and `config.json` (the workspace id). The access token lasts 24 hours; the CLI refreshes
it by itself on the next call and rewrites `credentials.json`, so the folder must stay writable. It survives
restarts and releases because it is a bind mount. The VM has its own login, never a copy of a workstation's: two
machines sharing one refresh token can sign each other out.

When the render queue says "needs signing in again", sign in on a workstation into a separate folder (`auth login`
opens a browser there), check the account, copy it to the VM and remove the local copy:

```bash
d=$(mktemp -d) && cp ~/.config/higgsfield/config.json "$d/"
HIGGSFIELD_CREDENTIALS_PATH="$d/credentials.json" HIGGSFIELD_CONFIG_PATH="$d/config.json" higgsfield auth login
HIGGSFIELD_CREDENTIALS_PATH="$d/credentials.json" HIGGSFIELD_CONFIG_PATH="$d/config.json" higgsfield account status
ssh gordo@app-vm 'install -d -m 700 /opt/creative-studio-pro/higgsfield'
scp "$d/credentials.json" "$d/config.json" gordo@app-vm:/opt/creative-studio-pro/higgsfield/
ssh gordo@app-vm 'chmod 600 /opt/creative-studio-pro/higgsfield/*.json'
rm -rf "$d"
```

`account status` must show the operator's own Ultra account (the API names its plan `secret`); if it shows any other
account, sign in again. Check from the VM: `sudo docker exec creative-studio-pro higgsfield account status`. Only
`account`, `generate cost`, `model` and `get` are ever run by hand; never `generate create`.

## Suno

The Score step (Cut → Sound) reaches Suno through Suno's MCP server (`https://api.suno.com/mcp`) as an MCP client
signed in with the operator's Premier account (ADR 0018, #130; `src/lib/server/suno.ts`). Suno's developer API has
no generation plan on the account yet, so there is no API key and no env variable.

**Connect Suno.** The Score line says "Suno is not connected" until the first sign-in. **Connect Suno** registers the
app with Suno (dynamic client registration, a public client with PKCE S256), opens Suno's sign-in in a new tab, and
Suno sends the browser back to `/api/suno/callback` on the same origin, which finishes it. The callback sits behind
the studio sign-in like every route. The line then shows the account, plan and credits (`account-me` and
`account-usage`, both read only), and **Refresh** reads them again. The sign-in asks for
`api:v0 profile:read library:read offline_access credits:spend download` (`create:read` is not a Suno scope). A
sign-in made before Score 2 (#131) has no spending scopes: the line says "connect again to allow score requests" and
offers **Connect again**, which the operator does once. The app reads with `account-me`, `account-usage`,
`audio-retrieve` and `library-list` only; its two spends each have their own method (below), and every other tool
is refused before it is sent.

**Score takes (#131).** Cut → Sound → **Score takes** opens the Score panel for the cut on screen (it need not be
locked). **Write with GHOSTSUNO** fills Title, Styles, Lyrics (instrumental section tags) and Exclude from the cut
(`score-prompt.ts`, the Agent model, no Suno credits); the operator edits them. The panel reads the live `audio-create`
schema and the account (spending nothing) and shows what will be sent and what cannot be, in plain words: Exclude
needs the plan's advanced controls, the length is the cut's (Suno takes 15–360 s; a soft target, so the song ends on
an outro), the model is the plan's default. The button shows the price, **Ask Suno · 2 takes · 10 credits**:
suno.com's standard price for one request, since Suno's tools give no quote and no dry run for songs. Only a click
sends it (`audio-create`, one request, two songs, its idempotency key kept for a retry); the request records the
credits before and after, so the real charge shows on it. The page then asks after both songs every 5 s
(`audio-retrieve`), downloads each finished one (`audio-download` without `confirm`, which spends nothing), keeps it
in the studio store under a `stored/` key and gives it the beat grid every attached song gets. If Suno answers that a
file needs a download credit, that take waits with its own priced button (**Download · 1 download credit**,
`confirm: true`). The latest request and its takes are kept on the project (`production.score_request`,
`set_score_request`); picking one is Score 3 (#132).

**Where the sign-in lives.** One file, `suno.json` (the registered client, the tokens, a sign-in in progress), in
`~/.config/suno` (mode 700, file 600). On the App VM `compose.yaml` mounts `/opt/creative-studio-pro/suno/` (owner
`gordo`, uid 1000 like the container's `bun`, mode 700) at `/home/bun/.config/suno`, so the sign-in survives restarts
and releases and is never in git or the image. Create the folder once, before the first release that mounts it,
and add the mount to the VM's own `compose.yaml`:

```bash
ssh gordo@app-vm 'install -d -m 700 /opt/creative-studio-pro/suno'
```

The app refreshes the access token by itself when Suno says it has expired and rewrites `suno.json`, so the folder
must stay writable. A client is registered per origin (`http://localhost:<port>` and studio.v1su4.com each get their
own), and the VM's sign-in is its own: never copy a workstation's `suno.json` to it.

**"Suno needs signing in again"** means Suno refused the refresh (revoked, or unused too long). The tokens are dropped
and the line offers **Sign in again**, which is the same Connect. Any other error leaves the sign-in alone. One
sign-in step runs at a time, so two reads never spend the same refresh token. A sign-in not finished within 15
minutes is dropped; a new Connect keeps the working sign-in until the new one lands.

**Tool schemas.** `bun scripts/suno-capture-tools.ts` (after Connect on a workstation) saves the live tool list into
`tests/fixtures/suno/tools.json`, the handle from `account-me` into `account-me.json` and the `account-usage`
answer into `account-usage.json`, and the newest library song as `audio-retrieve` answers it into
`score/audio-retrieve-complete.json`, all with placeholders; it calls only `initialize`, `tools/list`, `account-me`,
`account-usage`, `library-list` (one song) and `audio-retrieve`. Check them for personal details before committing.
`tests/fixtures/suno/score/README.md` says which score replies are still to be captured from the first live request.

## Project data is separate from a code release

The hosted App VM store is authoritative for production work. Git branches,
commits and releases carry application code, not the ignored workstation
`data/projects/` directory. A local dev session writes a separate ledger and media
tree; it does not synchronize those changes to the hosted store. Use the hosted
app for production story, Board, shot, take and cut edits. Local development must
use disposable fixtures unless a specific local project workflow is requested.

Never report local creative work as available in production based on a Git push.
Before closing work that changes project content, compare the actual hosted
project ID, story revision, cards, assets, cuts and media availability with the
intended result, then open the public app and verify the story, populated Board
and real clip playback. A deployment check alone does not pass this gate.

For existing workstation-only work, compare ledger ancestry and hosted changes
first. Back up both stores; stop the hosted writer for activation. Copy and verify
each referenced media file before appending the reconciled project snapshot to
the hosted ledger. Refuse differing destination bytes or a changed target ledger.
Preserve hosted Prep and other independent files rather than replacing the whole
project directory. Keep the original local ledger and a migration receipt for
recovery. Preserve source-project media, picks, cuts and Review Room IDs.

On 2026-11-18, TR105's local version 60 was reconciled into hosted version 61:
story v2.3, 25 approved moments, 146 cards (including 61 retired planned cards),
85 video assets and five cuts. All 85 missing files (118,082,264 bytes) were
SHA-256 verified and their hosted HTTP media reads passed. The existing hosted
ledger was retained and the new snapshot appended; hosted Prep was unchanged.
The pre-migration backup and receipt are under the origin data directory at
`migration-backups/tr105-2026-11-18T21-45-33.225Z/`. The older hosted version 19
contained no cards or assets and the v2.1 story; it was not the current local work.

TR105 is `01a1df26-166b-7701-b799-3b43c3d1d318`; its Review Room root is
`kh7ayapj8a971qb8bb52m063798jbqs7` under Blood Rush. Preserve TR100's shots,
picks and cuts. Shot creation follows moment review, breakdown and board creation,
then Review Room folder sync. Deployment does not approve moments or generate media.

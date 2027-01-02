# Users and storage

## Library schema

Each user gets an isolated, in-memory SQLite database. Every store validates
writes against shared `@ephemera/core` Zod schemas. See the
[data table](PRODUCT.md#what-persists-and-what-vanishes) for what belongs in
the library versus tab memory.

| Table / Domain | Rules and invariants |
|---|---|
| Characters, personas, presets | Character bindings select personas. A null Author's Note reads as the default note. Prompt and sampler presets are independent. |
| Character list | Reads denormalized columns saved alongside the card (name, nickname, creator, tags, `pitch` via core `cardPitch`), never parsing the full card. Active story previews compute in one query via `latestStory` over characters with memory enabled. |
| `lorebooks`, `character_lorebooks` | Uses the embedded lorebook schema and limits; mirrors names and refreshes entry counts on write and open. Links append transactionally (up to 8 per character); relinking is idempotent, unlinking preserves order, deletion cascades, and character duplication copies links. |
| `events` | Up to 200 definitions. Unresolved character IDs match nothing. Firing history lives in tab memory between requests and is processed transiently by the server during generation. |
| `memory_notebooks`, `memories` | One notebook and up to 2,000 episodes or chapters per character. PATCH preserves omitted top-level properties (`enabled`, `notebook`, `opening`), while supplying `notebook` replaces the entire notebook object (`situation`, `relationships`, `facts`, `threads`, and `cast`, which defaults to `[]` if omitted and would erase saved cast lines). `opening` allows up to 600 chars. Stores sequence, title, summary, cues, covered turn count, chapter link, and pin flag; never source turns, chat IDs, or span IDs. |
| `albums`, `pictures` | An `albums` row is created only after the switch is toggled (missing row means enabled). Each picture stores character ID (cascade), memory ID (`SET NULL` on forget), kind, portrait subject name, caption, dimensions, and two encrypted file IDs. No columns exist for prompts, sources, turns, messages, or chat IDs. Captions check revision; linking a picture to a memory of the same character does not. |
| `cast_sheets` | One per character storing card fingerprint, up to 8 fixed anchors, revision, and cached greeting openings (cleared whenever the sheet is rewritten). Cascades with the character. |
| `figure_profiles` | One per character with appearance hash, revision and up to 8 subject profiles. Each stores the fit version, stable seed, sparse extraction, resolved anatomy and user edits. An optional [portrait fit](FIGURE.md#local-portrait-fitting) stores 170 weights, age at fitting, portrait version, source key for multiple views and selected appearance measurements. Excludes current story changes, chat content, image pixels and mesh or hair buffers. Cascades with the character. |
| `custom_palettes` | Up to 3 slots (name, base palette, light/dark colours, manual roles). Deleting the active palette atomically falls back to its base or Tokyo Night. |
| `workflows` | Up to 24 user workflows with ASCII case-insensitive unique names. Stores image family, finalized API graph with `{{prompt}}`, node count, and revision. Deleting the active workflow atomically restores the server default. |
| Settings | One row per user. Deleted references clear automatically. `memoryOpening` defaults to true and `castFrequency` to `every` (also `paired`, `off`). A null cast model or effort inherits memory's choice. A null `figureModel` or `figureReasoning` inherits the corresponding cast choice. A null image prompt model uses the screen default. |
| Portraits | One owner per row. A character portrait painted by Ephemera carries `origin` (workflow ID, model family, image model files; never a prompt); every replacement rewrites it, an image from elsewhere clears it, and duplicating a character copies it. The ID is a plain string, so deleting the workflow keeps the record. Dimensions, version, thumbnail, and encrypted PNG and medium WebP file references update transactionally with the owner. Encrypted files flush to disk before any database snapshot referencing them. |

### Optimistic concurrency and migrations

Characters, personas, presets, lorebooks, events, notebooks, memories,
figure profiles, and workflows increment `revision` on every update, checked
and written in one transaction. A stale PATCH with no actual changes succeeds as a no-op; other
conflicts return HTTP 409 with the current revision so the UI can offer Reload
or Keep mine. After a lost save response, retry that edit alone before new
edits to recover the revision.

Run `bun run db:generate` at the repository root to generate Drizzle
migrations (the script runs `drizzle-kit` in a temporary directory). When
opening a database, Ephemera disables foreign keys during Drizzle's migration
transaction so table rebuilds do not cascade deletes, runs
`PRAGMA foreign_key_check`, and then re-enables foreign keys. Migrations must
not rely on cascade triggers.

## Identity and storage lifecycle

### Identity and admission

In shared deployments, the trusted authentication proxy handles login and
injects `X-Ephemera-Proxy-Key` and `Remote-User` (matching
`^[a-z0-9][a-z0-9._-]{0,63}$` in `identity.ts`). `boundary.ts` rejects invalid
credentials, invalid usernames, or unsafe `Origin` headers with HTTP 403
(using one uniform body), mismatched or missing user bindings with 412, and
unsupported content types with 415. Refused requests never open a user
instance.

The optional `EPHEMERA_INTEGRATION_KEY` grants access only to
`POST /api/creator/card/from-image`. `GET /api/health` requires only the proxy
key and opens no user database.

### Per-user instances

`withUser` (`apps/server/src/user.ts`) attaches the caller's instance from
`apps/server/src/persistence/instances.ts` to the Hono context so routes touch
only that user's stores. A user's first admitted request creates
`<dataDir>/users/<username>/` (mode `0700`, verified as a direct child of
`users/`) and seeds default presets, settings (using `EPHEMERA_DEFAULT_MODEL`
when set), and the starter character PNG from `apps/server/src/starter/`
unless `EPHEMERA_STARTER_CHARACTER=off`. Existing databases never re-seed the
starter character, so deleting her is permanent.

Token calibration and in-flight memory or cast jobs stay scoped to each user
instance. Once per minute, the registry checks for disk-backed instances idle
for at least 10 minutes and unloads them after a successful flush if no
requests or streams are active. Streamed routes call `markStreaming`
(`streams.ts`) so the instance stays alive until both the response and
underlying work finish; broken client streams abort immediately rather than
pinning an instance open.

### Idempotent creates and imports

Lorebook library New and Copy (`lorebooks/LibraryScreen.tsx`), prompt and
sampler preset New (`presets/List.tsx`), and New lorebook on a character's
`LinkedBooks` (`lorebook/LinkedBooks.tsx`) use `creations()`
(`apps/web/src/sheet/creation.ts`) to hold a client-generated UUID and payload
snapshot in screen memory. Retrying an uncertain request reuses the same ID
and payload, and concurrent double-clicks are suppressed. Definite 400 and 413
refusals release the snapshot so the next attempt reads fresh input with a new
ID. `LinkedBooks` holds the snapshot until both book creation and linking
succeed. By contrast, entity duplicate endpoints generate fresh server UUIDs
on each request, so retrying an uncertain duplicate can create another copy.

File imports (cards, lorebooks, presets) also use client-generated IDs. For
files within the upload limit, `app/importing.ts` caches those IDs by import
kind and file SHA-256 until the server returns success, 413, or a known 422
refusal, preventing duplicate imports on retry.

### Encryption at rest

Each user's `bun:sqlite` database lives in memory and saves as a single
AES-256-GCM encrypted snapshot at
`<dataDir>/users/<username>/ephemera.sqlite.enc` (mode `0600`) through
`apps/server/src/persistence/encrypted-file.ts` (the only module that writes
user files).

Full portrait PNGs, medium portrait WebPs, and both WebP renditions of album
pictures (`toKeptPicture` in `images.ts`: full-size quality-95 WebP plus a
preview covering `ALBUM_PREVIEW`, encoded up to two at a time globally) live
as separate encrypted files in `users/<username>/portraits/<uuid>.enc` (mode
`0600` in a `0700` directory) so database flushes stay small. Missing medium
portrait files derive on demand from their PNG (up to two at a time).

Every encrypted write derives a fresh key via HKDF-SHA256 from
`EPHEMERA_DATA_KEY` (32 bytes / 64 hex chars), a random salt, and format plus
username info, with a random nonce. The header, username, and (for image
files) `portrait:<id>` are bound as AAD, blocking cross-user file swaps,
renames, or tampering. Writes sync to a temp file in the same directory,
rename atomically, and sync the directory where supported (Windows skips
directory sync and retries busy renames for about 2 seconds). Failed file
syncs are fatal.

Every SQLite connection sets `PRAGMA temp_store = MEMORY` before running
queries or migrations so temporary tables and sorts stay in RAM. New user
databases deserialize a shared migrated empty template and enable
`PRAGMA foreign_keys = ON`. Unreadable databases stop startup verification; if
a database becomes unreadable later, requests return 500 (logging only error
class) while leaving the file untouched. Losing `EPHEMERA_DATA_KEY` makes all
user data permanently unrecoverable.

### Durability and shutdown

Every mutating HTTP request flushes its encrypted changes before completing.
Streams flush on completion (or once background work finishes after client
disconnect). Flushes per user are serialized and coalesced; flush errors
return 500 on regular routes or error closing streams while leaving the
instance marked dirty.

New image files write to disk before the database snapshot that references
them; orphaned image files are deleted only after the new snapshot is durable.
Orderly shutdown waits (within the drain deadline) for in-flight responses and
album image encoding, then flushes and closes all instances.

### Startup verification and upgrades

Before listening, `persistence/verification.ts` decrypts every existing user
database in memory, applies SQL migrations and synchronous native-data
upgrades (`PRAGMA user_version`, currently native version 8), runs foreign-key
and SQLite integrity checks, and atomically writes back each changed snapshot
inside the per-user loop. Each database upgrades sequentially from version 0
to 8 inside its own transaction, rolling back that database on error. Startup
aborts if any user database fails verification or fails to write; earlier user
databases already written remain upgraded, so rolling back after a partial
upgrade requires restoring the pre-deploy snapshot. Portrait files are checked
for presence only (missing files log a count warning without stopping startup;
missing full images return 404 while thumbnails still work, and missing medium
renditions rebuild from PNG or serve the thumbnail).

Upgrade steps:

- 0 to 1 converts legacy SillyTavern macro aliases in evaluated fields.
- 1 to 2 folds legacy card fields (`personality`, `scenario`,
  `example_dialogue`, `system_prompt`, `post_history_instructions`) into the
  description (`foldLegacyCard`) and retires legacy preset blocks and
  character-override settings (`retireLegacyPresetBlocks`, migration 0027).
- 2 to 3 populates the `pitch` column (migration 0033) from creator notes
  without bumping revisions or timestamps.
- 3 to 4 splits legacy combined body and fetish/taboo cast fields into
  separate fields (`upgradeCastLine`, `upgradeCastEntries` in core
  `cast/upgrade.ts`) across notebooks and cast sheets, clearing old cached
  greeting openings.
- 4 to 5 bumps the version alone so older server builds refuse libraries with
  album tables rather than deleting album files as orphans.
- 5 to 6 clears portrait fits and cached facial traits on subjects below
  fit version 4. It drops the old ambiguous model default of no beard.
  Source portraits, body measurements, seeds, explicit beard styles and
  manual edits stay intact. Each changed profile gains one revision here.
  The [next eligible visit](FIGURE.md#from-words-to-numbers) saves the
  new fit separately. Reconstruct from the portrait to match it again.
- 6 to 7 marks extracted subjects below fit version 5 (`nipplesPending`) so
  their next eligible visit runs a one-time 10-shape nipple and areola pass
  while keeping saved body measurements, facial fits, portraits, seeds and
  manual edits intact. Each changed profile gains one revision here.
- 7 to 8 removes every saved `portraitFace`, including multi-view fits and
  their sampled colours and details. Only profiles with matches gain a
  revision, once per character. Portrait images, readings, seeds and manual
  edits stay intact. The [next eligible visit](FIGURE.md#from-words-to-numbers)
  saves fit version 16 with the new generated head.

### HTTP caching

Every app response sends `Cache-Control: no-store, no-transform` except
versioned character and persona portraits
(`GET /api/{characters|personas}/:id/portrait/image?size=…&v=…`), which send
`private, no-cache, no-transform` with an `ETag` bound to username, entity,
version, and size so the browser revalidates before displaying. Album pictures
(`GET /api/album/pictures/:id/image?size=preview|full`) are chat artifacts and
always send `no-store`. Local gateway responses are `no-store`, and Bun's
pre-handler 413 body-size refusal sends no application cache headers.

## Sign-in expiry

All API calls (including chat streams) go through `apiFetch`
(`apps/web/src/api.ts`) with `redirect: "manual"`. Because Ephemera's API
never emits HTTP 401 or redirects, an `opaqueredirect` or 401 signals an
expired proxy session.

The sign-in manager (`apps/web/src/signin/`) keeps auth state in tab memory,
listens on a `BroadcastChannel` while signed out, and opens `/auth/renewed` in
a separate `noopener` window when you click Sign in. After login, the proxy
returns that window to `/auth/renewed`, whose script broadcasts
`{ type: "renewed", user }` and closes itself. On renewal, pending work
resumes in two stages: first autosave flushes held edits, resends retryable
settings, and refetches failed queries; then the chat store runs any pending
generation once saves complete (the renewal banner waits up to 15 seconds,
though generation still waits for saves to settle).

To keep chats intact if a session expires before visiting another screen,
`app/preload.ts` preloads route and chat bundles after first paint (when idle
or after 2 seconds). If a lazy route import fails (`app/router-package.ts`),
the app displays an inline recovery screen (Back to the story or Reload and
end the chat) without auto-reloading. Ordinary export clicks
(`signin/download.ts`) flush pending edits, verify the session, and preflight
the file before triggering a separate browser download so obvious session
failures stay inline (if the proxy session expires between preflight and the
download request, the browser can still follow a sign-in redirect). On iPhone and iPad the
file goes to the [share sheet](WEB.md#iphone) without navigating. Modified
and middle clicks keep default browser behavior.

### Cross-user tab binding

The server stamps `data-user` onto the HTML shell. The tab reads it once
(`apps/web/src/signin/identity.ts`) and sends `X-Ephemera-User` on every API
call. The auth boundary rejects mismatches (or missing `X-Ephemera-User` on
unsafe proxy requests) with HTTP 412 `identity_mismatch` before running any
route handler. Safe methods and Atelier's integration route do not require the
header. If renewal returns a different username or triggers 412, the tab drops
all state, hides the page, and reloads as the new user.

## UI settings

The root route loads settings before rendering, while still accepting changes
if the initial load fails (overlaying local edits once the server responds).
Changes apply optimistically and serialize through one mutation. JSON bodies
up to 60,000 bytes use fetch `keepalive` to help finish saves across page
unload; larger writes use standard fetch.

The 3D viewer opens with `figureMotion` and `figureView`. New and upgraded
accounts start with `idle` and a null view (automatic framing). Only the
controls in Settings change these defaults. `chatView` (`portrait`, `both` or
`figure`) says what a chat shows of its character; accounts start with
`portrait`.

Each chat turn preserves the persona active when it was sent. Chat reads the
active model, sampler, and persona at send time; art reads the image prompt
model at batch or picture start. Selecting a sampler applies its bound model
(if any) and clears the tab-local reasoning override
(`chat/reasoning-override.ts`). Session uses `WorkflowSelect` for
`comfyuiWorkflow`.

On HTML responses, `HTMLRewriter` injects non-default `data-theme` and
`data-palette` attributes and links `/api/palettes.css?v=<latest save>` when
custom palettes exist, preventing a flash of the wrong theme without inline
styles or browser storage. Because saved settings are shared across a user's
tabs, [browser tests](ARCHITECTURE.md#tests) use a fresh username per
test.

# Users and storage

## Library schema

Each user has an in-memory SQLite database. Entity stores validate writes
against core schemas. See the [data table](PRODUCT.md#what-persists-and-what-vanishes)
for the boundary between library and chat.

| Records | Invariants |
|---|---|
| Characters, personas and presets | Character bindings select personas. A null Author’s Note reads as the default. Prompt and sampler presets are independent |
| Character list | Reads columns written with the card, never the card: name, nickname, creator, tags and `pitch` (core `cardPitch`). The story to continue is derived on read, for all characters in one query without summaries: core `latestStory` over the memories of those whose memory is on |
| `lorebooks`, `character_lorebooks` | Embedded schema and limits. Mirror names and refresh stored counts on write and open. Append links transactionally, at most eight per character. Relinking is idempotent. Unlink preserves other positions, deletion cascades and duplication copies links |
| `events` | Up to 200 definitions. Unresolved character IDs match nothing. Firing history stays in the tab |
| `memory_notebooks`, `memories` | One notebook and up to 2,000 episodes or chapters per character. PATCH replaces a supplied notebook or opening (600 characters) and preserves omitted fields. Sequence, title, summary, cues, covered count, chapter membership and pins persist. No source turns, chat or span IDs |
| `albums`, `pictures` | A row in `albums` only once the switch was moved; without one the album is on. A picture names its character (cascade), its memory (set null when that is forgotten), its kind, a portrait's person, caption, size and two file ids. No prompt, source, turn, message or chat id has a column. Captions take a revision; filing under a memory of the same character does not |
| `cast_sheets` | One per character with card fingerprint, up to eight fixed records and revision, and one opening per greeting of the card, emptied by every sheet write. Memory and sheet rows cascade with the character |
| `custom_palettes` | Three slots with name, base, colours by scheme and manual roles. Deleting the selection restores its base or Tokyo Night atomically |
| `workflows` | Up to 24 ASCII case-insensitively unique names. Store image family, finalized API template with `{{prompt}}`, node count and revision. Deleting the selection restores the default atomically |
| Settings | One row. Deleted references clear. `memoryOpening` defaults true. `castFrequency` defaults to `every` for new and existing rows. Other values are `paired` and `off`. A null cast model or effort inherits memory’s choice. A null image prompt model uses the surface default |
| Portraits | Exactly one owner per row. Dimensions, version, thumbnail and encrypted PNG and medium WebP file references change transactionally with the owner. Flush files before snapshots that name them |

Characters, personas, presets, lorebooks, events, notebooks, memories and
workflows increment `revision` on update. Compare and write in one transaction.
A stale PATCH that changes nothing succeeds without writing. Other conflicts
return 409 and the current revision. Reload or Keep mine resolves a conflict.
After a lost response, retry that save alone before newer edits to recover
the revision.

Run `bun run db:generate` at the root. The wrapper runs drizzle-kit in a
temporary directory. At database open, disable foreign keys before Drizzle’s
migration transaction to prevent table rebuilds cascading. Run
`PRAGMA foreign_key_check` before restoring enforcement. Migrations cannot
rely on cascades.

## Identity and storage lifecycle

**Identity.** The trusted proxy controls admission and supplies the proxy key
and `Remote-User`. The username must match `^[a-z0-9][a-z0-9._-]{0,63}$`
(`identity.ts`). `boundary.ts` returns 403 for an invalid credential, username
or unsafe origin (with the same body for every refusal), 412 for a missing required or mismatched user binding, and
415 for an unsupported media type. These refusals open no instance. The
optional integration key admits only `POST /api/creator/card/from-image`.
`GET /api/health` requires the proxy key alone and opens no instance.

**Instances.** `withUser` (`apps/server/src/user.ts`) gives every route the
requester's instance from the registry
(`apps/server/src/persistence/instances.ts`) through the Hono context, so a
route reaches only that user's stores. A user's first admitted request
creates `<dataDir>/users/<username>/` (0700, and `users/` itself when it is
the first user), asserted a direct child of `users/`, and seeds what a fresh
install gets. A new settings row starts with `EPHEMERA_DEFAULT_MODEL` as its
reply model when set; an existing row keeps its own. A database created that way also gets the starter character,
the native card PNG in `apps/server/src/starter/`, which `index.ts` reads
once at startup through the import reader (`starter.ts`); a database that
already exists never does, so a deleted starter stays deleted.
`EPHEMERA_STARTER_CHARACTER=off` starts new libraries without the example
character (presets and settings are still seeded), as e2e does for its
per-test users. Generation calibration and in-flight memory and cast
work are scoped to the user's instance. Once a minute the registry checks
disk-backed instances idle for at least ten minutes. It drops one only after
a successful flush if it has no request or stream in flight and stayed idle. A route marks a streamed response
(`markStreaming`, `streams.ts`) with the work it answers, and `withUser`
keeps the instance in use until the stream ends and that work settled. A
stream that breaks off ends its response at once, so a client that stopped
reading does not keep the instance in use.

**Creation retries.** Library New and Copy, prompt and sampler preset New,
and New lorebook on a character's LinkedBooks hold a client-chosen id and
payload snapshot per intent in the owning screen's memory
(`apps/web/src/sheet/creation.ts`). An unacknowledged attempt sends the same
id and payload again, and an attempt already in flight suppresses another.
A library create the server refused as invalid or too large (400, 413)
stored nothing, so it releases its snapshot and the retry reads the source
again under a new id; a thrown request, a sign-in or any other status stays
uncertain and keeps it. LinkedBooks holds them until both creation and
linking are acknowledged, so retrying a failed link never creates a second
book; once the owner has linked the held book from the picker, that intent
is complete and the next New releases it for a new book. None survives the
screen unmounting.

Card, lorebook and preset imports use client-chosen ids. For files the tab can
hash within the upload limit, `app/importing.ts` retains those ids by import
kind and SHA-256 digest until it parses a success, receives 413 or recognizes
a 422 refusal. Retrying an uncertain import reuses its ids.

**Encryption at rest.** A user's database is an in-memory `bun:sqlite`
database, stored as `<dataDir>/users/<username>/ephemera.sqlite.enc` (0600):
its serialized image under AES-256-GCM
(`apps/server/src/persistence/encrypted-file.ts`, the one module that writes
files). Each portrait's re-encoded PNG and its medium WebP are files of the
same format beside it, `users/<username>/portraits/<id>.enc` (0600 in a 0700
folder), each named by a UUID the server assigns and the portrait row holds
(`apps/server/src/persistence/portrait-files.ts`), so the database image
encrypted on every flush stays small. An album picture's two WebPs are files of
the same folder, format and rules, named by its row (`toKeptPicture` in
`images.ts`: quality 95 at the painted size, and a preview covering core's
`ALBUM_PREVIEW`; two encoded at a time across all users). A row stored without a medium file
derives it from the PNG on its first medium request and keeps it, two such
derivations at a time across all users. Every write derives its key with HKDF-SHA256 from
`EPHEMERA_DATA_KEY` (32 random bytes as 64 hex characters), a fresh salt and
an info that binds the format and the username, and uses a fresh nonce; the
header and the username are authenticated as additional data, and a
portrait file's id (`portrait:<id>`) as well, so a file copied into another
user's folder, renamed to another portrait, presented as the other kind, or
altered, does not open. The writer syncs a ciphertext temp file in the same
folder and renames it over the target. It syncs the folder where supported.
Windows skips directory sync and retries a busy rename for about two seconds.
A failed file sync is fatal. Ephemera writes only encrypted database and
portrait files. Every SQLite connection, including startup
verification copies, sets `PRAGMA temp_store = MEMORY` before queries
or migrations, so temporary tables and sort results stay in memory too.
New user databases deserialize a per-process migrated empty schema template
(holding schema metadata only, never user data) and set `PRAGMA temp_store = MEMORY`
and `PRAGMA foreign_keys = ON` before any query.
Large sorts consume memory within the container's limit. An unreadable user
database stops startup verification. If it becomes unreadable before a later
open, that user's request gets 500 with a class-only log and the file is
preserved. An unreadable portrait follows the missing-image rules below. Losing
`EPHEMERA_DATA_KEY` loses every user's data for good; backing it up is the
owner's job. Logs carry no username and nothing about the key.

**Durability.** The writes a request causes are flushed, encrypted, before
its response completes; a stream's are flushed at its end, or, when the
client goes away, once the work it answers settled. The image card stream flushes before its `result`, so
the result it names is on disk. Flushes for one user are serialized and
coalesced. If a flush fails, an ordinary request returns 500 and a closing
stream errors. The instance stays dirty for the next flush.
A new portrait's PNG and medium WebP wait in memory until the flush, which
first writes every waiting file a row names, then the database image, which
therefore names only written files. Only once that image is durable does it
delete every portrait file the image does not name and no write is waiting
for or writing, so a replaced or removed portrait, or a deleted owner's,
keeps its files until then. A crash leaves at most files no image names, which the
next collection deletes; deleting a file needs no folder sync for the same
reason. An
orderly stop waits for in-flight responses and for finished pictures still
being encoded for an album, within the drain deadline, then flushes and closes
every instance.

**Startup.** Before serving, `persistence/verification.ts` decrypts each user's
file in memory, applies generated SQL migrations and the synchronous native-data
upgrade, checks foreign keys and SQLite integrity, and atomically replaces every changed encrypted
snapshot through the existing writer. The application data version is SQLite
`user_version` (native version 5); even a version-only change is dirty. An older
database runs each step in turn (0 to 1 up to 4 to 5) inside one transaction, and
a conversion failure rolls back every row and version change. A failed encrypted write refuses
startup. Earlier users already written may remain upgraded if a later user fails;
the deployment snapshot is the downgrade recovery, and retry recognizes upgraded
files without rewriting them. Portrait presence is checked; missing files are
counted, not fatal. Verification skips a user folder with no first snapshot.
Unexpected entries produce a generic warning without the entry name. A database
integrity failure stops startup. On open, files no row names are collected; a missing full image
answers 404 while its stored thumbnail remains available, a missing medium is
rebuilt from the PNG on its next request, and a medium whose PNG is missing
too answers the thumbnail.

Legacy conversion preserves ids, links, settings references, sampler values,
portraits, notes and timestamps, advancing revisions only for changed entities.
Only the 0 to 1 step edits macro text, converting SillyTavern macro aliases in
fields the macro engine evaluates; macros that read removed card fields stay
as written and the engine resolves them empty. The 1 to 2 step folds each
card's personality, scenario, example dialogue, system prompt and post-history
instructions into its description (`foldLegacyCard`) and drops the prompt
presets' personality and scenario source blocks and their card-override flags
(`retireLegacyPresetBlocks`);
migration 0027 drops the two settings that preferred a card's prompts.
The 2 to 3 step fills the `pitch` column that migration 0033 adds, from each
card's creator notes; no card, revision or timestamp changes. The 3 to 4 step
gives the cast's one text for the body and its one for fetishes and taboos a
field each (`upgradeCastLine`, `upgradeCastEntries` in core's
`cast/upgrade.ts`), in the notebooks' cast lines and the cast sheets, whose
greetings' readings go with the old fields. It cuts a text where it names
another part of the body and loses no word of it but an "and" between two parts.
The 4 to 5 step changes no row: an earlier build would collect the album's files as
orphans, since no table it knows names them, so it refuses the library instead.
Wider saved text uses distinct stored-read schemas and stays visible for reduction;
public writes, file imports and native exports keep their bounds. Oversized exports
answer 413. A no-op event that becomes blank retains its identity and settings but
is disabled; public writes still require instructions.

**Caching.** Every app response is `no-store, no-transform` except a current
portrait, `GET /api/{characters|personas}/:id/portrait/image?size=…&v=…`,
which is `private, no-cache, no-transform` with an `ETag` derived from the
username, entity, version and size: the browser revalidates it on every use
and gets a 304 only for a matching validator from that user's current portrait.
The same URL resolves against each user's own store and returns 404 when their
portrait is absent. Album pictures
(`GET /api/album/pictures/:id/image?size=preview|full`) are no exception: they come
from chats, so they are `no-store` and no copy reaches the browser's disk. The local gateway's own responses are `no-store`, and Bun's
pre-handler size refusal carries no application cache headers (see
[browser retention](PRINCIPLES.md#browser)).

## Sign-in expiry

Every API request, the chat stream included, goes through one fetch owner
(`apiFetch` in `apps/web/src/api.ts`, the Hono client's `fetch`) with
`redirect: "manual"`. The proxy answers an expired session with a 302 to
the portal on every request, which a manual-redirect fetch sees as an
`opaqueredirect`; that, or a 401, marks the tab signed out. Ephemera's API
never answers either. The sign-in owner (`apps/web/src/signin/`) holds the
phase in tab memory, listens on a `BroadcastChannel` only while signed out,
and opens `/auth/renewed` with `noopener` when the owner chooses Sign in.
The portal returns that window to `/auth/renewed`, a second Vite entry served
by the server behind the boundary, whose same-origin script broadcasts
`{ type: "renewed", user }` and closes the window, omitting `user` only on an
unbound page. Only Ephemera's own answer
(a success or its JSON) to a request sent while signed out also proves the
session. On renewal each owner resumes once, in two
stages: first autosave flushes the edits it held, retryable, unsuperseded
settings changes are resent (queued together, plain fields and each reference
apart) and failed
queries refetch; then the chat store runs its one pending generation in
place, found by the id of the alternate it was for (a generation refused
before its stream started; nothing is generated while signed out), and only
once those saves have ended. The renewal notice waits up to 15 seconds.
Generation still waits for the saves after that deadline. Without a model it waits until one is chosen;
a send made before it runs leaves its reply as not sent, with a failed
reply's actions. Only a refusal of a request sent since the last
renewal began counts; an older one is stale and simply retried. Signed in
again, the preview and portraits load again. After first paint,
`app/preload.ts` attempts the route and chat chunks when idle or after two
seconds. `app/router-package.ts` remembers failed route imports for the page's
lifetime and shows the route error without reloading the chat. A failed screen
offers Back to the story when away from the story route, retaining the chat,
and Reload and end the chat, which uses the existing unload guard. Nothing
reloads automatically. An ordinary export click saves pending edits, checks
the session and preflights the file so failures stay inline. Only then does it
trigger the browser download, which could follow a sign-in redirect as a
navigation. Modified and middle clicks keep their browser behavior.

A sign-in may come back as another user. The server writes the requester's
username on the app shell's `<html>` as `data-user`; the tab reads it once
(`apps/web/src/signin/identity.ts`) and `apiFetch` sends it with every API
request as `X-Ephemera-User`. The boundary refuses a request whose bound
user differs from `Remote-User` with 412 `identity_mismatch` before any
route runs, so nothing of the previous user is read or written. The header
is required on every unsafe request under the proxy key, so a tab that
names no user never writes; it stays optional on safe methods, which
navigation and images cannot bind, and on Atelier's integration route. The tab
then drops its state, hides the page and reloads as the new user; unload
guards stay quiet, and no request goes out after that. The renewal window
posts its own `data-user`, and a renewal naming another user takes the same
path.

## UI settings

The root attempts to load settings before rendering. If loading fails,
the tab can still accept changes and overlay them on the eventual response.
Changes apply immediately and save in order through one mutation. UTF-8
JSON bodies up to 60,000 bytes request fetch `keepalive` so they can finish
after unload. Larger writes use ordinary fetch. Neither guarantees delivery.
Failures appear in Settings or above the content column.

Each turn keeps its original persona. Chat reads the current model, sampler
and persona at send time. Art reads the image prompt model at batch or
picture start. The inline sampler popup caps at 20rem within available
width. Choosing a sampler applies any model it names and clears the
tab-local effort in `chat/reasoning-override.ts`. Both generation and preview
read `reasoningEffort`. Changing it refreshes preview and supersedes the
sampler’s mismatch. Session uses `WorkflowSelect` for `comfyuiWorkflow`.
See [Chat](PRODUCT.md#chat) for control order and
[Settings](PRODUCT.md#settings) for the palette preview. Its example actions
and composer have no handlers or focusable controls.

`HTMLRewriter` adds nondefault `data-theme` and `data-palette` attributes to
the app and renewal pages. When custom palettes exist, it links
`/api/palettes.css?v=<latest save>` so they paint before script without inline
styles or browser storage. A user's saved settings are shared across their
tabs. [Browser tests](ARCHITECTURE.md#affected-tests) therefore use a fresh
identity per test.

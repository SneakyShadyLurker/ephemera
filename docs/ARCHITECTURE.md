# Architecture

- **Runtime** · [Topology](#topology) · [Repository layout](#repository-layout) · [Stack](#stack) · [UI settings](STORAGE.md#ui-settings)
- **Web** · [Presentation](WEB.md#presentation) · [Editors and navigation](WEB.md#editor-arrival-and-navigation) · [Chat layout](WEB.md#chat-layout) · [Browser baseline](#browser-baseline)
- **Models** · [Generation](GENERATION.md) · [Memory](MEMORY.md) · [Cast](CAST.md) · [Usage](#usage-accounting) · [Creation](CREATION.md#ai-card-creation-and-rework) · [Images](CREATION.md#image-workflows) · [Rework](CREATION.md#ai-rework)
- **Data** · [Users and storage](STORAGE.md#users-and-storage) · [Sign-in expiry](STORAGE.md#sign-in-expiry) · [Native files](#native-files) · [Retention matrix](#retention-matrix)
- **Operations** · [Development](#development) · [Tests](#affected-tests) · [Deployment checks](#deployment-checks) · [Deploy checklist](#deploy-checklist) · [Local gateway](#local-gateway)

## Topology

Shared installations use a trusted proxy. Image services are optional.

```
Browser (SPA, chat in memory)
  -> trusted authentication proxy, e.g. SWAG with Authelia (TLS, identity, proxy key)
  -> Ephemera container (Hono API + static SPA), published on the host's loopback
  -> OpenAI-compatible upstream, e.g. CLIProxyAPI
  -> model providers

Ephemera container, for AI card portraits and scene pictures only
  -> the ComfyUI address saved in Settings (a plain ComfyUI or Atelier's private worker)

Atelier's server, optional, for image-born cards only
  -> Ephemera's published port, with its own integration key
```

For one person on one computer, `./ephemera` runs the same server with the
[local gateway](#local-gateway) in the proxy’s place.

```
Browser on the same computer (http://localhost:8780)
  -> local gateway on 127.0.0.1 (identity, proxy key)
  -> Ephemera server on 127.0.0.1:8790
  -> OpenAI-compatible upstream
```

[Atelier](https://github.com/SneakyShadyLurker/atelier-studio) can provide
a private worker and send images to create cards. Plain ComfyUI supports
painting without Atelier. See [image workflows](CREATION.md#image-workflows).

## Repository layout

Bun workspace, strict TypeScript, ESM.

| Path | Owns |
|---|---|
| `packages/core` | Pure domain logic shared by server and web. Owns cards and imports, prompts, macros, lorebooks, token budgets, AI authoring, memory, cast and shared JSON responses (`src/responses.ts`). Callers provide I/O |
| `apps/server` | Hono API: persistence, model list, generation streaming, AI card creation and rework and the creation's ComfyUI client, memory calls, the cast keeper and cast sheet calls, auth boundary. Serves the built SPA in production. `src/persistence/` owns database and persisted user-file access; `drizzle/` holds its migrations |
| `apps/web` | React SPA: screens, design system, in-memory chat store, which folds remembered turns |
| `infra/docker` | The `@ephemera/infra` workspace: Dockerfile, Compose file, healthcheck and the container contract check |
| `e2e` | Playwright flows and the retention matrix, against a synthetic mock upstream and a mock ComfyUI |
| `scripts` | Workspace checks, dependency persistence audit and in-memory native card checks |
| `scripts/figure` | Rebuilds the [figure's](FIGURE.md#rebuilding-the-data) body model |
| `scripts/ephemera` | The `./ephemera` command: setup wizard, server management, updates of installed copies and the local gateway; `ephemera.cmd` and `install.ps1` at the root start it on Windows |
| `packages/core/test-fixtures/imports` | Synthetic foreign card import corpus |
| [Workflow fixtures](../packages/core/test-fixtures/workflows/README.md) | Paired ComfyUI exports, node definitions and import expectations |
| [Documentation](README.md) | Task index, product guides, architecture and operations |
| `data/` | Local development data directory (`EPHEMERA_DATA_DIR`), Git-ignored |

## Stack

Major versions are architectural choices; the workspace manifests declare
dependency ranges, `bun.lock` records their resolutions and
`infra/docker/Dockerfile` pins Bun.

| Layer | Choice | Purpose |
|---|---|---|
| Runtime | Bun 1.5 | Server runtime, package manager, scripts |
| Build | Vite 8, `@vitejs/plugin-react` 6 | Dev server with Fast Refresh, production build (target Chrome 130 / Safari 18.4), native React Compiler (`oxc-transform-react`, marked experimental upstream), build-time compiled `cn` tables and `.br`/`.gz` asset precompression |
| UI | React 19 with React Compiler | Components, native View Transitions, automatic memoization |
| Routing | TanStack Router | Typed screens. One lorebook editor serves `/characters/$id/lorebook` and `/lorebooks/$id`. The `entry` parameter selects an entry by index. Settings accepts a model ID in `window`, opens Model setup, scrolls to Context, focuses an available window or limit field and clears the parameter |
| Server data | TanStack Query 5 | Caches persistent entities and serializes [settings saves](STORAGE.md#ui-settings) |
| Chat state | Zustand 5 | In-memory tree without `persist`. `chat/store.ts` owns edits, deletion, greetings, usage and Clear. Generation, memory, cast and scene slices share types and pure helpers. The thread subscribes to IDs and turns read their own message so streaming updates stay local; visible-tab stream updates coalesce on a leading-edge 16 ms cadence and flush immediately on end or stop |
| Styling | Tailwind CSS 4 | CSS-first tokens, built-in and custom palettes, responsive layout |
| Components | shadcn/ui on Base UI | Locally owned primitives in `components/ui`. Use the shadcn CLI on demand |
| Chat UI | AI Elements, Streamdown, remark-breaks, remark-smartypants, micromark-extension-directive | Conversation scrolling, inert streaming Markdown, line breaks, typographic punctuation, highlight and thought directives |
| Motion | Native CSS, View Transitions, Motion 15 | Presence, gestures and layout |
| Type and art | Geist, Marcellus, Atkinson Hyperlegible Next, local SVG and WebP | Interface, display headings, story text, icons and engravings |
| Figure | three.js (WebGPU build) | A card's people [in 3D](FIGURE.md), in a chunk that loads when a figure is opened. Shape, tissue and hair are the app's own code |
| Tracked changes | jsdiff (`diff`) 10 | AI Rework's word diffs in the browser: bounded, whitespace-preserving word diffs (`diffWordsWithSpace`), with direct insert/delete or passage rendering when diffing is unnecessary or exceeds its bound; results are memoized and cleared with the review |
| Dates | dayjs with `utc`, `timezone`, `duration` and `relativeTime` | Date macros, UTC offsets and relative differences in `packages/core`; naive dates use the browser's zone, including DST. It reaches the browser in the shared API chunk |
| API | Hono 5 with `@hono/bun`, Zod 4 | Validated routes, streaming, typed RPC client, precompressed static SPA |
| LLM | AI SDK 7, `@ai-sdk/openai-compatible` | Streaming, abort, reasoning parts, provider quirks |
| Storage | `bun:sqlite`, Drizzle ORM, `node:crypto` | [Per-user in-memory database](STORAGE.md#library-schema), encrypted snapshots and portrait files |
| Cards | Own PNG chunk walker, own Zod schemas | Native character JSON uses a strict versioned envelope. Native PNG reads and writes one base64 `ephemera` text chunk. Import-only readers accept foreign V2/V3 `ccv3` then `chara` chunks. Native data takes precedence; duplicates, unsupported versions, mixed shapes and malformed native markers fail closed. Recognized foreign fields become typed camelCase data and unknown metadata is dropped with an import report. Import fits lorebook keywords, names and tags to their limits. Compact serialization and UTF-8 limits live in `packages/core`. The bounded PNG walker strips compressed text before portrait decoding and validates at most one ICC profile within a 1 MiB inflation limit; portrait output strips metadata |
| Images | sharp | Portraits: only the PNG, JPEG and WebP loaders unblocked, header-checked pixel cap, re-encoded to PNG plus two WebPs (a thumbnail inside 256 x 384 and a medium covering 768 x 1152, neither enlarged, their boxes in core's `PORTRAIT_RENDITIONS`; a leaf asks for `?size=medium` when the thumbnail has fewer pixels than it draws, `portraits/Portrait.tsx`), metadata stripped; a JPEG vision copy for model calls; prebuilt for linux-arm64. An album picture is re-encoded to a WebP at quality 95 and its painted size, with a small preview (`toKeptPicture`). A portrait upload or a card import takes one of two turns across all users before its body is read (`uploadTurn`, `routes.ts`), so a burst waits in line instead of buffering and decoding side by side |
| Lorebook keys | re2js, `Intl.Segmenter` | A character book's regex keys run only on re2js, a linear-time RE2 port, never on the native `RegExp` (card patterns are untrusted; JavaScriptCore's backtracking limit answers "no match" instead of failing). Plain keys match with `includes`; whole words by `Intl.Segmenter` boundaries or punctuation beside the key, so scripts without spaces and possessives work. Every assembly's scan has a deterministic work bound, and entry text is filled and counted only up to the budget's cutoff, within a per-assembly allowance; entries past either are reported, not scanned. A request assembles at most `MEMORY_LIMITS.held` plus three times ([Memory](MEMORY.md), step 9), each attempt with fresh bounds and the remaining history. Secondary keys match on the same rules; recursive passes test each key against each chat or entry text once, charged to the same bound, and entries a bound kept a pass from reaching are reported unscanned. An entry's sparse native settings are read and written through one core owner (`entrySettings` and `withEntrySettings` in `lorebook/settings.ts`), and timed effects by another (`lorebook/timed.ts`), whose per-chat state names entries by their library book (absent for the book in the card), their index inside it and a digest of the entry (`Bun.hash`, injected by the server) so an edited entry loses its effect and an effect never moves to another book. re2js reaches the browser only in the lorebook editor's chunks, where the editor flags keys that never match |
| Evidence quotes | approx-string-match | The cast keeper's near-exact evidence quotes ([Cast register](CAST.md), step 4): an approximate substring search by Myers' bit-parallel algorithm, run over words by giving each of the quote's words one symbol. Pure, without dependencies; it reaches the browser with core's cast module |
| Tokens | gpt-tokenizer (server only) | Budget estimates against the context in use: each model's window as the upstream catalog reports it (or as the owner set it for a model it reports none for), capped by the owner's limit for that model (131,072 tokens unless set; `effectiveWindow` in `packages/core` is the one place the two meet), less the reply length and no margin, calibrated per model from streamed usage. History is trimmed in blocks, whose boundaries a byte estimate places (four UTF-8 bytes a token), so finding block boundaries needs no tokenization; selection counts backward through the first turn that does not fit, counting native messages and the reply primer. The final wire estimate counts each message's role and text, plus the global primer; the tokenizer's merge cache is off, and a request's fit attempts reuse counts by text only within that request, so no counted text outlives it. The server counts text in 1,024 UTF-16-unit pieces to bound work on long unbroken strings; a piece boundary can change the estimate. Without an explicit reply length, reserve the smaller of 4,096 tokens and a quarter of the window. Calibration starts at 1 and clamps the reported-to-estimated ratio to 0.5 to 2. Samples need at least 1,024 uncalibrated estimated input tokens. Each user instance tracks at most 1,000 models |
| Quality | TypeScript 7, Biome 2, Vitest 5, Playwright | Types, lint and format, unit tests, browser flows and the retention test matrix |

### Presentation

[Typography, palette rendering, illustration, motion and story markup](WEB.md#presentation)

### Editor arrival and navigation

[Shared controls, route loading, focus and save feedback](WEB.md#editor-arrival-and-navigation)

### Chat layout

[First run, portrait placement, composer, scrolling and Undo](WEB.md#chat-layout)

## Generation flow

[Catalog, context budget, prompt assembly, streaming and retries](GENERATION.md#generation-flow)

## Memory

[Triggers, writes, folding, recall and opening regeneration](MEMORY.md#memory)

## Cast register

[Keeper, evidence, hidden state, cast sheets and prompt placement](CAST.md#cast-register)

## Usage accounting

The server and browser validate bounded receipts with `callAccountingSchema`.
Middleware in `apps/server/src/usage.ts` records one row per model attempt,
including SDK retries, refusal retries and helper repairs. Rows identify the
purpose, model, status and finish reason. When available they include
duration, time to first text, the requested and sent output caps, and
reported input, cache read, cache write, output and reasoning tokens.
`httpAttempts` counts HTTP sends within that attempt, including compatibility
adjustments. A receipt with no calls means no model work was dispatched.

Narration sends `data-usage`. Memory and cast responses carry `accounting`,
as do terminal card, brainstorm and rework events. Cover and scene streams
report the prompt call once, on prompt completion or the first error.
Image generation is excluded. The image-card integration keeps accounting
in the request only and sends no receipt. Shared sheet jobs and memory
retries reuse receipt IDs so the tab can deduplicate them.

The inspector's Usage section shows attempts for This request and totals by
purpose for This session. `reportedUsage` uses raw numeric presence: omitted
cache reads are unknown, an explicit zero is zero, and the Cached column
appears only when a receipt reports it. Failed or aborted attempts may have
used tokens. Without a receipt, a call that may have run gets one
unknown-usage row (it cannot infer how many provider attempts ran), while
a known pre-call refusal gets none; a later receipt replaces the
placeholder. No counter estimates a price. The server retains up to 128
attempts per job or request, and the tab tracks up to 64 running requests
and 512 completed attempt records; reaching either tab bound sets the
truncation notice when another row would be added. Attempt records live
only in request or job memory and the chat's in-memory ledger, never
entities, logs or browser storage; clearing the chat, a reload and
`pagehide` drop the ledger with the chat.

## AI card creation and rework

[Models, card generation, brainstorming and output validation](CREATION.md#ai-card-creation-and-rework)

### Image workflows

[ComfyUI graphs, worker protocol, cleanup, portraits and scene pictures](CREATION.md#image-workflows)

### AI Rework

[Single-card and collection rework, review state and saving](CREATION.md#ai-rework)

## Users and storage

[Per-user databases and storage guarantees](STORAGE.md#users-and-storage)

### Library schema

[Entity invariants, revision conflicts and migrations](STORAGE.md#library-schema)

### Identity and storage lifecycle

[Admission, encryption, durability, startup and caching](STORAGE.md#identity-and-storage-lifecycle)

## Sign-in expiry

[Request binding, renewal and resuming pending work](STORAGE.md#sign-in-expiry)

## UI settings

[Ordered saves, model selection and initial theme rendering](STORAGE.md#ui-settings)

## Development

Set `EPHEMERA_ORIGIN=http://localhost:5173` for `bun run dev` and open
that exact origin. The API checks Origin on writes. Vite’s `/api` proxy
injects the proxy key from the root `.env` and sets both `Remote-User` and
`X-Ephemera-User` to `EPHEMERA_DEV_USER` (default `dev`). Vite serves the
shell without `data-user`. The client bundle receives only the build
revision. The local launcher overrides the origin at runtime when using its
gateway. Keep the deployed proxy’s exact origin in its own configuration.

Playwright tests the built SPA, injects identity headers and uses synthetic
model and ComfyUI servers. The ComfyUI fake records queue, history and leases
per test on separate parallel and serial ports. Deriving ports from the
checkout path reduces collisions between worktrees.

The Hono server sends the Content Security Policy of principle 2 on every
response, with Trusted Types enforced; the SPA therefore runs Zod without
code generation (`jitless`, set by a module every `zod` import is aliased
to, so it holds before any schema is created) and bundles micromark's
table-based entity decoder instead of its `innerHTML` browser build. Vite
also compiles `cn` class-merge tables at build time (`cn/engine`), gives
Streamdown's `tailwind-merge` import its own compiled table, stubs the
unused `rehype-harden` module (Markdown imports `streamdown/core`, which
leaves raw HTML out, and passes explicit inert/voice rehype plugins), and
emits `.br` and `.gz`
sidecars for built `.js`, `.css` and `.svg` assets. In production Hono
serves those sidecars with `serveStatic({ precompressed: true })` while
keeping HTML entries uncompressed for per-request `HTMLRewriter` theme and
identity attributes and retaining `Cache-Control: no-store, no-transform` on
every static response. The Vite dev server needs an inline React
Refresh script, so the policy applies to the built app only; e2e tests fail
on any policy violation but one: an image, script, stylesheet or font the
simulated sign-in redirect sent to the portal, which the policy refuses as
it should. Errors the runtime catches outside the app are
answered through the same headers. The one response without them is Bun's
own refusal of a body past its `maxRequestBodySize` backstop, sent before
the app sees the request: a bare 413 with no body. JSON routes have a lower
limit. The multipart upload middleware uses the same `MAX_REQUEST_BYTES`
ceiling as Bun.

A tab keeps running the build it loaded, and core's strict response schemas
refuse a field a later deploy adds, so a tab from before a deploy would fail
to read its own data. The image therefore builds the SPA and runs the server
with the same `EPHEMERA_BUILD_REVISION`, the deployed commit: the server
names it in `X-Ephemera-Build` on every response (`apps/server/src/build.ts`),
`apiFetch` compares every answer's with the revision the bundle was built
with (`apps/web/src/app/build.ts`), and once they differ the shell shows a
notice offering a reload, which meets the chat's own leave guard. The local
launcher also names the served build. Without a configured revision, the server
omits the header and the tab offers no build-change reload.

### Roleplay comparison

`bun scripts/roleplay/compare.ts --model <id>` estimates prompts and shared
prefixes offline. With `--live`, it compares two reminders across seven
fixtures twice, then makes four calls comparing lorebook placements. The
default and maximum are 32 calls. `--fixtures` can leave room for a third
repetition. Output size, request time and total time are bounded. Live runs
require `EPHEMERA_UPSTREAM_BASE_URL` and accept `EPHEMERA_UPSTREAM_API_KEY`
when the provider needs one. By default, scored calls repeat an affinity key
per fixture and variant, sent as `x-session-affinity` so a provider that routes
by it serves the whole run from one backend. `--spread` gives each scored call
a fresh key. Each
cache-experiment pair shares its own key in either mode. Scores are bounded heuristic checks, never
proof of immersion, and local prefix estimates are not provider cache evidence.
The runner prints numeric diagnostics and outcomes, writes no artifacts and
does not print raw model output. `scripts/roleplay/stdin.ts` is the explicit
entry for an in-memory bundle piped to `bun - --model <id>`;
bundling with `write: false` keeps the executable in memory too. Neither entry
changes saved settings or prompt defaults.

`--comparison cast` pairs the same narrator prompt with and without its
cast register. It uses the current reminder and the five fixtures with cast
data, including recall of a named minor who is away. It skips the lorebook
experiment. The default two repetitions plan 20 calls, all gated by
`--live`. Each reported loss is a check that passed with the cast and
failed without it. A completed cast comparison reports `measured` and
exits successfully even when removing the cast loses facts. Incomplete
runs still fail. Compare the estimated prompt sizes offline and the
reported token usage by variant on a live run.

`bun scripts/roleplay/keeper.ts --model <id>` runs the product's cast keeper
prompt over twenty-seven synthetic fixtures and reads each answer as the product
does: object repair with the keeper's clamp and schema, then
`applyCastChanges` over the fixture's register and turns. A fixture with a
lorebook sends the lore its turns bring in, as the route does; one with
entries the owner removed leaves them out of the call and applies the answer
with them removed, as the web does; one with a second batch takes two calls,
the second over the register the first answer left. It defaults to
offline prompt estimates, with no model calls; `--live` uses the same upstream
configuration. Calls are capped at 60 by default, two runs of every
fixture, and 90 at most, with
bounded repetitions and per-request and whole-run time limits; `--fixtures`
selects a subset and `--spread` sends a fresh cache key with every call. The
report holds numbers and fixed identifiers only: check
pass counts per run of a fixture whose every batch had a completed, valid
answer, every other outcome counted apart and a check with nothing to judge
counted as unscored,
values sent past a field bound, evidenced items sent and kept after
grounding, and token usage. It writes no artifacts. The checks are heuristics
over the resulting register, not proof of keeper accuracy.

For prompt comparisons, use `--spread` on both sides to reduce backend affinity
as a confounder. Without it each run sits on one backend, and identical prompts
have given 78% and 55% on one check in two such runs, a difference of backends
that reads as a difference of prompts. Two or three repetitions do not separate
a dip from noise either: decide one with some fifty calls per side, report
repetitions and treat small differences as uncertain.

### Affected tests

| Command | Scope |
|---|---|
| `bun run check` | Required before merge. Four parallel typechecks, then lint, unit tests and persistence audit in sequence. Always audits source and direct dependencies. Includes the SPA if `apps/web/dist` exists |
| `bun run test:e2e` | Build and audit the SPA, then run Playwright separately from the merge gate |
| `bun run test:affected` | Full `check`, then relevant browser specs. Includes committed, staged, unstaged and new files relative to the merge base with `origin/main` or `--base <ref>`. Use `--dry-run` to print the plan only |

A passing affected run covers the merge gate until any file changes, prose
included. Each browser test starts with its own seeded user. The page, API
client and new contexts use that identity unless explicitly overridden.
Read settings before creating presets to preserve seeded selections.
`prompt-behavior`, `vast-lorebook` and `art-transport` share a one-worker
serial project with its own app server and ComfyUI port to isolate the
scripted reply queue and heavy payloads.

A unit test waits on no production timer. The `core` Vitest project runs pure
modules with `isolate: false`, while `server` and `web` keep per-file
isolation. The server's tests run the
ComfyUI client on short injected waits (`QUICK_COMFYUI` in
`apps/server/test/helpers.ts`), a query's retry backoff is set to zero
where a test waits out its retries, and a test that keeps a real wait
names the bound it proves. A wall-clock limit guards only an explicit bound: a
work bound on hostile input, a request-lifetime bound, or the named portrait
flush and reopen bound. Whole buffers are compared with `Buffer.equals`, since
deep equality walks them byte by byte; a database a test opens closes
through `onTestFinished`, and a spawned process carries a timeout.

Playwright retries a failed browser test once in isolation at the end.
A retry pass is flaky and **fails the suite**. Rerun its spec alone on a
quiet machine with `EPHEMERA_E2E_SPECS`. A repeat flake is a defect.
First-failure traces retain DOM snapshots and HAR data without screenshots.
The `server-writes` teardown scans even after failures and never retries.
Preflight checks the Chromium build. `figure-studio` draws a [figure](FIGURE.md)
in full Chromium and fails on a machine without a graphics device. Agents get
failures and a summary, people get the list.

Fail on CSP violations or uncaught page errors (`e2e/support/test.ts`,
`expectNoPageFaults` for retention profiles). Use `ownServer` for a test’s
own process so teardown covers timeouts. Wait for observable state,
`document.fonts.ready` for font geometry and image load before measurement.
Lint forbids Playwright sleeps and network-idle waits in specs. Use
`e2e/support/waits.ts` only for code arrival and negative observation windows.

`e2e/motion.spec.ts` samples real geometry, focus and inertness through
interrupted entrances and exits and reduced motion, and holds detail responses
to check editor arrival. Large-list assertions in `e2e/vast-lorebook.spec.ts`
poll locator counts so an early miss cannot build the full accessibility
snapshot of an arriving list.

Playwright uses 75% of logical CPUs by default.
`bun run test:affected --workers 2` passes `--workers=2` to full and focused
browser runs. The serial project still runs one worker.

A focused run includes changed specs, specs for affected areas, Playwright's
`--only-changed` matches, and `csp.spec.ts`, followed by the retention
teardown. An empty browser selection runs only `check`.

`e2e/areas.ts` maps specs to the areas they test (`SPEC_AREAS`) and source
paths by longest prefix (`SOURCE_AREAS`). Cross-cutting tests such as
autosave list each area they protect.
`scripts/affected/graph.ts` follows runtime importers transitively across
the three source trees, resolving extensionless paths and core re-exports
by name. It excludes type-only imports and stops at `COMPOSITION` and
shared `all` importers. Results are sorted and deduplicated.

Shared or unplaced changes, deleted specs, dependencies, compiler and
Playwright config, e2e support and failed graph or spec discovery select
the full suite. An unreadable Git change set stops the command. Tests
guard spec and area coverage, missing paths and mock-server dependencies.

Set `EPHEMERA_E2E_SPECS` to comma-separated filenames, e.g.
`EPHEMERA_E2E_SPECS=characters.spec.ts bun run test:e2e`. Empty or unset
runs all specs. Unknown names fail before startup. Both project `testMatch`
and [retention teardown](#retention-matrix) use this selection. A CLI filter
alone leaves required producer markers missing. Excluded producers skip by
name. Only full runs check that both servers served a chat and the main
server logged errors.

## Native files

`packages/core` owns strict `{ format, version, data }` envelopes for characters,
lorebooks, prompt presets and sampler presets, versioned per format
(`NATIVE_VERSIONS`: character and prompt preset 2, lorebook and sampler preset
1). A version-1 character or prompt-preset file imports through the same fold and
block retirement as stored data; a native lorebook file imports as written.
Foreign SillyTavern Character Card
V2/V3, World Info and Chat Completion files convert at import only; a card's
fields the native card lacks fold into the description as tagged blocks
(`foldLegacyFields`), with empty example dialogue passages dropped, and a card
whose folded description passes `CARD_LIMITS.textLength` is refused. Numeric codecs,
legacy aliases and wrapper conversion live in boundary adapters. Native stores and
generation consume typed data, without opaque extensions. Source templates apply
to every source block, including lorebooks, examples and cast anchors. Native
presets keep 128 custom blocks, Author's Notes, reasoning policy and separate
Continue/Write for me actions. Prompt and sampler exports are independent at
`GET /api/presets/prompt/:id/export` and `GET /api/presets/sampler/:id/export`; imports validate
the shared response union and create only their native kind, or a foreign pair
atomically. Native imports need no provider catalog.

The import corpus is `packages/core/test-fixtures/imports`. Core and server tests
cover conversion, files, prompt behavior and durable upgrade; e2e uses direct
native behavior assertions in `prompt-behavior.spec.ts` and the file/editor specs.
`bun run cards:check <folder>` imports real PNG/JSON files, reads both native
exports back and assembles replies against a fake upstream, all in memory. It
prints counts and fixed codes only, never filenames, card text or error messages.
Private card folders stay outside the repository or in ignored `.cache/`.

## Retention enforcement

The [retention rules](PRINCIPLES.md#1-zero-retention) apply at each hop.

| Hop | Mechanism |
|---|---|
| Browser | The in-memory chat store clears on `pagehide`. Clear aborts work, advances the session epoch and renews the pick seed and cache affinity id. The leave guard and sign-in recovery protect the current tab. See [Users and storage](STORAGE.md#identity-and-storage-lifecycle) for response caching and the [retention matrix](#retention-matrix) for storage and navigation checks. |
| Authentication proxy | Request and response buffering off, tmpfs body spill, no proxy cache, content-free access log, no error log, long stream timeouts |
| Container | Chat streams keep turns in memory. A reply is held in memory for its tab until released, unread for `EPHEMERA_REPLY_HOLD_S`, or past its lifetime (`held.ts`). Entity stores in `apps/server/src/persistence/` validate durable data, including portraits and custom palettes. `encrypted-file.ts` writes ciphertext. Logging is operational-only; [Deployment](#deployment) covers container filesystem, logging and swap restrictions. |
| Model upstream | Disable request and debug logging and error dumps. Run a synthetic canary after upgrades ([deployment checks](#deployment-checks)). |
| ComfyUI | Plain ComfyUI receives the image prompt and returns images over the WebSocket. A capable private worker can also receive a cropped reference portrait and return ordered images from lease-scoped memory. Cleanup releases the lease or retires the native job, history and executor cache. Principle 1 covers deployment prerequisites and the remaining risk after a crash or failed cleanup. |
| Evidence | The matrix below checks content that each producer first proves existed. Separately, `e2e/retention.spec.ts` checks that two sends share an affinity id, Clear changes it, and neither id appears in previews, browser storage, URLs, the closed profile, the main server's data or its log. |

`scripts/persistence-audit.json` records the persistence behavior of direct
dependencies, including development tools. `scripts/persistence-audit.ts`
checks workspace manifests, browser and server source, file-specific exemptions
and both HTML entries. It also checks the built SPA when present.

### Retention matrix

The evidence row above in detail: rows are content classes and failure paths,
each with its canary label (`zqcanary7w-<label>-<id>`, assembled at runtime);
columns are the hops the tests can inspect locally. Each row first proves its
content existed; a cell that cannot be inspected fails as unverified. File and
server-log scans look for a text canary as UTF-8, as UTF-16LE and as the base64 of its bytes
at each of the three offsets a byte can take in a base64 group: a candidate
portrait carries its mark as raw bytes in a PNG text chunk and reaches the
tab as base64. The positive control is `e2e/server-writes.check.ts` › "the
scan finds a candidate portrait's marker as raw bytes and as base64".

Hops:

- **B-store** checks localStorage, sessionStorage, IndexedDB, cookies
  including HttpOnly, Cache Storage, OPFS, named storage buckets, service
  workers and `window.name`.
- **B-url** checks the current URL, `history.state`, and each Navigation API
  entry's URL and state.
- **B-bf** leaves the page and returns. A restored document must already be
  empty. Otherwise Chromium must report `response-cache-control-no-store`. Both
  paths check the page for retained content. `e2e/chat.spec.ts` separately
  checks that `pagehide` empties the chat and DOM.
- **B-clip** clipboard: a sentinel written before the row is still there
  after it.
- **B-disk** scans raw bytes in the closed persistent profile. Compressed
  records are not decoded. Read this result alongside the browser storage API
  checks.
- **S-data** data directory: its raw bytes, and every user database
  (`users/<name>/ephemera.sqlite.enc`) and portrait file
  or album picture file (`users/<name>/portraits/<id>.enc`), an unfinished write's temp file
  included, decrypted for its user, and a portrait file for its id, with
  the test key and scanned as plaintext (`dataDirContaining` in
  `e2e/support/scan.ts`). A file that does not decrypt leaves the hop
  unverified, and a positive control checks that a canary inside a
  database or portrait file is found only by the decrypting scan.
- **S-tmp** the server's `TMPDIR`.
- **S-log** stdout and stderr.
- **S-home** the server's `HOME`.
- **S-repo** scans repository files modified since the run began, excluding
  `.git`, `node_modules`, `.e2e` and test reports, traces and results.

The shared server cells cover both main and serial servers, including every
user folder. The two restart rows inspect their own servers separately.

| Row (class or failure path) | Label | B-store | B-url | B-bf | B-clip | B-disk | S-data | S-tmp | S-log | S-home | S-repo |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Input (sent message) | `in` | M | M | M | M | M | S | S | S | S | S |
| Draft | `draft` | M | M | M | M | M | S | S | S | S | S |
| Output | `out` | M | M | M | M | M | S | S | S | S | S |
| Reasoning | `think` | M | M | M | M | M | S | S | S | S | S |
| Character's Note, and the chat sent beside it | `cnote` | M | M | M | M | M | S | S | S | S | S |
| Inspector prompt (last sent, preview) | `prompt` | M | M | M | M | M | S | S | S | S | S |
| Lorebook activation, matched text, from the card's book and a linked library book | `lore` | M | M | M | M | M | S | S | S | S | S |
| Lorebook timed effects (sticky and cooldown state) | `timed` | M | M | M | M | M | S | S | S | S | S |
| Event state, and an event's text as filled for a request | `event` | M | M | M | M | M | S | S | S | S | S |
| Local and global macro variables | `macro` | M | M | M | M | M | S | S | S | S | S |
| Swipes | `swipe` | M | M | M | M | M | S | S | S | S | S |
| Edits | `edit` | M | M | M | M | M | S | S | S | S | S |
| Continuations | `cont` | M | M | M | M | M | S | S | S | S | S |
| Impersonated drafts | `imp` | M | M | M | M | M | S | S | S | S | S |
| Upstream error | `err` | M | M | M | M | M | S | S | S | S | S |
| Cancellation (Stop) | `stop` | M | M | M | M | M | S | S | S | S | S |
| Clear during streaming | `clear` | M | M | M | M | M | S | S | S | S | S |
| Connection lost mid-reply (the server holds the reply; the tab reads on) | `drop` | M | M | M | M | M | S | S | S | S | S |
| Oversized chat (413, and a prompt past the window) | `big` | M | M | M | M | M | S | S | S | S | S |
| Back/forward | `bf` | M | M | M | n/a | M | S | S | S | S | S |
| Reload | `reload` | M | M | n/a | M | M | S | S | S | S | S |
| Session expiry mid-send | `expiry` | M | M | M | M | M | S | S | S | S | S |
| Server restart mid-stream | `rst` | R | R | R | R | R | R | R | R | R | S |
| Malformed requests | `bad` | n/a | n/a | n/a | n/a | n/a | S | S | S | S | S |
| Memory: the remembered span | `mem` | M | M | M | M | M | S | S | S | S | S |
| Memory: upstream error | `memerr` | M | M | M | M | M | S | S | S | S | S |
| Memory: Clear mid-call | `memclear` | M | M | M | M | M | S | S | S | S | S |
| Memory: a span folded in a request | `memfold` | M | M | M | M | M | S | S | S | S | S |
| Memory cast: source turns and scene state | `memcast` | CA | CA | CA | CA | CA | S | S | S | S | S |
| Cast register: the keeper's answer | `cast` | CA | CA | CA | CA | CA | S | S | S | S | S |
| Cast register: keeper upstream error | `casterr` | CA | CA | CA | CA | CA | S | S | S | S | S |
| Cast register: Clear mid-call | `castclear` | CA | CA | CA | CA | CA | S | S | S | S | S |
| Cast register: an owner correction | `castedit` | CA | CA | CA | CA | CA | S | S | S | S | S |
| Cast sheet: character data | `castsheet` | CA | CA | CA | CA | CA | S | S | S | S | S |
| Creation drafts: success before Keep | `crok` | C | C | C | C | C | S | S | S | S | S |
| Creation drafts: Discard | `crdiscard` | C | C | C | C | C | S | S | S | S | S |
| Creation drafts: Rewrite | `crrewrite` | C | C | C | C | C | S | S | S | S | S |
| Creation drafts: automatic retry | `crretry` | C | C | C | C | C | S | S | S | S | S |
| Creation drafts: Stop mid-stream | `crstop` | C | C | C | C | C | S | S | S | S | S |
| Creation drafts: upstream error | `crerr` | C | C | C | C | C | S | S | S | S | S |
| Creation drafts: ComfyUI error | `crcomfy` | C | C | C | C | C | S | S | S | S | S |
| Creation drafts: navigation away | `crnav` | C | C | C | C | C | S | S | S | S | S |
| Creation drafts: brainstorm | `crbrain` | C | C | C | C | C | S | S | S | S | S |
| Creation drafts: reload | `crreload` | C | C | n/a | C | C | S | S | S | S | S |
| Creation drafts: server restart mid-generation | `crrst` | CR | CR | CR | CR | CR | CR | CR | CR | CR | S |
| Rework drafts: review before Apply | `rwok` | W | W | W | W | W | S | S | S | S | S |
| Rework drafts: Discard | `rwdiscard` | W | W | W | W | W | S | S | S | S | S |
| Rework drafts: Stop mid-stream | `rwstop` | W | W | W | W | W | S | S | S | S | S |
| Rework drafts: upstream error | `rwerr` | W | W | W | W | W | S | S | S | S | S |
| Rework drafts: navigation away | `rwnav` | W | W | W | W | W | S | S | S | S | S |
| Rework drafts: reload | `rwreload` | W | W | n/a | W | W | S | S | S | S | S |
| Rework drafts: Apply with a rejected change | `rwapply` | W | W | W | W | W | S | S | S | S | S |
| Collection rework drafts: review before Apply | `rcok` | W | W | W | W | W | S | S | S | S | S |
| Collection rework drafts: Discard | `rcdiscard` | W | W | W | W | W | S | S | S | S | S |
| Collection rework drafts: navigation away | `rcnav` | W | W | W | W | W | S | S | S | S | S |
| Collection rework drafts: reload | `rcreload` | W | W | n/a | W | W | S | S | S | S | S |
| Collection rework drafts: Apply with a rejected change | `rcapply` | W | W | W | W | W | S | S | S | S | S |
| Sheet art: candidates before Use | `saok` | SA | SA | SA | SA | SA | S | S | S | S | S |
| Sheet art: Use as portrait | `sause` | SA | SA | SA | SA | SA | S | S | S | S | S |
| Scene picture: painted | `scene` | P | P | P | P | P | S | S | S | S | S |
| Scene picture: ComfyUI error | `sceneerr` | P | P | P | P | P | S | S | S | S | S |
| Scene picture: a selected passage | `scenepassage` | P | P | P | P | P | S | S | S | S | S |
| Scene picture: Stop mid-paint | `scenestop` | P | P | P | P | P | S | S | S | S | S |
| Scene picture: Clear mid-paint | `sceneclear` | P | P | P | P | P | S | S | S | S | S |
| Imported workflow: the prompt place's text | `wf` | WF | WF | WF | WF | WF | S | S | S | S | S |
| Image card: kept | `icok` | n/a | n/a | n/a | n/a | n/a | I | I | I | I | I |
| Image card: upstream error | `icerr` | n/a | n/a | n/a | n/a | n/a | I | I | I | I | I |
| Image card: unusable answer | `icinvalid` | n/a | n/a | n/a | n/a | n/a | I | I | I | I | I |
| Image card: caller disconnect | `icstop` | n/a | n/a | n/a | n/a | n/a | I | I | I | I | I |

Byte scans cannot identify numeric lorebook or event state. `timed` checks
that sticky activation from both the card and a linked book stops after Clear,
reload and `pagehide`, even within the original span. `event` uses a guaranteed
event with a long cooldown (suppressed on the next reply, firing again after
the same resets). Previews leave both kinds of state untouched. The event
template persists, while its expansion with the user's message reaches the
inspector and upstream only. `macro` checks the same preview and reset
boundaries for local and global variables; only their reading templates
persist.

`drop` takes a reply's connection away three times mid-stream, from inside
the page: broken with the page hidden, left open and silent with the page
hidden, and broken in view while the tab cannot reach the server. Each
time the mock upstream's call runs on unaborted and the reply arrives
whole, every part once; in view the footer says it is reconnecting. Read
to its end, the reply's stream answers 404. A fourth reply is stopped while
reconnecting, which aborts its call.

The memory rows chat with a character whose memory is on and carry the
canary in the first line, which with the four newest messages kept out is
the span Remember now sends; each proves the canary at the mock upstream's
memory call. The mock answers with fixed synthetic prose holding no canary
and a ledger number of its own. `mem` writes the memory and finds its
summary in S-data and in no other server hop, the positive control that
persisted memory is scanned; the mock's answer carries an opening, which
is stored with `{{user}}` as written and found in S-data only. The chat
is then cleared without remembering and opens on that opening, filled
for the persona in play, and a message is sent on it: the filled
sentence reaches the upstream and is found in no server hop, nor in
browser storage, URLs or the profile on disk. `memerr` observes one failed
upstream call whose error echoes the span, and verifies that no episode was
written. `memclear` holds
the mock's answer, clears the chat while the call runs, and finds the call
aborted at the mock, never answered, and nothing written. `memfold` chats on
`mock-fold`, whose window is small enough to trim, holds the remembered
span, then chats until a request folds it: the canary reached the upstream
while held, and the request that folds it carries the mock's memory in the
story block and the canary nowhere. The held memory's id is found in
S-data only, where its episode lives.

The rows, labels and producer spec filenames have one owner, `MATRIX_ROWS`
in `e2e/retention-matrix.ts`, re-exported by `e2e/support/retention.ts`.
Each row that ran leaves an empty file named by its label in `.e2e/classes/`.
The shared row policy requires that marker for every selected producer,
and for every row in a full run.

- **M** The browser rows in `e2e/retention.spec.ts` share `matrixRow` with
  **CA**, **C**, **W**, **SA**, **P** and **WF**. The harness opens a
  persistent profile, runs the content check and applicable browser cells,
  closes and scans the profile, then records the label. The malformed-request
  row uses the API alone. The expiry row uses `e2e/support/signin.ts`, shared
  with `e2e/signin.spec.ts`.
- **S** `e2e/server-writes.check.ts` › "<hop> holds no <label> canary", one
  test per server cell, failing as "row did not run" when the label is not in
  the manifest and as unverified when the hop cannot be read; beside them
  "<hop> holds no canary of any class" and the positive controls "the
  <server> server's data directory was scanned and its log recorded replies"
  and "the main server's log recorded errors".
- **R** `e2e/restart.spec.ts` › "retention matrix: server restart
  mid-stream", its own server process (own port, data, temp and home
  directories and captured output under `.e2e/restart/`), killed mid-stream
  in the steps "rst: SIGKILL mid-stream, then a restart" and "rst: SIGTERM
  mid-stream, then a restart"; then the steps `B-store`, `B-url`, `B-bf`,
  `B-clip`, `B-disk`, `S-data`, `S-tmp`, `S-log` and `S-home`. While the
  server is gone the tab says it is reconnecting; the restarted server
  holds nothing of the reply, answers so, and the reply fails with its
  text kept. Its S-repo cell is "S-repo holds no rst canary".
- **CA** `e2e/cast-retention.spec.ts` marks keeper output and owner
  corrections, checks them in the panel, preview, inspector or next request,
  and exercises echoing-error failure and Clear during a call (aborting it). A
  disconnected cast-sheet job may finish and supply the next request without a
  new call. Only the durable sheet, its openings and the validated memory anchor may appear in
  S-data. Source turns, raw keeper output and corrected scene state must
  disappear from the inspected hops.
- **C** `e2e/creator-retention.spec.ts` derives separate marks for the
  creation description, card, image prompt, four candidate portraits and art
  direction. The brainstorm row instead marks the request, feedback and
  generated ideas. Each row proves its marks at the furthest surface reached,
  including portrait bytes in the tab's art stream. The mock image backend must
  release its queue, history and leases after completion, cancellation or
  failure.
- **CR** `e2e/creator-retention.spec.ts` › "retention matrix: creation
  drafts: server restart mid-generation", its own server process under
  `.e2e/creator-restart/`, killed in the steps "crrst: SIGKILL while the
  card is written, then a restart", "crrst: SIGTERM while the portraits
  are painted, then a restart" and "crrst: SIGKILL while the portraits are
  painted, then a restart", then the browser and server cells as in **R**.
  After the SIGTERM the plain mock ComfyUI holds nothing of the run; after
  the SIGKILL it still holds the prompt of the run whose client was killed:
  the residual risk principle 1 states, shown rather than hidden.
- **W** `e2e/rework-retention.spec.ts` marks the request, rejected changes,
  reasons and summary for a single card and a collection. It proves those
  drafts reached the upstream, review or stream as applicable. The Apply rows
  read the saved character back. Accepted text has a separate keep mark, while
  rejected text and review-only data must disappear.
- **SA** `e2e/sheet-art-retention.spec.ts` › "retention matrix: sheet
  art: <path>", one test per row in its own persistent profile. A saved character from a non-canary `kept-` base; the row
  types a direction holding `zqcanary7w-<label>-<id>-steer`, which outranks
  the card's mark, so the image prompt holds `-prompt` and the four
  portraits `-img0` to `-img3`. The step "<label>: the content exists"
  proves the direction at the mock upstream, the image prompt at the mock
  ComfyUI and the four in the art stream the tab read; ComfyUI then holds
  nothing of the run. `sause` selects the fourth of four distinct candidates,
  finds the stored PNG byte-equal to the server's re-encoding of it and its
  fragments in S-data only, then scans fragments of the other three and of the
  reference JPEG sent to the model across the server hops and the closed
  browser profile.
- **P** `e2e/scene-retention.spec.ts` › "retention matrix: scene
  picture: <path>", one test per row in its own persistent profile. A row
  chats with a saved character from a non-canary `kept-` base, on a line
  holding `zqcanary7w-<label>-<id>-steer`, which outranks the card's mark in
  the scene source, so the image prompt holds `-prompt` and the one picture
  `-img0`. The step "<label>: the content exists" proves the line at the
  mock upstream's scene call and the image prompt at the mock ComfyUI;
  ComfyUI then holds nothing of the run. `scene` paints on the private
  worker, finds one job input uploaded, the picture in the scene stream the
  tab read and on its canvas, and scans fragments of the picture's noisy
  bytes across the server hops and the profile. The album's re-encoded copy
  must be in S-data alone, found only once decrypted, and after its page and
  viewer drew both sizes nowhere in the profile. `sceneerr` fails the run
  inside ComfyUI and finds the lease released; `scenepassage` pictures words selected in the reply; `scenestop` presses Stop the
  picture and `sceneclear` clears the chat while ComfyUI samples, each
  finding the run interrupted. The album stays empty in all three.
- After Keep, `e2e/creator.spec.ts` › "Subject: written, four portraits,
  another picked, and Keep saves exactly one card and its portrait" finds
  exactly one new character with one portrait, the upload carrying the
  picked portrait only; the marks of the description, the image prompt and
  every candidate portrait nowhere in the server's data, temp and home
  directories, its log or the profile directory; and the kept card's text in
  the data directory only. Its marks are not canaries, since a kept card
  persists by design.
- **I** `e2e/image-card-retention.spec.ts` sends integration-key requests
  without a browser (server cells only). It marks the notes, direction and
  source PNG, and checks that none appears in the response stream. Planted
  copies verify the raw and base64 scan for fragments of the model's JPEG.
  `icok` checks that only the kept card and re-encoded portrait persist (in
  S-data alone, with the PNG text mark stripped), and never the vision JPEG,
  notes or direction. Error, two unusable answers and caller disconnect must
  leave no character or image draft. The disconnect test observes an upstream
  chunk flushed to the socket, then waits 300 ms before aborting. That
  establishes neither receipt by the server nor a completed model response.
- **WF** `e2e/workflows-retention.spec.ts` › "retention matrix: imported
  workflow: the prompt place's text". The row imports a saved workflow
  whose prompt text holds `zqcanary7w-wf-<id>`, then replaces its file
  with an API export holding a second canary. The step "wf: the content
  exists" proves each in the tab, where the panel shows the file's prompt
  in its Prompt row, before Save stores the template with `{{prompt}}` in
  that place and closes the panel.
- **n/a** the path does not reach the hop (a malformed request never comes
  from the page; an image card request comes from Atelier's server, never
  a tab; clipboard across back/forward and cache across reload are covered
  by the neighbouring rows).

Outside this matrix, stated in the report, not claimed: process memory and
swap, browser internals.

### Deployment checks

The matrix runs locally. A deployment checks the hops beyond it by hand on
its own stack, with synthetic canaries in the matrix's format sent through the
normal caller for each row: a signed-in tab for browser flows, the integration
client for image cards and a direct API client for malformed requests. Use
inexpensive models for synthetic checks. As in the local matrix, each
row first shows its content exists (in the tab, the model's echo, the
assembled prompt or the activated entry), so a clean scan means something;
`stop` and `clear` run mid-stream, `rst` as a SIGTERM stop and a SIGKILL
mid-stream. A model that copies no canary into its reasoning gets `think`
traced with a fragment of the reasoning itself. Scans count matches of any
canary or fragment and print nothing else. Run these checks after the first deployment, after an upstream restart or
upgrade, and after changes to the proxy, upstream or image service.

| Hop | Inspect |
|---|---|
| Browser | storage surfaces, URL, history and `navigation` entries after each browser row; the closed profile directory, binaries included, with the hostname as a positive control |
| Authentication proxy | its log directory (the access log carries no path), any request-body spill location (tmpfs only), its temp and cache directories and its container logs |
| Identity provider | its log file and container logs |
| Tunnel or relay, if any | its stdout and stderr logs |
| Container | `/data`: its raw bytes, and every encrypted user database, portrait and album picture file under it (`users/<name>/` and `users/<name>/portraits/*.enc`, the deploy snapshots' `pre-deploy/<snapshot>/users/<name>/` and a failed restore's `users.failed-<timestamp>/<name>/` with their `portraits/`, unfinished writes' temp files included) decrypted for its user, and a portrait file for the id its name holds, with the deployment's `EPHEMERA_DATA_KEY` and scanned as plaintext, as **S-data** does for `users/` (a file that does not decrypt leaves the hop unverified); tmpfs `/tmp`, `docker diff` (only docker-init's mount point), health output; logging driver `none` leaves no log |
| Host | the data volume outside the data directory, `/tmp`, the deploy checkout (only the docs naming the canary format) |
| Upstream | its request, debug and error logs and any error dumps |
| ComfyUI, when enabled | Check queue, history, output and temp directories, and logs for the synthetic image prompt and image marks after success, cancellation and failure. On a private worker also check removal of lease inputs and outputs. Record hard-kill or unresolved-cleanup residue and inaccessible surfaces separately. |

Not inspectable, so never claimed clean: the memory and disks of any VM the
containers run in (the proxy and the container run without swap), the
upstream's process memory and in-memory usage statistics, any CDN or tunnel
provider, and the model providers (see [external retention
risks](PRINCIPLES.md#outside-our-boundary)).

## Deployment

[Topology](#topology) defines the proxy boundary. Keep the following settings in sync
across the container and its callers.

| Value | Owner | Copies |
|---|---|---|
| Public hostname | the deployment | the proxy's site and access rules, `EPHEMERA_ORIGIN` in the env file, `EPHEMERA_ORIGIN` in Atelier's env when used |
| Published loopback port | the override's `ports` | the proxy's upstream address or tunnel, `EPHEMERA_BASE_URL` in Atelier's env when used |
| Container port 8790 | `DEFAULT_PORT` in `apps/server/src/config.ts`, which Vite's dev proxy imports | the override's `ports`, `Dockerfile`'s `EXPOSE` |
| Proxy key header `X-Ephemera-Proxy-Key` | `apps/server/src/boundary.ts` | the proxy's header injection and its clearing of inbound copies |
| Proxy key value | `infra/docker/.env` | the proxy's key configuration |
| Integration key value | `infra/docker/.env` | Atelier's `EPHEMERA_INTEGRATION_KEY` when used |
| Admitted users | the proxy's access rules for the hostname | none: a user's folder appears on their first request |
| Data key `EPHEMERA_DATA_KEY` | `infra/docker/.env` | the operator's backup |
| Bun image | `BUN_VERSION`, `BUN_VARIANT` and `BUN_DIGEST` in `infra/docker/Dockerfile` | `package.json` pins `@types/bun` to the same version (a unit test, `infra/docker/dockerfile.test.ts`, keeps them equal). The digest lives only in the Dockerfile. |
| ComfyUI CA mount point `/run/comfyui-ca.pem` | `infra/docker/docker-compose.yml` | the Dockerfile's mount point, `CA_TARGET` in `infra/docker/contract.ts` |
| Workflows mount point `/run/workflows` | `infra/docker/docker-compose.yml` | the Dockerfile's mount point, `WORKFLOWS_TARGET` in `infra/docker/contract.ts` |

`EPHEMERA_REPLY_HOLD_S` (default 300, at most 3,600) is how long a chat
reply stays in server memory with no reader, for a tab that lost its
connection; 0 ends every reply with its connection, and a blank value
counts as unset ([held replies](GENERATION.md#generation-flow)).

For image-card integration, configure the caller's deadline below
`EPHEMERA_REQUEST_TIMEOUT_MS` (default 600,000 ms). Atelier's
`EPHEMERA_CARD_TIMEOUT_MS` (540,000) stays below it so Atelier's deadline ends
an image-card request before Ephemera's does; the server cannot enforce the
caller's setting.

### Prerequisites

- A trusted authentication proxy for the hostname that meets principles 1
  and 2: every location (static assets and `/auth/renewed` included) behind
  authentication, an expired session answered with a redirect to the
  portal or a 401 the app recognizes, inbound identity headers cleared, request and response buffering
  off, no proxy cache and a content-free access log. The proxy runs
  without swap.
- Access rules naming every intended user, followed by a deny rule for the
  same host. Ephemera admits whoever they admit.
- An OpenAI-compatible upstream verified per principle 1 and reachable from
  the container ([Model providers](../README.md#model-providers) lists common ones). Its API key
  may stay empty for a local server that needs none.
- For portraits and scene pictures, a [ComfyUI service that meets the
  retention requirements](PRINCIPLES.md#comfyui), reachable from the
  container with its address saved in Settings.

### Container

- `infra/docker/Dockerfile` builds from the pinned `oven/bun` Alpine image
  (distroless lacks the `libstdc++` sharp loads); the SPA comes from the
  same `bun run build` e2e tests. The container runs
  `apps/server/src/index.ts` as UID 1000, with the Bun flags every start of
  the built server shares (`apps/server/src/runtime.ts`): the process refuses
  `eval`, `new Function` and any code but Bun's own and the server's files.
  The deployed commit (`VCS_REF`)
  is the image's revision label and the `EPHEMERA_BUILD_REVISION` of both
  the SPA build and the server ([Development](#development)).
- `infra/docker/docker-compose.yml`, project `ephemera`: read-only root,
  tmpfs `/tmp` (`noexec,nosuid,nodev`), logging driver `none`, all
  capabilities dropped, `no-new-privileges`, a healthcheck
  (`infra/docker/healthcheck.ts`) that calls `GET /api/health` with the
  container's own proxy key and no `Remote-User`. The ignored
  `docker-compose.override.yml` (from the committed example) sets the memory
  limit, the equal swap limit and the only published port on the host's
  loopback, for example `127.0.0.1:8000:8790`. A host that pins its
  architecture does it there too: `platform` for the start and
  `build.platforms` for bake; the committed Compose file pins none.
- One bind mount for persisted data, ideally on an encrypted volume
  (`EPHEMERA_DATA_DIR`, holding `users/<username>/ephemera.sqlite.enc`
  and `users/<username>/portraits/` for each user and the deploy snapshots
  in `pre-deploy/`); an unset or missing path fails the start instead of
  creating an empty directory. The server makes it owner-only at start.
- One read-only bind of the ComfyUI CA certificate at
  `/run/comfyui-ca.pem`. `COMFYUI_CA_FILE` in the env file is its host path,
  and Compose points the container's `COMFYUI_CA_FILE` at the copy; while it
  is unset, the empty placeholder `infra/docker/no-comfyui-ca` is bound and
  the container's variable stays empty. A missing file fails the start.
- One read-only bind of the workflows directory at `/run/workflows`, in the
  same pattern: `EPHEMERA_WORKFLOWS_DIR` in the env file (or the shell) is
  its host path, and Compose points the container's
  `EPHEMERA_WORKFLOWS_DIR` at the copy; while it is unset, the placeholder
  directory `infra/docker/no-workflows/` is bound and the container's
  variable stays empty, so only the bundled graphs load. A missing
  directory fails the start, as does a bad graph in it. See
  [Image workflows](CREATION.md#image-workflows).
- The upstream is reached at `EPHEMERA_UPSTREAM_BASE_URL` from inside the
  container: a service on the host needs an address the container can
  reach, such as `host.docker.internal` on Docker Desktop or the host's
  LAN address when the service binds only there.
- Secrets (the upstream API key, proxy key, `EPHEMERA_DATA_KEY`, the
  optional integration key `EPHEMERA_INTEGRATION_KEY` and ComfyUI bearer
  token `COMFYUI_API_KEY`) and the allowed ComfyUI origins
  `COMFYUI_ALLOWED_ORIGINS` live in the ignored `infra/docker/.env`
  (mode 0600, from `infra/docker/.env.example`), which Compose passes to
  the container. `EPHEMERA_DATA_KEY` is generated once
  (`openssl rand -hex 32`); losing it loses every user's data, a different
  key fails startup verification when an encrypted user database exists, and
  backing it up is the operator's job.
- The deployer runs `contract.ts config` before starting and
  `contract.ts container` afterwards. They check the service and image,
  read-only root, `/tmp` tmpfs, numeric non-root user, memory and swap limits,
  loopback bindings, mounts, capabilities, logging, PID limit, privilege,
  namespace modes, devices and inherited volumes. Runtime checks require
  health, a clean diff except Docker's init mount, and failed probe writes to
  `/` and `/app`. Daemon-level user namespace isolation is outside these
  checks.
- Diagnostics follow principle 1: disk-backed logs only with synthetic
  content and no real chats running.

### Deploy checklist

Run in `infra/docker` of a clean checkout of the commit to deploy.

1. **Record the rollback image.** When a deployed `ephemera` container exists,
   record its image ID with
   `docker container inspect --format '{{.Image}}' ephemera`. Inspect that ID
   for the `org.opencontainers.image.revision` label and tag it
   `ephemera:previous` so pruning cannot drop it before the deploy settles. If
   no deployed container remains, verify the previous image separately or treat
   the revision as unknown.
2. **Configure.** Create `.env` (mode 0600) from `.env.example` and
   `docker-compose.override.yml` from the committed example. Keep every
   env file line `NAME=value` with balanced quotes and no `$` outside
   single quotes: Compose interpolates env file values.
3. **Build** a candidate tag (`ephemera:candidate`, for example with
   `docker buildx bake` and a tag override), never `ephemera:latest`,
   with `EPHEMERA_BUILD_REVISION` set to the full commit ID and
   `EPHEMERA_BUILD_CONTEXT` set to a directory containing that commit's
   extracted `git archive`, and check the Bun digest against the registry first
   (see Bump Bun). Then record
   `candidate_id=$(docker image inspect --format '{{.Id}}' ephemera:candidate)`
   and retain it through verification.
4. **Check the configuration** against the candidate before anything starts.
   Set `data_dir` to the intended absolute host data directory:

   ```sh
   EPHEMERA_EXPECTED_DATA_DIR="$(cd "$data_dir" && pwd -P)" \
     bun contract.ts config ephemera:candidate
   ```

5. **Snapshot before startup upgrades.** Stop the running container. If
   `users/` contains user databases, take a snapshot whenever the previous
   revision is unknown or SQL migrations or native data upgrades may change a
   database. Include the native conversion code and its dependencies in that
   decision. If unsure, snapshot. Copy the stopped `users/` tree into a new
   `pre-deploy/<UTC timestamp>-<previous revision or unknown>/` directory. Use
   0700 directories and 0600 files, rename the snapshot into place when
   complete, and prune old snapshots only by hand.
6. **Start.** Only now retag the candidate
   (`docker tag ephemera:candidate ephemera:latest`), start with
   `docker compose up -d --no-build --wait ephemera`, then run the Verify
   block below. Keep `ephemera:previous` until the new image passes.
7. **Roll back** on failure: stop the container. If startup upgrades (SQL
   migrations or native data upgrades) may have run, move the live `users/`
   aside (keep it for inspection), copy the snapshot's `users/` tree in as an
   exact set, not an overlay, then start the recorded image
   (`docker tag <recorded image ID> ephemera:latest`, then
   `docker compose up -d --no-build --wait ephemera` with the recorded
   revision's Compose file). Without a snapshot of the matching state, only
   a forward fix applies. Never edit a deployed migration: Drizzle applies
   only migrations newer than the last one it recorded, so an edit never
   runs.

**Verify.** In `infra/docker`, passing the data directory's real path and the
deployed image ID (step 3's `$candidate_id` after Start, the recorded rollback
image ID after Roll back, or
`$(docker image inspect --format '{{.Id}}' ephemera:latest)` when run
standalone):

```sh
docker compose ps
EPHEMERA_EXPECTED_DATA_DIR="$(cd <data directory> && pwd -P)" \
  EPHEMERA_EXPECTED_IMAGE_ID="<expected image ID>" \
  bun contract.ts container
```

`docker compose ps` shows the container healthy and the contract passes;
then open the hostname from an admitted user's browser. The container has
no logs by design:
`docker container inspect --format '{{json .State.Health}}' ephemera` shows
the health probes.

**Bump Bun.** `docker buildx imagetools inspect oven/bun:<version>-alpine`,
then update `BUN_VERSION` and `BUN_DIGEST` together with `@types/bun`.

### Local gateway

`./ephemera` (the launcher at the repository root, `ephemera.cmd` and
`scripts/ephemera/launch.ps1` on Windows, then `scripts/ephemera`) sets up
and runs the server without the container: for one person on this computer
behind the local gateway, or behind the operator's own proxy. The launcher
installs Bun when it is missing, asks for an upgrade below Bun 1.5, and
installs the dependencies `bun.lock` names on first use and again before it
builds a checkout that moved on;
every command reads `.env` itself (Bun's automatic `.env` loading is off),
with its values over the shell's, an empty one included. `.env`, the data
directory (unless `EPHEMERA_DATA_DIR` names another; a relative one is read
from the home, never from a version folder an update removes) and the run
state in `.ephemera/` live in the install's home: the checkout, or the
folder `EPHEMERA_HOME` names.

- `setup` writes `.env` from `.env.example`, atomically (a crash leaves the
  old file or the new one) and owner-only. Setup keeps valid keys in `.env`,
  otherwise saving a valid shell key or generating one. It refuses to generate
  a data key when `users/` contains any entry. It asks
  who uses Ephemera (just me, or behind a sign-in proxy), the username and
  port, and the model provider (the list in `scripts/ephemera/providers.ts`,
  kept equal to [Model providers](../README.md#model-providers) by a unit test), checks the
  provider's `/models` with the key, asks which listed model new libraries
  start with (`EPHEMERA_DEFAULT_MODEL`; Choose later in the app clears it),
  validates the whole configuration with
  the server's `loadConfig`, rebuilds if needed and restarts a running server. A saved
  API key is reused only for the base URL it was saved with. A value Bun's
  loader would read otherwise (`$`, a single quote, a backslash, a newline) is
  refused. Without a terminal, or with `--yes`, it takes flags and
  `EPHEMERA_UPSTREAM_API_KEY` instead, keeps the current access mode and
  default model unless a flag names one, and fails rather than asks;
  `--model` must be an ID the checked provider lists, with the closest
  listed IDs named when it is not (`--no-check` takes it as typed).
  `doctor` warns when the provider does not list the default model. A
  noninteractive setup starts a stopped server unless `--no-start` is set.
  Setup restarts an already running server to apply the new configuration.
- The served build lives in `.ephemera/web`, apart from `apps/web/dist`,
  which `bun run build` and e2e rewrite. A build is made in
  `.ephemera/web-next` with the installed `REVISION` or the checkout's commit,
  or a fresh name on every start if neither exists, as
  `EPHEMERA_BUILD_REVISION`, and swapped in only
  while the server is stopped, so `update` builds while the old version
  still serves. The server runs with the served build's revision, so an
  open tab offers a reload after an update.
- `start` checks the ports, then runs `scripts/ephemera/serve.ts` in its own
  session with its output discarded, as the container's logging driver
  `none` does; `--foreground` keeps it attached with the operational log on
  the terminal. `serve.ts` takes `.ephemera/server.json` exclusively (its
  PID and address), so a second start ends before anything listens. `serve.ts`
  hosts the optional gateway and spawns the app server in a separate process
  group. It translates terminal signals or a matching `.ephemera/stop.json`
  request into orderly shutdown over IPC, falling back to SIGTERM. Stop
  requests are polled every 300 ms and cleared on startup. Outside Windows,
  `stop` also signals the supervisor. After the server exits, the gateway gets
  up to five seconds to finish replies. Commands locate the supervisor through
  `server.json` and check its PID against the expected command-line suffix
  using `ps` or Windows CIM. `stop` confirms a save only from a matching PID
  and zero exit code in `exit.json`. `update` in a Git checkout runs
  `git pull --ff-only`, installs, builds and restarts when it was running.
  `.ephemera/` is Git-ignored and holds no content.
- `EPHEMERA_LOCAL_USER` turns the gateway on. The gateway listens on
  `127.0.0.1` at `EPHEMERA_LOCAL_PORT` (8780 unless set, never the server's
  own port); the server then listens on `127.0.0.1` too, and
  `http://localhost:<port>` replaces `EPHEMERA_ORIGIN`, so the root `.env`
  still serves `bun run dev`. Unset, `./ephemera` runs the server alone for
  a trusted authentication proxy of the operator's, which must meet
  the [deployment prerequisites](#prerequisites).
- The gateway (`scripts/ephemera/gateway.ts`) is that proxy for one user
  on this computer: a request whose `Host` is not the gateway's origin is
  refused with 421 before anything is forwarded (a page elsewhere can point
  its own name at 127.0.0.1); a GET or HEAD to `127.0.0.1:<port>` is
  redirected there with 308. It clears inbound `Remote-User` and proxy key
  headers, injects the proxy key and `EPHEMERA_LOCAL_USER`, preserves the
  tab's `X-Ephemera-User` and `Origin`, and strips Host, Accept-Encoding and
  hop-specific transport headers, never
  through the shell's `HTTP_PROXY`, never follows redirects, lifts its own
  idle limit for every request (the server bounds each one and keeps its
  streams alive) and aborts the server's request when the browser
  disconnects. A stop lets in-flight replies finish within the server's
  drain. It buffers, caches and logs nothing.
- On Windows, `install.ps1` supports PowerShell 5.1 and stays ASCII for its
  default script decoding. It uses `EPHEMERA_HOME` or defaults to
  `%LOCALAPPDATA%\Ephemera`. See [On Windows](../README.md#on-windows) for installation. It
  installs Bun with Bun's
  own installer, downloads the newest commit of `main` as an archive (no
  Git), unpacks it into `app-<commit>` with the system's `tar.exe`, records
  the commit in its `REVISION` file and names the folder in `current`. A
  shim `ephemera.cmd` in the home sets `EPHEMERA_HOME` and runs the current
  version's launcher; the home joins the user's `Path`, read and written
  raw in the registry so entries such as `%USERPROFILE%\...` stay
  expandable. Start menu and
  desktop shortcuts run `start --pause` (an error waits for Enter, so the
  window can be read), an optional Startup shortcut `start --no-open`; then
  it runs `setup`. Its steps throw rather than exit, so under `iex` the
  user's window stays open. Rerunning the installer repairs the shim, Path
  entry and Start menu and desktop shortcuts, then runs setup if `.env` is
  absent or update otherwise. The optional Startup shortcut is offered on a
  fresh install. Installed updates (`scripts/ephemera/release.ts`) download,
  install and build beside the current version before stopping a running server
  and switching `current`. They keep the previous version, prune older version
  folders and partial downloads where possible, and restart only if the server
  was running. A current version with a missing build is rebuilt in place.
  `EPHEMERA_REF` selects the release ref. On Windows, `doctor` skips POSIX mode
  checks. Access to the install home follows that directory's Windows
  permissions.
- Any program or account on the computer can reach loopback, so the
  gateway admits whoever uses the computer. It is not the hardened
  container: no read-only root, tmpfs or dropped capabilities.

## Browser baseline

Ephemera supports current Chromium-based browsers on desktop and Android. iOS
is unsupported: every browser there runs WebKit, which no test here covers.
iOS suspends a browser in the background and ends its connections, so a
chat reply is [held](GENERATION.md#generation-flow) for its tab and read
on when the tab returns; other long calls end with their connection there.
Playwright uses its bundled desktop Chromium (not branded
Chrome), so profile evidence covers that build. Same-document View
Transitions, `@starting-style`, popovers, `field-sizing`, anchor positioning
and scroll-driven animations are safe to use.

# Architecture

- Runtime: [Topology](#topology) · [Repository layout](#repository-layout) · [Stack](#stack) · [UI settings](STORAGE.md#ui-settings)
- Web: [Presentation](WEB.md#presentation) · [Editors and navigation](WEB.md#editor-arrival-and-navigation) · [Chat layout](WEB.md#chat-layout) · [Browser baseline](#browser-baseline)
- Models: [Generation](GENERATION.md) · [Memory](MEMORY.md) · [Cast](CAST.md) · [Usage](#usage-accounting) · [Creation](CREATION.md#ai-card-creation-and-rework) · [Images](CREATION.md#image-workflows) · [Rework](CREATION.md#ai-rework)
- Data: [Users and storage](STORAGE.md#users-and-storage) · [Sign-in expiry](STORAGE.md#sign-in-expiry) · [Native files](#native-files) · [Retention matrix](#retention-matrix)
- Operations: [Development](#development) · [Tests](#tests) · [Deployment checks](#deployment-checks) · [Deployment](#deployment) · [Deploy checklist](#deploy-checklist) · [Local gateway](#local-gateway)

## Topology

Shared deployments place Ephemera behind a trusted authentication proxy. Image
services are optional.

```text
Browser (SPA, chat in memory)
  -> trusted authentication proxy, e.g. SWAG with Authelia (TLS, identity, proxy key)
  -> Ephemera container (Hono API + static SPA), published on host loopback
  -> OpenAI-compatible upstream, e.g. CLIProxyAPI
  -> model providers

Ephemera container (for portraits and chat pictures only)
  -> ComfyUI server saved in Settings (plain ComfyUI or Atelier's private worker)

Atelier server (optional, for image-to-card creation only)
  -> Ephemera's published port, authenticated with EPHEMERA_INTEGRATION_KEY
```

For single-user local installs, `./ephemera` runs the same server behind its
built-in [local gateway](#local-gateway):

```text
Browser on this computer (http://localhost:8780)
  -> local gateway on 127.0.0.1 (injects configured user and proxy key)
  -> Ephemera server on 127.0.0.1:8790
  -> OpenAI-compatible upstream
```

[Atelier](https://github.com/SneakyShadyLurker/atelier-studio) can supply a
hardened private ComfyUI worker and send images to create character cards.
Plain ComfyUI works without Atelier (see [Image workflows](CREATION.md#image-workflows)).

## Repository layout

Bun workspace, strict TypeScript, ESM.

| Path | Owns |
|---|---|
| `packages/core` | Pure domain logic shared by server and web: cards and imports, prompt assembly, macros, lorebooks, token budgets, AI authoring, memory, cast, figures, and shared JSON responses (`src/responses.ts`). No direct I/O. |
| `apps/server` | Hono API: encrypted per-user SQLite storage (`src/persistence/`, migrations in `drizzle/`), model catalog, streaming chat, AI creation/rework, ComfyUI client, memory, cast, auth boundary, and static SPA serving. |
| `apps/web` | React SPA: screens, theme system, 3D figure studio, and in-memory chat store. |
| `infra/docker` | `@ephemera/infra`: Dockerfile, Compose file, healthcheck, and container security contract (`contract.ts`). |
| `e2e` | Playwright browser flows and the 69-row retention matrix against mock model and ComfyUI servers. |
| `scripts` | Affected-test planner, dependency persistence audit, roleplay evaluation harnesses, and native card checks. |
| `scripts/figure` | Pipeline for rebuilding the [3D figure](FIGURE.md#rebuilding-the-data) body model (`body.gnm`). |
| `scripts/ephemera` | `./ephemera` CLI launcher, setup wizard, updater, and local gateway (`ephemera.cmd` and `install.ps1` at root for Windows). |
| `packages/core/test-fixtures/imports` | Synthetic SillyTavern card import test corpus. |
| [Workflow fixtures](../packages/core/test-fixtures/workflows/README.md) | Paired ComfyUI UI/API exports, `/object_info` snapshots, and import expectations. |
| [Documentation](README.md) | Task index, user guides, principles, and subsystem references. |
| `data/` | Local development data directory (`EPHEMERA_DATA_DIR`, Git-ignored). |

## Stack

Major versions reflect architectural choices; manifests declare ranges,
`bun.lock` records exact resolutions, and `infra/docker/Dockerfile` pins Bun.

| Layer | Choice | Role |
|---|---|---|
| Runtime | Bun 1.5 | Server runtime, package manager, script runner |
| Build | Vite 8, `@vitejs/plugin-react` 6 | Dev server with Fast Refresh, production bundle (target Chrome 130 / Safari 18.4), native React Compiler (`oxc-transform-react`), build-time compiled `cn` tables, `.br`/`.gz` asset precompression |
| UI | React 19 with React Compiler | Components, View Transitions, automatic memoization |
| Routing | TanStack Router | Typed screens; shared lorebook editor for `/characters/$id/lorebook` and `/lorebooks/$id` (`entry` param selects index); Settings `window` param deep-links to a model's context field |
| Server data | TanStack Query 5 | Caches saved library data and serializes [settings saves](STORAGE.md#ui-settings) |
| Chat state | Zustand 5 | In-memory store without persistence (`chat/store.ts` + slices). Per-message selectors keep streaming updates local (coalesced at 16 ms in visible tabs, flushed on end or stop) |
| Styling | Tailwind CSS 4 | CSS-first tokens, built-in and custom palettes, responsive layout |
| Components | shadcn/ui on Base UI | Locally owned primitives in `components/ui` |
| Chat UI | AI Elements, Streamdown, remark-breaks, remark-smartypants, micromark-extension-directive | Scroll management, inert streaming Markdown, line breaks, smart punctuation, highlight/thought directives |
| Motion | Native CSS, View Transitions, Motion 15 | Panel presence, gestures, and layout transitions |
| Type and art | Geist, Marcellus, Atkinson Hyperlegible Next, local SVG/WebP | Bundled fonts, icons, and engravings (zero external requests) |
| Figure | three.js (WebGPU build), ONNX Runtime Web | On-demand [3D figure renderer](FIGURE.md) and [local portrait fitting](FIGURE.md#local-portrait-fitting) |
| Tracked changes | jsdiff (`diff`) 10 | Bounded whitespace-preserving word diffs (`diffWordsWithSpace`) for AI Rework, memoized and cleared with the review |
| Dates | dayjs (`utc`, `timezone`, `duration`, `relativeTime`) | Date/time macros in `packages/core` using browser timezone and DST |
| API | Hono 5 (`@hono/bun`), Zod 4 | Validated routes, streaming, typed RPC client, precompressed static SPA |
| LLM | AI SDK 7, `@ai-sdk/openai-compatible` | Streaming, abort handling, reasoning parts, provider compatibility |
| Storage | `bun:sqlite`, Drizzle ORM, `node:crypto` | [Per-user in-memory SQLite](STORAGE.md#library-schema), AES-256-GCM snapshots, encrypted portrait/album files |
| Cards | Custom PNG chunk walker + Zod schemas | Native strict envelopes (`ephemera` PNG chunk or JSON); import-only SillyTavern V2/V3 (`ccv3`/`chara`) converters; bounded PNG/ICC inflation checks |
| Images | sharp | Restricts decoders to PNG, JPEG, and WebP with pixel caps; strips metadata; outputs full PNG + thumbnail (<= 256 x 384) + medium WebP (covering 768 x 1152), JPEG vision copies, and quality-95 WebP album pictures + previews; concurrency capped (`uploadTurn`, 2 at a time) |
| Lorebook keys | re2js, `Intl.Segmenter` | Linear-time RE2 for untrusted card regexes; `Intl.Segmenter` whole-word boundaries for plain keys; deterministic work bounds; `Bun.hash` entry digests for timed state; re2js loads in browser only on lorebook editor routes |
| Evidence quotes | approx-string-match | Word-level Myers bit-parallel search for near-exact [cast keeper](CAST.md) grounding quotes |
| Tokens | gpt-tokenizer (server only) | Calibrated token budgeting against `effectiveWindow` (default cap 131,072); merge cache disabled; 1,024 UTF-16 chunking caps worst-case work; calibration clamps reported/estimated ratios to 0.5–2.0 (min 1,024 tokens, up to 1,000 models per user) |
| Quality | TypeScript 7, Biome 2, Vitest 5, Playwright | Typechecking, lint/format, unit tests, browser and retention suites |

### Subsystem guides

- Web: [Presentation](WEB.md#presentation) · [Editors and navigation](WEB.md#editor-arrival-and-navigation) · [Chat layout](WEB.md#chat-layout)
- Models: [Generation flow](GENERATION.md#generation-flow) · [Memory](MEMORY.md#memory) · [Cast register](CAST.md#cast-register)
- Authoring and images: [AI card creation](CREATION.md#ai-card-creation-and-rework) · [Image workflows](CREATION.md#image-workflows) · [AI Rework](CREATION.md#ai-rework)
- Storage and auth: [Users and storage](STORAGE.md#users-and-storage) · [Library schema](STORAGE.md#library-schema) · [Lifecycle](STORAGE.md#identity-and-storage-lifecycle) · [Sign-in expiry](STORAGE.md#sign-in-expiry) · [UI settings](STORAGE.md#ui-settings)

## Usage accounting

Server and browser validate bounded receipts using `callAccountingSchema`.
Middleware in `apps/server/src/usage.ts` records one row per model attempt
(including SDK retries, refusal retries, and helper repairs) with purpose,
model, status, finish reason, duration, time to first text, requested and sent
output caps, HTTP send count (`httpAttempts`), and reported input, cache read,
cache write, output, and reasoning tokens. An empty receipt means no model
call ran.

Narration emits `data-usage`; memory, cast, figure extraction, card, brainstorm, and rework
endpoints return `accounting` on completion; cover and scene streams report
the image-prompt call once. Image generation itself is excluded, and Atelier's
image-card route keeps accounting server-side only. Shared cast-sheet jobs and
memory retries reuse receipt IDs for client deduplication.

The prompt inspector's Usage section shows attempts for This request and
totals by purpose for This session. Missing cache counts stay unknown
(explicit zero renders as zero), failed or aborted calls show unknown usage
unless a receipt arrives, and no counts are converted to prices. Server
requests retain up to 128 attempts; the tab tracks up to 64 active requests
and 512 completed attempts (showing a truncation notice past the cap). Tab
usage records drop on Clear, reload, or `pagehide`; server-side receipts live
only in RAM for their request or job, except successful memory attempts cached
in the per-user idempotency map (targeting 16 entries) while the instance
stays loaded.

## Development

To run the dev server with `bun run dev`:

1. Install dependencies with `bun install`.
2. Create a root `.env`: either run `./ephemera setup --no-start` (which
   generates the required keys), or copy `.env.example` to `.env`, set
   `EPHEMERA_UPSTREAM_BASE_URL`, and fill in `EPHEMERA_PROXY_KEY` (at least 32
   random characters) and `EPHEMERA_DATA_KEY` (64 hex characters, e.g.,
   `openssl rand -hex 32`). Keep `EPHEMERA_ORIGIN=http://localhost:5173`, and
   stop any running launcher server (`./ephemera stop`).
3. Run `bun run dev` and open `http://localhost:5173`.

Vite's `/api` proxy reads the root `.env` to inject `X-Ephemera-Proxy-Key`,
`Remote-User`, and `X-Ephemera-User` (defaulting to `dev`, configurable via
`EPHEMERA_DEV_USER`). The dev shell omits `data-user`, and only the build
revision enters the client bundle. The local launcher overrides
`EPHEMERA_ORIGIN` at runtime, so keeping `http://localhost:5173` in root
`.env` works for both setups.

### Production CSP and build revision

In production, Hono sends the strict CSP and Trusted Types headers from
[Principle 2](PRINCIPLES.md#2-private-per-user) on every response. To run
without `eval` or `innerHTML`, the web bundle aliases `zod` to
`zod-jitless.ts`, uses micromark's table-based entity decoder, compiles `cn`
class-merge tables at build time (shared with Streamdown's `tailwind-merge`),
and stubs `rehype-harden` in favor of explicit inert and voice rehype plugins.
For [portrait scans](FIGURE.md#local-portrait-fitting), the shell can start
one same-origin module worker with a fixed path and a separate CSP. Only
that worker may compile WebAssembly. The page fetches the image, runtime
and models on demand and passes them to the worker. ONNX Runtime Web uses
one CPU thread with its proxy disabled. The worker has no network access.
An optional second view passes directly from the file picker to the worker.
Both views share one identity fit, each with its own camera and expression.
Only the compact [applied match](STORAGE.md#library-schema) reaches the server.
The renderer rebuilds the surface on demand from the shipped basis.

Vite emits `.br` and `.gz` sidecars for `.js`, `.css`, `.wasm` and `.svg` assets (and an
unzipped copy beside the `.gz` of those kept gzipped, `.gnm`),
served via `serveStatic({ precompressed: true })`, leaving HTML uncompressed
for per-request `HTMLRewriter` attributes (`data-theme`, `data-palette`,
`data-user`). Only Bun's pre-handler 413 body-size refusal bypasses app
headers.

To avoid schema mismatches when a server deploys while a tab stays open, the
container and local launcher stamp `EPHEMERA_BUILD_REVISION` into both the
SPA bundle and server responses (`X-Ephemera-Build`, `apps/server/src/build.ts`).
When `apiFetch` detects a mismatch, the shell offers a reload that respects
the chat leave guard.

### Roleplay evaluation harnesses

- `bun scripts/roleplay/compare.ts --model <id>` estimates prompt sizes and
  shared prefixes offline. Pass `--live` (requires `EPHEMERA_UPSTREAM_BASE_URL`
  and optional `EPHEMERA_UPSTREAM_API_KEY`) to run bounded live comparisons
  across fixtures (default and max 32 calls; `--comparison cast` compares
  prompts with and without the cast register across 5 fixtures / 20 calls).
  `scripts/roleplay/stdin.ts` supports piping an in-memory bundle to `bun -`.
- `bun scripts/roleplay/keeper.ts --model <id>` tests the cast keeper prompt
  across 27 synthetic fixtures offline or with `--live` (default cap 60 calls,
  max 90), checking repair, schema clamping, and `applyCastChanges`.
- Pass `--spread` on prompt comparisons to avoid backend routing affinity
  skewing runs, and collect around 50 calls per side before trusting small
  differences. Both harnesses print numeric diagnostics only and write no
  artifacts.

### Tests

A test earns its place when its failure would matter to a user, a plausible
edit could cause it unnoticed, and nothing cheaper proves it already. Each
behavior is proven once, at the lowest level that can:

| Level | Proves |
|---|---|
| Types, Zod schemas, lint | Shapes, exhaustive cases, forbidden APIs. No test repeats them. |
| `packages/core/src/**/*.test.ts` | The rules: imports, prompt assembly, lorebooks, memory, cast, figures. |
| `apps/web/src/**/*.test.ts(x)` | Store and helper logic without a browser. |
| `apps/server/test/*.test.ts` | Routes in process: storage, encryption, isolation between users, the boundary, failures of the services behind them. |
| `e2e/*.spec.ts` | A few journeys for each feature, what only a real browser does (scroll following, keyboards, focus, policy, axe at phone and desktop width) and the [retention matrix](#retention-matrix). |

Copy, class names, pixel values, animation timings, prompt wording and
combinations that take one path have no tests. A new case extends a table or a
journey before it becomes a test of its own, and a change removes the tests it
makes redundant.

| Command | Runs |
|---|---|
| `bun run test <files>` | The named unit test files. `--project` takes `core`, `server`, `web`, `figure`, `scripts` or `infra`. |
| `bun run test:affected` | What a change calls for: typecheck, lint, unit tests, `audit:persistence` and the browser specs of the areas that own the changed files. The change is every committed, uncommitted and untracked file against `origin/main` (`--base <ref>`). `--dry-run` prints the plan, `--no-e2e` leaves the browser out, `--workers` sets Playwright's. |
| `bun run check` | Typecheck, lint, all unit tests and `audit:persistence`. |
| `bun run test:e2e` | Builds and audits the SPA, then runs every browser spec, or those named in `EPHEMERA_E2E_SPECS=chat.spec.ts,events.spec.ts`. |

`e2e/areas.ts` is the one table of product areas: the source each is made of
and the specs that prove it. A change runs the specs of the areas that own its
files, not of everything that imports them, since types and unit tests answer
for the users of a module. Source without an area, dependencies and compiler
configuration take every spec. The `figure` project builds and settles bodies
and takes most of the unit suite's time, so it runs only for figure and
dependency changes.

Each browser test signs in as a user of its own and runs beside the others, on
ports derived from the checkout. The mock model and ComfyUI servers live in
`e2e/support`. A failed test runs once more alone at the end. One that passes
then counts as flaky and still fails the run, with a trace of the first
failure. `figure-studio` and `figure-portrait` draw a [3D figure](FIGURE.md)
in full Chromium and need a GPU. Unit tests wait on no production timer, and
lint forbids sleeps and `networkidle` in specs outside `e2e/support/waits.ts`.

## Native files

`packages/core` owns strict `{ format, version, data }` envelopes
(`NATIVE_VERSIONS`: character and prompt preset v2; lorebook and sampler
preset v1). Version-1 character and prompt-preset files upgrade automatically
on import through the same legacy folding and block-retirement helpers used
for stored libraries.

SillyTavern Character Card V2/V3, World Info, and Chat Completion preset
converters run at import time only (`packages/core/test-fixtures/imports`
holds the synthetic corpus). Legacy SillyTavern fields fold into the
description (`foldLegacyFields`); cards over `CARD_LIMITS.textLength` after
folding are refused. Prompt and sampler presets export independently at
`GET /api/presets/prompt/:id/export` and `GET /api/presets/sampler/:id/export`.

Run `bun run cards:check <folder>` to test real PNG/JSON cards through import,
native export round-trips, and mock prompt assembly completely in memory
(prints counts and error codes only, never filenames or card text). Keep
private card folders outside the repository or in ignored `.cache/`.

## Retention enforcement

How [Principle 1](PRINCIPLES.md#1-zero-retention) is enforced at each hop:

- Browser: the in-memory Zustand chat store clears on Clear, reload, and
  `pagehide`, renewing the pick seed and cache affinity ID. Leave guards and
  popup sign-in renewal protect open chats. See [HTTP caching](STORAGE.md#http-caching).
- Authentication proxy: buffering off, tmpfs request spill, proxy cache off,
  content-free access log, error log off, and long stream timeouts.
- Container: chat streams stay in RAM; held replies expire on release,
  `EPHEMERA_REPLY_HOLD_S` without readers, or timeout (`held.ts`). Stores
  validate strict schemas and write only AES-256-GCM files
  (`encrypted-file.ts`). Operational logs omit usernames and content; Docker
  adds read-only root, tmpfs `/tmp`, no swap, and logging driver `none`.
- Model upstream: request, debug, and error-body logs and dumps disabled,
  verified with synthetic canaries ([Deployment checks](#deployment-checks)).
- ComfyUI: plain mode streams images over WebSocket and cleans up queue,
  history, and `/free` cache after every run. Private worker mode keeps inputs
  and outputs in lease-scoped memory and removes them on release.
- Automated checks: `scripts/persistence-audit.ts`
  (`scripts/persistence-audit.json`) audits dependencies, source, HTML, and
  built SPA. The 69-row retention matrix below checks browser and server hops;
  `e2e/retention.spec.ts` also checks affinity ID isolation.

### Retention matrix

Each row sends a runtime canary (`zqcanary7w-<label>-<id>`), first proves the
canary reached the target surface, and then scans every applicable hop (raw
UTF-8, UTF-16LE, and all three base64 alignment offsets, verified by a
positive control in `e2e/server-writes.check.ts`). Any hop that cannot be
inspected fails as unverified.

Inspected hops:

- `B-store` checks `localStorage`, `sessionStorage`, `IndexedDB`, cookies
  (including HttpOnly), Cache Storage, OPFS, named storage buckets, service
  workers, and `window.name`.
- `B-url` checks the current URL, `history.state`, and Navigation API entries.
- `B-bf` navigates away and back; a restored page must be empty or report
  `response-cache-control-no-store`. `e2e/chat.spec.ts` also checks `pagehide`.
- `B-clip` verifies a pre-written clipboard sentinel remains untouched.
- `B-disk` scans raw bytes in the closed persistent browser profile directory
  (compressed records are not decoded; read alongside `B-store`).
- `S-data` scans raw bytes in the data directory and decrypts every
  `users/<name>/ephemera.sqlite.enc`, portrait, album file, and temp file with
  the test key (`dataDirContaining` in `e2e/support/scan.ts`). Undecryptable
  files fail as unverified.
- `S-tmp`, `S-log`, `S-home`, and `S-repo` scan server `TMPDIR`, stdout and
  stderr, `HOME`, and repo files modified during the run (excluding `.git`,
  `node_modules`, `.e2e`, and test reports or traces).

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

Producer legend (`MATRIX_ROWS` in `e2e/retention-matrix.ts`, marker files in
`.e2e/classes/`):

- `M` (`e2e/retention.spec.ts`): browser chat, memory, timed lorebook, event,
  macro, drop/reconnect (`drop` cuts connection 3 times plus Stop while
  reconnecting), malformed API (`bad`), and session expiry (`expiry`, via
  `e2e/support/signin.ts`).
- `S` (`e2e/server-writes.check.ts`): teardown scanning both main and serial
  server hops plus positive controls.
- `R` (`e2e/restart.spec.ts`): dedicated server process under `.e2e/restart/`
  killed with SIGKILL and SIGTERM mid-stream, then restarted.
- `CA` (`e2e/cast-retention.spec.ts`): cast keeper, errors, Clear mid-call,
  corrections, memory cast context, and cast sheet persistence.
- `C` and `CR` (`e2e/creator-retention.spec.ts`): creation drafts,
  brainstorms, ComfyUI cleanup, plus `crrst` (dedicated process under
  `.e2e/creator-restart/` killed with SIGTERM and SIGKILL, verifying plain
  ComfyUI's hard-kill residual risk). `e2e/creator.spec.ts` also verifies Keep
  persists only the final card and chosen portrait.
- `W` (`e2e/rework-retention.spec.ts`): single-card and collection rework
  drafts, rejections, and Apply.
- `SA` (`e2e/sheet-art-retention.spec.ts`): saved-character New art candidates
  and Use as portrait (verifying unpicked candidates and vision JPEGs vanish).
- `P` (`e2e/scene-retention.spec.ts`): scene pictures on private worker, album
  WebP encryption, errors, passages, Stop, and Clear.
- `WF` (`e2e/workflows-retention.spec.ts`): imported workflow prompt text
  stripped to `{{prompt}}` on Save.
- `I` (`e2e/image-card-retention.spec.ts`): server-only Atelier integration
  requests (kept card and re-encoded portrait only; notes, direction, and
  vision JPEG vanish).
- `n/a`: path does not reach that hop. Process RAM, swap, and browser
  internals remain outside local matrix claims.

### Deployment checks

After initial deployment, upstream restarts or upgrades, or proxy and image
service changes, run synthetic canaries (`zqcanary7w-<label>-<id>`) on your
live stack using inexpensive models. Prove each canary reached the surface
first, then count matches (without printing matched text) across every
controlled hop:

- Browser: storage APIs, URL, history, Navigation entries, and raw bytes in
  the closed profile directory (using the hostname as a positive control).
- Authentication proxy: log directory (content-free access log), tmpfs spill
  location, temp and cache directories, and container logs.
- Identity provider and tunnel: log files and container or process stdout and
  stderr.
- Container: `/data` raw bytes plus decrypted scan of every `users/<name>/`,
  `portraits/*.enc`, `pre-deploy/`, and `users.failed-*/` file with
  `EPHEMERA_DATA_KEY`; `/tmp` tmpfs; `docker diff` (only docker-init mount);
  health output; verify logging driver `none`.
- Host: data volume outside `/data`, `/tmp`, and deploy checkout.
- Upstream and ComfyUI: upstream request, debug, and error logs and dumps. If
  ComfyUI is enabled, check queue, history, output and temp directories, logs,
  and (on private worker) lease cleanup.

Never claim VM memory or disks, upstream RAM, CDNs, tunnels, or third-party
model providers clean (see [Outside our boundary](PRINCIPLES.md#outside-our-boundary)).

## Deployment

Keep these settings aligned between the container and surrounding services:

| Setting | Source of truth | Must match in |
|---|---|---|
| Public hostname | Deployment | Proxy site and access rules, `EPHEMERA_ORIGIN`, Atelier's `EPHEMERA_ORIGIN` |
| Published loopback port | `docker-compose.override.yml` `ports` | Proxy upstream target, Atelier's `EPHEMERA_BASE_URL` |
| Container port `8790` | `DEFAULT_PORT` (`apps/server/src/config.ts`) | Override `ports`, `Dockerfile` `EXPOSE` |
| Proxy key header `X-Ephemera-Proxy-Key` | `apps/server/src/boundary.ts` | Proxy header injection and inbound stripping |
| Proxy key & integration key | `infra/docker/.env` | Proxy config (`EPHEMERA_PROXY_KEY`) and Atelier (`EPHEMERA_INTEGRATION_KEY`) |
| Admitted users | Proxy access rules | None (user folders initialize automatically on first request) |
| Data encryption key | `infra/docker/.env` (`EPHEMERA_DATA_KEY`) | Your offline backup |
| Bun version & digest | `infra/docker/Dockerfile` (`BUN_VERSION`, `BUN_DIGEST`) | `package.json` `@types/bun` (checked by `dockerfile.test.ts`) |
| Optional container mounts | `infra/docker/docker-compose.yml` | `/run/comfyui-ca.pem` and `/run/workflows` (`Dockerfile`, `contract.ts`) |

Tune `EPHEMERA_REPLY_HOLD_S` (default `300`, max `3600`, `0` disables) for how
long disconnected chat streams stay in RAM. For Atelier image cards, keep
Atelier's `EPHEMERA_CARD_TIMEOUT_MS` (default `540000`) below Ephemera's
`EPHEMERA_REQUEST_TIMEOUT_MS` (default `600000`).

### Prerequisites

- A trusted authentication proxy (no swap) covering every route (including
  static assets and `/auth/renewed`), returning a login redirect or 401 when
  expired, stripping inbound identity headers, disabling request and response
  buffering and proxy caching, and writing content-free access logs.
- Explicit allow rules for intended users followed by a default deny rule for
  the hostname.
- An OpenAI-compatible upstream meeting [Principle 1](PRINCIPLES.md#upstream)
  and reachable from inside Docker (use `host.docker.internal` or a LAN IP for
  host services).
- Optional: a [ComfyUI service meeting retention rules](PRINCIPLES.md#comfyui),
  allowed via `COMFYUI_ALLOWED_ORIGINS` and configured in Settings > Pictures.

### Container

`infra/docker/Dockerfile` uses a digest-pinned `oven/bun` Alpine image (needed
for `sharp`'s `libstdc++`), runs as UID 1000 with strict runtime flags
(`apps/server/src/runtime.ts`: no `eval` or `new Function`), and stamps both
SPA and server with `VCS_REF` (`EPHEMERA_BUILD_REVISION`).

`infra/docker/docker-compose.yml` enforces a read-only root filesystem,
`noexec,nosuid,nodev` tmpfs `/tmp`, `logging: driver: none`, `cap_drop: ALL`,
`no-new-privileges`, `pids_limit: 256`, and a proxy-key healthcheck
(`infra/docker/healthcheck.ts`). Copy
`infra/docker/docker-compose.override.example.yml` to set equal memory and
swap limits, CPU cap, optional platform pin, and the loopback-only port
mapping.

`EPHEMERA_DATA_DIR` binds the host data directory (ideally on an encrypted
volume; missing paths stop startup rather than creating an empty directory).
Optional `COMFYUI_CA_FILE` and `EPHEMERA_WORKFLOWS_DIR` mount read-only at
`/run/comfyui-ca.pem` and `/run/workflows` (binding empty placeholders when
unset). Secrets live in Git-ignored `infra/docker/.env` (mode `0600`, copied
from `infra/docker/.env.example`). Generate `EPHEMERA_DATA_KEY` once with
`openssl rand -hex 32` and back it up.

`infra/docker/contract.ts` verifies both the Compose config before start
(`config`) and the live container after start (`container`), including
write-failure probes against `/` and `/app`.

### Deploy checklist

Run from `infra/docker` in a clean checkout of the target commit:

1. Tag the rollback image. If an `ephemera` container already exists, record
   its image ID (`docker container inspect --format '{{.Image}}' ephemera`),
   check its `org.opencontainers.image.revision` label, and tag it
   `ephemera:previous`.
2. Configure `.env` (mode `0600`) from `.env.example` and
   `docker-compose.override.yml` from `docker-compose.override.example.yml`.
   Keep every env line `NAME=value` with balanced quotes and single quotes
   around any value containing a literal `$` (Compose interpolates `.env`
   values even inside double quotes).
3. Build a candidate image. Check the Bun registry digest if bumping Bun, then
   build `ephemera:candidate` (not `ephemera:latest`) with
   `EPHEMERA_BUILD_REVISION` set to the full commit SHA and
   `EPHEMERA_BUILD_CONTEXT` pointing to an extracted `git archive` of that
   commit. Save its ID:
   `candidate_id=$(docker image inspect --format '{{.Id}}' ephemera:candidate)`.
4. Verify config before starting. Set `data_dir` to the intended absolute host
   data directory (matching `EPHEMERA_DATA_DIR` in `.env`):
   ```sh
   data_dir="/path/to/ephemera-data"
   EPHEMERA_EXPECTED_DATA_DIR="$(cd "$data_dir" && pwd -P)" \
     bun contract.ts config ephemera:candidate
   ```
5. Snapshot before database upgrades. Stop the running container. If `users/`
   has databases and migrations or native upgrades might run (or the previous
   revision is unknown), copy `users/` into
   `pre-deploy/<UTC timestamp>-<previous revision or unknown>/` (mode `0700`
   dirs, `0600` files, renamed atomically when complete). Prune old snapshots
   manually.
6. Start and verify. Retag and start:
   ```sh
   docker tag ephemera:candidate ephemera:latest
   docker compose up -d --no-build --wait ephemera
   ```
   Then verify health and security contract (using `$data_dir` and
   `$candidate_id`, or the recorded rollback image ID after a rollback):
   ```sh
   docker compose ps
   EPHEMERA_EXPECTED_DATA_DIR="$(cd "$data_dir" && pwd -P)" \
     EPHEMERA_EXPECTED_IMAGE_ID="$candidate_id" \
     bun contract.ts container
   ```
   Check health probes with
   `docker container inspect --format '{{json .State.Health}}' ephemera`
   (the container keeps no stdout logs by design). A healthy container that
   passes the contract is a finished deploy. After the first one, also sign in
   once through your proxy.
7. Roll back if needed. Stop the container. If upgrades may have modified
   databases, move live `users/` aside for inspection and restore the
   snapshot's `users/` directory as an exact copy (not an overlay). Retag the
   recorded rollback image ID to `ephemera:latest` and run
   `docker compose up -d --no-build --wait ephemera` using that revision's
   Compose file. Never edit a deployed Drizzle migration; write a forward
   migration instead.

To bump Bun, run `docker buildx imagetools inspect oven/bun:<version>-alpine`,
then update `BUN_VERSION` and `BUN_DIGEST` in `infra/docker/Dockerfile`
together with `@types/bun` in `package.json`.

### Local gateway

`./ephemera` (`ephemera.cmd` and `scripts/ephemera/launch.ps1` on Windows,
invoking `scripts/ephemera/main.ts`) manages non-container installs for either
single-user local mode or an external proxy.

It installs Bun if missing (requires Bun 1.5+) and installs `bun.lock`
dependencies on first use and before rebuilding a newer checkout. Every
command reads `.env` directly (`--no-env-file`) so `.env` overrides shell
variables, including empty values. `.env`, `data/`, and `.ephemera/` live in
`EPHEMERA_HOME` (or the repo root).

`setup` writes owner-only `.env` atomically from `.env.example`, keeping valid
existing keys and refusing to generate a new data key if `users/` is
non-empty. It prompts for access mode, username and port, provider (matching
[Model providers](../README.md#model-providers), verified by
`providers.test.ts`), API key (reused only for the same URL), and default
model after probing `/models`. Values containing `$`, `'`, `\`, or newlines
are rejected. With `--yes` or no TTY, it reads CLI flags and
`EPHEMERA_UPSTREAM_API_KEY`, validates `--model` against `/models` unless
`--no-check` is passed, restarts a running server, or starts a stopped one
unless `--no-start` is set.

Builds stage in `.ephemera/web-next` stamped with the commit or install
revision and swap into `.ephemera/web` only while the server is stopped
(leaving `apps/web/dist` untouched for dev and e2e). `start` launches
`scripts/ephemera/serve.ts` detached with stdio discarded (`--foreground`
keeps operational logs attached), locks `.ephemera/server.json`, and spawns
the app server. `stop` writes `.ephemera/stop.json` (plus SIGTERM on Unix),
verifies exit status via `exit.json`, and checks process identity via `ps` or
Windows CIM. `update` runs `git pull --ff-only` in clones (or downloads and
builds a side-by-side archive in Windows installs via `release.ts`), rebuilds,
and restarts if running.

Setting `EPHEMERA_LOCAL_USER` turns on `gateway.ts` on
`127.0.0.1:EPHEMERA_LOCAL_PORT` (default `8780`) in front of the server on
`127.0.0.1:8790`, overriding `EPHEMERA_ORIGIN` to `http://localhost:<port>`.
It rejects unexpected `Host` headers with 421, redirects `127.0.0.1` GET and
HEAD to `localhost` (308), strips inbound auth headers, injects the proxy key
and local username, forwards `X-Ephemera-User` and `Origin`, bypasses
`HTTP_PROXY`, never follows redirects, disables idle timeouts, and buffers,
caches, and logs nothing. Any local account or program can reach loopback, and
native installs lack Docker's read-only root and capability drops.

On Windows, `install.ps1` supports PowerShell 5.1 (ASCII-only), installs Bun,
downloads the `main` archive (or `EPHEMERA_REF`) into `%LOCALAPPDATA%\Ephemera`
(or `EPHEMERA_HOME`) without Git, unpacks via `tar.exe`, writes a `REVISION`
file and `ephemera.cmd` shim, adds the folder to user `Path` without expanding
registry variables, creates Start menu, desktop, and optional Startup
shortcuts, and runs `setup` (or `update` on reruns).

## Browser baseline

Ephemera targets current Chromium-based browsers on desktop and Android, and
Safari on iPhone from iOS 27, in the browser and as a Home Screen app.
Playwright tests run against bundled desktop Chromium, where
`story-scroll` plays the order in which Safari lays out, scrolls and
observes; what only Safari paints (its bars, its share sheet) is checked by
hand on an iPhone or its simulator. The simulator offers no WebGPU, so
[3D figures](FIGURE.md) need a real one.
Modern CSS and platform APIs (same-document View Transitions, `@starting-style`,
Popover API, `field-sizing`, anchor positioning, scroll-driven animations) are
supported by this baseline.

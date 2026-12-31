# Principles

Earlier principles take precedence over later ones. For product features, see
[Product](PRODUCT.md). For implementation and tests, see
[Architecture](ARCHITECTURE.md).

## 1. Zero retention

Ephemera keeps no chat transcript. The
[data table](PRODUCT.md#what-persists-and-what-vanishes) draws the exact line
between what belongs in your encrypted library and what lives only in memory.

The same zero-retention rule covers raw and rendered chat text, expanded
prompts, model reasoning, scene and image prompts, macro variables, lorebook
timed effects, event firing history, and the live cast register (snapshots,
corrections, removals, continuity cues, developments, evidence quotes, and
cast keeper inputs and answers). A saved Author's Note belongs to its preset;
its expanded text belongs only to the chat.

Usage receipts live in server memory for one request or job (except successful
memory attempts, whose outcomes and accounting stay cached in RAM per user
instance in the 16-entry retry map until evicted or the instance unloads). The
tab drops its usage ledger on Clear, reload, or `pagehide`. Missing token
counters stay unknown, and token counts never turn into prices.

All AI authoring and rework drafts stay in memory on every hop: uploaded
source images, notes, descriptions, brainstorm requests and feedback, ideas,
art directions, image prompts, candidate portraits, edit proposals, and review
state. Only these explicit actions write to your library:

- Keep saves a new card and chosen portrait. Sending an image from
  [Atelier](https://github.com/SneakyShadyLurker/atelier-studio) authorizes
  saving the generated card and portrait on arrival.
- Use as portrait replaces the portrait on an existing character.
- Apply saves accepted rework edits through the normal character save.

**Memory is on by default.** The UI discloses this wherever memory is offered
and in Settings. You can disable, edit, or erase it at any time. Validated
memory fields, manual edits, and turn counts persist with the character and
can contain phrases from chats. Each memory's ID is a one-way digest of the
attempt that wrote it. Source turns, span IDs, fold state, chat identity, and
recall selections stay transient. Memory follows the character across
personas; duplicating a character starts with fresh memory.

**Albums are on by default.** Finished pictures created during a chat (scenes,
selected passages, developed photos, and cast portraits) are saved with the
character. The UI discloses this where pictures appear and in Settings, and
you can turn it off, caption, download, or delete pictures at any time. Saving
triggers on the server once the image is rendered and its frame is dispatched
to the tab (without waiting for browser receipt confirmation); stopped,
failed, or abandoned runs before dispatch are not kept, a tab disconnecting
right after dispatch may miss a picture that still saved, and an encoding
error can leave a displayed picture unsaved. Only re-encoded metadata-free
pixels, picture kind, timestamp, dimensions, portrait subject name, caption,
and linked memory ID persist. Image prompts, source text, passages, chat
turns, and message links stay transient. The memory archivist can read a cast
snapshot up to the span end (excluding scene IDs and volatile state), and only
validated memory fields from its answer can cross into storage.

Chat content stays off disk and lives in memory only as long as needed across
the tab, gateway or authentication proxy, Ephemera server, and
operator-controlled model and image services. External services and host risks
limit this guarantee (see [Outside our boundary](#outside-our-boundary)).

### Browser

- Chat state lives in an in-memory store. Clear, reload, tab close, and
  `pagehide` empty it so the back/forward cache cannot restore old messages.
- Clearing is atomic: it advances a session epoch, aborts all in-flight
  generation and inspector requests, and discards late results from older
  epochs. Nothing can repopulate a cleared chat. After Remember and clear, the
  start page shows the newly saved memory (library data already stored on the
  server) until you start a new chat or clear again.
- Both local and global macro variable namespaces belong to the open tab
  between requests and never reach saved settings or a process-global server
  store. Requests and previews send validated copies transiently to server
  request memory; only explicit chat actions commit updated macro state for
  the active epoch.
- No chat content is written to `localStorage`, `sessionStorage`, `IndexedDB`,
  cookies, Cache Storage, URLs, query strings, or `history.state`. Ephemera
  registers no service worker.
- In chat, scene pictures sit as raw PNG bytes in the chat store and draw onto
  a `<canvas>` from an in-memory bitmap (never a URL or Blob). They stay
  outside the message array so no generation, preview, inspector, or memory
  call sees them. Clear, reload, `pagehide`, and deleting the parent message
  drop them; pictures on a deleted alternate move into its in-memory Undo
  record under the same rules. Album copies are library data loaded from the
  server with `Cache-Control: no-store`, keeping them off the browser's disk
  cache.
- Per-chat metadata (`{{pick}}` seed and cache affinity ID) lives in the same
  in-memory store and resets on Clear. The affinity ID leaves the tab only on
  generation requests; previews, logs, and storage never carry it, and the
  server holds it only for that request.
- Each generation request creates a random `streamId` kept in tab memory and
  held transiently in server RAM while the reply is held (and for up to 60
  seconds / 16 entries per user for early releases). It is sent only on that
  generation, on reconnect calls to resume a dropped stream, and on the
  release call that ends it; logs and persistent storage never carry it.
- Ephemera sets `Cache-Control: no-store, no-transform` on app responses and
  streams, overriding library defaults like the AI SDK's `no-cache` and
  keeping proxies such as Cloudflare from injecting scripts. The sole
  exception is versioned character and persona portraits, sent with
  `private, no-cache, no-transform` and a user-bound `ETag` so the browser
  revalidates every use against the auth boundary and the requester's own
  store. Portraits are library data, never chat content. Local gateway
  responses are `no-store`; Bun's pre-handler size refusal has no application
  cache headers.
- The composer disables browser autocomplete, and the page sets
  `translate="no"` to opt out of machine translation.
- Any dependency that persists state by default is configured not to or is not
  used.
- Data loss is intentional rather than accidental: leaving a non-empty chat
  asks for confirmation, and an expired proxy session renews in a popup window
  without leaving the chat (see Principle 2).

### Authentication proxy

Configure the proxy for Ephemera with request and response buffering off, any
unavoidable request-body spill on tmpfs, proxy caching disabled, content-free
access logs, URL-bearing error logs disabled, and long stream timeouts for
slow reasoning models.

### Container

- Chat requests stream upstream and are discarded when finished: no database
  rows, files, temp files (including tmpfs), caches, or queues retain chat
  content. Every request has a server-enforced timeout.
- Active chat reply streams can be held in process memory under the tab's
  `streamId` and user so a dropped connection (such as a phone switching apps)
  can resume from the exact byte it stopped at. A hold ends, aborting its model
  call and dropping its bytes, at whichever comes first: tab release (normal
  completion, Stop, Clear, or leaving the page), `EPHEMERA_REPLY_HOLD_S`
  seconds with no active reader (default 300), or the request timeout plus the
  hold window. Each user can hold at most eight replies. Setting
  `EPHEMERA_REPLY_HOLD_S=0` (or omitting `streamId`) disables holding and
  aborts upstream calls when the client disconnects. On shutdown, held replies
  end as soon as their last reader disconnects, and nothing outlives the
  process.
- Streams that end early (timeout, released hold, or error) terminate the HTTP
  response immediately instead of leaving bytes queued for a stalled reader.
- The persistence layer accepts only character, persona, preset, lorebook,
  event, memory, album, cast sheet, workflow, and settings schemas, so chat
  objects have no code path to the writable data mount. Events store only their
  definitions, never firing history. Saved memories store only validated
  summary fields, edits, and counts, never source turns. Cast sheets are read
  solely from the saved card (and greetings are read with `{{user}}` unnamed)
  so no chat text or persona reaches them. Imported workflows store only the
  graph with `{{prompt}}` in place of the file's original prompt text.
- Each user's SQLite database runs in memory and touches disk only as an
  encrypted snapshot. Full portraits, medium portrait renditions, and both
  sizes of album pictures live in separate encrypted files; portrait thumbnails
  stay inside the encrypted database snapshot. No plaintext database, image,
  temporary file, journal, or WAL reaches disk.
- Logs record only operational fields (route, status, duration, model ID),
  never usernames or content. Because error objects (including AI SDK errors)
  can embed prompt text, code logs only error class and HTTP status and
  overrides library handlers that print raw errors.
- A read-only root filesystem, RAM-backed `/tmp`, disabled swap, and Docker
  logging driver `none` add defense in depth. The data mount remains writable
  for encrypted user libraries.

### Upstream

Deployment prerequisite: disable request logging, debug logging, error-body
logging, and error dumps on the upstream API, and verify with a synthetic
canary ([deployment checks](ARCHITECTURE.md#deployment-checks)) after every
upstream upgrade or restart.

On CLIProxyAPI, enable `server.commercial-mode: true` with request logging,
debug logging, and error dumps off. CLIProxyAPI's documentation notes that
commercial mode is not a process-wide guarantee that all error text is
content-free; treat that as an explicit residual risk.

### ComfyUI

Ephemera works with either a plain ComfyUI server or Atelier's private worker
(an optional hardened ComfyUI backend with a leased memory protocol). The
rules below apply to both.

For portraits and scenes, ComfyUI receives the image prompt. On Atelier's
private worker only, Subject and Multiple Subjects scenes can also send a crop
of the card's stored portrait in memory as a face reference (the top third by
default, or the full portrait for face detection when
`EPHEMERA_SCENE_REFERENCE=sam3` is enabled on H3 Subject scenes). The face
detector receives no scene text and its mask stays between the worker and
Ephemera. Plain ComfyUI never receives portraits because its upload route
writes to disk, so it runs the text graph instead. Scenario cards never send a
portrait.

Plain ComfyUI returns images over WebSocket (`SaveImageWebsocket`). A
protocol-2 private worker holds ordered PNGs in lease-scoped memory so
authenticated status and output endpoints can recover from a broken socket;
releasing the lease removes both inputs and outputs. Ephemera checks every
workflow against an allowlist of in-memory node classes and always rejects
known disk-writing classes and save or preview names regardless of
`EPHEMERA_COMFYUI_EXTRA_NODES`. Ephemera does not inspect custom node
implementations, so operators must verify that any extra node class they add
stays memory-only. Accepted workflows have one `SaveImageWebsocket` output
(imports convert one saver or preview node to `SaveImageWebsocket`).

Private worker mode requires passing the full
[capability check](CREATION.md#image-workflows) (job status, memory outputs,
preview control, lease renewal, admission, execution budgets, residency
tracking, and build/allowlist/limits metadata). Only HTTP 404 on the privacy
handshake selects plain native mode; any other missing or invalid capability
fails closed. Ephemera disables private-worker previews. Waiting for busy
admission (up to 300 seconds) or a starting worker (up to 60 seconds) stays
inside the original request deadline. Queue position travels only as a bare
integer header.

Deployment prerequisite: no prompt-bearing logs, disk output, or retained
history. Atelier's private worker enforces this through lease release and a
reaper: releasing a lease cancels or removes the job and cleans up its history
and assets; active leases expire after 120 seconds without status checks, and
jobs still running 60 seconds after release or exceeding their execution
budget restart the worker. Ephemera retries failed releases rather than
waiting for timeouts. The last run's tensors and prompt references remain in
worker memory until the worker recycles after 180 idle minutes.

Depending on model, device, and cache settings, ComfyUI samplers may back
their runtime model cache with an anonymous file. On Linux this uses in-memory
`memfd`; on Windows it creates a temporary file deleted on close. Run ComfyUI
on Linux to keep that cache off disk.

Plain ComfyUI does not isolate jobs on its own, so after every run Ephemera
removes its prompt from the queue, deletes its history entry, and calls
`/free` (`unload_models: false, free_memory: true`), which clears the executor
cache across the instance for all clients. Ephemera requires native atomic
cancellation at `/api/jobs/<id>/cancel` and never falls back to `/interrupt`.
Cleanup waits briefly for retirement evidence (preferring its own history
entry), never lets an unreadable queue skip history deletion or cache release,
retries failed cleanup, and runs bounded follow-up checks (up to 5 minutes for
running jobs, 1 minute for unacknowledged submits or unreadable queues).
Orderly shutdown cancels active runs and waits up to 8 seconds for cleanup
(see [cleanup bounds](CREATION.md#image-workflows)).

Residual risks: if Ephemera is hard-killed mid-job or cleanup stays unresolved
after retries and follow-up (logged by reason code only), prompt text remains
in plain ComfyUI's memory until restart or history eviction.

### Diagnostics and evidence

Enable disk-backed logs (Docker's `local` driver or upstream request logs)
only while reproducing a bug with synthetic content and no real chats running,
and switch them off afterwards.

Test every content class and failure path at every controlled hop. Confirm
each synthetic canary existed before scanning for it, and report any hop that
could not be inspected as unverified rather than clean. Track local coverage
in the [retention matrix](ARCHITECTURE.md#retention-matrix) and verify live
deployments with the [deployment checks](ARCHITECTURE.md#deployment-checks).

### Outside our boundary

Ephemera cannot control:

- retention, prompt-cache, and routing policies of upstream model providers
  (when enabled, Ephemera sends a chat affinity ID to help reuse prompt
  caches);
- memory paging by the host OS or hypervisor, including on native installs;
- browser internals such as tab thumbnails, session restore, crash reports,
  and cloud spellcheck or translation features;
- browser extensions and user screenshots.

## 2. Private, per user

Ephemera sends no telemetry, analytics, crash reports, or third-party network
requests. Fonts, icons, and illustrations are bundled locally.

In production, Content Security Policy permits only same-origin scripts,
styles, fonts, images, and connections. Inline scripts, inline styles,
frames, objects, custom base URLs, and framing are blocked. `form-action` is
restricted to `'self'`. Dynamic style properties are set through the CSSOM.
The page's `script-src` remains `'self'` and blocks WebAssembly.

The app shell may start one dedicated worker at the configured origin's
`/assets/portrait-worker.js`. Trusted Types guard script sinks. The only
permitted policy, `ephemera-portrait`, returns the fixed worker URL. Only
the worker response permits WebAssembly compilation. Its policy blocks
network requests, imported scripts and child workers. [Portrait matching](FIGURE.md#local-portrait-fitting)
runs locally on request. The optional second photo stays on the device.
Temporary crops stay in tab memory and clear on `pagehide`. Applying a
match saves only 170 neutral identity weights, the portrait version when
available, a source crop key for a joint fit and any selected colour and
feature measurements in the character's encrypted `figure_profiles` row.
Images, raw landmarks and mesh buffers never enter that row.

In single-user local mode, the loopback gateway assigns the configured
username to every local request, so every account and program on that machine
must be trusted. Shared installs require a trusted authentication proxy that
clears inbound identity headers and injects `Remote-User` plus
`X-Ephemera-Proxy-Key`. User routes reject invalid credentials or usernames
before opening or creating a library. `GET /api/health` accepts the proxy key
alone and opens no user instance. Docker publishes only on loopback. Atelier
can call one route (`POST /api/creator/card/from-image`) using its own
separate `EPHEMERA_INTEGRATION_KEY`, a proxy-verified `Remote-User` allowed by
Atelier's `EPHEMERA_USERS`, and an exact `Origin`.

Each user's characters, personas, presets, lorebooks, events, memories,
albums, portraits, and settings live in a separate database instance and
directory, encrypted with a key derived for that user. No route, cache, or
server state lets one user read, list, change, or infer another user's data.

Every tab records the username it loaded as. Any request bound to a different
user (or any proxy write bound to none) is rejected before touching data. If
you sign back in as another user, the tab hides itself and reloads as the new
user.

Because a proxy session cookie may be shared across sibling apps on the same
domain, state-changing requests require an exact `Origin` match and a JSON
content type (multipart is allowed only for card/lorebook imports, portrait
uploads, and Atelier image cards). CORS is disabled.

API calls never follow redirects, and Ephemera itself never returns HTTP 401
or a redirect (portraits return 304 only for cache revalidation). A proxy
redirect or 401 marks the session expired without leaving the chat. Choosing
Sign in opens a separate window that returns to a same-origin renewal page,
notifies the original tab, and closes. Once the same user returns, the tab
retries pending work once with the chat intact.

The upstream API key lives only on the server. Outbound calls go only to the
configured OpenAI-compatible upstream and to ComfyUI origins listed in
`COMFYUI_ALLOWED_ORIGINS`. ComfyUI URLs come only from Settings (never from
card or model text), its token and CA certificate stay on the server, and
redirects are never followed. Candidate portraits decode directly from memory
rather than from URLs.

## 3. Untrusted content stays inert

Character cards come from the internet and models echo untrusted text. Every
card field, lorebook entry, and model reply is treated as untrusted data.

- Markdown renders with raw HTML off. Links and images inside cards and
  replies are inert: images never load, and links display their URL as plain
  text instead of navigating. Renderer defaults that allow more (such as
  Streamdown's default link and image prefixes) are locked down and tested.
- File imports validate against Zod schemas with size caps. Recognized fields
  become typed native data; unknown extensions and transport metadata are
  dropped. Conversion runs only at import or startup, never during generation.
- Avatars accept only PNG, JPEG, or WebP. The server checks pixel and byte
  caps, decodes and re-encodes them with metadata stripped, and serves them
  with an explicit content type and `X-Content-Type-Options: nosniff`. SVG
  uploads are rejected. Export metadata is stored separately from the image.
- URLs inside cards are never fetched.

## 4. A premium, calm experience

When no model is selected, the start screen leads with the model picker.
Picking a character is optional. Drafts stay intact while choosing a model,
and focus moves to the next usable control.

Headings and the wordmark use Marcellus, UI controls use Geist, and story
prose uses Atkinson Hyperlegible Next. Story replies sit on the main canvas
while your own messages align to the trailing edge. Speakers are named once
for assistive technology, character names stay visible during their turn, and
the header title yields while the character's nameplate is visible. One
portrait accompanies the latest reply (above the text on phones, beside it on
wider screens); a chat view with the 3D figure adds one stage outside the prose,
which never narrows below a comfortable measure for it. Prose wraps around 75
characters per line, centered with aligned header controls. Above 1080p,
interface scale and measure grow together up to 125% at 4K.

Navigation stays labelled at every width, and Chat and Edit stay separate
controls without requiring hover. The composer keeps message input, Send or
Stop, Persona, and Sampler together. Empty search results stay compact.
Engraved illustrations appear only on openings, empty states, recovery
notices, and card creation.

Keyboard access, visible focus rings, responsive phone-to-desktop layouts,
system theme, and reduced motion are supported throughout. All six built-in
palettes meet the same contrast floors in light and dark; custom palettes warn
on low contrast without blocking save. Optional Atmosphere tint gently leans
surfaces toward the active portrait's hue while keeping lightness and contrast
floors intact (weakening for mixed hues, off for grey or missing portraits),
with colour sampling kept strictly in tab memory.

Short, interruptible motion highlights arrivals, swipes, and panels. At rest,
only the crescent's light trail moves. During a reply, light traces around the
portrait (or along the name rule on phones or without a portrait), closing on
completion and fading on Stop or failure. A focused non-empty draft adds a
faint still ring. Scroll anchoring stays stable while Markdown resolves,
streamed words fade in (except on Continue), quick saves delay "Saving" text,
and reduced motion disables travel animations and paints words immediately.

## 5. Efficient by default

Roleplay quality comes before token savings. Prompt, context, and caching
optimizations stay only when character fidelity, continuity, and immersion
hold up.

Routes are code-split for a small initial bundle, then route and chat chunks
preload after first paint while the session is fresh (session continuity
outranks on-demand loading). The [3D figure](FIGURE.md) code and body data are
the exception: they load only when you open a figure or play in a chat view
that shows one, which is never the default. Failed chunk loads show
an inline recovery state without reloading the tab or losing the chat.

Fine-grained Zustand selectors and the React Compiler keep streaming token
updates local to the active turn instead of re-rendering the whole thread.
Prefer built-in web platform features (View Transitions, `@starting-style`,
Popover API, `field-sizing`) over extra libraries.

## 6. Built from maintained parts

Use maintained libraries for commodity work and write custom code only for
what sets Ephemera apart: prompt assembly, swipes, and the zero-retention
model. Keep one owner per rule: card parsing, prompt assembly, macros, and
lorebook activation live in `packages/core` and are shared by server and UI.

Validate every boundary with Zod. Use strict TypeScript with no `any`
(generated files like `routeTree.gen.ts` excepted). Stick to current stable
releases (excluding transitive pins outside our control) and verify installed
library documentation before using APIs. Tests exercise behavior, starting
with the retention matrix.

Support inbound SillyTavern Character Card V2/V3 (PNG and JSON with embedded
lorebooks), World Info, and Chat Completion preset imports. Convert recognized
fields into native typed data, fold unsupported card text fields into the
description, and report every change or omission. Exports use strict versioned
native envelopes (prompt and sampler presets export independently). Foreign
formats are inbound only, so Ephemera carries no legacy constraints.
SillyTavern is AGPL-3.0: never copy its source code.

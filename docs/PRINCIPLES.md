# Principles

Ranked: when two principles conflict, the higher one wins.

## 1. Zero retention

Ephemera never persists chat content anywhere it controls. "Chat content"
means messages, swipes, drafts, assembled prompts, model output, reasoning
and session-only state such as local and global macro
variables, the lorebook's timed effects and which event fired on which
reply, the scene pictures painted from the chat with the source and
image prompts written for them, and the cast register: who is in the
story and how they stand, its snapshot per reply, the owner's corrections
and removals, and the keeper call's input and answer. Raw model text and its filled display text are both chat content.
Cast developments, continuity cues and literal grounding quotes follow the
same boundary. The server collects attempt receipts in memory for one request
or job. The tab keeps the session ledger until Clear, reload or `pagehide`.
Missing counters remain unknown, not zero. Counts do not establish price.
The Author's Note belongs to the prompt preset and persists with it; the
prompt it expands into is chat content. The chosen character,
persona, model and theme are UI settings, not chat content: they persist on
the server with the other settings, never in browser storage.

Creation drafts follow the same rules as chat content on every hop: all
creation inputs and unaccepted outputs are transient, including descriptions,
unkept cards, art directions, image prompts, candidate portraits (for new or
saved characters), brainstorm requests, feedback and ideas, rework requests,
proposals and review state, and uploaded image-card sources, notes, directions
and answers. A saved portrait shown to the prompt model remains character data.
Keep turns a card and its chosen portrait into ordinary character data; Use as
portrait saves the one chosen image for a saved character; Apply saves only
accepted edits through each character's ordinary save. For a card created from
an image sent by [Atelier](https://github.com/SneakyShadyLurker/atelier-studio),
the send counts as Keep for the resulting card and portrait on arrival, and
nothing of an unkept request persists. Everything else is dropped.

Memory is on by default for every character until its owner turns it off.
Disclose this where memory is offered and in Settings, and let the owner
disable, edit or delete it. Validated memory fields, owner edits and
bookkeeping such as the number of turns covered persist encrypted per user as
character data. A memory may carry phrases from the chat, as a kept card
carries its description. The source span, turns and IDs, chat identity, which
turns are folded and which memories a chat carries stay transient in the open
tab as chat content. Memory belongs to the character across personas, under the
new player name; duplicates have independent memory. An archivist may read cast
context only from a snapshot at or before its span ends, without scene IDs or
volatile state; that context never writes directly to character data, and only
validated memory fields cross from the model answer into persistence.

The retention boundary covers the browser tab, the local gateway or trusted
authentication proxy, the Ephemera server, and any OpenAI-compatible upstream
or ComfyUI image backend the operator controls. Each keeps chat content off
disk and in memory only as long as needed, subject to the backend cleanup
limits and outside risks below.

**Browser**
- Chat state lives in an in-memory store. Clear, refresh, tab close and
  `pagehide` empty it, so the back/forward cache cannot restore it.
- Clearing is one operation: advance a session epoch, abort every in-flight
  generation and inspector request, and drop any late result tagged with an
  older epoch. Nothing may repopulate a cleared chat.
- Both macro namespaces belong to the current chat in this tab. Neither
  reaches saved settings or a process-global server store. A request and a
  preview evaluate on validated copies; only an explicit chat action may
  commit the returned state for its still-current session epoch.
- No chat content in localStorage, sessionStorage, IndexedDB, cookies, Cache
  Storage, URLs, query strings or history state. No service worker.
- A scene picture is PNG bytes in the chat store, drawn onto a canvas from
  a bitmap decoded in memory, never a URL or a Blob, and outside the
  messages, so no generation, preview, inspector or memory call carries it.
  Clear, refresh and `pagehide` drop it, and so does deleting the message
  it follows.
- Per-chat metadata, the `{{pick}}` seed and the cache affinity id, lives
  in the same memory and is renewed on Clear. The affinity id leaves the
  tab only with a generation request; previews, logs and storage never
  carry it, and the server holds it for the request alone.
- Ephemera sets `Cache-Control: no-store, no-transform` on app responses,
  streams included, overwriting library defaults such as the AI SDK's
  `no-cache`; `no-transform` keeps proxies such as Cloudflare from rewriting
  responses to inject scripts. The one exception is a character or persona
  portrait requested by its current version, sent `private, no-cache,
  no-transform` with a user-bound validator: the browser revalidates before
  every use against the boundary and the requester's own store, so another user
  is never answered from a cached copy. Portraits are never chat content. The
  local gateway's own responses are `no-store`, and Bun's pre-handler size
  refusal carries no application cache headers.
- The composer disables autocomplete and the page opts out of machine
  translation (`translate="no"`).
- A dependency that persists state by default is configured not to, or is
  not used.
- Loss is intentional, not accidental: leaving a non-empty chat asks for
  confirmation, and an expired proxy session is renewed without
  navigating the tab away (see principle 2).

**Authentication proxy**
- Ephemera's site turns off request and response buffering, keeps any
  unavoidable request-body spill on tmpfs, disables
  proxy caching, writes a content-free access log, disables the URL-bearing
  error log and allows long-lived streams for slow reasoning models.

**Container**
- Chat requests stream upstream and are forgotten when the response ends:
  no database rows, files, temp files (tmpfs included), caches or queues
  hold content. The server aborts the upstream call when the client
  disconnects and bounds every request's lifetime.
- The persistence layer accepts only character, persona, preset, lorebook,
  event, memory, cast sheet, workflow and settings schemas, so chat objects
  have no path to the writable data mount. An event is its definition; which event
  fired where never reaches it. A saved memory holds validated memory fields,
  owner edits and bookkeeping such as the number of turns covered; the span it
  was written from never reaches it. A cast sheet is character
  data read from the card alone: the people it names and their fixed
  details, never a chat's state. A workflow is the graph Ephemera runs,
  with `{{prompt}}` where the prompt goes; the text the file had there never
  reaches it.
- Each user's in-memory database reaches disk only as an encrypted snapshot.
  Full portraits and available medium renditions use separate encrypted files.
  Thumbnails stay in the snapshot. No plaintext database, image, temporary
  file, journal or WAL reaches disk.
- Logs carry operational fields only: route, status, duration, model id.
  They never carry a username.
  Error objects can carry the prompt (the AI SDK's do), so code logs error
  class and status only and overrides library error handlers that print raw
  errors.
- Read-only root filesystem, RAM-backed `/tmp`, no swap and logging driver
  `none` narrow where a bug could write. They are defence in depth, not a
  write barrier: the data mount stays writable.

**Upstream**
- Deployment prerequisite: no request, debug or error-body logging and no
  error dumps, verified with a canary ([deployment checks](ARCHITECTURE.md#deployment-checks))
  after every upstream upgrade or restart. On CLIProxyAPI that means
  `server.commercial-mode: true` with request logging, debug logging and
  error dumps off. CLIProxyAPI's documentation notes that commercial
  mode is not a process-wide guarantee that error text is content-free; that
  residual risk is stated, not hidden.

**ComfyUI**
- Ephemera runs on a plain ComfyUI or on Atelier's private worker, an
  optional hardened ComfyUI backend with a private worker protocol that
  Ephemera supports. The rules below hold for both.
- It receives the image prompt for a card's portraits or for a scene picture
  (written from the card and the chat's latest turns) and, on Atelier's
  private worker only, the top third of a Subject or Multiple Subjects card's
  stored portrait as an in-memory job input for the workflow's reference
  graph, removed with the job's lease. A plain ComfyUI never receives the
  portrait, because its upload route writes to disk; it runs the text graph
  instead. A Scenario card sends no portrait. Images return over the
  WebSocket in plain native mode. A protocol-2 private worker's opted-in memory
  sink holds the ordered PNGs under the request's lease so its authenticated,
  lease-scoped status and output endpoints can recover a broken socket.
  Releasing the lease removes these outputs with the inputs. Operators must
  verify that every added node class is memory-only. Ephemera checks graph
  classes against its allowlist of in-memory classes and rejects known
  disk-writing classes and save or preview names whatever the operator adds to
  the allowlist: a server graph using a disallowed class stops the start, and a
  user's workflow using one is refused when saved and never runs. Accepted
  templates have one in-memory `SaveImageWebsocket` output (during import, the
  file's one image saver, else its one preview, or with several the chosen
  output, is normalized to `SaveImageWebsocket` first). Private mode requires
  passing the complete [capability check](ARCHITECTURE.md#ai-card-creation-and-rework),
  including job status, memory image outputs, preview control, lease renewal,
  admission, execution budgets, residency tracking, and build, allowlist and
  limits metadata. Only HTTP 404 on discovery selects native mode; other
  missing or invalid capabilities fail closed. Ephemera opts out of
  private-worker previews. A busy admission wait, at most 300 seconds, and
  a wait for a worker that is starting, at most 60 seconds, both stay within
  the original request deadline and do not extend rendering or retention
  lifetimes. The worker's waiting-list place is a bare integer header, never
  content.
- Deployment prerequisite: no prompt-bearing logs, no disk output and no
  retained history. Atelier's private worker meets this: releasing
  a job's lease removes or interrupts the job, and the worker's reaper removes
  its history and lease assets. Terminal and unsubmitted leases expire;
  active work is released after 120 seconds without a successful scoped status
  observation. Released work still running 60 seconds later, or work reaching
  its immutable admitted execution budget, restarts the worker. Ephemera retries
  failed releases rather than waiting for these bounds. The last run's tensors
  and prompt references stay in that worker's memory until it recycles itself after 180 idle
  minutes; continued activity postpones that. Active cancellation requires
  release intent to reach the worker; a failed or lost response cannot
  prove it did.
- ComfyUI's samplers may back their runtime model cache with an anonymous
  file, depending on the model, the device and the cache settings. On Linux
  that file lives in memory (memfd); on Windows it is a temporary file deleted
  on close. Run ComfyUI on Linux to keep that cache off disk.
- A plain ComfyUI does not meet that prerequisite on its own, so after every
  run Ephemera removes its prompt from the queue, deletes its history entry
  and requests an instance-wide executor-cache release (`/free` with
  `unload_models: false, free_memory: true`), which also clears other clients'
  cached results. Ephemera requires native atomic cancellation at
  `/api/jobs/<id>/cancel`, cancels only its own job and never falls back to
  `/interrupt`; HTTP 200 alone does not prove a job stopped. Cleanup waits
  boundedly for retirement evidence (preferring its own history entry), never
  lets an unreadable queue suppress history deletion or cache release,
  repeats a successful global cache release only on fresh retirement evidence,
  retries failed cleanup and runs bounded follow-up for late admission or
  history (up to five minutes while still stopping, one minute for an
  unanswered submit or unreadable queue). An orderly stop ends active runs and
  waits up to eight seconds for cleanup. See [cleanup and shutdown
  bounds](ARCHITECTURE.md#ai-card-creation-and-rework).
- Residual risks: if Ephemera is killed mid-job rather than stopped, or
  cleanup stays unresolved after retries and follow-up (logged by reason only),
  prompt text remains in that instance until it restarts or its history limit
  drops it.

**Diagnostics.** Disk-backed logging (the container's `local` driver,
the upstream's request logs) is enabled only to reproduce a fault with
synthetic content while no real chat runs, and is switched off afterwards.

**Evidence, not proof.** Retention tests are regression evidence across a
matrix: test each applicable content class and failure path at every controlled
hop. Establish that the canary existed before scanning for it. Report any hop
that could not be inspected as unverified, never as clean. Keep the case
inventory in the [retention matrix](ARCHITECTURE.md#retention-matrix) and verify
real services with the [deployment checks](ARCHITECTURE.md#deployment-checks).

**Outside our boundary:**
- model providers behind the upstream set their own retention, prompt-cache
  and routing policies; when supported and enabled, Ephemera sends a chat
  affinity id to encourage cache reuse;
- the host OS or hypervisor may page process memory, including on a native
  install;
- browser internals (tab thumbnails, session restore, crash reports) and
  cloud features the user enabled (enhanced spellcheck, translation);
- browser extensions and screenshots.

## 2. Private, per user

- No telemetry, analytics, error-reporting services or third-party requests.
  Fonts, icons and assets are bundled.
- Content Security Policy: production permits only same-origin scripts, styles,
  fonts, images and connections, blocks inline scripts and styles, workers,
  frames, objects, base URLs and framing, and restricts form actions to the same
  origin. `script-src` is never widened. Libraries set dynamic properties
  through the CSSOM. Trusted Types guard script sinks, and the page cannot
  create a policy.
- For a single-user local install, the loopback gateway gives requests the
  configured library identity; every account and program on that computer must
  be trusted. Shared installs require a trusted authentication proxy whose
  access rule admits each user, each to their own data alone. The proxy clears
  inbound identity headers and injects `Remote-User` and an
  application-specific proxy key; user routes reject an invalid credential or
  username before opening or creating a library. The health probe accepts only
  the proxy key and opens no user instance. The container's published port is
  loopback-only. A second trusted caller, Atelier's server, presents its
  own key, which opens one route: creating a character from an image. It
  still names a valid username and the exact Origin, and the card lands in
  that user's own instance. Atelier forwards only its proxy-verified
  user and sends only for users its `EPHEMERA_USERS` allows, so the
  `Remote-User` the integration key carries is a verified identity.
- Each user's characters, personas, presets, lorebooks, events, memories,
  portraits and settings live in a separate instance and folder, encrypted at rest under a key
  derived for that user. No route, cache or server memory lets one user read, list, change or infer
  another's data.
- A tab is bound to the user it loaded as. A request bound to a user other
  than the one `Remote-User` names, or a write through the proxy bound to none, is
  refused before it reaches any data, so
  after a re-login as someone else the tab never shows or writes the
  previous user's data; it hides itself and reloads.
- The proxy's session cookie may be shared with sibling apps on the domain, so unsafe
  requests require an exact `Origin` match and a JSON content type
  (multipart only for card and lorebook imports, portrait uploads and
  Atelier's image cards). No CORS.
- A sign-in redirect or proxy 401 marks the session expired; API fetches never
  follow redirects, and Ephemera's own API never answers 401 or a redirect (a
  portrait's 304 only revalidates its cached image). The tab never navigates:
  choosing Sign in opens a separate window that returns to a same-origin page,
  notifies the tab and closes. Once the same user returns, the tab retries
  pending work once and keeps the chat intact.
- The upstream API key lives only on the server.
- The server calls two upstreams the owner configured, the
  OpenAI-compatible upstream and ComfyUI, and nothing else. The ComfyUI address comes only from settings,
  never from card or model text, and must be one of the origins the owner
  allows on the server; its token and certificate live only on the server,
  the token goes to an allowed origin only. Neither upstream's redirects
  are ever followed. The browser's policy does not change: candidate portraits are
  drawn from memory, not loaded from a URL.

## 3. Untrusted content stays inert

Character cards come from the internet and models echo them. Every card
field, lorebook entry and model reply is untrusted text.

- Markdown renders with raw HTML off. Images and links from cards and
  replies are inert: images are not loaded, links show their destination as
  text and are not followed. Renderer defaults that allow more (Streamdown
  allows all link and image prefixes) are tightened explicitly and tested.
- Imports are validated against the card schemas with size limits. Known
  fields become typed native data; unknown extensions and transport metadata
  are discarded. Conversion happens at import or startup, never during generation.
- Avatars: PNG, JPEG or WebP only, decoded and re-encoded server-side with
  pixel and byte caps, metadata stripped, served with an explicit content
  type and `nosniff`. No SVG. Card data needed for export is stored
  separately from the image.
- URLs found inside cards are never fetched.

## 4. A premium, calm experience

- Typography and spacing carry the design; chrome stays quiet so the story
  is the focus.
- Two voices, told apart at a glance by place and surface, never by colour
  alone: the character's prose is set in a reading sans, open on the canvas
  across the story; the owner's lines are set in the interface sans on a
  quiet slip at the trailing edge, so an exchange reads as two people and
  not as a transcript.
- Every turn opens with its speaker's name, set in the voice that follows:
  the character's name in the reading sans and in ink, the loudest name in
  the story, with a hairline from it to the edge of the story that opens
  the reply; the owner's persona (or "You") in the interface sans, a quiet
  label over the slip. No badge, no accent. The name stays at the top of
  the story while its turn scrolls past, and assistive technology hears it
  once; while the character's name stays there, the header's title, the
  same name, gives way to it, so a name never shows twice.
- The character is present: one portrait at the head of the latest reply,
  whose text wraps around it, or keeps a column beside it once the story is
  wide, so it moves down the story as the story grows (above the story on
  phones), not a thumbnail on every turn.
- The character's prose wraps at about 75 characters of the reading sans,
  never longer. The combined portrait-and-prose frame fills the chat
  column up to its natural maximum, then centres in a wider column; the
  owner's slips follow its trailing edge. The portrait grows into the
  width the prose leaves, up to its widest column, and never taller than
  about half the window, so a short reply stays in view beside it.
- Past full HD the whole interface scales up with the window, to a quarter
  larger at 4K; the measure scales with the type, so lines never hold more
  characters. A screen's header controls sit on
  the edges of the content they act on.
- The room may lean faintly toward the hue of the character's portrait,
  read from the image in the browser and kept in memory only: never saved,
  sent or logged. The lean changes hue and a little chroma, never
  lightness, so text contrast holds; a portrait of disagreeing hues leans
  it less, and a grey portrait, no portrait or no character leaves the
  palette as it is.
- Motion explains change: messages arriving, swipes sliding, panels opening.
  Short, spring-based, interruptible, and reduced to fades under
  `prefers-reduced-motion`.
- One ambient exception keeps the window from looking dead at rest: the
  mark at the top of the navigation lets its lamp's light drip down the
  crescent's trail once a slow breath, each dot lit in turn. It is the only
  motion on screen at rest, and under `prefers-reduced-motion` the trail
  holds still.
- Work in progress shows as light travelling along an edge, never as a
  glow that swells or a word that blinks, and each operation shows one
  light. While a reply is in flight a short light laps the floating
  portrait's frame; on phones, or for a character without a portrait, a
  light passes outward along the hairline after the character's name
  instead. The mark's drip quickens meanwhile, and streamed words arrive
  with a short fade (a continued reply streams on without one, so its
  earlier words stay still). A reply that completes closes the light into
  a full ring that fades; Stop or a failure only fades it. Text in the
  focused composer shows a faint, still ring on the portrait. Status words
  never move, and a save says "Saving" only once it lasts. Under
  `prefers-reduced-motion` the frame shows a still ring, the drip and the
  passing light stop, and words appear at once.
- Streaming is smooth: no layout jumps, stable scroll anchoring, no flicker
  while Markdown completes.
- Every action is reachable by keyboard; the layout works from phone to
  desktop; light and dark themes follow the system unless overridden, in
  any of six colour palettes, each with both schemes and the same
  contrast floors, or one of three the player makes, which warns below
  those floors and never refuses.

## 5. Efficient by default

- Roleplay quality comes before token savings. Optimize instructions, context
  and caching only when character fidelity, continuity and immersion hold up;
  noticeable quality loss rules an optimization out.
- Ship little JavaScript: split routes to keep the first paint small, and
  preload route and chat chunks after that paint while the session is fresh
  (principle 2 outranks on-demand loading). If a chunk fails, show the
  unavailable state and preserve the chat without reloading the tab.
- Streaming must not re-render the whole thread: fine-grained store
  selectors and the React Compiler keep updates local.
- Prefer native platform features (View Transitions, `@starting-style`,
  popover, `field-sizing`) before adding a library for the same job.

## 6. Built from maintained parts

- Use a maintained library before writing our own; write code only for what
  makes this product different: prompt assembly, swipes, the retention model.
- One owner per rule: card parsing, prompt assembly, macros and lorebook
  activation live once in `packages/core`, used by server and UI.
- Validate at every boundary with Zod. Strict TypeScript, no `any` (generated
  files such as `routeTree.gen.ts` excepted).
- Current stable releases only (transitive pins outside our control excepted);
  check the installed version's documentation before using an API.
- Tests exercise behavior, starting with the retention matrix.
- Support importing SillyTavern Character Card V2/V3 PNG and JSON, including
  embedded lorebooks, plus World Info and Chat Completion preset imports.
  Convert recognized fields into Ephemera data, folding those the native card
  does not have into the description, and report changed or omitted
  settings. Exports use strict versioned native envelopes; prompt and sampler
  presets export independently. Foreign formats are inbound only.
  Optimize Ephemera for its own use without legacy limits. SillyTavern is
  AGPL-3.0: never copy its source.

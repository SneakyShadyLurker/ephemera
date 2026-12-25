# Principles

Earlier principles take precedence. For specific behaviour, see
[Product](PRODUCT.md). For implementation and tests, see
[Architecture](ARCHITECTURE.md).

## 1. Zero retention

Ephemera keeps no chat transcript. The [data table](PRODUCT.md#what-persists-and-what-vanishes)
defines what belongs to the encrypted library and what stays in memory.
Apply the same protection to raw and displayed text, expanded prompts,
reasoning, source and image prompts, macro variables, timed effects,
event history and the live cast register. This includes cast snapshots,
corrections, removals, continuity cues, developments, evidence quotes and
keeper inputs and answers. The saved Author’s Note belongs to its preset.
Its expansion belongs to the chat.

Attempt receipts last one request or job on the server. The tab drops its
usage ledger on Clear, reload or `pagehide`. Missing counters stay unknown.
Counts alone cannot establish price.

Protect all creation and revision drafts on every hop. This includes uploaded
source images, notes, descriptions, brainstorm requests and feedback, ideas,
art directions, image prompts, candidate portraits, proposals and review
state. Only these actions commit results to the library.

- **Keep** saves the card and chosen portrait. Sending an image from
  [Atelier](https://github.com/SneakyShadyLurker/atelier-studio) authorizes
  saving the resulting card and portrait on arrival.
- **Use as portrait** saves the selected image on an existing character.
- **Apply** saves accepted edits through the ordinary character save.

**Memory is on by default.** Disclose this where offered and in Settings.
Owners can disable, edit or erase it. Validated fields, owner edits and
counts can persist with the character, including phrases from chat. A
memory's id is a one-way digest of the attempt that wrote it. Keep
source turns, IDs, spans, folds, chat identity and recall selections
transient. Memory follows the character across personas. Duplicates have
independent memory.

**The album is on by default.** A finished picture of a chat (a scene, a
passage, a photo or someone of the cast) is kept with the character.
Disclose this where pictures are kept and in Settings. Owners can switch it
off, caption, download or delete. Finished means painted whole and sent to
the tab. One stopped, failed or abandoned before that is not kept. Only its
pixels, re-encoded without metadata, its kind, time and size, the name of
the person a portrait shows, the owner’s caption and the memory it belongs
to can persist. The image prompt, the source, the passage, the turns, the
chat and the message it follows stay transient. The archivist may read a cast snapshot no later than its
span end, excluding scene IDs and volatile state. Only validated memory
fields from the response can cross into storage.

Keep chat content off disk and in memory only as long as needed in the tab,
gateway or authentication proxy, Ephemera server and operator-controlled
model and image services. Backend cleanup and outside risks limit this
guarantee.

### Browser

- Chat state lives in an in-memory store. Clear, refresh, tab close and
  `pagehide` empty it, so the back/forward cache cannot restore it.
- Clearing is one operation: advance a session epoch, abort every in-flight
  generation and inspector request, and drop any late result tagged with an
  older epoch. Nothing may repopulate a cleared chat. What the start page
  shows after Remember and clear is the memory just written, character data
  the server already stores, held in the tab until the next chat or Clear.
- Both macro namespaces belong to the current chat in this tab. Neither
  reaches saved settings or a process-global server store. A request and a
  preview evaluate on validated copies; only an explicit chat action may
  commit the returned state for its still-current session epoch.
- No chat content in localStorage, sessionStorage, IndexedDB, cookies, Cache
  Storage, URLs, query strings or history state. No service worker.
- In the chat, a scene picture is PNG bytes in the chat store, drawn onto a
  canvas from a bitmap decoded in memory, never a URL or a Blob, and outside the
  messages, so no generation, preview, inspector or memory call carries it.
  Clear, refresh and `pagehide` drop it, and so does deleting the message
  it follows. Pictures of a deleted alternate wait in its Undo record, in
  the same memory and under the same rules. The album's copy is library data
  and outlives all of these. The page loads it from the server, which answers
  `no-store`, so the browser's disk holds none.
- Per-chat metadata, the `{{pick}}` seed and the cache affinity id, lives
  in the same memory and is renewed on Clear. The affinity id leaves the
  tab only with a generation request; previews, logs and storage never
  carry it, and the server holds it for the request alone.
- A generation request names its reply's stream with a random id made for
  that request and kept in the same memory. It leaves the tab only with
  the request, with the tab's calls to read the reply on after a lost
  connection, and with the release that ends the reply; logs and storage
  never carry it.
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

### Authentication proxy

- Ephemera's site turns off request and response buffering, keeps any
  unavoidable request-body spill on tmpfs, disables
  proxy caching, writes a content-free access log, disables the URL-bearing
  error log and allows long-lived streams for slow reasoning models.

### Container

- Chat requests stream upstream and are forgotten when the reply ends: no
  database rows, files, temp files (tmpfs included), caches or queues hold
  content. The server bounds every request's lifetime.
- A reply's stream is held in process memory for the tab that asked for
  it, under that tab's stream id and its user alone, so a tab whose
  connection was cut (a phone that suspended its browser) reads on from
  where it stopped. The hold ends, its model call aborted and its bytes
  dropped, at the first of: the tab's release (the reply arrived, Stop,
  Clear, leaving the page), `EPHEMERA_REPLY_HOLD_S` without a reader
  (default 300 seconds), and the request lifetime plus that hold, whoever
  still reads. Each user has at most eight held replies. With the setting
  at 0, or for a request that names no stream, nothing is read into
  memory and the server aborts the upstream call when the client
  disconnects. A stopping server holds nothing past its last reader, and
  nothing held outlives the process.
- A stream that ends early (a deadline, a released hold, an error) ends
  its response at once: nothing stays queued for a connection that
  stopped reading.
- The persistence layer accepts only character, persona, preset, lorebook,
  event, memory, album, cast sheet, workflow and settings schemas, so chat
  objects have no path to the writable data mount. An event is its definition; which event
  fired where never reaches it. A saved memory holds validated memory fields,
  owner edits and bookkeeping such as the number of turns covered; the span it
  was written from never reaches it. A cast sheet is character
  data read from the card alone: the people it names, their fixed details
  and what the player knows of them, and how the card's own greetings place
  them. A greeting is read from the stored card with the player unnamed, so
  no chat's text, state or persona reaches it. A workflow is the graph Ephemera runs,
  with `{{prompt}}` where the prompt goes; the text the file had there never
  reaches it.
- Each user's in-memory database reaches disk only as an encrypted snapshot.
  Full portraits, available medium renditions and both sizes of an album
  picture use separate encrypted files. Portrait thumbnails stay in the snapshot. No plaintext database, image, temporary
  file, journal or WAL reaches disk.
- Logs carry operational fields only: route, status, duration, model id.
  They never carry a username.
  Error objects can carry the prompt (the AI SDK's do), so code logs error
  class and status only and overrides library error handlers that print raw
  errors.
- Read-only root filesystem, RAM-backed `/tmp`, no swap and logging driver
  `none` narrow where a bug could write. They are defence in depth, not a
  write barrier: the data mount stays writable.

### Upstream

- Deployment prerequisite: no request, debug or error-body logging and no
  error dumps, verified with a canary ([deployment checks](ARCHITECTURE.md#deployment-checks))
  after every upstream upgrade or restart. On CLIProxyAPI that means
  `server.commercial-mode: true` with request logging, debug logging and
  error dumps off. CLIProxyAPI's documentation notes that commercial
  mode is not a process-wide guarantee that error text is content-free; that
  residual risk is stated, not hidden.

### ComfyUI

- Ephemera runs on a plain ComfyUI or on Atelier's private worker, an
  optional hardened ComfyUI backend with a private worker protocol that
  Ephemera supports. The rules below hold for both.
- It receives the image prompt for a card's portraits or for a scene picture
  (written from the card and the chat's latest turns) and, on Atelier's
  private worker only, a crop of a Subject or Multiple Subjects card's
  stored portrait as an in-memory input for the reference graph. The crop
  defaults to the top third. With `EPHEMERA_SCENE_REFERENCE=sam3`, an
  H3 Subject scene can first send the whole stored portrait to that
  worker to locate the face. The detector receives no scene text. Its
  mask stays between worker and server. Each job's lease owns its inputs
  and outputs and removes them on release. A plain ComfyUI never receives the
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
  passing the complete [capability check](CREATION.md#image-workflows),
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
  bounds](CREATION.md#image-workflows).
- Residual risks: if Ephemera is killed mid-job rather than stopped, or
  cleanup stays unresolved after retries and follow-up (logged by reason only),
  prompt text remains in that instance until it restarts or its history limit
  drops it.

### Diagnostics and evidence

Disk-backed logging (the container's `local` driver,
the upstream's request logs) is enabled only to reproduce a fault with
synthetic content while no real chat runs, and is switched off afterwards.

Test each applicable content class and failure path at every controlled
hop. Establish that the canary existed before scanning for it. Report any hop
that could not be inspected as unverified, never as clean. Keep the case
inventory in the [retention matrix](ARCHITECTURE.md#retention-matrix) and verify
real services with the [deployment checks](ARCHITECTURE.md#deployment-checks).

### Outside our boundary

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
  albums, portraits and settings live in a separate instance and folder, encrypted at rest under a key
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

- Give required actions priority. The first screen leads with the model
  picker when needed. A character is optional. Preserve the draft, keep
  the invitation in place and pass focus to the next usable control.
- Set headings and the wordmark in Marcellus, the interface in Geist and
  the character’s prose in Atkinson Hyperlegible Next. Keep the two voices
  distinct by position and surface as well as type. The character writes
  on the canvas. The player’s messages sit at the trailing edge.
- Name each speaker once for assistive technology. Keep the name visible
  through its turn and let the header title yield to the character’s name.
  Place one portrait with the latest reply, above the story on phones.
  Wrap text beside it or reserve a column when space allows.
- Limit prose to about 75 characters per line. Centre the story once it
  reaches its maximum width and align header controls to the same edges.
  Give the portrait spare width up to its cap, keeping its height near
  half a window or less. Above full HD, scale the interface and measure
  together, up to 125% at 4K.
- Keep navigation labelled at every width. Separate Chat from Edit even
  without hover. Keep the message, Send or Stop, Persona and Sampler
  together. Search misses stay compact. Reserve the engraved illustrations
  for openings, empty states, recovery and creation.
- Support keyboard access, visible focus and phone through desktop layouts.
  Honour system theme and reduced motion. All six palettes meet the same
  contrast floors in light and dark. Warn on lower contrast in custom
  palettes without blocking save.
- Optional Atmosphere tint takes the portrait’s hue and chroma, plainly to
  see in light and dark, while preserving lightness and every contrast floor. Mixed hues weaken it. Grey or missing portraits
  leave the palette unchanged. Keep samples in the tab, never sent or logged.
- Use short, interruptible motion to show arrivals, swipes and panels.
  At rest only the crescent’s trail moves. During a reply it quickens and
  light travels around the portrait or along the name rule on phones and
  when there is no portrait. Completion closes and fades the ring. Stop
  and failure just fade it. A focused, nonempty draft gives the portrait
  a faint still ring.
- Keep scroll anchoring stable as Markdown resolves. Fade in streamed words
  except on Continue. Delay Saving for quick saves and keep status text
  still. With reduced motion, remove travel, stop the trail, show a still
  ring and paint words immediately.

## 5. Efficient by default

- Roleplay quality comes before token savings. Optimize instructions, context
  and caching only when character fidelity, continuity and immersion hold up;
  noticeable quality loss rules an optimization out.
- Ship little JavaScript: split routes to keep the first paint small, and
  preload route and chat chunks after that paint while the session is fresh
  (principle 2 outranks on-demand loading). The [figure's](FIGURE.md) code and
  data are the exception: they load when one is opened. If a chunk fails, show the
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

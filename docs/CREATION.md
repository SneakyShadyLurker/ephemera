# AI card creation and rework

[Create with AI](AUTHORING.md#create-with-ai) generates character cards and
optional portrait batches through [ComfyUI](#image-workflows).
[AI Rework](#ai-rework) proposes inline edits to one saved character or up to
three cards at a time across a collection. All
[drafts](PRINCIPLES.md#1-zero-retention) stay strictly in tab memory and
single-request server memory until saved.

## Core domain and budgets

`packages/core/src/creator/` owns the three card kinds (`subject`, `group`,
`scenario`), request and event schemas, streaming tag parser (`parse.ts`),
bounds (`limits.ts`: 20,000-char description, 1–3 subjects, 10 brainstorm
ideas, 3 prior brainstorm rounds, 5,500-token subject and 10,000-token
scenario advisory caps, four 1024 x 1536 portraits per batch), look catalogue
(`looks.ts`), and card and art metaprompts (`prompts.ts`, `ART_WORDS`).

Before every model call, the server counts calibrated input tokens (including
any vision portrait and retry draft). When the model's context window is
known, `creatorRoom` checks minimum free space and caps output at the smallest
of remaining space, task ceiling, and model output limit (reasoning counts
toward output):

| Task | Minimum free tokens (known window) | Output ceiling |
|---|---:|---:|
| Card, image card, or rework | 8,192 | 32,768 |
| Brainstorm classification | 128 | 2,048 |
| Brainstorm list | 2,048 | 16,384 |
| Cover or scene prompt | 1,024 | 8,192 |

All creator calls inherit the [generation rules](GENERATION.md) for effort
narrowing (`effortFor`), cache keys, busy/auth/quota error codes, and the
5-retry allowance for recognized local content refusals (cloud and unknown
targets stop immediately). Card and rework streams run through `think`-tag
Auto-Parse middleware (`reasoning.ts`) so leading `<think>` blocks surface
only as content-free `thinking` progress events.

## Creation endpoints

### `POST /api/creator/card`

Streams NDJSON (`thinking`, deltas, optional `reset`/`retry`, final `result`
with validation and estimated block token counts) from
`apps/server/src/creator.ts`. When a persona is selected, `cardPrompt`
prepends its name and description so the model writes for `{{user}}`. Cards
may proceed without a known context window; known windows with too little room
return `too_large`.

Only normal stops validate (`parse.ts`: name, opening, and required blocks for
the kind). Output limits end with `cut`; refusals end with `filtered`. A
complete but structurally invalid draft triggers one automatic retry
(`cardRetryPrompt`, or a fresh repeat on blank output) if it fits within the
same deadline and refusal allowance.

### `POST /api/creator/brainstorm`

If no kind is supplied, a lightweight classifier call (`parseBrainstormKind`)
picks one (`kind_unclear` if ambiguous), followed by the list call using
`brainstormMessages` (current request plus up to 3 prior rounds). Ideas stream
as `option` events line by line (`brainstormReader`, tolerating trailing JSON
commas and multi-line objects on final parse). Short lists (<10) retry once if
room allows, keeping whichever attempt yielded more valid ideas (`unusable` if
zero).

### `POST /api/creator/art` and `POST /api/scene`

Both routes share `paint` (`apps/server/src/art.ts`) and stream binary
`application/vnd.ephemera.art-stream.v1` frames (1-byte kind plus 4-byte
big-endian length: `0` keepalive, `1` JSON control event <= 64 KiB, `2` image
index plus raw PNG bytes; caps: 8 MiB per PNG, 24 MiB per batch, 10-minute
`ART_TIMEOUT_MS` deadline).

`POST /api/creator/art` takes `source` (up to 65,536 Unicode code points:
built by `artSource` from structured card sections, or by `savedCardArtSource`
on saved-sheet New art, which delegates recognized structured layouts,
including older three-block `Roleplay`/`Setting`/`Tone` Scenarios, to
`artSource` and falls back for other layouts, including cards with folded
legacy blocks, to the opening's `Location:` line, up to 12,000 code points of
description, and, when no `Location:` line is present, up to three opening
sentences capped at 1,500 code points), image prompt model and effort
(`imagePromptModelOf`), workflow ID, optional `direction` (up to 2,000 chars), optional Subject
`composition` (`regular` or `diptych`), optional `look` (dropped for
Scenarios), and optional `reference: { characterId }` (on saved-sheet New art,
sending the portrait's vision JPEG unless the catalog marks the model
text-only). Cover, scene, and photo metaprompts instruct the writer to
displace garments and expose frontal breasts/genitals or rear buttocks, which
`direction` cannot override. ComfyUI renders 4 portraits (1024 x 1536, 8-bit
RGB or RGBA, non-interlaced, verified by bounded in-memory PNG inflation and
limited to allowed chunks `IHDR`, `IDAT`, `IEND`, `tEXt`, `pHYs`, `sRGB`,
`gAMA`, and `cHRM` with no palette, transparency key, ICC profile, compressed
text, or animation). Candidate PNG bytes stream to the browser unchanged;
metadata is stripped later when re-encoding on save (Keep, Use as portrait, or
album).

`POST /api/scene` (`apps/server/src/scene.ts`) paints one 2:3 picture from
`sceneSource` (card notes, present cast via `castPeopleNotes`, bounded visible
persona notes up to 1,000 chars in `<persona>`, and up to 40 turns or 6,000
tokens). For Subject and Multiple Subjects cards with a stored portrait,
Ephemera sends a vision JPEG of that portrait to the upstream image-prompt
model unless the catalog explicitly marks that model text-only (this runs
before `viewOnly`/`noPortrait` is decided and even when using plain ComfyUI;
Scenarios and `focus: "person"` send no card portrait). By default it paints a
true first-person POV view through `{{user}}`'s eyes (never third-person,
showing any visible foreground parts of `{{user}}`'s own body in line of sight,
including hands, arms, legs, or bare genitals when applicable; if no allowed
subject is visible, the writer returns `viewOnly`/`VIEW_ONLY` and Ephemera runs
the text graph without a portrait reference or face detection; it switches to a
shorter metaprompt if full instructions leave under 1,024 tokens). Setting
`focus: "passage"` focuses on a user-selected reply excerpt (up to 2,000 chars
in `<passage>`); `focus: "person"` paints a chest-up portrait of one cast
member from `castPersonNotes` alone (`PERSON_METAPROMPTS`), never sending a
card portrait. Setting `photo: "selfie" | "photo"` develops the exact photo or
selfie described in the latest exchange (including `{{user}}`, others, or
subjectless views, still applying angle-based garment exposure to visible
people; when no card subject appears in the photo, the writer emits
`noPortrait`/`NO_PORTRAIT` so the card portrait is not uploaded to ComfyUI, and
falls back once to the current POV scene via `CURRENT_MOMENT` only if the
excerpt describes no actual photo to depict).

Right before each scene, the tab asks `GET /api/scene/workflow/:characterId`
(`fallback`: its Settings workflow; `chosen`: a workflow picked in Session beside
portrait version `portrait`, tab memory in `chat/picture-workflow.ts`) and sends the answer as
`workflow`. The art stream names what paints a cover batch in one `origin` event
before its first image: the admitted workflow's ID, family, and the image model
files (`unet_name`, `ckpt_name`, or a `DiffusersLoader`'s `model_path`) upstream
of its save node. The tab returns that `origin` in the portrait form, so
replacing or deleting the workflow before Keep changes nothing. `workflowLike`
(`comfyui/origin.ts`) reads the catalog after one `/object_info` read and
answers with `chosen` if it still exists and the portrait is the same, else the first ready match in the
order of core's `closestWorkflows` (same workflow, same image model files, same
family except General; classes the allowlist refuses are skipped), else
`fallback`. A replaced graph ranks by what it loads now.

If the character's album is enabled when the image frame is sent, `pictureDue`
(`album.ts`) encodes full and preview WebPs and saves under the request's
`picture` ID (and optional `memoryId`), finishing even if the tab disconnects
after receiving the image frame.

### `POST /api/creator/card/from-image` (Atelier integration)

Multipart endpoint admitted when `X-Ephemera-Proxy-Key` matches
`EPHEMERA_INTEGRATION_KEY`, alongside a valid `Remote-User` and exact `Origin`
(max 2 concurrent globally via `IMAGE_CARD_MAX_IN_FLIGHT`; past cap returns
429 `busy` with `Retry-After: 10`). The 32 MiB + 64 KiB total multipart body
cap (`413` above cap) and form validation run before ID lookup. Accepts
required `file` (PNG, JPEG, or WebP) and `id` (caller UUID, idempotent per
user), optional `kind` (`subject` default, `group`, or `scenario`), optional
`notes` (up to 20,000 chars), and optional `direction` (up to 2,000 chars). If
`id` already belongs to a saved character for that user, the server skips
image validation and generation, flushes pending writes, and returns the
existing `result` (reuse the same UUID after `save_failed` or a lost response
so a committed save is flushed and returned instead of creating a duplicate).
For new IDs, the server validates the portrait file (up to 32 MiB and
25,000,000 pixels; `413` above either cap), re-encodes it first, rejects reply
models explicitly marked text-only (`images === false`) while proceeding on
confirmed or unknown vision support as long as the context window is known
(counting 1,600 tokens for the portrait), runs up to one retry on incomplete
cards (`incompleteForAutomaticKeep`), saves card and portrait in one
transaction, flushes to disk, and streams status phases (`writing`,
`rewriting`, `saving`, `result`, or `error`) without leaking draft text.

## Image workflows

### Workflow catalog, formats, and allowlist

`apps/server/src/comfyui/` (`client.ts`, `transport.ts`, `socket.ts`,
`progress.ts`, `lease.ts`, `retirement.ts`, `timing.ts`, `failure.ts`,
`workflow.ts`, `catalog.ts`) merges each user's imported workflows
(`user-<uuid>`) ahead of server workflows (max 64 server workflows: bundled
`apps/server/src/comfyui/workflows/h3-image.json` plus `.reference.json`, and
optional `EPHEMERA_WORKFLOWS_DIR`). ComfyUI addresses must match
`COMFYUI_ALLOWED_ORIGINS`; when `COMFYUI_API_KEY` is configured, `transport.ts`
refuses plain `http://` origins and sends the bearer token only over `https://`
to allowed origins (using optional `COMFYUI_CA_FILE` for private CAs).

For server workflows, the basename sets the ID and default display name, and
its prefix selects the family (`moss`, `h3`, `ideogram`, or `general`) unless
overridden by top-level `"ephemera": { name, family, overrides, mossTrigger,
mossProfile }`. Setting `"overrides": true` replaces a bundled workflow of the
same ID (and drops the bundled reference graph unless paired with
`<id>.reference.json`). Invalid JSON, missing placeholders, duplicate IDs,
reserved `user-` prefixes, or disallowed node classes stop startup. The
default workflow is `EPHEMERA_DEFAULT_WORKFLOW` or `h3-image`.

Ephemera injects `{{prompt}}`, `{{seed}}`, `{{width}}`, `{{height}}`, optional
`{{count}}` (omitting `{{count}}` runs one picture per job sequentially and
requires `batch_size: 1`), and optional `{{scale}}` (renders at family size,
such as H3 2304 x 3456 covers or 1664 x 2496 scenes and Ideogram 1664 x 2496,
then scales back to 1024 x 1536 via `ImageScaleBy`). The allowlist
(`comfyui/allowlist.ts`) permits curated in-memory node classes plus
`EPHEMERA_COMFYUI_EXTRA_NODES` (up to 200). Known disk writers and `Save` or
`Preview` classes (except `SaveImageWebsocket`) are always rejected, and user
imports also reject `LoadImage`.

Model-family compilers format prompts for each backend: MOSS Image (`moss.ts`,
`layout.ts`) compiles slot-based layout JSON (`left`, `centre`, `right`,
`left panel`, `right panel`, `top`/`bottom` title) for covers, diptychs,
posters, and profiled scenes or photos, plus optional `mossTrigger` and
`mossProfile` metadata and MOSS Edit companion reference graphs on private
workers. Ideogram 4.6 (`ideogram.ts`) validates and orders
[structured JSON captions](https://huggingface.co/ideogram-ai/Ideogram-4.6-dev#prompting-guide)
and builds edit instructions for scene reference graphs (falling back to the
text graph when top-third crops are under 256 px). MiniMax H3 Image uses
`<Picture 1>` binding (`sceneReferencePrompt`) for companion reference graphs.
`withRealism` appends a realistic-anatomy line automatically whenever people
appear. An answer the workflow cannot use, such as JSON where it reads prose, is
rewritten once from the source before the picture fails.

`/api/creator/art/status` compares workflow node classes and combo `_name` or
`_path` model inputs against a live 8-second `/object_info` read (deduplicated
across concurrent callers, never cached). `/api/workflows/inspect` (max 1
in-flight per user, 2 MiB body cap, max 24 saved per user) converts ComfyUI UI
graphs via `convertWorkflow` (handling widgets, reroutes, primitives, bypassed
or muted nodes, and up to 4 subgraph levels, max 400 raw / 200 flattened
nodes), normalizes output to `SaveImageWebsocket`, inserts Lanczos
`ImageScale` to target dimensions when needed, and enforces the allowlist.

### Face detection and reference graphs

On Atelier's private worker, scenes with a companion `<id>.reference.json`
graph can upload a reference crop in memory via
`PUT /atelier/v1/jobs/<lease>/inputs/<asset>` and rewrite `LoadImage` to
`AtelierLoadImage`, subject to family and crop rules: H3 and Ideogram support
Subject and Multiple Subjects scenes (Ideogram requires crops of at least 256
px per edge), while MOSS Edit companion graphs apply only to Subject scenes
with crops of at least 16 px per edge. Ineligible cards, small crops, missing
worker dependencies, or plain ComfyUI (which never receives portraits) fall
back to the text graph.

By default (`EPHEMERA_SCENE_REFERENCE=classic`), Ephemera crops the portrait's
top third. When `EPHEMERA_SCENE_REFERENCE=sam3` is set, H3 Subject scenes can
first run a fixed in-memory SAM3 detector job (`SAM3_Detect` with
`sam3.1_multiplex_fp16.safetensors` and no scene text) on the padded portrait
to crop head and shoulders tightly, falling back to the top third if
unavailable.

### Private worker protocol and plain ComfyUI cleanup

Every generation starts with `GET /atelier/v1/privacy`, validated against
`workerSchema` in `lease.ts` (protocol 2, `ready`, all 7 capabilities:
`job_status`, `image_outputs`, `preview_control`, `lease_renewal`,
`job_admission`, `execution_budget`, `residency_tracking`, SHA-256
`worker_build`, `allowed_nodes`, and positive integer `limits` with
`max_execution_seconds >= 600` to cover `ART_TIMEOUT_MS`). Only HTTP 404
selects plain native ComfyUI; any other error or undersized execution budget
fails closed. Incompatible private-worker contract changes require deploying
or rolling back the worker and consumers together in a maintenance window.
Unreachable or `ready: false` workers poll for up to 60 seconds (`starting`
progress) during generation.

In private worker mode, Ephemera acquires a job lease (`imageOutputs: true`,
`previews: false`, `executionTimeoutSeconds` from `ART_TIMEOUT_MS`) and
rewrites `SaveImageWebsocket` to `AtelierSaveImages`. HTTP 429
`{error:"worker_busy"}` retries with the same lease ID for up to 300 seconds
(`comfyui_busy`, reading `Atelier-Queue-Position`). The client polls
`GET /atelier/v1/jobs/<lease>` every second (failing after 30 s unreachable),
reconciles ambiguous 8-second submit responses without resubmitting, downloads
up to 4 validated PNGs concurrently from `/outputs/<asset>` (60 s per attempt,
up to 3 attempts), renews leases via `/renew` during slow reads, and releases
the lease on completion, error, or cancellation (retrying failed releases).

Plain ComfyUI requires WebSocket delivery and atomic
`POST /api/jobs/<id>/cancel`. After completion, error, or abort, detached
cleanup polls for retirement evidence (preferring `GET /history/<id>`),
cancels queued or running jobs on 1-second polls, deletes the history entry
via `POST /history` with `{"delete": [<id>]}`, and calls `POST /free`
(`{"unload_models": false, "free_memory": true}`), retrying failed steps 3
times with follow-up checks up to 5 minutes for running jobs (1 minute for
unacknowledged submits). Orderly shutdown aborts active runs and gives cleanup
up to 8 seconds (`comfyui.cleanup.unresolved` logs reason codes only).
WebSocket frames are capped at 64 KiB for text and 8 MiB + 64 KiB for binary.

### Client stores and image decoding

Create with AI (`apps/web/src/creator/`), saved-sheet New art
(`apps/web/src/sheet-art/`), and chat scenes
(`apps/web/src/chat/scene-slice.ts`) keep all drafts, PNG bytes, and
`ImageDecoder`-decoded bitmaps in non-persisted Zustand stores guarded by
session epochs (`img-src 'self'`, no `blob:` or `data:` URLs). Keep and Use as
portrait share a 60-second upload timeout (`portraits/limits.ts`) and abort
remaining batch renders as soon as you save.

## AI Rework

`packages/core/src/creator/rework/` owns the 20,000-char request cap,
1,600-token vision portrait estimate, strict field keys (`name`,
`description`, `firstMessage`, `creatorNotes`, `characterNote`, `tags`,
`alternate_greeting_N`, `alternate_greeting_new`, `entry_N*`, `entry_new_K`),
streaming `<change>` block parser (`parse.ts`), exact and
whitespace-normalized passage anchoring (`anchor.ts`), and descending-offset
patch application (`apply.ts`). Single-card rework uses the full layout and
cleanup prompt; collection rework sets `precise: true` (disallowing persona
and portrait) to apply minimal targeted edits only.

`POST /api/creator/rework` enforces the card JSON limit plus 64 KiB
(`MAX_REWORK_BODY_BYTES`), requires a known context window, converts stored
portraits to quality-80 metadata-free JPEGs <= 1024 px (`toVisionImage`), and
streams NDJSON deltas, `reset` on local refusal retry, and terminal `result`
(`incomplete`, `no_summary`) or `error`.

On the client (`apps/web/src/rework/`), a non-persisted Zustand store per
sheet locks fields during review, shows each change in its field (`tracked.ts`,
`ChangeRuns`, collapsing unchanged text over 60 words and long removals over
160 chars), and tracks accepted/rejected edits plus an Undo snapshot after
Apply.

Collection rework (`/characters/rework`, `apps/web/src/rework/collection/`)
snapshots target cards in name order and spawns isolated per-card rework
stores (max `COLLECTION_PARALLEL = 3` in flight, shared cache key). It reads
each card fresh with revision (`read.ts`), pauses on busy/auth/quota errors,
pre-validates all accepted edits before Apply, saves one by one with revision
checks (skipping concurrently modified cards), provides a single batch Undo
(reverting each eligible saved card with per-card revision checks), and clears
all memory on leave, reload, or `pagehide`.

# AI card creation and rework

[Create with AI](AUTHORING.md#create-with-ai) writes a card and can paint
portraits through [ComfyUI](#image-workflows). [AI Rework](#ai-rework)
proposes changes to one saved character or processes a collection three
cards at a time. [Drafts](PRINCIPLES.md#1-zero-retention) stay in the tab
and in server memory for one request.

- **Core.** `packages/core/src/creator/` owns the three kinds, request and
  event schemas, the tolerant tag parser (`parse.ts`), limits
  (`limits.ts`, including description length and subject counts) and
  prompts (`prompts.ts`: a card system prompt per kind and an art metaprompt
  per kind for each image model family). The server counts the calibrated
  prompt, including any portrait and correction, before each call. If the
  window is known, `creatorRoom` checks the space left and caps output at
  that space, the task ceiling or the reported model limit, whichever is
  smallest. Reasoning counts toward output.

  | Task | Minimum space left in a known window | Output ceiling |
  |---|---:|---:|
  | Card, image card or rework | 8,192 | 32,768 |
  | Brainstorm classification | 128 | 2,048 |
  | Brainstorm list | 2,048 | 16,384 |
  | Cover or scene prompt | 1,024 | 8,192 |

  Results report estimated block sizes against caps
  of 5,500 estimated tokens per subject block or 10,000 per Scenario
  description, and a portrait batch is four 1024 x 1536 images. Card
  prompts share layouts, style (`CARD_STYLE`), openings and naming with
  Rework. Each image model family (MOSS Image, MiniMax H3 Image, Ideogram 4.6 and
  General) has its own vocabulary, ceilings and form rules in `ART_WORDS`.
  Its `richPlace` says whether step 3 furnishes the place in a few
  sentences (MOSS Image and Ideogram 4.6, which also get longer ceilings)
  or names it in one short phrase.
  The look catalogue (`looks.ts`) supplies Auto selection, per-model and
  undated wording, and framing. A look keeps the available light and
  never overrides the viewer's position in a current scene. Compact
  scene instructions use an era-appropriate snapshot without the catalogue.
  `parse.ts` reads the model's tagged plain-text answer while
  it streams, each section absent, incomplete or complete, and validates
  the finished card: one subject block for a Subject, two or three for
  Multiple Subjects (`group`), each with `<backgroundstory>`,
  `<appearance>`, `<personality>` and `<vocabulary>` in order, or exactly
  `<Roleplay>`, `<Setting>`, `<People>` and `<Tone>` (`SCENARIO_BLOCKS`)
  with no character block in them, since a Scenario holds no fixed
  characters; a name and an opening.
  Sections the format does not ask for, tags included, are ignored.
  `artSource` puts the opening's Location near the front when present.
  Subject and Group send each subject's appearance, up to 6,000 characters
  of background (opening with age, origin, home, work and, when not the
  present day, the era) and up to
  12,000 characters of personality for expression and posing. Scenario
  covers lead with the title (lettered like a movie poster), then Location,
  the first Roleplay line, up to 6,000 characters of Setting, People when
  present and Tone. The assembled source is clipped to 65,536 characters,
  and `toSheetFields` maps a card onto card fields with
  the kind's one tag (`CREATOR_TAGS`: Subject, Multiple Subjects or
  Scenario). For the brainstorm, `limits.ts` adds the ten ideas of a list
  (`brainstormOptions`) and the three earlier lists a round carries
  (`brainstormRounds`), the prompts a classifier prompt and one brainstorm
  prompt per kind, the schemas its request and events, and `brainstorm.ts`
  the readers: the classifier's one word (`parseBrainstormKind`) and one
  idea per answer line (`brainstormReader`, which `parseBrainstormAnswer`
  reuses so live and final lists agree), skipping a repeated pitch and
  refusing, never cutting, a pitch or brief past `descriptionLength`.
  The readers tolerate a trailing comma after a JSON value. When neither
  lines nor an array yield any ideas, the final check also accepts exactly
  ten distinct valid ideas written as separate multiline objects.
  `brainstormMessages` in `message.ts` rebuilds the conversation from the
  request and the earlier lists with what followed each.
- **`POST /api/creator/card`** (`apps/server/src/creator.ts`): a
  `streamText` call with the kind's system prompt and the description as
  the user message. A known window with too little room ends the request
  with `too_large`. Cards can proceed with an unknown window. When the
  request names a persona (the current one when
  Create was pressed), the server reads it as chat does and core's
  `cardPrompt` puts its name and description ahead of the description, so
  the model knows who `{{user}}` is; the card still calls them `{{user}}`.
  A reasoning effort the request names goes upstream as a sampler preset's
  does (`upstreamSettings`), narrowed on the server to what the catalog
  says the model offers (`effortFor`, as for rework, art and memory): one
  it lacks goes as the nearest lower one it offers, and as the model's
  default when it offers nothing lower. The picker offers only those
  levels. Each run keeps its cache key across calls and repairs. A busy
  provider returns `upstream_busy` with `retryAfterS` when known. Sign-in
  and quota errors have separate codes. The
  [generation rules](GENERATION.md) apply to all creator calls, including
  the five-retry allowance for local content refusals. Cloud and unknown
  targets stop immediately.
  Card generation streams tagged plain text and needs no structured
  output support. Card and rework calls go through
  chat's Auto-Parse middleware (`reasoning.ts`) with the `think` tag, so a
  leading think block reaches the stream as reasoning, never as answer
  text the parser reads. While reasoning arrives, the stream says
  `thinking`, at most once a second and without its text. The text streams
  to the browser as NDJSON, then one result: the validation, and estimated
  tokens per subject block (or for the scenario description) from the
  token module's `countText` (`tokens.ts`). A block over its cap is reported, never
  cut. Only a normal stop reaches validation. An output limit ends the
  run with `cut`. A final refusal ends it with `filtered`. Before a local
  refusal retry, `reset` clears the previous attempt's streamed content.
  A connection failure ends the stream without replaying partial text.

  A complete but invalid card gets one correction if it fits. The stream
  sends `retry` with the problems. The next call includes the rejected
  answer and `cardRetryPrompt`. For a blank answer it repeats the original
  request without an empty assistant turn. Brainstorm and image cards use
  the same rule. A correction does not renew the refusal allowance or the
  deadline. The result reports any remaining validation problems. Drafts
  stay in memory. Logs include the attempt and finish reason without draft text.
- **`POST /api/creator/brainstorm`**: a request with no kind is classified
  first, a call of its own with the classifier prompt and the request
  alone; no kind word in the answer ends the run with `kind_unclear`, else
  the stream says `kind`. The classifier and list calls each check their
  own prompt against a known window before dispatch (refusing as
  `too_large`). The list call takes the kind's prompt and the
  rebuilt conversation and streams NDJSON: `thinking`, each idea
  as `option` once its line completes, then one `result`. An answer short
  of ten is written once more in the same request (`retry`, using the card
  retry rule above and `brainstormRetryPrompt` for a nonblank answer) when
  that still fits; the result is the better attempt (keeping a nonempty
  first list even if the retry errors), never fewer ideas than the first
  gave, and no idea at all is `unusable`. Classification and list writing
  have separate refusal allowances. A list `reset` starts a fresh reader
  at index zero. One cache key follows the brainstorm across rounds. The
  browser sends the earlier lists each time. The server keeps no drafts.
- **`POST /api/creator/art`**: the browser sends back the art source from
  the card it holds, the image prompt's model and reasoning effort (the
  card's unless others are chosen under New art, the model being the
  Settings image prompt model when one is set; core's `imagePromptModelOf`
  orders the three; the server narrows an
  effort the model does not offer with `effortFor`) and the workflow the tab shows (absent, the saved
  one; one without a graph is refused with 400 rather than painted as
  another), with the owner's direction when one is typed (trimmed, within
  core's `artDirectionLength`). Subject alone sends `composition`, either
  `regular` (one frame, also the server default when absent) or `diptych`
  (front and rear). Core's typed `artMetaprompt` selector ignores composition
  for other kinds. An explicit Look sends `look`, one id of core's
  catalogue; Auto sends none and the model chooses from the catalogue the
  metaprompt lists, and the server drops `look` for a Scenario, whose
  poster takes its era in the metaprompt alone. The look rides in the user
  message, after any reference note and before any direction, as core's
  `artPrompt` look note and the id in `<look>` tags, so the system
  metaprompt stays one per model, kind and composition. The log carries no
  look field. Each subject's own personality guides visible posing;
  a scene's explicit current pose and action always take priority except where
  the exposure rule may adjust clothing, pose and crop to keep the required anatomy visible.
  On covers and in scenes, including photos and compact scenes, each garment is
  opened or displaced with its final position named: frontal views expose both
  breasts and genitals; rear views expose both buttocks. Family-specific
  intimate detail stays explicit, with only minimal crop changes needed to show
  it.
  `generateText` uses the metaprompt for the kind, composition and
  workflow's image model to write the image prompt. The
  user message is the art source, followed, with a direction, by core's
  `artPrompt` note and the direction in `<direction>` tags. The note ranks
  the direction above the notes, the portrait, the chosen look and the
  metaprompt's steps and rules, all but its exposure, breast size word,
  word limit, answer format and wording rules, so the approved
  metaprompt is sent unchanged either way. On a character cover the
  available light stays fixed too: a direction moves it only through the
  place, the time of day or a source that stands in the place, and light
  made for the picture is left out. `artPrompt` takes the kind for this:
  a Scenario poster keeps its dramatic light, which its direction may
  change. A scene picture takes from the chat excerpt only the light that
  belongs to the place. A sheet's new art may add
  `reference: { characterId }`: the server looks the character up in the
  requester's own instance (none found: error `not_found`, nothing sent),
  and unless the catalog says the model reads text only, sends the stored
  portrait's vision copy (`toVisionImage`, as rework does) as a file part
  before the text, which then carries `artPrompt`'s reference note between
  the source and any direction. A portrait removed since paints without
  one; a failure preparing it is error `reference`. The log adds only
  `reference` and `referenceGraph` (always false here) as booleans. The
  art and scene routes share `paint` in `art.ts`. A known window must fit
  the prompt and any vision input. ComfyUI receives a prompt only after a
  normal stop and successful validation. A refused, cut or empty answer
  starts no image job. The client runs the chosen workflow with a random
  seed. A one-picture workflow paints the batch as
  serial single-picture jobs with the same image prompt and the next seed;
  image frames use zero-based indices across the batch, while progress
  events carry one-based `picture.number` and the batch total in
  `picture.of`, so the tab can say "Developing portrait 2 of 4". The server answers with
  `application/vnd.ephemera.art-stream.v1`: each atomic frame has a
  one-byte kind and four-byte big-endian payload length. Kind 0 is an empty keepalive, kind 1 a validated JSON
  control event within 64 KiB, and kind 2 an image index followed by raw PNG
  bytes. Core owns framing, arbitrary-fragment parsing and the 8 MiB image
  and 24 MiB batch bounds. The browser holds PNG byte arrays directly.
  Decoding and output-node progress have their own phases; sampler steps
  come only from sampler nodes.
  Single-picture jobs deliver each image frame as its picture is done, also
  before a later error; the browser shows each one at once and keeps a
  partial batch. A run is complete with four images and `done`; a repeated
  index, or a stream that ends without `done` or short of four, is a failed
  run. The server passes on exactly the count asked for, as 1024 x 1536
  PNGs,
  8-bit RGB or RGBA without interlacing, palette, transparency key, ICC
  profile or compressed text, with distinct indices, within per-image and
  batch byte caps. Each one's image data is inflated in memory, stopping at
  its exact scanline size, so no candidate can expand past its pixels in the
  tab that decodes it. The request has its own 10-minute deadline. The
  server never writes the images or keeps their pixels.
- **`GET /api/creator/art/status?workflow=`**: an unknown explicit
  workflow returns 400 (absent uses the saved one). For a known workflow,
  an empty address gives `off` and a disallowed origin gives `unavailable`
  without an outbound request; otherwise the handshake and ComfyUI's
  `/object_info` determine readiness and which node classes and model
  files the workflow lacks. The missing-node and missing-model lists each
  return up to 64 distinct display names, truncated to 256 characters
  before deduplication, with an empty filename shown as `(no file chosen)`.
  Settings asks it for every workflow it lists and the describe screen for
  the tab's workflow, one answer per workflow, so a choice made while an
  earlier check runs gets its own.
- **`GET /api/creator/art/workflows`**: the request's workflow catalog,
  the user's own first, then the server's files, each by id and name with
  its family and `scope` (`user` or `server`); no call to ComfyUI.
- **`/api/workflows`** (`apps/server/src/workflows.ts`): the user's
  imported workflows, JSON only. `GET /` lists their summaries, never a
  graph; `POST /` creates one under a client-chosen id from an API-format
  graph and the tab's choices of output, latent and prompt encoders;
  `PATCH /:id` changes the name and family only, at a revision (a `graph`
  key is 400); `PUT /:id/graph` replaces the graph at a revision; `DELETE
  /:id` answers the settings, back on the default workflow when they named
  it. Create and replace bound the body at 2 MiB and its nesting depth,
  refuse `__proto__`, `constructor` and `prototype` as keys at every level
  and drop each node's `_meta`. They then run core's pipeline:
  `normalizeWorkflow` (one image saver, else one preview, becomes
  `SaveImageWebsocket`; output nodes nothing consumes are dropped), `detectWorkflow` (the prompt encoders
  traced to the sampler's positive input, the empty latent, every seed, the
  family guess) and `finalizeWorkflow` with the tab's choices, which keeps
  the chosen output as `SaveImageWebsocket` and drops the others with the
  nodes only they used (an output another node consumes stays), writes the five placeholders
  (prompt, seed, width, height and count),
  drops a text node that supplied the prompt (code `linked_prompt` when
  that node takes links, feeds anything else or is itself a chosen place),
  inserts a Lanczos `ImageScale` to exactly the requested size before the
  saver unless one already gives it, and refuses any other placeholder text
  (422 `invalid_workflow` with its code). The allowlist in its import
  context and then the live ComfyUI's output nodes judge the finalized
  template whole, the graph that runs (422 `blocked_nodes` with the
  classes), so a class only a left-out output used is no refusal; when
  finalization refuses, they judge the normalized graph instead, and its
  blocked classes answer before the refusal. Then come the dry fill and
  the template bounds, 200 nodes and 256 KiB. The answer
  carries `checked: false` when ComfyUI did not answer or no address is
  saved. `POST /inspect` takes a file in either ComfyUI format and a file
  name and answers what the import screen shows, storing nothing: a saved
  (UI-format) workflow is converted to API format by core's
  `convertWorkflow` against the live `/object_info` (widget order, links,
  reroutes, primitive nodes, muted and bypassed nodes, subgraphs and
  growing inputs, a list widget value wrapped as `{"__value__": [...]}`;
  at most 400 nodes before flattening and 200 after, else
  `too_many_nodes`, four subgraph levels, else `too_deep`, and a bound on
  conversion work, else `too_large`; 409
  `comfyui_required` when ComfyUI does not answer),
  then the same pipeline gives the normalized graph, the node titles, the
  detection with its candidates, what conversion and normalization changed
  and left out (the tab runs core's `finalizeWorkflow` on these with its
  choices for the full report), the blocked classes with their reasons,
  the live status of a save with the default choices and a name suggestion. One inspection runs at a time per user (429 `busy`). A user keeps at most 24
  workflows (413 `full`), with names unique regardless of ASCII case (409
  `name_taken`). The log carries `workflows.list`, `workflows.create`,
  `workflows.update`, `workflows.replace`, `workflows.delete` and
  `workflows.inspect` (with the file's format) with the status, duration,
  node count, `checked` and the refusal class; never a name, file name,
  node title or class, model file or text. Settings > Pictures lists the
  workflows and hosts the import panel (`apps/web/src/workflows/`), which
  holds the file, the inspection and the choices in component state and
  sends graphs through plain request functions, so no query cache holds
  one. Once per file, the panel brings its heading and first inspection
  result into view if needed, waiting for the opening animation to provide
  enough scroll range and retaining only the extra space required. Manual
  scrolling or focus outside cancels alignment; replacing the file resets
  it, while saving does not.
- **`POST /api/scene`** (`apps/server/src/scene.ts`): Picture this scene.
  The tab sends the model (Settings' image prompt model, else the chat's,
  taken at the press; no effort), the workflow, the character's
  id, the kind it read and the scene source core's `sceneSource` built
  (the card's art source from `savedCardArtSource`, the names, and
  `sceneExcerpt`'s newest shown turns within `SCENE_LIMITS`: 6,000
  estimated tokens and 40 turns, a newest turn too long alone keeping its
  tail). The server looks the character up in the requester's own instance
  (none found: `not_found`) and takes the kind from the stored card's tags,
  whatever the tab sent. For a Subject or Group card with a stored
  portrait, a model the catalog does not mark text only gets its vision
  copy as a file part before the text, which then ends with core's
  `SCENE_REFERENCE_NOTE`: the portrait wins on looks over the notes, except
  a non-human's kind and its traits, which the notes keep since a cover
  shows them as a human, and a change the excerpt makes wins over
  both. A Scenario card sends none. The server calls `generateText`
  with `SCENE_METAPROMPTS[model][kind]`, or `MOSS_SCENE_LAYOUTS[kind]` on a
  profiled MOSS graph. If those instructions would leave less than
  the 1,024-token reply reserve, a moment uses a shorter version with
  the same family, viewpoint and answer format. The full source stays
  intact. The same budget check applies before a repair.
  `focus` asks for something else than the moment, never with `photo`.
  `passage`: the source ends with the chosen words as `<passage>` (up to
  `SCENE_LIMITS.passageLength`, its room kept before the notes'), and
  `sceneMetaprompt` puts one paragraph before the moment's unchanged
  instructions that moves their instant to that passage. `person`: the
  source is core's `castPersonNotes` alone, the instructions are
  `PERSON_METAPROMPTS[model]`, and no portrait is read, sent or uploaded.
  Every moment is a POV shot through `{{user}}`'s own eyes. Their place in
  the latest turns sets the height, angle and crop. Only a visible part
  of their body, such as a hand, can enter the frame.
  A window, video call or closed door keeps the viewer on their
  own side. If no subject is visible, the writer signals `viewOnly` in
  JSON or `VIEW_ONLY` before prose. Core removes that signal and the
  server runs the text graph without a portrait or face detection.
  MOSS, MiniMax H3 and General name the viewpoint in the opening words.
  Ideogram uses `high_level_description` and `photo`, with the viewer's
  hand as an object and a `perspective_shift` in the edit caption.
  `artWorkflowPrompts` adds a missing `POV` keyword to the prose or summary.
  The optional `photo` field selects the family's `selfie` or `photo`
  variant in `sceneMetaprompt`. It keeps the light rules, word limits
  and answer format. The writer describes the latest photo at capture
  time. A self-portrait shows the extended arm or the phone in a mirror,
  even when the chat calls it a picture. If the photo would show only
  `{{user}}` or someone excluded from the frame, the writer returns
  `CURRENT_MOMENT`.
  The server then asks the writer for the current POV scene using the
  same source, excluding the photo and its contents even if visible.
  This switch can happen only once. The new request has its own repair
  allowance. An empty view marker, a misspelled separator in an opening
  marker or the wrong case in the JSON visibility key invalidates the answer.
  The scene request carries no look. Only a photo request offers the
  selfie look. The ComfyUI client paints one picture
  (`count: 1`), with the portrait's top third as the default reference crop
  where a reference graph runs (below). The stream is the art route's framed format with
  one image at index 0, under the same deadline and body bound.
  The request names the picture's album id (`picture`), a random one the tab
  makes for each run, and the memory that already tells its turn (`memoryId`),
  under which the album files it. While the character's album is on as the image frame is
  sent, `pictureDue` (`album.ts`) starts keeping it beside ComfyUI's cleanup: it encodes
  the picture and inserts it under that id with what was painted (`photo`,
  the moment when a photo fell back to it, or for `focus: "person"` the
  request's `person`). `done` waits for it, and the request's own flush makes
  it durable; a failed one is written with the next flush. An owner
  who leaves once the frame was sent does not end this, an orderly stop waits
  for it, and one who stops before gets nothing kept. The log
  carries `scene.end` with the model, `reference` and `referenceGraph` as
  booleans and the duration, `scene.abort`, `scene.error` and
  `scene.comfyui` by error class; never the source, the prompt or the
  picture.
## Image workflows

- **Scene face detection** is optional. `EPHEMERA_SCENE_REFERENCE` accepts
  `classic` (the default, also used when empty) or `sam3`. Enable `sam3`
  only if the private worker may receive the whole stored portrait. An
  H3 scene with a visible Subject and a usable server reference graph can run
  one extra job under the scene deadline. The worker must advertise and
  allow `AtelierLoadImage`, `CheckpointLoaderSimple`, `CLIPTextEncode`,
  `SAM3_Detect`, `MaskToImage` and `AtelierSaveImages`, and list
  `sam3.1_multiplex_fp16.safetensors`. The fixed detector graph has no
  scene text and gives imported graphs no additional permissions.
  The server pads the portrait to 1024 x 1536 for detection, consumes the
  mask in memory and waits for lease cleanup before rendering. It cuts
  the head and shoulders from the original portrait for the next job.
  Missing detection support or an unusable face region keeps the top
  third. Request failures and cancellation still end the run. Neither
  the mask nor crop coordinates reach the browser or a cache.
- **ComfyUI client** (`apps/server/src/comfyui/`): the standard API
  (`/object_info`, `/prompt`, `/ws`) through the app's one outbound fetch and
  Bun's WebSocket, with the requested workflow filled by JSON-safe
  substitution. `createComfyui` (`comfyui/client.ts`) runs the jobs and the
  readiness checks, over one module for each part of the conversation:
  `transport.ts` (the origin check, token, CA, bounded and validated
  answers, retries), `socket.ts` (the WebSocket's frames), `progress.ts`
  (what those frames say of one prompt), `lease.ts` (the private worker's
  handshake and one job's lease, from its waiting list to its release) and
  `retirement.ts` (a plain instance's queue poll, scoped cancellation,
  history deletion, cache release and the follow-up). `timing.ts` holds
  every wait and `failure.ts` the content-free reasons. What an instance
  lacks for a graph and the private worker's form of one are in
  `workflow.ts`. The workflows are API-format graphs from two sets, merged
  for each request into one catalog (`comfyui/catalog.ts`): the user's
  own, stored in their instance and named `user-<uuid>`, then the
  server's files. Nothing of a user's graph outlives the request, so a
  replaced or deleted graph is never served stale. For bundled files in
  `comfyui/workflows/`, a file's basename supplies its id and default
  display name, and the `user-` prefix is reserved. Optional top-level
  `ephemera` metadata can override `family` and `name`. The loader strips
  the metadata before dispatch. Otherwise the first hyphen-separated word
  selects `moss`, `h3` or `ideogram`. Other prefixes use General and are
  reported at startup (`startup.workflows` with the file name). The
  registry admits at most 64 server workflows.
  **Workflows directory.** `EPHEMERA_WORKFLOWS_DIR` names an optional
  directory of more graphs, read with the bundled ones once at startup in
  `persistence/workflow-files.ts`, the server's reader for workflow JSON
  files; `index.ts` builds the one registry (`loadWorkflowRegistry`)
  and passes it to every route that paints. A file that is not readable
  JSON or not a valid template (one save node, every placeholder
  `fillWorkflow` needs and no other), a name with the reserved prefix, an
  id two files share without an override, or a default without a graph stops the start, and
  the `startup.workflows` log names the file, never its content. A node class
  outside the allowlist (`comfyui/allowlist.ts`: the curated in-memory
  classes plus the operator's `EPHEMERA_COMFYUI_EXTRA_NODES`) stops it the
  same way. Workflows must use in-memory nodes: the allowlist rejects
  known disk writers and save or preview class names (`SaveImage`,
  `PreviewImage` and other `Save`/`Preview` patterns) except
  `SaveImageWebsocket`, including in `EPHEMERA_COMFYUI_EXTRA_NODES` (which
  stops the start). Operators must verify the behavior of any extra class
  they admit. An
  imported graph meets the same allowlist, with `LoadImage` refused since
  it paints from text only; a stored graph whose class later leaves the
  list stays listed, reads `missing` and never runs. An
  external `<id>.reference.json` may pair with a bundled `<id>.json`. An
  external `<id>.json` replaces the bundled workflow of that id only when
  its `ephemera` metadata sets `overrides` to `true`. The bundled reference
  graph goes with it, so the override brings its own `<id>.reference.json`
  or paints from text alone. An override of an id that is not bundled stops
  the start. The effective default is
  `EPHEMERA_DEFAULT_WORKFLOW` when set, else the bundled MiniMax H3 Image workflow
  (`h3-image`). It seeds new users' settings and replaces any missing
  workflow on read. Saving an unknown id is refused with 422.
  A graph keeps its sampler, scheduler, steps and CFG fixed; Ephemera
  supplies only the prompt, the seed, the dimensions and, through
  `{{count}}`, the count, four for portraits or one for scenes. A template
  without `{{count}}` paints one picture per run: the client runs it once
  per picture in sequence, each run with the next seed, and refuses to
  fill it for any other count; such a graph is refused at startup if any
  numeric `batch_size` differs from 1. The dimensions are 1024 x 1536, unless the
  template has `{{scale}}`: it then renders at its family's render size
  for the picture's use (core's `renderSizeOf`: for MiniMax H3 Image
  2304 x 3456 for a cover and 1664 x 2496 for a scene picture,
  1664 x 2496 for both with Ideogram 4.6, the portrait
  size for every other family) and `{{scale}}` carries portrait width over
  render width, for an `ImageScaleBy` that shrinks the result back to
  1024 x 1536. A MOSS-family graph gets the MOSS Image metaprompts, a
  MiniMax H3 graph the MiniMax H3 ones,
  an Ideogram graph the Ideogram 4.6 ones and any other the General ones.
  An imported graph always has `{{count}}`
  and no `{{scale}}`, and an H3 graph, which has no empty latent, cannot be
  imported. On import, an `Ideogram4Scheduler` wired to a
  `SamplerCustomAdvanced` that samples the chosen latent takes that latent's
  width and height. The PNG decoder requires exactly the requested
  dimensions: an imported graph gets its `ImageScale` from finalization,
  and a server file with a hires pass must scale its final decode back to
  the requested size itself (such as an `ImageScale` before
  `SaveImageWebsocket`). Model dependencies follow one rule in `comfyui/workflow.ts`
  for server files and user workflows alike, read from a live
  `/object_info`: any string input whose spec is a combo and whose name
  ends in `_name` or `_path`, with core's `MODEL_INPUT_EXCEPTIONS`. The
  status check compares the selected text graph's dependencies with a
  fresh `/object_info` read and, in private mode, the worker's submission
  allowlist; a missing node class, model or LoRA, or a class the live
  ComfyUI reports as an output node other than `SaveImageWebsocket`, makes
  it `missing`, so portrait and scene consumers skip generation before
  sending the image prompt. A `CLIPLoader` or `TextEncodeMOSSImageEdit`
  that does not list the mode a graph asks of it counts as missing.
  Server MOSS text workflows that feed `{{prompt}}` directly to a single
  `CLIPTextEncode` can set two more fields under `ephemera`. The
  `mossTrigger` prefix (up to 128 characters, including punctuation
  and spacing) goes on the positive prose or inside the layout's
  `summary.caption`. A space separates a word-ending trigger from a
  word at the start of a POV prompt. The `mossProfile` hint (`phone`,
  `film`, `snapshot`, `detail` or `amateur`) yields to the requested look,
  action and lighting.
  On a group cover, a Subject diptych and a Scenario poster, MOSS Image
  takes a layout prompt: a summary of the picture, and an item with a box
  for each person and for the poster's title. The writer answers in JSON
  with a `summary` and `items` and names a slot for each person (`left`,
  `centre` and `right`, or `left panel` and `right panel`) and for the
  title (`top` or `bottom`), never a coordinate. Core's `layout.ts` owns
  the boxes and which covers carry them (`boxedCover`), and `moss.ts`
  checks the answer and compiles the prompt in the form the makers'
  layout node emits, its boxes in whole pixels from the centre of the
  render canvas. Past three people, or where the owner's direction asks
  for a framing no slot fits, no person names a slot: they stay in the
  summary, and only a poster's title is boxed. A stray key in the answer
  is ignored; an answer that breaks the slot rules, or that writes a box
  of its own, stops before submission.
  Profiled MOSS graphs also accept layouts for current scenes and group
  photos. The writer gives each person's side, framing (`full`, `seated`,
  `waist`, `close`) and depth, plus any contact or overlap. In a POV shot
  the viewer's hand has a side and reach. Core's `sceneBoxes` and
  `viewerBox` place people and the hand in separate regions. The hand
  is an `object`. A lone subject without a visible hand from the viewer,
  more than three people, touching or overlapping people, and ambiguous
  positions use prose. A single-person prose answer also works directly.
  The MOSS Edit companion always receives prose. Ideogram takes positions
  in words because broad boxes can change poses and prop sizes.
  A MOSS Edit companion can take the top third of a Subject portrait
  for a chat scene on the private worker. It uses the picture for identity
  and the new description for action, clothes and surroundings. Groups,
  scenarios and crops under 16 pixels on either edge use the text graph.
  The worker must offer the requested MOSS loader mode and edit format.
  The text graph retains its own prompt if the edit graph is unavailable.
  Ideogram 4.6 uses a [structured caption](https://huggingface.co/ideogram-ai/Ideogram-4.6-dev#prompting-guide).
  Core's `ideogram.ts` checks the writer's JSON and orders the description,
  photographic style, background and elements. The background holds the
  empty place, and each person and each thing in the place has its own
  element. The writer marks the people (`"person":true`), and core removes
  the mark before submission, since the model's caption has no such key.
  A Scenario cover can include a title element, a long title on stacked
  lines. A caption that stops one closing brace short, or leaves out its
  fixed `medium`, is completed; other invalid answers stop before
  submission. Even if the writer
  sees a portrait, the text graph receives a complete description. For
  scenes with visible card subjects, the reference graph gets an edit
  instruction built from the same description. It names each marked person
  as the matching person from image 1, adds each thing of the place, and
  keeps matching identities where the scene leaves them unchanged. Only a
  lone unmarked object can stand in for a person in an edit. A top-third
  crop smaller than 256 pixels on either side selects the text graph.
  Core's `withRealism` adds a line on realistic anatomy and skin after
  the writer's answer unless the scene has nobody in sight.
  Prose ends on it. A MOSS layout
  carries it at the end of `summary.caption` and an Ideogram caption at
  the end of `high_level_description`, which its edit instruction repeats.
  The metaprompts do not mention it.
  Both families use one shared description of the person across a
  diptych and a separate pose for each view. Ideogram receives positions
  in words. The compiler checks known cover counts, views and poster
  titles, allowing line breaks and changes the writer marks in response
  to an owner's direction. It estimates the final input length including
  repeated descriptions and edit instructions (4,096 tokens for MOSS,
  2,048 for Ideogram). A completed but invalid structured answer gets
  one rewrite from the original source. A second failure stops the request
  before rendering. The server never substitutes the raw notes.
  A file `<id>.reference.json` is the reference graph of workflow `<id>`
  (its `reference`), never selectable by itself; one without its `<id>.json`, or without the
  `{{referenceImage}}` placeholder, stops the start. A workflow may ship a
  companion reference graph. The bundled workflow has one. A family
  may bind the picture in words. For MiniMax H3 Image, core's
  `sceneReferencePrompt` names the portrait `<Picture 1>` and says
  what the target image keeps from it. A leased worker can
  use a supplied reference graph and image when its live `/object_info`
  inventory and handshake allowlist admit the transformed graph; missing
  reference dependencies log `comfyui.reference` and select the text
  graph. Plain mode, a missing image or no companion graph select the text
  graph without that warning, while an inventory request failure can fail
  the run.
  The client uploads the image under
  the job's lease with `PUT /atelier/v1/jobs/<lease>/inputs/<asset>` as
  `application/octet-stream`, fills the placeholder with `<lease>:<asset>`
  and renames each `LoadImage` node `AtelierLoadImage`, which reads the
  input from the worker's memory; the lease's release removes it. A plain
  ComfyUI never receives the image, since its `/upload/image` writes to
  disk, and always runs the text graph. A failed upload fails the run as
  `comfyui` with reason `upload`. Each run asks for its own count of images,
  four for card art and one for a scene (one per single-picture job), and the
  client refuses any other number; across single-picture jobs the client
  enforces the batch byte cap cumulatively. The address comes only
  from settings, redirects are refused, and failures carry a reason, never
  ComfyUI's text. Only concurrent `/object_info` reads for the same base URL
  share a request within one client and its credentials. Each caller can
  cancel its own wait; the last caller cancels the upstream read. The read
  has an eight-second cap, including its body, and is discarded when it ends.
  A run reads it at most once, also when face detection comes first.
  Handshakes, readiness results, prompts and portraits are never cached.
  The client tries the WebSocket before submitting under its own prompt
  id, while it takes the lease and uploads the image; native mode requires the socket, while leased mode can submit and
  follow the job by status if the socket fails.
  Native output collects the `SaveImageWebsocket` node's ordered
  frames and finishes on either `execution_success` or `executing` with
  a null node, failing incomplete output immediately. UI-only `executed`
  events are unnecessary. Metadata PNG frames must name this prompt and
  its output node; sampler previews never become final images. The private
  handshake (`GET /atelier/v1/privacy`) must pass `workerSchema` in
  `comfyui/lease.ts`: protocol 2, readiness, all seven capabilities
  (`job_status`, `image_outputs`, `preview_control`, `lease_renewal`,
  `job_admission`, `execution_budget`, `residency_tracking`), a lowercase
  SHA-256 `worker_build` digest, an `allowed_nodes` list and positive integral
  `limits` (`max_jobs`, `max_payload_bytes`, `max_image_bytes`, `max_images`,
  `pre_submit_seconds`, `terminal_idle_seconds`, `terminal_max_seconds` and
  `max_execution_seconds`). Missing or
  malformed metadata fails as `not_ready`; an older private worker cannot
  select native mode. Only a handshake 404 selects plain native ComfyUI. A run whose handshake gets no answer, or a
  valid private answer with `ready: false`, says `starting` progress once and
  asks again every second for up to 60 seconds, then fails as `unreachable`
  or `not_ready`; any other answered failure fails at once. The readiness
  check does not wait. Private mode takes a job lease under that id
  and releases it after every run. Ephemera retries failed releases,
  reports an unconfirmed release, and treats a successful release as
  authoritative; validated submission starts a fresh 120-second observation
  window (see [worker retention requirements](PRINCIPLES.md#comfyui)).
  It creates that lease with `imageOutputs: true` and
  `previews: false`, plus `executionTimeoutSeconds`: the art routes' shared
  ten-minute `ART_TIMEOUT_MS` deadline rounded up to seconds, independent of
  the general request timeout. An invalid budget or one above the fresh
  worker's `max_execution_seconds` fails readiness and generation before lease allocation. Admission and
  preparation never extend the original request deadline. It replaces the output
  node with `AtelierSaveImages`, carrying the same images input and the lease's
  `job_id`. For serial single-picture jobs, each picture takes its own
  lease and the client waits for the previous release attempt to finish
  before requesting the next, so the worker never rejects the next picture
  as busy; the next picture's handshake runs meanwhile; cancellation between jobs stops further submission.
  A private-worker contract change deploys the worker and every consumer
  together in a maintenance window. Rollback restores the worker and matching
  consumer revisions together; there is no private-protocol compatibility
  window.
  Lease creation retries only an HTTP 429 with `{error:"worker_busy"}`.
  Numeric `Retry-After` seconds are clamped to 100 milliseconds through five
  seconds; missing, date or malformed values use one second. Every busy
  POST reuses the same lease id, which holds the run's place in the worker's
  first-come waiting list. Waiting emits `busy` progress, carrying the
  optional `Atelier-Queue-Position` header (a positive integer, 1 next in
  line; anything else counts as unknown) and said again whenever that
  place changes. It stops on caller cancellation or server shutdown.
  Admission has its own 300-second limit inside the original request
  deadline; a run still busy when it ends fails with `comfyui_busy`. Waiting consumes that request's remaining lifetime and grants
  no fresh render or retention budget. A duplicate identity (409), other
  errors and an unanswered lease POST are never retried. The fresh worker
  limits can reject an incompatible output count before admission and
  tighten payload, image and terminal retrieval bounds; they cannot widen
  Ephemera's own bounds.
  The sink retains ordered PNGs only in the worker's bounded memory store.
  The client polls its own `GET /atelier/v1/jobs/<lease>` at one-second
  intervals, reconciling immediately on socket loss or a terminal signal.
  ComfyUI sends two of those: `execution_success` before it marks the job
  done, when the lease may still answer `running`, and `executing` with a
  null node after. Each one is followed by a read, so a finished job never
  waits for the next interval.
  The lease's `queued` and `running` states drive queued and loading
  progress, so progress moves without the socket: ComfyUI can silently
  unregister a reconnected socket that reuses its client id. Unreachable
  status reads fail the run once they persist for 30 seconds since the last
  answered read, below the worker's 120-second owner-silence bound. Other status
  errors fail at once.
  In leased mode the submission acknowledgement, including its body, has a
  separate eight-second total deadline; native submission uses the
  enclosing request deadline. A network failure, timeout or HTTP 408, 429 or 5xx
  can hide an accepted POST: private mode reconciles that original lease,
  including while it remains leased before native admission, without ever
  submitting the graph again.
  Definitive rejections, malformed acknowledgements and mismatched identities
  fail; caller cancellation takes precedence over recovery.
  Only authoritative `completed` status allows downloads from that lease's
  `/outputs/<asset>` endpoints; count, ids, byte limits and PNG shape are
  validated before delivery. Failed, released or missing leases fail the run.
  The socket enhances live progress; up to three reconnects and bounded
  download retries never submit or render again. Status calls and socket
  connections have eight-second deadlines; each download attempt has sixty
  seconds, including its body. At most four downloads run concurrently, with
  ordered delivery and unchanged per-image and aggregate byte limits. One
  failed download aborts its siblings. Each download gets up to three
  attempts for network failures, timeouts or HTTP 408, 429 or 5xx. While
  pictures are read, a bodyless `POST /atelier/v1/jobs/<lease>/renew`
  returning `{ok:true}` goes out whenever the lease was left alone for half
  the advertised `terminal_idle_seconds`, at most 30 seconds, counted from
  the last known nonterminal observation; a batch read sooner needs none.
  Each renewal attempt has four seconds and
  at most three transient attempts; missing leases cannot be recreated.
  The worker retains terminal outputs for 120 idle seconds, renewed only up
  to 600 seconds from its terminal snapshot, or tighter advertised limits.
  Total retrieval starts from the last known nonterminal observation, or
  submission when none exists, so elapsed acknowledgement ambiguity counts
  against it. It remains within the original art request's ten-minute
  lifetime. Renewal stops and is awaited with all
  downloads before lease release on success, failure or cancellation.
  Reference uploads and inventory reads share the art request's lifetime.
  Native `progress_state` snapshots validate both prompt and graph-node
  attribution, map known node classes to the existing loading, running,
  decoding and sending phases, and deduplicate repeated legacy/native values.
  Native node state never substitutes for authoritative lease completion.
  Cancellation stops polling, downloads and reconnects before release.
  Plain native mode uses the WebSocket and cannot recover lost image delivery.
  Ephemera and Atelier remain independently deployable: the optional leased
  backend communicates over HTTP and WebSocket (the handshake determines which
  backend protocol is available), with no shared package, peer-service call,
  coordinator or host and hardware assumption.
  A plain instance must support atomic `POST /api/jobs/<id>/cancel`.
  After validated normal completion, Ephemera first waits within the existing
  four-second cleanup poll for native `task_done` to retire the job, preferring
  its own `/history/<id>` entry as evidence of atomic retirement. This avoids
  cancellation or cache release before normal retirement when it can be
  observed. If queue reads fail, exceed their size cap or stall past the
  bounded wait, history deletion and `/free` are still attempted with their
  own deadlines. Success, failure and abort cleanup all use own history as
  retirement evidence. Follow-up can repeat scoped history deletion even if
  queue reads fail or history appeared after an earlier delete. A job still
  queued after the initial wait (or pending/running on abort or failure)
  receives scoped cancellation on one-second follow-up polls; a successful
  cancel response alone cannot settle cleanup while the queue still lists
  the job. After retirement, delete the job's history and request
  `POST /free` with `{"unload_models": false, "free_memory": true}`, which
  drops the instance-wide executor cache (ComfyUI unloads the models with it).
  Repeat a successful cache release only on fresh retirement evidence. See
  [ComfyUI retention](PRINCIPLES.md#comfyui) for the instance-wide effect.
  Cleanup runs detached from the run, so the stream reports a failure or
  the deadline at once and releases the request's memory; it holds ids
  only. Cleanup uses independent deadlines after the render ends: the
  initial poll has four seconds, a follow-up queue check and its scoped
  cancellation share that poll's four-second deadline, and retried cleanup
  operations get fresh deadlines. A lease
  release, history delete or `/free` that fails is tried three times. A
  follow-up tied to no request checks every second: up to five minutes for
  an acknowledged submission observed running, otherwise one minute,
  looking in the queue and in `GET /history/<id>`. Wherever the prompt
  appears it is removed, its history entry deleted and the cache freed. If
  the final queue read still lists the job or fails, cleanup logs
  `comfyui.cleanup.unresolved` with a reason code only; an unacknowledged
  submission never observed can expire without that event. On SIGINT,
  SIGTERM or the launcher's IPC `stop` message (for Windows, which has no
  SIGTERM), the server stops accepting requests and aborts active creator
  runs, gives cleanup up to eight seconds while waking follow-ups for a
  final check, then closes the database and exits. A hard kill cannot run
  this cleanup (principle 1's residual risk).
  There is no startup sweep: it could not tell its own leftovers from
  another client's. WebSocket frames are capped as they arrive: a text
  frame at 64 KiB, a binary frame at the per-image cap plus 64 KiB, and the
  frames not yet read at the batch cap plus 64 KiB; past any of them the
  run fails as oversized and the socket closes.
- **Browser** (`apps/web/src/creator/`): the route `/characters/create` and
  one Zustand store without `persist` for the description, the streamed
  answer, the batch and the choice, with a session epoch as in chat: Stop,
  Rewrite, Discard and leaving abort what is in flight and drop late
  results. Leaving the route drops the card and its art and keeps the
  description and Subject composition for a visit to Settings. Composition
  also survives Rewrite and Discard or back to Describe; choosing another
  kind resets it to regular. The Look choice (`artLook`, Auto or a
  catalogue id) sits beside it in the shared art slice and survives the
  same steps and a change between Subject and Group; Scenario resets it to
  Auto. The sheet-art store holds its own, session-only. Reload,
  `pagehide` and closing the tab drop the session, canvases and decoded
  bitmaps included. A successful Keep clears it after leaving; a failed
  portrait upload retains the saved card id and candidates for retry.
  Portraits are decoded from their bytes in memory with WebCodecs'
  `ImageDecoder`, never through a Blob the browser could page to disk, and
  drawn on canvas, so the policy keeps `img-src 'self'` with no object URL
  and no `blob:` or `data:` source. For the Describe and showcase
  controls, see [Create with AI](AUTHORING.md#create-with-ai). Describe initializes its
  native optional-controls disclosure once per mount, so query updates and
  viewport changes preserve the owner's toggle, and its summary uses
  resolved control labels. Without a portrait the showcase leads with the
  card text and compact art status, while Keep names the card's kind;
  `withoutPortraitYet` turns it into Keep without portrait while a run is on
  its way with nothing in hand. Card text renders
  as plain text or through the tightened renderer.
  A request an expired sign-in refused is sent once more after renewal.
  The brainstorm slice (`brainstorm-slice.ts`) holds the request, the list
  on show, the round being written, the earlier lists, the pick with the
  player's edits per idea, and the unsent Ask and feedback text; each round
  carries its own token beside the epoch, so a stopped or replaced round's
  late events change nothing. A pick sets the kind and copies the brief
  (or its remembered edit) into the description, which then follows the
  description's lifetime. Change stops a running round and keeps the
  session for the tile to reopen; Discard and Rewrite keep it too. Leaving
  the route drops it, so it cannot reappear on return, and a reload,
  `pagehide` or a closed tab empty it with the rest.
- **Keep** has no route of its own: the existing `POST /api/characters`
  under a client-chosen id, then the existing portrait upload with the
  chosen PNG through the portrait pipeline. The card's fields and id come
  from one snapshot taken on the first Keep, so a retry never duplicates
  the card; the portrait is the one chosen when Keep or its retry is
  pressed. Keep aborts a run still on its way, so nothing arrives under the
  save; the run reads as stopped only if the save fails. Keep and saved-sheet
  art share the 60-second portrait upload deadline (`portraits/limits.ts`). A
  session drop aborts Keep's upload and rejects its late result; thrown saves
  become failures. When only the portrait fails or times out, the card stays
  kept and the upload can be retried alone. While Keep saves, leaving the
  screen waits for it: the leave dialog says the card is being kept, and the
  way out opens once it is.
- **Shared art session** (`apps/web/src/creator/art-slice.ts`,
  `art-session.tsx`): the art run (status check, effort, request, the
  batch, the choice, Stop, sign-in renewal) is one Zustand
  slice that each host composes with what it paints from: the creator from
  its complete card, the sheet from the saved card. Its regions (frame,
  alternates, controls, status) read the host's store through a context, so
  the showcase and the sheet's studio share one implementation. `images`
  has a place per index, null until its image arrives, so arrival order
  moves nothing; a run's first image replaces the array under a new `batch`
  number and is `selected`, and `arrived` on the run counts its images.
  `decodeBatch` (`art.ts`) decodes each image once as it arrives and owns
  the batch's bitmaps: they close together when the batch is replaced, on
  unmount or on an epoch change, once no canvas draws them, and a late
  decode closes at once. The
  provider and its regions are keyed by the store's epoch, so a drop
  (Clear, `pagehide`) remounts them and no component state or ref keeps a
  decoded batch, a candidate or the hue lean of the session left.
- **Scene pictures** (`apps/web/src/chat/scene-slice.ts`, `Scene.tsx`):
  a slice of the chat store holds `scenes` beside `messages`, each item
  anchored to the newest message when it was asked for and to the alternate
  it showed (`replyId`), with its run, its request snapshot for Paint it again and, once painted, its PNG bytes.
  The history, previews, the inspector and memory calls read `messages`
  only, so a picture reaches no model by construction. The image frame completes
  the item: it can no longer be stopped, and neither an error nor a lost connection after it takes the
  picture back. The item then has its album id (`picture`), with which a memory call files
  the pictures of its span ([Memory](MEMORY.md), step 2). `done` marks it `ended`:
  from then on an album read can say that it is not there. One runs at a time,
  never while a reply streams; its controller joins the store's in-flight
  set, so Stop, Clear and `pagehide` abort it as they abort a generation,
  and every write checks the epoch. Deleting a message drops the pictures
  anchored to it or, deleting from it onward, to any later one, and Undo
  does not bring them back. Deleting one alternate moves its finished
  pictures into the Undo record (`takeReply`, `restore`); a Replace drops
  the replaced text's once the new text stands. `placeScenes` decides where
  the thread draws an item: in the frame of the reply's picture column on
  desktop, else after its anchor, under the anchor's own fold; an offered
  photo always goes after its anchor. The canvas
  `role="img"` is named "Scene with {name}", or "Photo of {name}" for an
  offered photo, decoded with `decodePng` only while it is within a viewport
  of view and closed when it leaves. The button in the newest turn's actions
  (`SceneButton`) is absent without a saved ComfyUI address. A
  request a sign-in refused waits and runs once after renewal.
  `photo-offer.ts` reads the newest exchange with core's `photoMention`
  (`packages/core/src/scene/photo.ts`), which skips the Location line, and
  `PhotoOffer.tsx` shows the offer in the newest turn. Its press runs the
  same action with the photo's kind and the exchange it was offered at; the
  item keeps both, so a retry asks for the same photo and the offer stays away
  while its picture is in the thread, until an edit or Continue changes the
  words. A keyboard press moves focus to the picture's place. The
  request carries the photo's kind as `photo`; the source stays the same.
  `PassagePicture.tsx` offers a resting selection inside one reply's prose
  (`data-message-id`), outside its status note, and reads it again at the
  press. `picturePassage` takes the turns up to that reply, the register
  before the next one and the reply's own place, and nothing for a failed or
  filtered reply or another alternate. `picturePerson` needs no turn and
  makes an item without an anchor (`anchorId: null`), which no turn draws and
  no deletion or greeting change drops; with the cast switched off before it
  is sent, it stops. `PersonPicture.tsx` shows it in the record and, decoded
  small, as a face in the roster. A finished one takes the place of the one
  before it once the browser can draw it.
  `ScenePictures.tsx` orders the finished items by their turns, portraits last,
  for the viewer (`ViewerDialog`) that every picture and More's Pictures in
  this chat open; it decodes the one it shows. `keeping.ts` compares the items
  with the album, for the viewer and the dialogs that close the chat; a dialog
  reads the album for itself each time it opens and promises nothing before;
  the page takes that answer over an older one.
- **Sheet art** (`apps/web/src/sheet-art/`): a second store without
  `persist`, bound to the open sheet on each opening, with the kind, the
  Match choice and the Use run. Core's `savedCardArtSource`
  (`packages/core/src/creator/saved-art-source.ts`) uses structured blocks
  with fewer than 200 characters of surrounding prose, including saved
  three-block Scenarios; otherwise it sends up to 12,000 characters of
  description and the opening's Location, or up to three opening sentences
  within 1,500 characters when Location is absent. Use as portrait wraps
  the chosen bytes in a `File`, uploads it under the shared 60-second portrait
  deadline and refreshes the sheet's portrait caches. It stops a run still
  on its way first; the upload's failure leaves the candidates that arrived.
  Leaving the sheet, `pagehide` and a successful Use clear it, and a clear
  closes the studio; Close stops a run and keeps what arrived.
- **`POST /api/creator/card/from-image`**: an integration client submits
  one image for a card of the requested kind; the web app does not call
  this route. Multipart: the
  image (PNG, JPEG or WebP within the upload caps), a caller-chosen UUID,
  an optional `kind` (`subject`, `group` or `scenario`; `subject` when
  absent, and any other value is a 400 before image or model work),
  optional notes (the image's prompt, at most the description's length) and
  an optional direction (the owner's steer for the card, at most
  core's `imageCardDirectionLength`); blank notes or a blank direction
  count as absent.
  The integration key opens this route only, under the username,
  bound-user, Origin and content-type rules the proxy key meets: `Remote-User`
  must be a valid username, and the card lands in that user's own instance,
  like every other route's data. At most two run at once across all users
  (`IMAGE_CARD_MAX_IN_FLIGHT`); a third gets 429 `busy` with `Retry-After:
  10` before its body is read. After admission and form validation, an id
  naming a kept character in the requester's instance skips image
  conversion and generation: the route flushes pending writes before
  returning the existing id and name, or reports `save_failed` if flushing
  fails; the same id from another user finds nothing of it. Otherwise the portrait
  pipeline re-encodes the image
  first (415, 413 or 422 when it refuses). The PNG is what a Keep stores;
  the model gets its vision copy as rework does, beside core's
  `imageCardPrompt`: the kind's request, then the notes in `<notes>` tags under a
  note that the image wins on looks, then the direction in `<direction>`
  tags under a note that ranks it above the notes, the image and the
  system prompt's rules while preserving required sections, tag order,
  description blocks, the opening Location line and the kind's subject
  count.
  The saved reply model uses its default effort and the card budget.
  Before generation, the server checks the model, image support and
  context window, counting 1,600 tokens for the portrait. Failures return
  `no_model`, `text_only_model`, `context_window_unknown` or `too_large`.
  The integration keeps its existing error codes. A final content refusal
  or quota error returns `upstream`. A cut answer returns `invalid_card`.
  Neither goes through validation. A complete answer is unusable when the
  validator reports problems or core's
  `incompleteForAutomaticKeep` finds empty creator notes, an empty inner
  block of a subject, or, on a Scenario, an empty Roleplay, Setting,
  People or Tone. It is written once more (`rewriting`) when the retry
  fits the window, using the shared card retry (`cardRetryPrompt` reports
  validation problems and empty parts). A second unusable answer, or a
  first with no room for the retry, ends with `invalid_card`. The server
  maps a usable card as `POST /api/characters` does, with its kind's tag,
  and checks that it fits a native character file before saving.

  After image conversion, concurrent requests for the same user instance
  and ID share one model run and save. Each listener can leave separately.
  The last disconnect cancels outstanding work. The server saves the card
  and portrait in one transaction and returns the stored name only after
  flushing the portrait and database. A failed save, read-back or flush ends with
  `save_failed`; when only the read-back or the flush failed, the card is
  kept in memory and a retry flushes it before naming it. Any other unexpected fault, such as a failed settings read,
  ends with `internal`. The NDJSON
  stream carries phases (`writing`, `rewriting`, `saving`), then one
  `result` with the id and name or one content-free `error`; no deltas, so
  no card text leaves the server before it is kept. A disconnect after the
  transaction leaves a kept card the caller was not told about. Logs are
  `creator.image_card.end`, `.abort` and `.error` with the model, duration,
  status, finish reason, attempt and error class only.

The card prompt uses the submitted description and optional stored
persona. The browser parses the tagged answer as it arrives. Card,
brainstorm and rework streams carry NDJSON with blank-line keepalives and
a final [usage receipt](ARCHITECTURE.md#usage-accounting). Painting uses
the framed art stream described above.

The settings row holds `comfyuiBaseUrl` (empty, or an http or https address
without credentials, query or fragment) and `comfyuiWorkflow` (the id of a
server workflow or one of the user's own, chosen in the describe screen beside the model or in the
showcase under New art, whose picker lists the user's own under Yours
before the server's, and kept for the next card). A save naming an id without a graph is refused with
422 `unknown_reference`, as one naming a deleted preset is, and a saved id
whose file is gone reads as the default. The server environment holds `COMFYUI_ALLOWED_ORIGINS`, the
comma-separated origins users may choose (empty or unset turns ComfyUI off
for everyone); `COMFYUI_API_KEY`, a bearer token sent only to an allowed
origin and only over https; and `COMFYUI_CA_FILE`, a PEM CA certificate the
instance's TLS certificate must chain to, read once at start. A settings
save naming another origin is refused with 422
`comfyui_origin_not_allowed`, and a saved address whose origin is no longer
allowed makes no request at all. Neither the key nor the certificate
reaches the database or the browser.

## AI Rework

- **Core.** `packages/core/src/creator/rework/` owns the bounds
  (`limits.ts`: a request of 20,000 characters, the portrait counted as
  1,600 tokens; the answer has the creator's `maxOutputTokens` and no
  other bound), the
  request and event schemas (`schema.ts`: the card the browser sends,
  without nickname, creator or version, an optional reasoning effort
  as Create's, which the composer offers from the model's levels starting
  at its default, and an optional `precise: true` for the collection's
  rework, which a `personaId` or `portrait: true` beside it makes an
  invalid request), the
  field keys (`fields.ts`: `name`, `description`, `firstMessage`,
  `creatorNotes`, `characterNote` as the note's prompt, `tags`, `alternate_greeting_N`, `alternate_greeting_new`,
  `entry_N`, `entry_N_name`, `entry_N_keys` and `entry_new_K` with its
  parts), the system prompt (`prompt.ts`, which embeds the creator's
  card layouts, `SUBJECT_LAYOUT` and `SCENARIO_LAYOUT`, the card style
  `CARD_STYLE`, the opening's
  `SUBJECT_OPENING_SHAPE` and `SCENARIO_OPENING_SHAPE` and the naming rules `ONE_SUBJECT_NAMING`,
  `CAST_NAMING` and `SCENARIO_NAMING`, so the single-card prompt asks for
  layout conversion and turns fixed Scenario characters into roles, with
  one-line Setting exceptions for existing Setting figures, real people and
  franchise canon, for owner review; and
  `REWORK_PRECISE_SYSTEM_PROMPT`, the collection's: exactly the edits the
  request asks for, each as small as it can be and carried through every
  place in the card and lorebook it makes wrong, the card's layout and
  notation kept, the summary alone where the request does not apply; it
  embeds the same layouts and opening shapes and shares the change-block
  syntax and field-key list with the single-card prompt (`CHANGE_BLOCKS`,
  `FIELD_KEYS`), but not its permission to remove a greeting or entry that
  contradicts the card) and the user message (`message.ts`: the persona, every field between its key's tags, the
  lorebook with its settings and each entry's flags and applying secondary
  keywords as read-only context, the request), the parser
  (`parse.ts`: `<change>` blocks with `<field>`, `<why>`, `<find>` and
  `<replace>`, then `<summary>`; during streaming `readChanges` advances
  past closed blocks and rereads the unfinished suffix, and final
  validation parses the complete answer; a closed change needs `<field>`,
  `<replace>`, and for existing fields `<find>`, with missing required tags
  counted as malformed), anchor placement (`anchor.ts`: an empty find, a
  find spanning the field, or a new-item key selects the whole field; a
  nonempty passage must match once, exactly or after collapsing whitespace;
  offsets point into the card as sent, and unknown fields, missing or
  ambiguous passages, overlaps, over-limit results and unpermitted empty
  replacements are unplaced) and application (`apply.ts`: accepted changes
  only, in descending offset order; a whole empty replacement may remove an
  alternate greeting or an entry through its content, and new entries take
  `newEntry`'s defaults). Partial keyword edits preserve original literal
  commas, newlines, whitespace and keyword boundaries outside accepted
  passages; placement limits and Apply share the resulting-list helper.
  Whole-field and new-entry keyword lists use the model's comma-list format.
- **`POST /api/creator/rework`**: chat's lifetime and a body cap of the
  card JSON limit plus 64 KiB (`MAX_REWORK_BODY_BYTES`), since the body
  carries the sheet's fields and the whole lorebook. The character must
  exist and the model must have a window from `effectiveWindow`; the
  selected system prompt and user message, plus 1,600 tokens only when a
  portrait is sent, must leave the answer its room (`creatorRoom`), or the
  run ends with `not_found`, `context_window_unknown` or `too_large` before
  the model is called. With the switch on and a model that does not read
  text only, the shared `userTurn` helper places the vision JPEG before the
  text, and the compatible adapter sends it as an `image_url` data URL. The
  vision copy (`toVisionImage`) is a metadata-free JPEG at quality 80
  fitted within 1024 px without enlargement: under 800 KB even for full-size
  noise, where a 4.5 MB upstream limit answers 413 for a full-size noise PNG.
  The answer streams as NDJSON `delta` events. A refusal retry sends
  `reset` to clear the old proposals. A final refusal discards them.
  A length limit marks the result `incomplete` even between complete
  change blocks. The last event is a `result` with any problems
  (`incomplete`, `no_summary`) or a content-free `error`. Logs
  (`creator.rework.end`, `.abort` and `.error`) carry the model and
  duration on completion or abort, the finish reason on completion, and
  operational error fields on failure.
- **Catalog.** The composer's "Include portrait" switch follows the
  normalized `images` capability from the model catalog: with a portrait
  available, `true` starts on, `false` disables the switch, and unknown
  starts off with the option available.
- **Browser** (`apps/web/src/rework/`): one Zustand store without
  `persist`, bound to one character's sheet, holds the request, the model
  and portrait choice, the card as sent, the answer, the changes placed
  with core's `placeChanges` as they close, the decisions (a conversion
  and the fields it clears decided together) and, after
  Apply, the Undo snapshot; a session epoch as in the creator drops late
  events. Discard and closing the composer keep the request; Apply keeps
  only the Undo snapshot until Done, another rework or leaving; leaving
  the sheet, a reload and `pagehide` empty it all, the word diff memo
  included. While a run works or is under review the sheet's `edit()`
  ignores every call and the fields are read-only. Tracked views
  (`tracked.ts`) cut each field's original text at its changes and consider
  unchanged runs over 60 words for folding, keeping adjacent sentences up
  to 40 words or otherwise the nearest 12 words on that side; a fold must
  hide at least 12 words. `ChangeRuns` shows Removed and Proposed passages
  within one field frame, folding removed passages longer than 160 characters
  or containing a line break and truncating the preview without hiding the
  disclosure label. Each reason follows its proposal with one always-visible
  Reject or Restore action in inline text flow; Reject and Restore reserve
  equal width and keep their enlarged target inside the decision row. Tags
  and keys group their removed and proposed chips under the same labels.
  Rejection changes those labels to Kept and Rejected (Not added for a pure
  insertion), and rejected changes lose active deletion and insertion
  semantics. The dock
  counts accepted, placeable changes separately from rejections; its
  unplaced list starts open only when every change is unplaced and
  preserves native toggling until a new result. Navigation focuses change
  blocks and leaves the position counter blank until first use. See
  [AI Rework](AUTHORING.md#ai-rework) for the controls. Everything renders as text
  nodes. Apply writes the
  accepted changes into the sheet's draft (the lorebook included) and the
  autosave saves them; Undo restores the fields Apply wrote, skipping any
  typed in since.
- **Collection** (`apps/web/src/rework/collection/`, the
  `/characters/rework` screen): one Zustand store without `persist`
  coordinates a run over its snapshotted targets in name order: with an
  active gallery filter, Shown uses the filtered list and All uses the
  collection; without a filter it targets the collection. Each card gets its own single-card store (`createReworkStore`)
  that sends `precise: true` with neither persona nor portrait; the tracked
  views and the lorebook and greetings reviews read the store of their
  card through a React context (`ReworkStoreContext` in `session.ts`),
  whose default is the sheet's store. A run shares one cache key across
  cards, with up to three in flight (`COLLECTION_PARALLEL`). A content
  refusal ends only that card and excludes it from Rework remaining.
  A busy, signed-out or out-of-quota provider pauses new work. Active
  calls can finish and their results stay available for review. After
  any requested wait, Rework remaining resumes eligible cards with the
  same key. Each card read (`read.ts`) bypasses the query
  cache, uses `SAVE_TIMEOUT_MS` and returns its revision to build a
  `ReworkCard` (`card.ts`). A current sign-in refusal holds the card until
  renewal and pending saves settle (`followSignIn`, `maySend`); a stale
  refusal after renewal triggers one immediate reread, then marks the card
  unavailable if it recurs. Stop
  aborts the reads and streams under way, and an epoch drops late events
  of a stopped, discarded or rerun attempt. Apply validates every card's
  accepted result against the rework schema first and saves nothing when
  one fails; then it writes each card in turn through the character
  `PATCH` (`saveCharacter`) with the revision read, keeping the returned
  revision and the previous values of the fields written. The browser
  classifies a successful Apply at the expected revision plus one as saved
  and retains Undo (a revision heuristic: an identical concurrent change at
  that exact revision receives the same response); other successful
  revisions count as skipped, like a 409, which leaves the card as it is.
  Undo sends those previous values against the saved revision: a conflict
  leaves the card alone, while any successful response, including a no-op
  at a different revision, counts as restored. Each save invalidates
  the gallery list, the lorebook library, the card's cached sheet and its
  cast sheet (`refreshCharacters`). The dock keeps only words and counts
  for its exit, and a clear replaces its motion boundary. Everything lives in tab
  memory: leaving the screen, a reload and `pagehide` empty the store,
  every card store and the word diff memo.

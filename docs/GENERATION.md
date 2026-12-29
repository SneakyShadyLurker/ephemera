# Generation flow

This document traces how a chat request flows between the browser and the
upstream model provider: model catalog discovery, prompt assembly, streaming,
compatibility fallbacks, held replies, and macros.

## Model warming and thinking budget

Operators can optionally set `EPHEMERA_WARM_MODEL` to one exact reply model ID
(empty disables). When that model appears in the catalog, opening Chat with it
selected or switching to it sends the model ID alone to `POST /api/models/warm`.
At most once every two minutes server-wide, Ephemera sends a single-token
completion on a synthetic prompt (which may be billable) with a 60-second
timeout, no retries, and no chat data, identity, presets, or cache key. Normal
sends never wait for warm-up.

Optionally setting `EPHEMERA_WARM_MODEL_CHAT_BUDGET` (requires
`EPHEMERA_WARM_MODEL`) sends a positive integer `thinking_budget` on chat
replies for that model when effort is `low` or unspecified (even if session
caching is off). Explicit higher efforts, helper calls, and warm-ups keep
their standard settings. If the provider rejects `thinking_budget` with HTTP
400 or 422, compatibility handling retries without it.

## 1. Request and model catalog

The browser sends one request carrying the conversation so far, selected
character, persona, and presets, generation mode (reply, continue, or
impersonate; swipes and regenerations send history up to the target alternate),
lorebook timed state, event firing state, chat memory IDs (when memory is on),
both macro variable namespaces, generation trigger type, browser clock and
timezone, tab-local `reasoningEffort` override (if set), and the per-chat
`cacheKey` UUID (previews omit `cacheKey`).

### Catalog discovery

Model metadata comes from the configured upstream's `/models` endpoint.
Ephemera requests `/models?client_version=&detailed=true` first. On HTTP 400,
404, 405, 422, or an unrecognized body (and if no rich catalog is cached), it
falls back once to plain `/models` within the shared 8-second timeout.
Redirects and truncated bodies fail without fallback.

`modelsFromCatalog` (`packages/core/src/models.ts`) reads `{models:[...]}`,
`{data:[...]}`, or bare arrays (up to 8 MiB and 2,000 entries), sorted by
model ID. Context window checks `context_window`, `max_model_len`,
`context_length`, `max_context_length`, `top_provider.context_length`, and
`metadata.context_length` (ignoring llama.cpp's training window
`meta.n_ctx_train`). Output limits check `max_completion_tokens`,
`top_provider.max_completion_tokens`, `max_output_tokens`, and `max_tokens`
(the last only on rich entries with `slug` and valid `context_window`). Vision
and reasoning levels normalize from standard provider fields.

Catalog results cache for 1 minute with in-flight deduplication. Failed
refreshes keep the last good catalog and pause explicit refreshes and previews
for at least 5 seconds (or longer if `Retry-After` requests it).
`effectiveWindow` (`packages/core`) uses the catalog window (or the user's
override in Settings > Model setup > Context when unreported), capped by the
per-model context limit (`DEFAULT_CONTEXT_LIMIT`, 131,072 unless set). Without
a known window, chat, memory, cast, figure extraction, rework, and image-card routes refuse
before calling the upstream.

## 2. Prompt assembly, lorebooks, events, and trimming

The server loads saved entities and calls `packages/core` to assemble the
prompt. System blocks can appear between chat turns, so the AI SDK call sets
`allowSystemInMessages: true` while chat turns themselves remain strictly
`user` or `assistant`. Native example passages render as self-contained system
blocks with speaker labels. Author's Note injects at its configured depth or
after the main prompt on its every-N user-turn cadence (counting live user
turns plus `foldedUsers`). At any depth, messages sort deepest first, then by
`order`, then `assistant`, `user`, `system`; adjacent entries matching depth,
order, and role merge into one message. Continue and Write for me append their
action instructions last.

The character's embedded lorebook and linked library books (in link order)
evaluate together under one shared budget (the largest any book allows, capped
at 25% of the active context window). Entries scan recent turns formatted as
`Name: text` (using original speaker names), apply primary and secondary key
logic, and run recursive passes for books with recursion enabled until no new
entries match. Timed effects decide first (sticky entries bypass keys;
cooling-down and delayed entries stay out). Budget priority puts sticky
entries first, then direct matches, then recursive matches, highest order
first. Timed effects start only for entries that actually contribute text to
the final fitted prompt.

Events roll only on sent character replies (initial send, swipe, regenerate;
skipped on Continue, Write for me, previews, and characterless chats).
In-scope enabled events off cooldown roll once each; one hit is picked
uniformly, expanded through macros, wrapped as
`[Direction for your next reply: ...]`, and placed as an untrimmed depth-0
system message (`source: "event"`). Firing records inside folded memory track
`foldedReplies` so cooldowns stay accurate across folds.

History trims in blocks of one eighth of the prompt budget
(`HISTORY_BLOCK_SHARE`), anchored from the start of the chat using a 4 UTF-8
bytes/token estimate of older turns. Because boundaries depend only on older
turn text, the first retained turn stays stable across most turns to help
upstream prompt caching. If even the newest block exceeds the budget, trimming
falls back to per-message within that block (`trimming`: `exact`, `blocks`, or
`blocks-fallback`). Post-processing (merge, semi-strict, strict,
single-message) re-checks final wire token counts and shrinks examples before
history using a bounded search.

## 3. Upstream streaming, retries, and held replies

All model calls go through `apps/server/src/upstream.ts` with
`includeUsage: true` (chat, card, brainstorm, and rework streaming calls use
AI SDK `streamText`; memory, cast, figure extraction, and image-prompt helpers use
`generateText`). Sampler values left at default are omitted; `reasoningEffort`
overrides the sampler preset's effort and narrows through `effortFor` to the
nearest lower level the model supports (never substituting `off`). Explicit
sampler `max_tokens` is capped at the model's reported output limit without
changing the saved preset. Without an API key, no `Authorization` header is
sent.

Unless `EPHEMERA_UPSTREAM_SESSION_CACHE=off`, calls send `prompt_cache_key`
and `x-session-affinity`. Chats reuse one key until Clear; creator runs share
a key across retries; memory, cast, and figure extraction derive keys from their scope plus an
in-memory per-instance salt. Previews and warm-ups send none. On CLIProxyAPI
v8.1.31, the Codex translator maps `max_tokens` to `max_output_tokens`,
defaults reasoning to medium, and accepts `prompt_cache_key`; the Claude
translator adds cache controls automatically.

On HTTP 400 or 422, `upstream-compat.ts` reads up to 64 KiB of the error body
in memory. Explicit unsupported-field errors strip the named optional field
(`prompt_cache_key`, `x-session-affinity`, `thinking_budget`, `stream_options`,
`response_format`), batching multiple FastAPI `extra_forbidden` rejections
together when every issue matches a sent optional field. It can also rename
`max_tokens` to `max_completion_tokens` or cap it to a stated maximum (at most
once each per call). Successful adjustments cache per model for 15 minutes (up
to 512 models). Context-length errors never trigger retries.

Under `upstream-policy.ts`, cloud and unknown endpoints stop on the first
provider refusal or `content-filter` finish. Recognized local targets can
retry up to 5 times within the original request deadline (repairs share those
5 retries; batch items and brainstorm steps get separate budgets). Detection
checks explicit provider error codes and finish reasons, never generated
prose. Known cloud hosts, provider prefixes, and cloud model names always take
precedence. List dedicated local hosts in `EPHEMERA_LOCAL_HOSTS` or exact local model IDs
behind proxies in `EPHEMERA_LOCAL_MODELS`. Direct loopback and
`host.docker.internal` URLs match automatically except on CLIProxyAPI's port
8317, where the gateway address alone cannot prove a model is local: on port
8317 (reached via loopback, a listed host, private IPv4, single-label name, or
`.local` name), local refusal retries require either the built-in `localhost`
route prefix, a local route prefix from `EPHEMERA_LOCAL_HOSTS` (such as
`node-a/weights`), or an exact model ID in `EPHEMERA_LOCAL_MODELS`.

Before any output arrives, the AI SDK retries transient errors twice with up
to 500 ms jitter (disabled on port 8317 where CLIProxyAPI handles HTTP
retries, and skipped when `Retry-After` is 60 seconds or more). Provider
status maps to `upstream_busy` (with optional `retryAfterS`),
`upstream_signed_out`, or `upstream_quota`. Streams send `: keep-alive` SSE
comments every 20 seconds (`keepAliveMs`) so proxies like Cloudflare (125 s
idle timeout) do not drop silent reasoning streams, and allow up to 5 seconds
of closing grace at request deadline (`keepalive.ts`). Partial streams dropped
mid-output never auto-restart.

To survive mobile browsers suspending background connections (`held.ts` and
`held-stream.ts`), the server buffers an active reply's stream in RAM under
the request's `streamId` and responds with `X-Ephemera-Reply-Held`. If the
tab's connection breaks before completion, it calls `POST /api/chat/resume`
with `{ streamId, offset }` (200 with remaining bytes, 204 if complete, or 404
if expired). The tab calls `POST /api/chat/release` on completion, Stop,
Clear, or page exit (early releases arriving before the chat request stay
remembered for 60 s, up to 16 per user). Unread holds expire after
`EPHEMERA_REPLY_HOLD_S` (default 300 s) or the request timeout plus the hold
window; each user holds up to 8 replies (a ninth evicts the oldest unread
hold, or streams unheld if all 8 have active readers). Setting
`EPHEMERA_REPLY_HOLD_S=0` disables holding and aborts upstream calls on
disconnect. On the client, a held stream drops silent sockets after 45 s (3 s
after returning to view) and retries with backoff (0.3, 1, 2, 4, then every
8 s), showing "Connection lost. Reconnecting." after the first failed
foreground retry.

## 4. Client stream handling and previews

The Zustand chat store reads the UI message stream (`start`, transient
`data-prompt`, reasoning and text deltas, `data-reset` before local refusal
retries, and `data-usage` at settlement), dropping parts for older epochs.
Each alternate reply keeps its own reasoning, and requests send back
reasoning only for the latest replies when the prompt preset's Add to Prompts
is enabled. Continuations merge via core's `joinContinuation` (stripping
echoes and fixing spacing). Final `content-filter` replies stay visible in the
thread but are skipped by Continue, memory, and later prompts; `length`
cutoffs can be continued.

After a short debounce whenever chat, draft, or selections change (never while
streaming), the store fetches `POST /api/chat/preview` for the context meter
and prompt inspector. Previews never roll events or mutate macro state. When
using the same model, the inspector marks the first message that differs from
the last sent prompt to estimate prompt-cache reuse.

Character greetings expand in the browser via core's `greetingCandidates`:
when `memoryOpening` and character memory are enabled and a saved opening
exists, it leads with key `memory`, followed by card greetings (`card:<i>`).
Each candidate evaluates on an isolated copy of macro state, and only the
active greeting commits its state.

## 5. Macro evaluation and safety bounds

`MacroInput` and `fillChatText` handle greetings, user text, and model output.
Before running a chat action, the browser awaits pending entity and catalog
loads and pins the target reply so concurrent switches or edits cannot
overwrite the wrong turn.

Greetings and user turns stay literal once filled. Generated assistant replies
keep raw text with `macroEligible: true` (plus `macroPrefixLength` when an
edited prefix precedes a raw continuation) so display and later history
expansion run on cloned state. If filling newly received model text exceeds
per-turn bounds, it stays literal with a notice and discards partial variable
writes.

When expanded model output differs from raw text, the tab also sends
`scanText` (with highlight and thought directives stripped by `scanTextOf`) so
lorebook keys match visible story words. Aggregate macro output and
generated-history expansion each cap at 32 Mi UTF-16 code units, and each
foreground action shares a 32 Mi-unit work allowance across field preparation,
prompt assembly, lorebook scanning, and history expansion. Lorebook key
scanning and entry bodies have separate sub-allowances so exhaustion keeps
already-matched entries. See
[Prompt and lorebook behavior](PRODUCT.md#prompt-and-lorebook-behavior).

# Generation flow

An operator can set `EPHEMERA_WARM_MODEL` to one exact reply model ID.
Leave it empty to disable warming. When the catalog lists that model,
opening Chat with it selected or switching to it sends the ID alone to
`POST /api/models/warm`. The server checks the ID again. At most once
per two minutes across the server, it asks for one token on a fixed
synthetic prompt. This can incur a charge. No chat, identity, presets or
cache key accompany it. The call has a 60-second ceiling, follows the
request's cancellation and never retries. Sending a reply does not wait
for it.

Optionally set `EPHEMERA_WARM_MODEL_CHAT_BUDGET` to a positive integer
to send a `thinking_budget` in tokens for that model's chat replies.
The server requires `EPHEMERA_WARM_MODEL` when the budget is set. The
budget applies to low or unspecified effort, even with session caching
off. Other explicit efforts, helper calls and warm-ups keep their usual
settings. If the provider rejects the field by name with 400 or 422,
the server retries that call without it. Leave the budget empty for
the provider's default.

1. The web app sends one request with the chat so far, the selected
   character, persona and presets, the generation mode (a reply, a
   continuation of the last reply, or the user's next message for the
   composer; a swipe or a regenerate is a reply over the history before the
   alternate it writes), the chat's timed
   lorebook state (which entries are sticky or cooling down, and since
   which message; each named by its library book, or none for the card's
   own, and its place in that book), the chat's events state (for its
   character, which event fired at which history length), for a character
   with memory on the ids of this chat's [memories](MEMORY.md), both macro variable namespaces, a distinct generation
   type for prompt triggers, transient runtime macro inputs, the browser's
   clock and timezone for `{{time}}` and `{{date}}`, the tab's reasoning
   override when Session sets one (`reasoningEffort`; previews carry it
   too), and the chat's cache affinity id (`cacheKey`, a UUID; previews
   carry none).
   Model limits come from the upstream's model catalog. The server asks the
   configured base URL for `/models?client_version=&detailed=true` first
   to request richer metadata. A 4xx or invalid catalog
   permits one plain `/models` request within the shared eight-second
   deadline, unless a rich catalog is already cached. Redirects and
   interrupted bodies fail without fallback, and a plain response cannot
   overwrite a concurrently cached rich one. Core's
   `modelsFromCatalog` reads three envelopes, `{models:[...]}`,
   `{data:[...]}` and a bare array, preferring `models` when a body has
   both, and is the one place that knows each provider's field names. Each
   value is read only when well formed, first field first: the context
   window from `context_window`, `max_model_len`, `context_length`,
   `max_context_length`, `top_provider.context_length` or
   `metadata.context_length` (never llama.cpp's `meta.n_ctx_train`, the
   training context rather than the serving limit); the output limit from
   `max_completion_tokens`, `top_provider.max_completion_tokens` or
   `max_output_tokens`; image input from
   `input_modalities`, `architecture.input_modalities`,
   `capabilities.vision` or a `vision` tag in `metadata.tags`; reasoning
   levels from `supported_reasoning_levels`, `effort.supported_levels`,
   `reasoning.supported_efforts`, `reasoning_efforts` or
   `capabilities.reasoning_effort`, in order; with no list,
   `capabilities.reasoning: false` means no efforts, otherwise support is
   unknown. Anything else reads as not reported, and an unrecognized
   envelope is invalid. Catalog reads are bounded to 8 MiB and 2,000
   entries per accepted list; valid, visible models are sorted by ID, with
   the first valid, visible entry for each ID winning. Both requests log
   operational fields only (`upstream.models` with status or error class)
   and carry no `Authorization` header when no key is configured. Generation
   reuses model metadata for one minute, shares pending refreshes and falls
   back to the last successful catalog if a refresh fails (it is model
   metadata, not chat content); the model-list endpoint loads fresh
   metadata. A
   request whose client left while the catalog loaded is not assembled.
   For a model CLIProxyAPI has no registry metadata for, its catalog clones
   a template entry (v8.0.32: a 272k window, image input and efforts low to
   xhigh) and overwrites only what the model's config gives, so that
   window, image input and those efforts are not measured
   values; the owner's per-model context limit below is what caps the
   window. A model with no reported window uses
   the one the owner set in Settings, else nothing is sent to it.
   `effectiveWindow` in `packages/core` caps that window by the owner's
   limit for the model (`DEFAULT_CONTEXT_LIMIT`, 131,072, unless set), and
   every reader of the window (budget, reply reserve, lorebook budget,
   runtime macros, meter, inspector) uses the result.
2. The server loads the persisted entities and calls `packages/core` to
   assemble the prompt: macros, lorebook activation, block order, depth
   injections and history selection (newest turns first, with examples only
   when all history fits). System blocks can sit between turns, so
   the AI SDK call allows system messages; chat turns themselves are only
   user or assistant. Each native example passage is a self-contained system
   block with speaker labels and ordinary prose. No protocol `name` is sent.
   Earlier user turns retain attribution when their speaker differs from the
   current persona. Single-message provider processing labels history once,
   using request-local metadata that never reaches the inspector or wire.
   The preset's Author's Note, while on, goes in at its depth among the in-chat blocks,
   or right after the main prompt's place, when its frequency is due. Its
   every-N cadence counts live user turns and the chat's `foldedUsers`,
   so a memory fold preserves both the note and its lorebook entries' eligibility. At
   one depth, in-chat messages go deepest first, then by the block's `order`, then
   the assistant's, the user's and system; those of one depth, order and
   role are sent as one message. Continue and Write for me append their native
   action instruction last when nonempty. Continue sends the existing reply
   after post-history instructions, then joins the new text through core's
   `joinContinuation`. Provider role constraints still apply: a model that
   refuses later system messages needs the configured per-model role processing.
   The character's lorebooks are the
   book embedded in its card and the library books linked to it, which the
   server loads from the requester's store in link order; they are activated
   together as one list, the card's own first, under one shared budget (the
   largest any of them allows). Entries are read against the last turns
   (their book's scan depth or an entry's own, each turn as `Name: text`),
   using the turn's original speaker, or the current persona or character
   name for an unnamed turn, in generation and memory canon alike;
   primary and secondary keys under the entry's logic, then, for the books
   that turn recursion on, again against the text of the entries sent so
   far until a pass brings in nothing. Timed effects
   decide first: sticky entries go in without their keys, entries cooling
   down or delayed stay out. Entries are fitted within a budget of at most
   a quarter of the context in use, counted with the same calibrated
   estimate: sticky entries first, then direct matches before recursed
   ones, higher insertion orders first. They go where their placement
   says: the preset's two lorebook blocks before and after the character,
   first or last in the Example dialogue block, which carries only these
   entries, the Author's Note's message
   around its text, or the in-chat messages at their depth and role after
   the notes of that depth. Activation is provisional until core assembly
   and token fitting know which entries contributed text to the selected
   messages. Example speaker lines and continuations retain entry provenance
   through parsing, so partially retained example groups count only their
   contributing entries; wrapper-only examples count none. Missing placement
   hosts, omitted text and examples dropped by fitting start no timed effect.
   Earlier valid timed records keep their start even when their entry is
   omitted, and fitting retries resolve independent results from the same
   activation snapshot. Which entries went in, and why, travels in the
   prompt part as chat content, with the next timed state.
   Events (`packages/core/src/events/`) roll only for a reply that is sent,
   first send, swipe or regenerate, and only with a character: the server
   retains valid firing records for in-scope events, including disabled
   ones, while only enabled events roll; scope matches all cards, a
   character id or any whole card tag regardless of case. The carried state is read against the
   request's history: a record of another character, a deleted event or one
   out of scope is dropped, a record whose turn in the history is not an
   assistant reply (the reply it fired on is being regenerated, was
   deleted, or failed or came back empty and so was never sent on) is
   dropped, and an event stays out while fewer than its cooldown of assistant replies follow
   the one it fired on. A negative start names a firing reply inside folded
   memory; its optional `foldedReplies` counts replies after it and before
   the live history, and every live assistant reply counts after it too.
   Unfolding the firing reply removes that count and restores ordinary
   regeneration and deletion handling. Each remaining event draws its chance once from the
   request's random source; of the hits, one drawn uniformly goes in, its
   text filled by the macros and wrapped as "[Direction for your next reply:
   ...]" in a system message with the prompt source `event`, after every
   other depth-0 message, or last when the preset sends no history.
   Assembly never merges it with another message and it is never trimmed; the model's post-processing (merge,
   semi-strict, strict, single) then treats it as any late system message,
   so it may be merged into a neighbour or have its role changed, and the
   inspector then shows it among that message's merged sources. The next state keeps
   the standing records and adds one for the event only when the assembled
   prompt carries it, at the request's history length; it travels in the
   prompt part beside the timed lorebook state, left out when it holds no
   record, which the store reads as no state. Continue, impersonate and
   previews skip the event roll; their carried records still move with the
   selected fold, and records outside live history are dropped without
   memory state. A sent reply without a character returns no event state. A request refused before its prompt is
   delivered commits nothing.
   History that does not fit is left
   out a block at a time: a block holds an eighth of the prompt budget
   (`HISTORY_BLOCK_SHARE`), sized once per request so post-processing
   retries never move it. Boundaries run from the chat's start and are
   placed by a byte estimate of the older turns alone (assembled role and
   content, estimated at four UTF-8 bytes per token), so a growing fixed block, a
   calibration change, the draft or reasoning dropping off a newer reply
   moves none of them. The block size follows the prompt budget, so a new
   reply length in the sampler preset or a new context limit resizes the
   blocks and moves the boundaries once. The fit keeps the longest suffix
   that starts at a boundary, so the first turn sent stays put while the
   chat grows, moving about once per block of new chat and losing about one
   block (a large append can skip several). Boundaries hold while the text
   of older turns is unchanged; an edit or a deletion in a turn left out
   can move them once, and a variable macro such as `{{random}}` or
   `{{time}}` there, expanded again for every request, can move them on
   every request while it stays in the older history. The fit is
   stateless: the same assembled input, budget and calibration select the
   same turns, so a preview and its send agree, and a lorebook block whose
   size swings around the slack can drop and restore one block on
   alternate turns. When even the newest block does not fit, trimming falls
   back to per message within it. Post-processing keeps the original budget
   and reduces explicit selection caps, examples before history. A few
   proportional hints followed by geometric reduction and binary refinement
   bound candidate trials by the logarithms of the example and turn counts.
   Identical selections are processed once and unchanged plain message
   counts are reused within the request. Post-processing can cost more with
   fewer turns (a Strict placeholder), so an unsuccessful block fit falls
   back to per message. Before refusal, the actual minimum and Strict's
   shortest user-opening suffix are processed even if plain selection costs
   would refuse them. The chosen candidate supplies its own counts and
   lorebook delivery state. This bounded search does not prove feasibility
   for every intermediate selection under arbitrary nonmonotonic token
   counters. The inspected prompt's `trimming` says which happened
   (`exact`, `blocks`, `blocks-fallback`). Token selection counts native blocks
   and history before provider role processing, so in-chat placement changes
   message order, not their separate costs. Token fitting checks the final wire
   cost separately because joining messages can increase their token count.
   Both passes reuse request-local counts and preserve inspector provenance.
3. AI SDK `streamText` calls the upstream through `upstream.ts`, the one
   owner of every model call (the provider, call settings, effort, cache
   key, retries, error logging and codes), with streamed usage enabled
   (`includeUsage`) and the chosen sampler preset's set values as call
   settings; values left at the model default are not sent, and every
   effort, `max` included, goes as the SDK's `reasoning` setting. A
   request's `reasoningEffort` replaces the preset's effort in
   `callSettings` (`generation.ts`), with or without a preset;
   `provider-default` sends none, and an effort the model does not offer
   goes as core's `effortFor` narrows it for every call: the nearest lower
   effort the model offers, or none (the model default) when it offers
   nothing lower. Off is sent only when chosen, never in place of an effort.
   The chosen effort is then reported as `reasoningNotOffered`, as a
   preset's is, beside the one sent in `settings`. Without
   a configured key no `Authorization` header is sent, for a local server
   that needs none.
   CLIProxyAPI v8.0.32's Codex translator drops `temperature`, `top_p` and
   `max_tokens` and sends `reasoning.effort` medium when none is given, so
   on the GPT (Codex) models behind it the sampler preset's values have no
   effect and only an effort does. A request
   with a `cacheKey` sends it as body `prompt_cache_key` (an option the
   OpenAI-compatible provider spreads into the body) and header
   `x-session-affinity`, held only for the request. CLIProxyAPI forwards
   both: its Fireworks provider has `support-prompt-cache-key: true`, and
   in v8.0.32 `X-Session-Affinity` is a general session-affinity input to
   its credential selection, ahead of `prompt_cache_key`. Generation calls
   use one per creator request or per character for memory. Warm-ups
   never send one. A
   provider that refuses the field (a 400 or 422 whose error body names
   `prompt_cache_key`, read in memory up to 64 KiB and never logged) gets
   the call once more without the field and the header; once such a retry
   succeeds, the upstream sends neither again until the server restarts,
   and logs `upstream.cache_extensions_off` once. The same fallback covers
   the optional chat thinking budget, the output cap and usage. A
   refusal naming `max_tokens` or
   `max_completion_tokens` gets the call once more without the cap, which
   the next call sends again. A refusal naming `stream_options` or
   `include_usage` gets it once more without `stream_options`; once that
   succeeds, the provider's `transformRequestBody` leaves the field out
   until the server restarts, the upstream logs
   `upstream.stream_usage_off` once and stops requesting streamed usage.
   One call drops each field at most once. An error that names none of
   the fields the call sent is not retried. `EPHEMERA_UPSTREAM_SESSION_CACHE`
   (`on` unless set to `off`) switches both off from the start; the key is
   then left out of every call (`Upstream.settings`). Before output, the AI
   SDK retries 408, 409, 429 and 5xx twice; it honors `retry-after-ms` or
   `Retry-After` below 60 seconds, otherwise waits 2 s then 4 s, subject to
   the request's deadline. A 401 or recognized authentication error body
   maps to `upstream_signed_out` without a suggested retry delay (a
   retryable status may already have incurred SDK waits), and the reply
   says to check the provider's key or login: any status whose JSON error
   body has the `code`
   `upstream_authentication_required`, `auth_unavailable` or
   `auth_not_found`, or a `message` starting `auth_unavailable:` or
   `auth_not_found:` (CLIProxyAPI's answers when no credential is usable;
   `callFailure` in `upstream.ts` keeps only the verdict, never the body).
   A remaining 429 or 503 ends it with `upstream_busy` and displays the
   busy note; other provider failures end it with `generation_failed` and
   display a failure or partial-reply message. Every model call's route names the same two codes. The AI SDK's
   warnings are logged as `ai.warning` with the model, the warning's type
   and its feature or setting, never its message or details. The finish
   part's metadata carries the counts the provider reported, read by
   `reportedUsage` in `usage.ts` as every call's are: the model's
   `inputTokens`, and its `cachedTokens`, `outputTokens` and
   `reasoningTokens` when the provider gives them. Finish metadata and
   calibration require a reported `inputTokens`; the separate `data-usage`
   receipt carries any reported counters, including output-only usage (see
   [Usage accounting](ARCHITECTURE.md#usage-accounting)). The response is an AI SDK UI message stream that
   begins with a `start` part, then a transient `data-prompt` part carrying
   the exact assembled prompt and its mode; reasoning streams as its own
   parts. The server aborts upstream when
   the client disconnects and releases all request data when the stream
   ends. While the stream is open the AI SDK writes an SSE comment frame
   (`: keep-alive`, no content) after every 20 s without a part
   (`keepAliveMs`), because Cloudflare ends a response after 125 s without
   bytes and a model can reason silently for longer; the client's
   event-stream parser skips comments. A stalled reader queues no
   keepalives and errors immediately at the request's deadline, releasing
   what it queued; a draining reader gets up to five seconds to receive
   the closing abort part (`keepalive.ts`).
4. The web app reads the stream into the Zustand chat store, accepting parts
   only for the current session epoch. The store owns alternate replies,
   each with its reasoning, which is shown. A request carries only the
   reasoning the prompt preset's Add to Prompts sends back, for its latest
   replies (every reply's while the preset is not yet known), and the server
   adds exactly that to the prompt. `useChat` is not used because regenerate
   would replace swipes. The store joins a continuation with core's
   `joinContinuation`, which removes a full echo and supplies spacing when
   needed; an impersonation fills
   the composer's draft. The inspector's "last sent" view shows the prompt
   from step 3, so it is exact, with the model's count and `cachedTokens`
   once the reply finishes, and what it wrote and how much of that was
   reasoning, as given; a reasoning share of 0, which most providers
   report for none, is left out. The store keeps the timed lorebook state and
   the events state from a generation's prompt part beside the session
   epoch, alongside local/global macro state; a preview commits no model
   output or macro changes, though building an oversized preview can fold a
   held span locally and shift the existing timed and event records, and Clear, a reload and `pagehide` empty them with the chat.
   Deleting one message drops the record of an event that fired on it and
   moves later records down by one; deleting a message and everything after
   it drops the records from there on.
   Provider finish reasons `length` and `content-filter` remain on the reply
   for its footer, including reasoning-only endings. Continue clears the old
   reason and takes its own finish reason; a partial continuation invalidates
   the cast snapshot until a complete reply can be processed.
5. The store requests a dry-run preview of the next request after a pause
   whenever the chat, the draft or the selection changes (never while a
   reply streams). The context meter and the inspector's preview read it; random macros, lorebook trigger chances,
   event pool draws and edits made in between can make it differ from what
   is later sent, and it never rolls events, so the UI labels it a preview.
   For the same model, the inspector compares the preview with the last
   prompt sent on render, message by message on role and content,
   and marks the first difference with a rule; the tokens shared before
   it, prorated within the differing message, are an estimate of the most
   the provider's prompt cache could serve. Nothing of it is kept.
   A card's greetings are filled with the same core macros in the browser
   when a chat opens on them. Candidate greetings evaluate independently
   from the same state; each keeps its key and written text through blank
   filtering, and only the selected greeting's state is committed. The
   candidates are core `greetingCandidates`: with the `memoryOpening`
   setting on, memory on for the character and a non-empty opening, the
   memory's opening first (key `memory`), then the card's first message
   and alternate greetings (keys `card:<i>`, `i` indexing
   `[firstMessage, ...alternateGreetings]`). The opening is filled on a
   macro work budget of its own and left out alone when its macros pass a
   bound. A refill keeps the shown greeting by its key, and the shown
   reply's key tells whether the opening is in play. The card is never
   written.
   Required character, persona and preset loads must finish before filling;
   a failure leaves the greeting unfilled with Try again, which refetches
   failed reads. An older fill cannot replace a newer greeting or survive Clear.

The server holds chat content only for the duration of one request.

`MacroInput` is the shared greeting, user-text and model-display input:
loaded character/persona, selected preset and preference flags, history,
state, resolved model/window/reserve and browser clock. Before an action fills macros, the browser waits for selected entity
and catalog reads, then rechecks their cache values and relevant settings.
A changed selection or read refuses the action. Regenerate, Continue and
new-alternate actions also pin the reply they started from; an edit, swipe
or deletion while loading prevents them from overwriting another reply.
`fillChatText` clones its input state and returns filled text and a
working state. `MacroState` bounds both string-record namespaces together
and never enters persisted entity schemas. Core assembly prepares cached
card sources against a blind field context, then fills enabled
main/custom/post-history text in prompt order.
Metadata lookups evaluate the raw field at the point used; persona source
text reads prepared fields after that text pass. Each source block's optional
template frames its nonempty text at `{{content}}`; the shared core schema
requires that literal placeholder when the template is nonempty.

Filled greetings and user turns remain literal history. Generated assistant
turns carry raw text with the optional `macroEligible` marker, validated for
assistant turns only. An optional `macroPrefixLength` marks a literal edited
prefix before a raw generated continuation; it never exceeds the content's
length and requires the eligibility marker. Assembly fills generated text
after prompt text, before budgeting, with reasoning in its normal position.
Each turn evaluates on a cloned state and commits only on success. A per-turn
macro limit keeps that raw turn literal and discards its partial variable
effects; aggregate limits and other failures still refuse the request.
If filling newly received model text fails, the browser keeps it literal,
shows a notice and discards that fill's variable effects. The reply is sent
as shown thereafter.
When filled generated output differs from its raw content, the tab sends
`scanText` alongside it for lorebook scanning. Only macro-eligible generated
assistant turns may carry that field. `scanTextOf` falls back to `content`
for legacy turns and removes highlight and thought markup; recursive
lorebook entry scanning uses the same normalization, so keys match the words
rather than directive names.
Unmarked legacy turns stay literal. Token-selection trials reuse one filled
assembly. A memory fold or fallback assembles afresh from request state and
rewinds the random draws; only the chosen prompt returns macro state. Each
expansion is bounded, with separate aggregate macro-output and history limits
of 32 Mi UTF-16 code units each. One foreground action also shares a 32 Mi-unit macro-work bound
across field preparation, prompt assembly, entry bodies and generated history,
including intermediate indexed JSON and a weighted charge per variable each
time a substitution or card field recounts the macro state. Lorebook key
scanning and entry bodies have separate finite work allowances, so key
exhaustion preserves candidates already found while body exhaustion leaves
remaining candidates unscanned.
Both also charge the action's shared bound. A greeting batch prepares the
card's field context once, shares that bound across isolated candidates, keeps
completed choices and stops on exhaustion. Debounced previews evaluate a copy
of macro state and never advance the chat's variables. See
[Prompt and lorebook behavior](PRODUCT.md#prompt-and-lorebook-behavior).

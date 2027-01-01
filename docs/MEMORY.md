# Memory

Each character's [memory](PRODUCT.md#memory) persists across chats inside the
user's encrypted library. Core logic lives in `packages/core/src/memory/`
(schemas, `MEMORY_LIMITS`, prompts, `answer.ts`, roll-up, recall), server
routes and storage in `apps/server/src/memory.ts` and
`apps/server/src/persistence/memories.ts`, and frontend screens and slices in
`apps/web/src/memory/` and `apps/web/src/chat/memory-slice.ts`.

## Defaults and notebook schema

**Memory is on by default.** `memoryIsOn` treats a character with no
`memory_notebooks` row as enabled with an empty revision-0 notebook. The first
write (turning memory off, editing the notebook, or recording an episode)
creates the row at revision 1. Forget everything deletes all episodes and
empties the notebook and saved opening while leaving `enabled` unchanged. On
the client, `memoryOnIn` waits until the character's memory query loads before
sending `memoryState`, starting memory calls, or showing the Memory indicator.

The notebook stores `situation` (up to 1,200 chars), `opening` (up to 600
chars), `relationships` (up to 16 lines), `facts` (up to 40 lines), `threads`
(up to 12 lines, each line up to 240 chars), and `cast` (up to 32 JSON strings
of up to 1,600 chars each). Cast lines use `rememberedCastSchema`. They
require a name and gender and omit IDs and scene state. For a card subject,
the archivist records discoveries as text under `known`, including hair and
eye changes. For other people, a line can also hold fixed anchor fields.
A `true` entry in `known` refers to the same field on that line.
Invalid owner-edited JSON lines stay editable as text without seeding
chats; model edits must validate whole without truncation. `settledCastEdits`
merges multiple edits for the same person (matching first or full names),
never overwrites owner-authored lines, keeps omitted fields, clears fields on
`""`, and leaves untouched lines verbatim.

For a physical change, start a fact with the person's full name and state
what holds now, including units or a pregnancy stage when known. Update or
remove the fact as the story changes. The figure viewer reads
[current changes](FIGURE.md#changes-during-a-story) from the enabled
notebook. Old episodes cannot reinstate a removed condition.

## 1. Triggers, span locks, and chat endings

After a reply or continuation settles, the chat store sums `estimateTokens`
(4 UTF-8 bytes/token) across unremembered turns excluding the newest
`memoryKeepTurns` (default 4). When the span reaches `memorySpanTokens`
(default 6,000) with at least two turns containing text, an automatic memory
call starts (capped at `MEMORY_LIMITS.spanParts` = 2x the threshold per call
so backlogs process in manageable chunks). Remember now skips the token
threshold and accepts a single turn.

While a memory call runs (or if its response was lost mid-flight), turns up to
`boundary` stay read-only (`lockedBefore`) so the saved summary matches the
exact turns sent. Open message edits inside the candidate span pause automatic
calls (`editHolds`). If the server refuses `prompt_too_long`, the client
halves the batch down to the minimum turn count. After transient failures
(`memory_failed`, `upstream_busy`, `timeout`, `memory_off`), the next
automatic retry waits until unremembered turns grow by one quarter of the
configured `memorySpanTokens` threshold (`retryAt`).

`rememberEnding` (offered in Clear and New Chat dialogs when unremembered
turns exist) archives every remaining turn including the newest. It waits for
any streaming reply, active memory or Forget call, and running cast keeper
update (`settled`) so newly discovered facts are included, then loops until no
unremembered turns remain. Clear or switch proceeds only on success. A lost
response keeps those turns locked under the same attempt ID so Try again
recovers idempotently without double-writing.

## 2. The remember route and album linking

`POST /api/memory/remember` enforces chat body and timeout limits and accepts
the character, persona, model, effort, rendered span turns (no reasoning),
folded `episodes`, `held` memory IDs, album `pictures` IDs (up to 200) from
the span, and an `attempt` ID.

Pictures painted during the span attach to the new episode in the same flush;
pictures finished later or past the 200 cap link via
`PUT /api/album/pictures/:id/memory` (retrying after 5, 15, and 60 seconds),
while pictures requested on already-remembered turns pass `memoryId` directly
on `POST /api/scene`.

All readers reconcile episode ID lists via `reconcileRecap` (dropping deleted
IDs and replacing rolled-up members with their outermost chapter). Pre-call
checks reject `memory_off` (including if memory was toggled off or forgotten
while queued), `context_window_unknown`, `too_many_memories` (2,000 cap),
`too_many_chat_memories` (200 folded plus held cap), and `prompt_too_long`
(fewer than `MEMORY_LIMITS.replyReserve` = 8,192 tokens free, or macro limit
overflow in `memoryCanon`). Queued requests stream HTTP 200 JSON immediately
with blank-line Cloudflare keepalives (`streams.ts`, `keepalive.ts`) and end
with the memory payload or `{ error }`.

## 3. Archivist calls, structured outputs, and repair

Token reserves and output ceilings:

| Task | Minimum free tokens | Output ceiling |
|---|---:|---:|
| Memory remember | 8,192 | 100,000 |
| Cast update | 2,048 (4,096 for greeting or >4 turns) | 100,000 |
| Chapter roll-up | 4,096 | 16,384 |
| Opening regeneration | 1,024 | 4,096 |
| Cast sheet | 4,096 | 32,768 |

Actual output caps are further bounded by remaining context and the model's
reported output limit. For fixed memory schemas (remember, chapter, and
opening), helpers request `json_schema` on models advertising `json_schema` or
`structured_outputs` (or recognized modern OpenAI and Codex text models), JSON
mode when only `response_format` is supported, or plain text otherwise. Cast
helpers (`cast.update` and `cast.sheet`) use JSON mode (`json_object`) on
capable models or plain text fallback because of optional fields and dynamic
names. Unsupported format fields are dropped automatically, and every answer
validates locally.

The remember prompt sends `<canon>` (card and persona descriptions with
`{{char}}` and `{{user}}` filled, plus constant and span-matched lorebook
entries without chance or timed effects), `<notebook>` (numbered lines with
counts and a character room limit in small windows), `<earlier_memories>`
(last 3 memories as context), optional `castContext` (from the latest valid
cast snapshot up to the span boundary, without scene IDs or volatile or hidden
state, budgeted to <= 2,048 tokens and dropped first if context is tight), and
`<span>`. The archivist returns a dense 60–400 word summary, cues, targeted
notebook diffs (`applyMemoryAnswer` keeps untouched lines verbatim), and the
next-day `opening` (`formatLocationLine`, truncated to 600 chars).

`repairObject` scans for the last valid JSON object (tolerating a trailing
comma or up to two missing closing delimiters on complete answers, never
accepting truncated values), clamps values to `MEMORY_LIMITS`, and triggers at
most one correction call on cut or invalid answers (omitting the broken draft
on cut or blank retries). Explicit content refusals follow
[Generation flow](GENERATION.md).

## 4. Per-character serialization and rebasing

Memory writes queue per character so consecutive calls never race on stale
notebooks. Each episode (`seq`) and updated notebook commit in one
transaction. A per-character generation counter aborts writes if memory was
turned off or forgotten while the call ran (`memory_off`). If you edited the
notebook concurrently, `rebasedAnswer` applies only edits whose source lines
still match while keeping your rewritten situation, opening, and cast lines.

## 5. Chapter roll-up

When a chat's folded episodes plus earlier-chat episodes (`bookStory`) exceed
`recapBudget` (at least 1,000 tokens, capped by `memoryRecapTokens` if set,
derived from 75% of memory's 12% context share minus notebook size) or 40
items, `rollupDue` merges the oldest half of the heavier list (at least 2,
keeping the newest 2 separate) into one chapter via a second model call and
separate transaction. Held (unfolded) episodes never roll up yet.

Chapter summaries target `chapterRoom` (25% of recap budget, 1,000–4,000
chars), requesting one compression retry if oversized. Any failure or stale
conflict during optional roll-up logs the error class and still returns the
already-committed episode and notebook intact.

## 6. Idempotent attempts

Each user instance tracks recent `attempt` IDs in memory (targeting 16
entries; active calls are never evicted). Duplicate requests while a call runs
join it; repeats after completion return the cached success unless the episode
was deleted (`memory_off`). Episode IDs are deterministic one-way digests of
`(characterId, attempt)` (`episodeIdOf`), so even after cache eviction or a
server restart, retrying an uncertain attempt finds the existing episode in
SQLite instead of writing a duplicate.

## 7. Holding, folding, and Forget

Newly written episodes enter `held` (contiguous turn ranges from the chat
horizon) while their turns stay in live history. Only when prompt fitting
trims history (or past 40 held spans, `MAX_CHAT_TURNS`, or
`MAX_CHAT_BODY_BYTES`) do the oldest held spans fold into `recap`, advancing
the horizon and shifting lorebook and event indices.

Clicking Forget on the seam (or deleting the open chat's latest memory) calls
`POST /api/memory/episodes/:id/forget`, deleting the episode and restoring the
prior notebook and opening text in one transaction as long as they still match
what that memory wrote (`sameMemoryText`). Deleting older memories from the
Memory screen leaves the notebook unchanged.

## 8. Recall, prompt placement, and budget

When a request includes `memoryState` for a character with memory on, the
story block ("The story so far") injects as a system message right before chat
history containing "Before this chat" (newest earlier-chat episodes that fit),
"Earlier in this chat" (folded episodes), and the notebook. While held turns
remain in history, the notebook moves right after the last held turn as a user
message ("Story notes, as of this point in the chat") so earlier turns stay
prefix-cached. While the chat's start is still in history, a lead-in line
frames the scene as continuing later (or the very next day via
`CONTINUED_SCENE` when `memoryState.continued` is true).

Recall (`rankRecall`, `fitRecall`) scans the last 4 turns (4,000 words) using
inverse-square-root cue weighting and plural normalization, injecting all
fitting pinned memories first (no cue match needed) plus up to 4 additional
cue-matched unpinned episodes (skipping overlaps with chapters already
included) as one user message at depth 4 (using `user` role so proxies like
CLIProxyAPI do not hoist mid-chat system messages into the system prompt). All
memories order chronologically by earliest underlying `seq` (`storyOrder`),
with `{{user}}` replaced by the active persona name before ranking.

All memory messages share 12% of the active context window (reserving 25% of
that share for recall). If the prompt overflows, `foldToFit` first folds held
spans (up to 41 tries), then drops recall, then drops story episodes (keeping
the notebook alone) before refusing `prompt_too_long`. Every attempt replays
the same random sequence (`replayableRandom`).

## 9. Prompt inspector and opening regeneration

The prompt inspector labels memory messages by source (`notebook`, `story`,
`recalled`) and notes folded turns.

`POST /api/memory/characters/:id/opening` powers the Regenerate button on the
Memory screen without saving directly. It builds `<canon>` (constant lorebook
entries only), the current notebook, and the newest fitting story memories,
checks preconditions (`memory_off`, `nothing_to_remember`,
`context_window_unknown`, `prompt_too_long`), streams keepalives, and returns
the clamped opening (converting the persona name back to `{{user}}`). The
screen applies it through normal notebook autosave with Undo.

Operational logs record only `memory.remember`, `memory.chapter`,
`memory.opening`, `.error`, `.abort`, and `memory.refused` with model,
duration, finish reason, attempt, error class, and status.

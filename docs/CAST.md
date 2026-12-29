# Cast register

The chat maintains an in-memory [cast register](PRODUCT.md#cast) of people in
the story so the narrator stays consistent without re-inventing appearances or
outfits.

Core logic lives in `packages/core/src/cast/`: schemas and `CAST_LIMITS`
(`register.ts`, `limits.ts`), keeper and sheet prompts (`prompt.ts`), name
matching (`key.ts`), merge and overlay logic (`apply.ts`), greeting openings
(`opening.ts`), narrator and scene formatting (`text.ts`), visual precision
rules (`measures.ts`), filler stripping (`filler.ts`), and request bodies
(`api.ts`). Server routes live in `apps/server/src/cast.ts` with encrypted
cast-sheet storage in `apps/server/src/persistence/cast-sheets.ts`. Client
state and UI live in `apps/web/src/chat/cast-slice.ts`, `Cast.tsx`,
`cast-ui.ts`, and `apps/web/src/cast/`.

The live register, snapshots, owner corrections, acknowledged sheet overlay,
and all keeper calls are transient chat content. Cast storage persists only
the saved cast sheet and its cached greeting openings with the character
(recurring NPC cast lines can also persist separately in the character's
[memory notebook](MEMORY.md) when memory is enabled).

## 1. Entry schema and projections

Each register holds up to `CAST_LIMITS.entries` (40) entries in introduction
order. An entry has an `id` (assigned once), `role` (`principal` or `minor`),
`aka` (up to 4 earlier names), an `introduced` flag, and an optional `seen`
batch counter used for retirement ordering, stranger `known` visibility, and
breaking narrator priority ties (never sent to prompts or saved).

The fixed anchor stores name (80 chars), gender, and fixed profile fields (240
chars each; `breasts`, `genitals`, and `ass` are separate fields of up to 480
chars each so updating one leaves the others intact). Evidence-backed
developments overlay the baseline via `effectiveCastAnchor`, alongside short
`voice` and `goals` continuity cues and up to 8 `knowledge` items (160 chars
each). Volatile scene state tracks `present`, outfit, disarray (up to 480
chars each), position, activity, mood, arousal, injuries, and intoxication
(240 chars each).

An optional `hidden` object under scene-state keys stores facts established
beyond `{{user}}`'s perception. Only the narrator's `[Cast now]` message and
the keeper read `hidden`; the panel (`discoveredCastEntry`), scene notes
(`castPeopleNotes`), memory context (`memoryCastContext`), and cast sheets
omit it. The public panel (`discoveredCastEntry`) shows introduced people with
visible scene state and anchor text coming from discoveries (`seen`, `told`,
`demonstrated`, each with evidence), owner corrections, notebook `recalled`
facts, and cast-sheet `known` baseline (`known` appears immediately for `met`
people and once `seen` for strangers).

Names normalize and match through `castKey` (NFKD decomposition, diacritics
stripped, lowercased, whitespace collapsed), never as IDs.

## 2. Snapshot chain and overlays

The chat slice keeps one snapshot per target reply ID (including greetings and
alternates) plus the final batch's usage. `registerAt` and `currentRegister`
build the register before any turn by layering:

1. The latest prior snapshot.
2. The acknowledged cast sheet (`withSheet`: matches by ID, primary name, or
   unambiguous alias/first name; keeps chat name, overlays filled anchor
   fields, replaces gender only when known, adopts sheet `known`/`met`, and
   adds unmatched sheet entries as away while room exists).
3. Owner scene-state corrections (yield to the next keeper snapshot built after
   them) and anchor corrections (persist for the chat; snapshots store the
   uncorrected baseline so Revert works).
4. Owner-ended hidden fields (`withoutEndedHidden`, yield once a later keeper
   call runs) and owner removals (excluded from narrator and keeper).

Editing or deleting messages invalidates dependent branch snapshots (Undo
restores them). Editing the newest reply, continuing, or refilling a greeting
increments `castVersion` so stale keeper answers drop. When edits or stopped
continuations create a gap, `withKnownIdentities` restores only the fixed
identities from invalidated snapshots (stripping discoveries, developments,
continuity, `hidden`, and `seen` so future facts cannot leak back).

## 3. Client keeper loop and panel behavior

After a complete reply or continuation, the chat slice sends
`POST /api/cast/update` using `castModelOf` (cast -> memory -> reply) and
`castReasoningOf` (cast -> memory -> model default) in chronological batches
of up to `CAST_LIMITS.turns` (12) turns since the last valid snapshot.

`castFrequency` controls pacing: `every` runs after each complete reply;
`paired` defers an ordinary reply when the preceding non-greeting reply has a
current snapshot, corrections have not changed, and no keeper work is pending
(greetings, first replies, and changed-correction or catching-up states run
immediately); `off` cancels pending work and hides the cast while keeping
snapshots and corrections in tab memory.

Completed batches form a private checkpoint guarded by epoch, character,
persona, model, effort, sheet, notebook seeds, corrections, and exact message
objects. One keeper run executes at a time; appended replies queue behind an
unchanged prefix, and `prompt_too_long` halves the batch size. Context changes
coalesce active or queued targets into one fresh run (or discard stale
checkpoints when idle while keeping Try again).

The panel keeps open drafts across keeper updates. `RecordText` compares
public text with the effective anchor via `sameDetail` so Hidden from you
shows only genuinely undiscovered or richer details (not reordered phrases).
`HiddenFromYou` reads `recordedHidden` and supports End and Undo without
inline editing. `useCastFold` remembers manual Looks and Intimate fold toggles
(auto-opening Intimate on arousal or body-field changes until toggled). Touch
screens require pressing Correct details before fields open for editing.

## 4. The update route and grounding rules

`POST /api/cast/update` checks preflight errors (404 missing character, 422
`prompt_too_long`, 409 `context_window_unknown`, 408 timeout), then opens a
200 JSON stream with keepalives and ends with `{ changes, usage, accounting }`
or `{ error, accounting }`. It uses the shared validated JSON object helper
from [Memory](MEMORY.md) (reserving 2,048 output tokens, or 4,096 for greetings
or batches over 4 turns).

The prompt opens with static system instructions (for prefix caching; cache
scope `cast:<characterId>` with per-instance salt), followed by `<canon>`
(omitted only when the request sends a `sheetFingerprint` matching the current
stored sheet and that sheet names at least one person), `<lore>` (constant and
batch-matched lorebook entries via `castLore`; dropped rather than failing if
lore macros exceed bounds), player info, compact JSON register (full records
only for present or batch-named entries; name, role, gender, `aka`, and
`introduced` for everyone else), turns, and task. For Scenarios,
`completionTask` explicitly lists empty anchor fields on present or named
principals (omitting men's `breasts` and owner-cleared fields).

`clampCastChanges` strips filler values (`withoutFiller` such as "none
stated"), treats gone-state markers (`saysGone` such as "none" for injuries)
as field clears, and validates schemas. `groundedCastChanges` requires a
verbatim or near-exact quote from one shown turn for every new development,
continuity cue, discovery, or hidden fact (quotes of 6+ words allow at most 1
word difference per 10 words via `approx-string-match`, or elided sub-quotes
in order; ending a hidden field with `""` needs no quote).

Under `measures.ts`, `asSeen` converts sight-only exact measurements to
estimates (`~180cm`), limits cup sizes to visibly bare breasts, and prevents
`experience`, `fetishes`, and `taboos` from being marked `seen` (must be
`told` or `demonstrated`). Instructions define `principal` vs. `minor` and
promotion rules for every card kind. Only Scenario NPCs allow inventing
unwritten anchor gaps (full profile for principals, looks-only for minors).
When the register is full with no away minor (`castAdmitsNew`), the keeper is
told not to add new people.

## 5. Applying changes and capacity retirement

`applyCastChanges` resolves target names in order: exact name or unambiguous
alias, then `was`, then unambiguous first name (current register beats
history).

When a batch exceeds 40 entries, retirement evicts owner-removed entries
first, then the least-recently-seen away minor (never principals, present
entries, sheet entries, owner-corrected entries, or entries touched by the
current batch). If no entry can retire, new additions drop. The tab's identity
index retains the latest `CastEntry` record for every character seen across
branches. Recovery (`castIdentity`, plus a blank scene-state reset in
`cast-slice.ts`) keeps `id`, `role`, fixed baseline `anchor`, aliases (`aka`),
`known`, and `met` while clearing `developments`, `continuity`, `introduced`,
`discovered`, `recalled`, `seen`, `hidden`, and scene `state` so returning
characters never carry another branch's future state.

Writing a visible `outfit`, `disarray`, `activity`, `arousal`, `injuries`, or
`intoxication` clears the matching hidden field unless the same batch
re-grounds it. Hidden `position` and `mood` (`CAST_HIDDEN_BESIDE_SHOWN`)
coexist with visible values and end only on explicit `""`. Leaving the scene
clears hidden `position` and `activity` (`CAST_HIDDEN_OF_SCENE`) while keeping
concealed injuries or feelings.

An entry becomes `introduced` via grounded `introduce` or when a turn mentions
its name (`namedInTurns`, whole words respecting hyphenated compounds).
English body sightings describing lasting modifications (`tellsChange`:
piercing, tattoo, shave) that retain at least half the prior description
(`retells`) also record a development so the narrator sees the change; looks
written verbatim in a sentence about the person (`saidOf`) mark as seen
automatically.

## 6. Cast sheets and cached greeting openings

A character's cast sheet (`GET` and `POST /api/cast/sheets/:characterId`)
stores up to 8 card-derived entries (`met` and per-field `known`, limited to
looks only for strangers via `STRANGER_KNOWS`) keyed by a SHA-256 fingerprint
of card name, description, kind, and sheet prompt (`castFingerprintInput`).
Cards with blank descriptions get an empty sheet with no model call; short
Subject (<1) or Multiple Subjects (<2) sheets trigger one automatic retry
(`sheetShortfall`). `SheetDetails` on the character sheet runs local English
keyword and measurement checks to flag possible omissions without calling a
model.

For a Subject with one principal and one complete `<appearance>` block,
the sheet reader checks height, weight, circumferences and chest sizes
against that block. It distinguishes an implant amount from the final
volume and preserves per-side and total qualifiers when correcting values.
It adds omitted measurements and named physical traits within each field's
limit. It uses the same unit conversions and vocabulary as the figure
reader. These additions apply after `known` is resolved, so they never
expand what a player knows. The reader leaves both age fields alone.
A group or an ambiguous block keeps the model's separate records.

The keeper records a confirmed physical change in its existing field,
including the current stage or end of a pregnancy in `build`.
[Figure](FIGURE.md#changes-during-a-story) can apply discovered changes
and owner corrections to `build`, `breasts` and `weight` for this chat.
The baseline, hidden state and player knowledge remain separate.

Saving via Keep, single import, or leaving an edited or unread sheet triggers
`readSavedCast` (`apps/web/src/cast/read.ts`) with `opening: true` when cast
updates are on and a usable cast model exists. Each card greeting (using only
`{{char}}` and `{{user}}` macros) caches one keeper opening keyed by SHA-256
of greeting text, matched lorebook entries and budgets, and keeper prompt
(`openingKeyInput`). Rewriting the sheet clears cached openings. Opening jobs
read only stored card, sheet, and lorebook data with `{{user}}` unnamed;
`openingFor` substitutes the active persona name on the server before
returning the response.

## 7. Chat seeding and notebook overlays

Each chat loads the cast sheet and (when memory is on) notebook cast lines
once per character. Generation waits only for saved notebook seeds while the
sheet loads in the background and overlays via `bindSheetIds` once ready.
Sheet entries take priority over notebook seeds (which start as away minors
and never evict existing entries). Notebook `known` overlays as `recalled` on
live reads so forgetting a detail in the notebook removes it from `recalled`
immediately. Active-chat discoveries stay visible in the panel; only a
discovery matching the removed notebook value is withheld from future memory
context until shown again, while a differing discovery stays eligible.

## 8. Prompt and scene placement

`narratorCast` budgets up to 20% of calibrated input context (max 4,096
tokens), prioritizing latest-turn mentions, present people, recent mentions,
principals, and entries with durable changes. Stable baseline anchors inject
as one `<cast>` system message at the preset's `castAnchors` block (default
right after character description, `castAnchorsPlace`), formatted as
semicolon-separated `key: value` fields (full baseline for principals; age,
build, and hair for minors). Live scene state, durable overrides, continuity
cues, hidden state, minor details, and away names inject as a depth-1 user
message `[Cast now: ...]` (using `user` role so proxies do not hoist mid-chat
system messages). When a newer reply lacks a snapshot (`castBehind`), the
header notes that newer turns win where they differ.

Scene prompts read present people via `castPeopleNotes` (dropped after card
notes if source overflows; excerpt keeps priority). Individual cast portraits
read `castPersonNotes` from `discoveredCastEntry` only (looks, temperament,
last outfit, mood, injuries; no intimate or hidden fields).

## 9. Prompt inspector and logging

The prompt inspector labels the Cast block and "Cast state, depth 1" line and
tracks keeper usage under [Usage accounting](ARCHITECTURE.md#usage-accounting).
Server logs emit only `cast.update`, `cast.sheet`, `.error`, `.abort`, and
`cast.refused` with model, duration, finish reason, attempt, error class, and
status.

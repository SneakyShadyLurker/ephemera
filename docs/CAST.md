# Cast register

The chat keeps a [register of the people in the story](PRODUCT.md#cast)
so the narrator copies their details instead of describing them
again. The domain lives in `packages/core/src/cast/`: the schemas and
`CAST_LIMITS` (`register.ts`, `limits.ts`), the keeper's and the sheet's
prompts (`prompt.ts`), name matching (`key.ts`), applying changes and the
sheet overlay (`apply.ts`), a greeting's stored reading (`opening.ts`), the narrator's and the scene picture's texts
(`text.ts`) and the request bodies (`api.ts`); the server's routes in
`apps/server/src/cast.ts`, its store in
`apps/server/src/persistence/cast-sheets.ts`; the chat's side in
`apps/web/src/chat/cast-slice.ts`, the panel in
`apps/web/src/chat/Cast.tsx` and `cast-ui.ts`, the character sheet's
section and the queries in `apps/web/src/cast/`. The register, its
snapshots, the owner's corrections, the acknowledged sheet and every
keeper request and answer are chat content.

The panel preserves an open draft across keeper updates and reports the
update. `RecordText` compares the public entry with the effective anchor
from `currentRegister`. Missing fixed fields go under More details only
when neither has a value. A fixed fact counts as kept from the player only
when `sameDetail` finds it another one: the same phrases in another order
are the same detail, while a word more or less, a "not" or an exact number
for an estimate is not. The owner can inspect differences and correct
undiscovered values behind the spoiler warning. Opening it does not mark
a discovery. `HiddenFromYou` reads hidden scene state from `recordedHidden`,
excludes hidden rows from change highlighting, and ends or restores scene
fields through `endCastHidden` and `restoreCastHidden`. End and
Undo exchange focus; if an update removes the row or section holding
focus, focus moves to a remaining action, the disclosure summary or the
surface heading. Looks and Intimate fold: `useCastFold` keeps how the owner
last left each in the chat, and until they chose, Intimate opens when the
entry is aroused in the scene or the newest snapshot changed one of
`CAST_BODY_FIELDS`. On touch a record is text until Correct details is
pressed, so scrolling opens no field. See [Cast](PRODUCT.md#cast) for the
controls.

1. **Entries.** An entry has an id assigned once by an injected id
   function, a role (`principal` or `minor`), a fixed anchor (the name,
   gender and the record's fields, the body in three of its own: `breasts`,
   `genitals` and `ass`, so an update to one leaves the others as they are),
   earlier names (`aka`, at most four),
   optional durable `developments`, short `continuity` cues (`voice` and
   `goals` as one text each, `knowledge` as a list of at most
   `CAST_LIMITS.knowledgeItems`, 8, items of at most `CAST_LIMITS.knowledge`,
   160 characters), a volatile state (`present` and the scene's fields), an
   optional `hidden` object under the state's text keys (what the turns
   established beyond the player's perception) and an
   optional `seen` count: the keeper batch after which the entry was last
   present, one past the register's highest, which orders retirement and
   which no prompt and no sheet carries. The
   baseline anchor stays fixed. `effectiveCastAnchor` overlays developments,
   then owner corrections, including explicit clearing. Chat entries also carry
   `introduced` and per-field `discovered` values (`seen`, `told` or
   `demonstrated`, with evidence): the complete canonical profile stays
   intact, while the in-chat panel (`discoveredCastEntry`) shows introduced
   people, their names, gender and visible scene state, with anchor text
   from discoveries, owner corrections and, where no discovery stands,
   `recalled`, what the player learned in earlier chats as the memory
   notebook says it (step 7), and under it
   `known`: what the card has the player know, by
   anchor field, as the sheet alone says it. `known` shows at once for someone
   `met`, and for anyone else once `seen` is set, since a stranger the story
   only speaks of has not been seen. The keeper reads `known` and `recalled`
   under `discovered`, `true` for the anchor's own value, so it spends no
   answer on what the player knows already. Narration, scenes and memory use
   their own canonical projections. In model input, `hidden` reaches only
   the narrator's Cast now message and the keeper's register; the panel
   projection (`discoveredCastEntry`), scene notes (`castPeopleNotes`),
   memory context (`memoryCastContext`) and sheet schema leave it out. The
   owner may inspect recorded hidden state separately in the record's
   folded section and end a field there (step 2); no one edits one. Identity
   recovery strips discoveries, developments, continuity, `hidden` and `seen`
   so future-scene facts and knowledge cannot leak back. A register
   holds at most `CAST_LIMITS.entries`, 40, in introduction order. Names
   and aliases allow at most `CAST_LIMITS.name`, 80 characters; ordinary
   text fields and evidence quotes allow `CAST_LIMITS.field`, 240,
   knowledge items `CAST_LIMITS.knowledge`, 160, and the body's three
   fields, `outfit` and `disarray` `CAST_LIMITS.longField`, 480 (`castFieldLimit`, shared by
   schemas, clamps and inputs). Names
   match by `castKey` (compatibility-decomposed, marks stripped, lower
   case, whitespace collapsed), never as ids.
2. **The chain.** The slice keeps one snapshot per target reply id,
   greetings and alternates included, holding the register left after that
   reply and the final batch's usage (the usage ledger records individual
   attempt receipts for the run). The register before a message is the
   newest snapshot before it, with the acknowledged sheet laid over it
   (`withSheet` matches each person once, by id before primary name,
   then by unambiguous alias or first name;
   the chat keeps its name, filled sheet fields overlay the anchor, only a
   known sheet gender replaces the chat gender since `other` also marks an
   unstated gender, `known` and `met` become the sheet's, so a later reading
   takes back what it withdraws, and a `met` entry is introduced, and unmatched sheet entries start away while room
   remains), then the owner's state
   corrections, then the anchor corrections, without the hidden fields the
   owner ended (`withoutEndedHidden`); removed entries are left
   out (`registerAt`, `currentRegister`). A snapshot never holds an anchor
   correction: a keeper answer that kept a corrected field records the
   value before it, so Revert shows that value. A state correction and a
   hidden field's ending yield to the first snapshot of a call built after
   them; an anchor correction and a removal hold for the chat. The call
   reads the register without an ended hidden field and applies its answer
   to the register that still holds it, so an answer that ends the field
   itself, a leaving, or an ending taken back while the call runs is read
   as ever; the snapshot then drops the field with the ending that yields,
   unless the answer wrote it anew. Editing or deleting history takes every
   dependent branch's snapshots out (a deletion's Undo puts them back),
   and editing the newest reply, a Continue or a greeting refilled to new
   text raises the reply's `castVersion`, so a keeper answer for the old
   text is dropped. A snapshot of the old text can still be displayed
   during Continue, but retry and catch-up start before that reply until
   its new version has a snapshot. Undo also drops snapshots made during
   the deletion for replies previously uncovered.
   When an edit or stopped Continue leaves a gap, `withKnownIdentities`
   recovers only identities held by the invalidated snapshots from the chat
   index into the keeper input before optional notebook admission and corrections,
   with empty absent state. The keeper sees the corrected fields it may
   supersede. Only state corrections and hidden endings actually sent and
   unchanged since the call began yield; later corrections and removals hold. Successful catch-up
   consumes those recovery memberships; deletion removes them and Undo restores them.
3. **The keeper.** By default, after a reply or a continuation ends complete, the
   slice sends `POST /api/cast/update` with the character and persona,
   the cast model (`castModelOf`, falling back from cast to memory to
   reply) and effort (`castReasoningOf`, falling back from cast to memory,
   then to the model default), the mode (`seed` for
   a greeting, `update` otherwise), the fingerprint of the sheet the chat
   acknowledged, the register with every correction and without removed
   entries, the anchor fields the owner set to empty (`cleared`, by entry
   id, when there are any), and every shown turn since the last
   valid snapshot in chronological batches of at most `CAST_LIMITS.turns`, 12.
   With `castFrequency: "paired"` a complete ordinary reply can wait when
   the preceding reply has a current snapshot, the corrections have not
   changed and no keeper work is pending. The greeting and first reply
   still run immediately. A deferred reply has no snapshot, so the next
   call reads both exchanges. Off cancels the tab's waits and requests,
   ignores late answers and omits the cast from chat prompts and the panel.
   Snapshots and corrections remain in the tab. Resuming reloads the sheet
   and notebook seeds for the selected character and can seed an uncovered
   greeting. The next update covers any replies skipped while off.
   Each batch feeds its updated register into the next. Completed batches form
   a private checkpoint until the full gap succeeds; a retry resumes at the first
   unfinished batch, including when unchanged history has grown. The checkpoint
   requires the same epoch, character, persona, model, effort, player name, sheet
   object, notebook seed entries and player, corrections object, and exact source
   message objects at their original indices. A changed guard discards the prefix.
   Without a model no call goes. One call runs at a time; an unchanged prefix
   keeps running while appended replies queue the newest target. A replacement
   start aborts the old call. Pending starts are reserved synchronously before
   notebook readiness, so concurrent source completions coalesce.
   A changed helper context hands the newest source-valid active, queued or pending
   target to one coalesced fresh run under the current context. Source edits,
   branch changes, Clear and changed character or persona cancel that authority.
   Corrections and sheet landing retain single-call merge and Revert behavior.
   If `prompt_too_long` forces a smaller batch, the browser checks context
   again before dispatch. Context changes discard incompatible
   checkpoints without starting work when no target is active or queued, retaining
   any failure and its Try again action. Content refusals follow the
   [generation rules](GENERATION.md) for each batch. They never split a
   batch. After a provider failure, the browser keeps the failed target
   for a later eligible reply or explicit retry.
   Targets are complete, non-empty shown replies without a partial finish reason;
   later empty, failed or unfinished replies do not hide them. Retry and the
   keeper failure control apply only to an uncovered eligible target, preserving
   hidden branch failures. Explicit retries join valid reserved, queued or running
   work and reload a failed sheet alone. Every start uses the same serialization:
   retry queues a reselected target behind a valid older prefix. The reserved target
   carries its explicit sheet wait through queueing and context replacement, before
   replacement can dispatch; notebook readiness cannot bypass a later joined wait.
   Without existing authority, retry reserves uncovered keeper work while awaiting
   that reload. A covered target never reruns
   its keeper. A reload failure or semantically unchanged sheet (same fingerprint
   and structural entries, including null to null) preserves the acknowledged sheet
   object and private progress; changed canon retains the context fence above.
   A refusal as `prompt_too_long` halves the current batch until it fits or
   a single turn is refused, without skipping its prefix. The answer is
   applied only while the epoch, the call, the character and the reply's
   shown variant and `castVersion` are the ones it was built for; then
   `applyCastChanges` merges it into the working register (reconciling
   owner corrections as described under The chain) and the snapshot
   lands. Failures in a row are counted for the panel, which offers Try
   again.
4. **The route.** Preflight returns 404 for a missing character, 422 for
   `prompt_too_long`, 409 for `context_window_unknown` or 408
   (`request_timeout`) if the request times out; after admission it opens a
   200 `application/json` stream at once with keepalives, then answers
   `{ changes, usage, accounting }` or `{ error, accounting }` (with
   `retryAfterS` when supplied for a busy provider) once the call settles.
   The keeper and cast sheet use the same validated object calls as
   [memory](MEMORY.md). Their optional fields and dynamic names use JSON
   mode on capable models, with plain text as the fallback. An update
   reserves 2,048 output tokens, or 4,096 for a greeting or a batch of
   more than four turns, bounded by the model's output limit even on
   repair. This is the minimum room to start the call. The keeper
   starts with static instructions so providers can reuse the prefix. A seed
   on a card's greeting names it (`greeting`) and is answered by its opening
   (step 6). The
   next message includes canon, the batch's lore, the player, the
   register as compact JSON (ids and empty fields left out, hidden state
   included), the turns and the task. For a Scenario card, `completionTask`
   appends a sentence for each principal written whole with empty anchor
   fields, omitting a man's `breasts` (`castFieldsOf`) and fields the owner
   explicitly cleared (which stay locked
   like other corrections and are named in the request's optional `cleared`
   by entry id) and putting turn changes ahead of profile completion. A
   principal left partial at introduction, or read partial from the card,
   would otherwise stay so for the whole chat, and a line built from the
   register does not depend on the model noticing the gap. The line's wording
   and place are measured: as a request of its own it took the batch over,
   and a promotion the same turns called for was missed.
   Lore is the lorebook entries that are constant or keyed by the batch's
   turns (`castLore` over `canonLore` in `memory/canon.ts`, the memory
   canon's own activation and budget for the call's window, less what canon
   takes), in a `<lore>` block of its own after `<canon>`: canon is the
   stable prefix, lore follows the batch. It goes whether or not a sheet
   stands in for canon. If canon expansion exceeds the macro limit, the
   route refuses the call; if lore expansion exceeds it, the keeper
   proceeds without lore. The register goes out again with every
   call, so only an entry that is present or named in the batch's turns
   (`namedInTurns`) is written whole; every other entry goes by name, role,
   gender, `aka` and `introduced` alone, and the instructions say that such
   a record stands as kept. Canon (the card's description and the
   persona's description) goes in unless
   the request names the stored sheet's fingerprint, that sheet still
   matches the card and it names someone; an empty sheet always sends
   canon (a Scenario sheet can name people when the card gives them
   individual profiles). The answer is changes only (`castChangesSchema`:
   by full name, fields to set, a `was` for a fuller name; `absent`
   names), clamped to the limits (`clampCastChanges`) before validation,
   dropping unusable evidenced items and unrecognized genders, reading a
   text that says only that nothing is known ("none stated", `withoutFiller` in
   `filler.ts`) as empty, since kept it would stand as a fact and hold the
   field against the detail the story brings later, while a state field that
   says what it holds is gone ("none" for injuries, `saysGone`) ends it, and
   preserving the rest (gender matching ignores case and accepts words
   such as "woman" and "man"). A
   change's `continuity.knowledge` lists items to add, at most
   `CAST_LIMITS.knowledgeAdded`, 4 (one item written alone is read as a list
   of one), and its `hidden` fields are each a grounded value or `""` to end
   one. Its cache scope is `cast:<characterId>` (an empty suffix without a
   character), derived into a provider key with the instance's in-memory
   salt. New development, continuity, discovery and hidden values each
   require nonempty text and a short quote found in one shown turn
   (`groundedCastChanges`); an introduction needs only a quote, and an
   empty hidden value (`""`) ends that field without one. The quote is
   compared by its whole words: highlight markup, Markdown emphasis, the
   spelling of quotation marks, dashes and ellipses, case and spacing are
   set aside, as are the quote's own surrounding marks, and a quote that
   only sits inside longer words ("red" in "tired") grounds nothing. Two
   near-exact forms ground as well, since models drop or swap a word now and
   then: a quote with an elision whose parts each stand in the same turn in
   the quote's order, and a quote of at least six words that matches a run of
   one turn's words with at most one word in ten missing, added or different
   (one word below twenty), found by an approximate search over words
   (approx-string-match, each word one symbol). A shorter quote stays exact,
   and no quote is ever assembled from two turns. This grounds the
   update, not its semantic correctness. Discovery values may be less exact than
   canon and refine as the player learns more; canon alone never reveals them.
   Each part of the body needs a quote of its own. A development or a
   discovery replaces its whole field, and the instructions ask for a value
   that keeps what still holds of it. How exactly
   sight tells something is settled in code (`asSeen` in `measures.ts`),
   since a model that reads the whole anchor copies it: canon's height or
   weight to the unit becomes an estimate ("~180cm"), as in what a card has a
   stranger look like, its cup size joins what was seen of breasts the value
   or its quote calls bare and leaves an impression of covered ones, and
   experience, fetishes and taboos are never seen, only told or
   demonstrated. A measurement a turn writes as no estimate, in any metric
   spelling, and what someone said, conduct showed or the player knew stay
   exact.
   Keeper and sheet instructions forbid inventing gaps except for a
   Scenario's new NPC, invented by role: a principal's complete hidden
   canonical profile is created once at introduction, a minor's looks alone
   (age, ethnicity, skin, face, height, weight, build, hair, eyes), the rest
   of a minor's anchor holding what the turns show until a promotion to
   principal completes it. The third permitted filling is the one the
   task's completion line asks for. A rule of its own ties promotion to the
   role the register shows: the keeper checks it for everyone the turns
   involve and sends `"role":"principal"` for a minor who has become a
   continuing figure, since without it a model saw the reason to promote and
   left the role out. Public discoveries remain evidence-led. The role's
   definition (a principal is a continuing figure: a subject of the card, a
   recurring relationship, someone with goals of their own) and the promotion
   rule are part of the static instructions for every card kind; the message
   names the kind. The route tells the keeper to add no one when the
   submitted register is full and has no away minor (`castAdmitsNew`). The
   submitted register omits owner-removed entries, so those never fill it;
   an away minor still permits a proposal, while the browser's correction,
   sheet and batch protections govern whether it can be admitted. The
   introduction rule asks for what those turns show or tell the player
   under `discovered` in the same change, since a model otherwise tends to
   send the introduction alone.
5. **Applying changes.** `applyCastChanges` checks for an exact name or
   unambiguous alias, then the earlier name in `was`, then a first-name
   match. At each step the current register takes priority over history.
   A short name that fits a current first name stays with the current
   register. History cannot break a tie between current namesakes.
   A current record wins over another version of the same id. A batch
   that leaves the register over `CAST_LIMITS.entries` retires, for each
   entry over, first an entry the owner removed, in register order and
   whatever else it is (no reader is shown it, so it should not cost a live
   slot), then the away minor known before the batch whose `seen` is lowest
   (never present first, ties in register order): never a principal, an
   entry that is present or corrected by the owner, one a sheet
   entry names by id or name (the web passes the acknowledged sheet), or one
   the batch changed, marked away or named. With no one left to retire, the batch's newest
   additions are refused. A retired entry stays in the slice's identity
   index (one an earlier batch of the same run retired included), so a later
   change that names it restores its id and anchor through `previous`, and
   nothing more: no developments, continuity, discoveries, hidden state,
   introduction or recency. The index holds the latest record of everyone
   the chat has known across all its branches, so anything beyond who the
   person is and their fixed baseline could carry another branch's future
   into this scene. A removed entry that was retired resolves through the
   index too and stays removed: its name mints no new id, and it rejoins the
   register only while there is room, the first to leave again. The index
   keeps it as recorded, without the owner's anchor corrections, as a
   snapshot keeps its entries. A name the owner gave it still finds it:
   the search through `previous` reads a corrected name as one more earlier
   name, for the search alone, so nothing is stored and no earlier name
   gives way. Present entries still in the cast then take the next `seen`
   count; a removed entry keeps its last count. It drops the player's names, never
   rewrites a set baseline anchor field, applies grounded developments and
   continuity without overriding owner corrections (a knowledge item joins
   the list unless one with the same `castKey` text is there, and the oldest
   leave past the bound), sets a grounded hidden field and ends one on `""`
   or, for `outfit`, `disarray`, `activity`, `arousal`, `injuries` and
   `intoxication`, on a write of the same state field in a later or the
   same change (a hidden value of the same change stands beside it). A
   hidden `position` or `mood` (`CAST_HIDDEN_BESIDE_SHOWN`) outlasts
   writes of the shown field and ends on `""` alone: a surface and what it
   conceals coexist, while the other six are facts a reveal replaces or,
   for `activity`, an action that is over in a moment where a feeling
   lasts. Measured on two-batch fixtures: a concealed feeling survived a
   change of the shown mood in 16 of 27 answers under the one rule for all
   fields, and in every answer with the split; a concealed action the turns
   said nothing more of was ended after the next batch in 39 of 48 answers
   while a hidden `activity` outlasted the shown one, and in 41 of 48 once a
   write of the shown activity ends it (in the rest the keeper recorded the
   action again with a quote of the new turns, which stands as any hidden
   value of the same change does); a concealed position was ended by the
   keeper's own `""` in every answer that had recorded it, so `position`
   stays beside the shown one. The keeper instructions still name `activity`
   beside `position` and `mood` (`KEEPER_HIDDEN_BESIDE_SHOWN`, `prompt.ts`):
   without the word the keeper ended the stopped action in every answer, and
   sent a promotion the same batch called for in 87 of 100 answers against
   95, as with every other edit tried in that paragraph, a harmless one
   included; a sentence added to the last paragraph left 63 of 100.
   `applyCastChanges` still clears hidden `activity` on a shown `activity`
   write unless the same change grounds it again. A hidden value needs a
   quote of the batch's turns, so the keeper could carry a concealed action
   on only where the turns show it again, and there it records it again.
   Whoever is away after the
   batch, by `absent` or by `present`, keeps no hidden `position` or
   `activity` (`CAST_HIDDEN_OF_SCENE`): where someone stood and what they
   did unseen belong to the scene they left, while a concealed injury or
   feeling stays with the entry, unread while it is away, and returns with
   it. It merges grounded discoveries
   monotonically within the branch. Where the player knew a part of the body
   as it was, a sight that keeps at least half of its words (`retells`) and
   names a lasting change (`tellsChange`: a piercing, a tattoo, a shave)
   becomes a development too, without the pieces that pass with the moment
   ("wet from the rain"), since
   the narrator never reads discoveries and a keeper that records what the
   player saw leaves the lasting change out in up to half of its answers.
   Those words are English; in another language the change is the keeper's to
   record. It takes a look
   recorded in this batch as seen when the words of it, two or more, stand
   as they are in a sentence that says them of that person (`saidOf`), since a
   keeper that fills the record from a turn may not say that the turn showed
   it. It writes the state as given (`""` clears
   a field), takes `present` from the change when it says so, else marks
   an entry present when its state sets a field and otherwise keeps its
   presence, a new entry starting away, and marks the `absent` names away. A change that resolves to a removed entry leaves
   it as it was, so the keeper cannot add it back. An entry becomes
   `introduced` by the keeper's grounded `introduce`, or when a turn of the
   batch writes its name (`namedInTurns`): the whole name, an earlier one,
   or the given name when no other entry's name and not the player's holds
   that word, read as written and as whole words in the text without its
   highlight markup. A hyphen joins a compound name, so "Ann-Marie" does not
   name Ann. A capitalised ordinary word that also names an entry can
   reveal the name early, since filtering it out would miss plain
   mentions; it never reveals an anchor detail. The second rule needs
   nothing from the model, so a card's subjects are listed as soon as the
   story names them. The slice counts an introduced entry as the chat's own,
   as it does one the keeper named, so a remembered person the story names
   stays introduced when the notebook's seeds are composed again.
6. **The cast sheet.** A character's sheet is character data derived from
   the card alone: the people its card names, by its kind, with their
   anchors and no state, at most eight. Its fingerprint is sha256 of the
   card's name, description and kind and of the sheet instructions' text
   (`castFingerprintInput`), so a sheet read under other instructions is
   no longer current; a greeting is not part of it. `GET
   /api/cast/sheets/:characterId` answers `{ sheet, current }` and never
   reads the card through a model. `POST` with the cast model, its effort
   and `force` answers the stored sheet at once when it is current and
   not forced; otherwise it joins the character's running job or starts
   one, then answers 200 at once, keepalives, and the sheet or the
   refusal. A card without a description gets an empty sheet with no call.
   Beside the anchor, each person carries `met`, whether the card has
   `{{user}}` know them, under that name and gender, before the story opens,
   and `known`, by anchor field
   `true` or a short text: the looks for everyone, personality and tie for
   someone met, and nothing the card keeps from `{{user}}`, neither said nor
   hinted at. `sheetEntriesFromAnswer` stores it as text, a stranger's by
   looks alone whatever the answer lists (`STRANGER_KNOWS`); a field left out
   is not known, and nothing fills it in. The character sheet's
   `SheetDetails` checks for possible omissions on expansion. It compares
   ordinary starting knowledge with populated fields and looks for English
   terms and measurements in the current description for fields missing
   from at least one entry. It shows up to eight distinct excerpts per
   field, including separate mentions across subjects, and flags overflow.
   A saved measurement can apply to another person too. These are review
   hints only. It never assigns
   a mention to a person, writes a value or calls a model.
   `{{user}}` stays as written in the stored sheet and is filled with
   the persona's name where the chat lays it over the register. A prompt that cannot be built, the card's name filled into its
   description past the macro bound, is refused as `prompt_too_long` before
   a job starts, as one that leaves the answer no room is. The job reads the card by id, never a request body, runs
   under its own lifetime rather than any caller's, keeps the instance in
   use until it settles and stores the clamped answer with ids and the
   fingerprint read before the call (nothing when the character was
   deleted meanwhile). The job attempts to flush before writing the sheet
   result, logging an initial flush failure; the streaming middleware
   flushes pending writes again before EOF and errors the stream if that
   fails. A caller that leaves only stops waiting. For a nonblank
   description, `sheetShortfall` requests one correction in the same job
   when a Subject sheet has no one or a Multiple Subjects sheet has fewer
   than two people; the first valid sheet stands if the correction does
   not fit or the second call fails to produce a usable answer. The sheet is never part of a card export, and its
   row cascades with the character.
   The web asks for it with `opening` when a card is kept, imported alone, or
   its sheet is left after a save or while its cast is not current
   (`readSavedCast`, `apps/web/src/cast/read.ts`); the job then reads the
   first greeting too. Nothing is asked with cast updates off or without a
   usable cast model.
   **Openings.** An opening is the keeper's answer to one greeting over the
   sheet, stored with it, one per greeting on the card wherever it stands
   there, and found by its key: sha256 of the greeting, the lorebook entries
   it brings in with the books' token budgets, and the keeper's instructions
   (`openingKeyInput`). Writing a sheet empties them. A reading made over an
   earlier revision, greeting or lore answers its caller and is not kept
   (`keepOpening`), and a sheet job that ends after the changed card was read leaves
   the newer sheet in place. A seed that names a greeting gets it
   while its one turn is that greeting with the two names filled and nothing
   else (`showsGreeting`) and the chat holds the stored, current sheet at its
   revision: from
   the row, or from a job that callers join and that outlives them, as the
   sheet's does. The job reads the stored card, sheet and lorebooks alone,
   with the player as `{{user}}` and no persona, and never the request's
   register or turns. A greeting with another macro has no opening
   (`cardGreeting`), since each chat fills it with a text of its own. A card's
   greeting is seeded even when a message was sent before the sheet arrived,
   while that reply is still being written. When the reply ends first, that
   chat's keeper reads the greeting with it, as it does any gap. `openingFor` fills the persona's name in, evidence
   included, so the browser applies it like any keeper answer. Any other
   seed, one after an owner's correction included, is a keeper call of its
   chat and is never stored.
7. **The chat's sheet.** While enabled the slice asks for the sheet once per chat and
   character: at a chat's start, and before a request or a keeper call
   when the chat's character changed. After the available sheet and
   notebook loads settle, either source can seed the newest greeting when
   it lacks a snapshot. Switching greetings supersedes a pending seed
   for the previous one. A matching failure
   waits for retry. Without a usable cast model (none chosen, or one whose
   context window is not known yet, as the server requires;
   `castWindowKnown` and `followCastModel` in `apps/web/src/chat/session.ts`)
   the sheet waits instead of failing, and is asked for as soon as one
   becomes usable. A sheet register starts with every entry away
   (`withSheet` over an empty register). Saving a card or applying a
   rework refreshes the character sheet's view of the stored sheet; a
   changed name, description, card kind or sheet instruction text makes it
   stale. Its Cast section can reread or regenerate it (`force`), and the
   next chat checks it again.
   The existing memory query supplies notebook seeds through the session
   seam, with one load per chat and character and retry after failure.
   The opening keeper awaits both sources when available, in either completion
   order. Generation awaits only the saved notebook query; the model-derived
   sheet loads in the background and overlays every base when it lands.
   `bindSheetIds` matches a late sheet to identities already established
   in this chat so corrections and removals also apply on alternates.
   Memory off or unavailable lends no seeds. Stop releases a generation's wait
   immediately without cancelling the shared notebook query.
   Sheet entries take admission priority, then remembered lines in notebook
   order, using the same resolver; sheet and seed overlays join only while
   the register has room and retire no one. Remembered
   entries have fresh chat ids, minor roles and empty absent state, and never
   name the player. A line's `known` becomes the entry's `recalled`, on a card's
   person too, whose anchor it leaves alone; it introduces no one, so it
   shows once the story brings them in. `recalled` is laid over from the
   notebook as it stands each time the register is read and is never taken
   from a snapshot or an identity, so a detail forgotten there leaves the
   record. A discovery of this chat that the notebook had taken over
   and the owner then forgot there stays in the chat's record, but the next
   memory leaves it out (`forgotten`) until the story shows it again. Persona placeholders fill only after JSON parsing and
   follow the selected persona without another memory load. Sheet anchors
   win and overlays preserve scene state.
   Snapshots identify unused seed-only entries, which are recomposed around
   established people, exact catch-up identities and card admissions before
   remembered lines fill the remaining slots. Card adoption and explicit owner
   corrections, a removal included, establish identities as current-chat data, retaining their ids
   and state through omitted keeper changes and memory invalidation, so a
   removed person stays in the identity index once a newcomer has taken
   their place;
   seed composition never displaces established people, and only a newcomer
   to a full register retires one (item 5).
   Memory updates fence older loads. Changes to cast entries, the player or
   memory availability replace the acknowledged overlay and fence keeper inputs
   but never stop narration or scene painting already in progress. Changes
   to unrelated notebook revisions preserve calls and snapshots. Keeper
   replacement and retries follow step 3.
   Deleted seed-only entries leave snapshots and the identity index;
   established current-chat identities remain. Epoch and character checks
   reject late completions. The narrator receives cast
   only through the corrected register, excluding cast lines from the story
   memory block; archivist and opening prompts read the full notebook.
8. **Placements.** Assembly takes the register as `cast` on the
   generation request and adds nothing for an empty one. Preview and send
   use `narratorCast` with a fifth of the calibrated input budget, up to
   4,096 tokens. Names in the latest turn come first, then people present,
   other recent mentions, principals and people with durable changes.
   Recency breaks ties. Large foreground entries can be shortened. If
   joining the selected lines pushes them over budget, the narrator keeps
   the highest-priority entries that fit. If the minimum prompt still
   exceeds the window, assembly subtracts the overflow from the measured
   cast size and tries once more. It omits the cast if necessary. These
   checks run locally and leave the full register intact. Its anchors go
   in as one system message, `<cast>` and a line per selected entry in register
   order, present and away alike, at the preset's optional `castAnchors`
   block (labelled "Cast"), which the default preset holds after the
   description. A line is the name, then each filled field under its key,
   joined by "; " because values hold commas (`name; gender: female; age: 29
   years old; hair: red bob`). A principal's line carries its baseline
   fields, and a minor's carries age, build and hair; both include gender
   only when known. Keeping the same order before the chat history lets
   providers reuse the prefix while the selection and anchors stay stable.
   Its one-sentence header states the precedence of current durable
   overrides once. A preset without the block gets it after the description
   when that is on, else before the lorebook's after block, else before
   the chat history, or at the end if none of those blocks exists
   (`castAnchorsPlace`); the preset editor adds it back at the same place. The state goes in as a user
   message, `[Cast now: ...]` with current durable overrides, continuity cues,
   a line per present entry (`name; present; outfit: ...`) and the anchor
   fields `<cast>` leaves out for present or recently named minors
   (`name details: ...`). Away people contribute continuity only when
   named. The message lists the away
   ones by name, at depth 1, one order past the in-chat notes', so it
   follows the Author's Note at that depth; it is user, not system,
   because some backends move mid-chat system messages into the system
   prefix. A preset without a history sends it after the memory
   blocks. `castBehind` on the request says the register was read before
   the newest reply: the web sets it when a reply with text after the
   snapshot the register comes from has no snapshot of its own
   (`castBehindAt`), and the message then opens `[Cast now, recorded before
   the latest reply; where the latest turns differ, they win:`, since a
   state placed after a newer reply would otherwise read as more current
   than it. A scene picture's source carries the present entries' looks,
   outfit and clothing state, and how they stand as `<people>`
   (`castPeopleNotes`): a line per person, the name first, then each field
   under its key with "; " between them, through the helpers the narrator's
   lines use (`labelled`, `line`), so a value that holds a comma stays one
   value and the register has one rendering rule. The scene metaprompt displaces
   each established garment for the required frontal or rear exposure, naming
   its final position and the visible anatomy it establishes. When the source is too
   long, static card notes are cut first, then present people's notes;
   the excerpt keeps priority.
   A portrait of one entry reads `castPersonNotes` instead: the entry as the
   record shows it (`discoveredCastEntry`), its looks, temperament, last
   outfit, mood and injuries, a line each, without the name, the intimate
   fields, the clothing's state or anything hidden.
9. **The inspector.** The Cast block and the "Cast state, depth 1" line
   show by their source. Stable baseline anchors stay in the Cast block;
   developments and continuity stay in the dynamic tail. Usage associates
   keeper batches and narration with the generation that triggered them,
   alongside the tab's [session totals](ARCHITECTURE.md#usage-accounting).

Logs carry `cast.update` and `cast.sheet`, their `.error` and `.abort`
events and `cast.refused`, with model, duration, finish reason, attempt,
error class and status only.

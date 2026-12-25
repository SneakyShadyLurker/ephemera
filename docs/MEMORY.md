# Memory

Each character’s [memory](PRODUCT.md#memory) persists across chats.
Memory is on by default. The core rule
(`memoryIsOn`) reads a character without a notebook row as on, and
`memoryStateOf` gives it an empty notebook at revision 0. The first write
that needs the row (turning memory off, a notebook edit, a memory written)
creates it in its transaction, at revision 1 as the first edit of a row at
revision 0 would, so a first edit racing a first memory resolves as any
two edits do. Forget everything deletes the episodes and empties the
notebook and the opening but keeps `enabled`; its route answers with the memory as it left
it (the notebook row at its new revision, or null without one, and the
episodes), which the screen takes into its cache and starts the notebook's
editor over on. The web reads memory as on only once the
character's memory query has loaded (`memoryOnIn`, one owner for the
chat, its mark and the ending offer): before that, and for a character
deleted elsewhere (its refetch fails `not_found`), the chat sends no
`memoryState`, starts no memory call and shows no mark. The domain lives in `packages/core/src/memory/`:
schemas and limits (`MEMORY_LIMITS`), the two calls' prompts, reading
their answers (`answer.ts`), roll-up and recall; the token estimate is
core's (`tokens.ts`); the server's routes and calls in
`apps/server/src/memory.ts`, its store in
`apps/server/src/persistence/memories.ts`; the screen, the sheet's section
and the queries in `apps/web/src/memory/`, the chat's side in
`apps/web/src/chat/memory-slice.ts`, the seam and the mark beside the
thread.

The notebook's Cast list stores at most 32 JSON strings of 1,600 characters
each. Core derives their schema from `castAnchorSchema`: name and gender are
required, the existing fixed anchor fields optional, and ids and scene state
forbidden. An optional `known` says, by anchor field, what the player has
learned of the person, `true` for the line's own value or a short text; a
card's person has a line only to carry it, with name and gender beside it.
Owner lines that do not parse remain editable and do not seed.
New or changed model lines must validate; clamping never cuts their JSON.
`settledCastEdits` keeps one line per person. An edit goes to the line of the
person it names, a first name finding the full one and the other way round,
whichever line it numbers, and several for one person add up; an owner's own
text is never written over. A detail the answer leaves out or calls unknown
stays and `""` removes one, and a change past the bound leaves the
old line. `known` counts only in the words the cast context or the earlier
line has the player know it by, since the archivist reads the
whole anchor as well.
Untouched lines stay word for word. The `memory_notebooks.cast` JSON column
defaults to `[]`, including migrated rows. A notebook PATCH carries cast with
the rest of the notebook, and every notebook answer and remembered-answer
replay carries it.

1. **Trigger.** After a reply or continuation settles for the current
   epoch, the chat store takes the unremembered messages (from where the
   remembered ones end, held or folded) but the newest
   `memoryKeepTurns` and estimates their shown text with `estimateTokens`
   (four UTF-8 bytes a token, the estimate block trimming uses). At
   `memorySpanTokens` or more, and at least two turns with text, it calls
   once; Remember now skips the size. One call takes at most
   `MEMORY_LIMITS.spanParts` (two) times that size (`partEnd`): of a backlog,
   left by memory turned on late or by calls that kept failing, it takes the
   oldest part, so one summary can tell its turns whole. A part the server
   refuses as `prompt_too_long`, before any model call, goes again at half
   its size, down to the least turns a call takes. The next reply takes the
   next part; Remember now, which takes a single turn too, goes on to the
   message its span ended on when it was asked, and the ending until nothing
   is left.
   A lost answer retries its attempt.
   After `memory_failed`, `upstream_busy`, `timeout`
   or `memory_off`, the next eligible reply may try again if memory is on,
   once the unremembered turns are a quarter of the size larger than those
   refused (`retryAt`), so a model that cannot answer is
   not asked at full price after every reply.
   Other confirmed refusals wait for Try again. A new span (`spanToRemember`, for the
   call and the screen alike) ends at its last turn with text: trailing
   messages no turn comes from (a blank slot waiting for a sign-in, a
   failed or empty reply) stay outside it and open; a lost answer's span
   goes again as it was. One call runs at a time, beside any
   generation. The store records the span's end as a message index
   (`boundary`) and, while the call runs or its answer is lost, refuses
   edit, delete, swipe, regenerate and continue below it (`lockedBefore`),
   so the answer holds exactly what was sent. The same lock covers every
   remembered turn, held or folded. It is checked again where a reply is
   written (`generateReply`, `continueLast`), so an action or a sign-in
   resume whose reply locked while its subject loaded writes nothing;
   a resume refused so returns at once (a renewal never waits on an
   unconfirmed memory) and keeps its generation waiting, which goes on its
   own, once, when the lock ends (a refusal, a reset or a Forget), from a
   store subscription after the change is whole, while it is still the one
   waiting in the same chat, nothing else runs or loads, and the session is
   back with its saves ended. A reply a memory holds stays as it was. An
   open edit inside the candidate span (`editHolds`), including a lost
   attempt's span, prevents any lock or call so an unsaved correction is
   neither remembered as it was nor locked away. Remember now explains the
   hold. Automatic calls recheck when the open edit changes, unless a reply
   is streaming, in which case its settling asks instead. The ending (`rememberEnding`, offered by Clear's dialog and the
   start-chat dialog while memory is on and a turn or more is
   unremembered) is the same call with no turn kept out, no size and a
   single turn enough (the remember route takes one turn or more). It
   first lets a reply still streaming settle whole, then waits for a
   memory call or a Forget under way and for the cast keeper while it
   reads (`settled` in the cast slice), so what the player learned in the
   last reply goes with it, and calls again while turns remain
   after a written one. It resolves done, with the id of the last
   memory written, a call already running included, once no unremembered turn is
   left, failed with the reason (no model chosen among them), editing
   while an open message edit is among its turns (nothing written, and
   the dialog asks to save or cancel it first), or cancelled when the
   chat was cleared or memory reset meanwhile. The
   dialog clears or switches only on done, for the run it started and
   the chat it started on, and leaves the chat as it was on failure. A
   lost ending is no exception to the lock: its attempt and span are kept
   in the tab and its turns stay read-only, dialog or not, while Keep
   chatting, the composer and the turns after them stay open. The next
   call over the same span (Try again, Remember now, the next reply's, one
   turn if that is the span) sends the same attempt and the same turns,
   so a memory the server wrote is answered for the text it was written
   from, never written twice nor held over a correction; its answer, or a
   refusal, or Clear, ends the lock. The server keeps no span between
   requests, so the tab's lock is what holds them alike.
2. **The remember route.** `POST /api/memory/remember` is bounded as
   `/chat` is (body limit, request lifetime, abort on disconnect) and
   carries the character, persona, model, effort, the span as turns
   in their shown text (reasoning left out, macros already filled), this
   chat's folded episode ids in order (`episodes`), the ids of the
   memories it holds (`held`), the album ids of the pictures painted in the
   span on the alternates it tells (`pictures`, at most 200) and an attempt id. The
   pictures are filed under the episode in the flush that writes it, those a
   repeat names in the flush of the repeat, and one still being painted or
   encoded once it is stored. One finished during or after the call, or past
   the 200, is filed by a request of its own
   (`PUT /api/album/pictures/:id/memory`) while its turn is held or in the
   newest fold; otherwise it stays under its day. The tab asks again after 5,
   15 and 60 seconds and with each later occasion until the server answered,
   for a picture lost on its way to it as well, which the album may have. Past
   Clear it keeps only the two ids of what is unanswered. A picture asked for
   when a memory already tells its turn names that memory in its scene request
   (`memoryId`). The episode and chapter
   calls share the model target and effort selected by `effortFor` (see
   [Generation flow](GENERATION.md)). Every reader of a chat's episode ids (this route, its
   replay and prompt assembly) reconciles them with the book by one core
   rule (`reconcileRecap`): ids that still exist, a member a chapter
   absorbed replaced by its outermost chapter, in order, each once. Before
   any call it refuses `memory_off` when memory is off for the character or when
   memory was forgotten or turned off since the request entered its
   character's queue, `context_window_unknown` as `/chat` does,
   `too_many_memories` when the book is full, `too_many_chat_memories`
   when the reconciled folded and held lists already hold 200 episodes
   together, and
   `prompt_too_long` when the input's
   calibrated estimate leaves less than `MEMORY_LIMITS.replyReserve`
   (8,192) tokens of the window, or when no canon can be built for it:
   names filled into the description pass the macro bound, or the
   lorebooks' macros exhaust their work allowance (`MacroLimitError` from
   `memoryCanon`), as the keeper route refuses a description it cannot
   fill. A queued request answers 200 with
   `application/json` at once, before waiting for the preceding write and
   running these checks; its refusals arrive as `{ error }` in that body.
   An unqueued request keeps the checks' HTTP refusal statuses and, past
   them, answers 200 at once (`streamedResponse`, `streams.ts`, which the
   creator's streams use too). Blank lines keep
   the connection open through Cloudflare (`keepalive.ts`), a JSON parser
   skips them, and one JSON text ends the body, the memory or `{ error }`
   for a refusal decided after the call.
3. **The call.** `helperInputTokens` counts the system, user and assistant
   messages plus the primer. The server adds the response schema's token
   cost, applies the model's calibration ratio and checks the remaining
   window again before a correction.
   Memory updates need 8,192 tokens free. Cast updates reserve 2,048,
   or 4,096 for a greeting or more than four turns, up to the model's output
   limit. Both allow up to 100,000 output tokens. Chapters need 4,096 and allow 16,384. Openings need
   1,024 and allow 4,096. Cast sheets need 4,096 and allow 32,768.
   The remaining window and the model's output limit can lower each cap.
   Reported input usage updates calibration under chat's admission rules
   independently of the accounting record bound.

   Helpers use the same deadline and scoped cache key across attempts.
   For fixed memory objects the server can request JSON Schema when the
   model advertises `json_schema` or `structured_outputs`. With
   `response_format` alone it requests JSON mode. Recognized modern
   OpenAI and Codex text models can use schema mode by default.
   An explicit negative capability without a positive format selects
   plain text. Unknown models also start with plain text.
   If a provider rejects the format as unsupported, the server can drop
   that field. Every path still validates the answer locally.

   The memory instructions explain each key and ask for dense, event-first
   prose, a summary of about one word per fifteen of the span (60 to 400)
   that opens with the in-story time when the span gives it and tells what
   happened without restating what the current notebook holds (what the
   span established is still told as events), cues of one to three words
   without an article, and the notebook's changes only: the situation
   rewritten whole, giving the in-story time when the span does, and for
   relationships (one line per pair, both names first, changed as it
   changes, at most 16), facts (one per line, never a relationship, at
   most 40), threads (at most 12) and cast (at most 32) the lines changed and dropped, by
   their number in the message, and the lines added, each as short as its
   content allows. Core `applyMemoryAnswer` applies them to the notebook
   the message showed: every line not named stays word for word, a line
   both changed and dropped goes, a copy of a kept line is not added, and
   a full list takes no line past its bound. The answer's last key,
   `opening`, is the next chat's opening: a Location line, an empty line
   and one placing sentence in the present tense, composed from the
   creator's shared opening rules (`LOCATION_OPENING`,
   `OPENING_RESTRAINT`). The clamp sets its Location line with
   `formatLocationLine`, then cuts it to `MEMORY_LIMITS.opening`; a
   missing or blank one is stored empty, replacing the old one, and
   never fails the call. When a full notebook would
   take more than half the memory blocks' share of the call's window
   (`notebookRoom`), the instructions give its room in characters and the
   message its current size. They name the story as one in which the user
   plays opposite a card of any kind (one character, several, or a
   scenario and its cast) and its reader as the model that tells the
   story. The message carries canon, the current
   notebook with each list's lines numbered and counted against its bound,
   the last three of this chat's reconciled memories, folded then held, as
   context only (the latest three of the book's story, in story order, when
   the chat has none),
   and the span as `Name: text` lines, each section in its own tag
   (`<canon>`, `<notebook>`, `<earlier_memories>`, `<span>`), and ends with
   one line restating the task. Canon (core `memoryCanon`) builds reference
   material for the archivist from the card's description and the persona's description (`Persona (name):`) with
   `{{char}}` and `{{user}}` filled as names, and the entries
   of the card's book and its linked books that are constant or whose keys
   the whole span matches, found by the lorebook's own activation with
   chance and timed effects set aside and bounded by the lorebook budget
   for the call's window less the card fields. The instructions forbid
   recording it; it is chat content, built for the call and never stored,
   kept or logged. The optional `castContext` comes only from the newest
   valid snapshot at or before the remembered span's boundary, or is omitted.
   It carries effective anchors, voice/goals/knowledge continuity, `known`
   (what the player learned in this chat beyond the card's own word; what
   earlier chats taught them the notebook holds, as it is today) and a mark on
   the card's people, without
   scene ids, aliases, roles, volatile or hidden state. The server selects
   people named in the span, or the sole candidate if nobody is named, and
   after them anyone whose `known` holds something their line does not.
   It removes matching notebook facts and budgets up to 2,048 tokens
   within an eighth of the window after the answer reserve. If the prompt
   cannot fit, the server checks again without this context before making
   a call. The archivist reads it as
   context that may lag, never as a direct persistence write. Only the
   validated memory answer can change the notebook. Core's `repairObject`
   keeps the last candidate that parses and validates within a scan budget
   of eight times the answer length; a parsed object owns its nested
   objects. For memory and cast answers, a single trailing comma after a
   value before `]` or `}` can be removed outside strings. The result must
   still parse and pass the same checks.
   If none validates, the first object may be repaired with up to
   two closing delimiters (never an answer cut off inside a value). Before
   validation, the clamp brings values within `MEMORY_LIMITS`: it removes
   unknown keys and blank lines, caps lists and trims long prose in UTF-16
   units, preferring a word break and preserving complete placeholders and
   surrogate pairs. Only a complete answer can update memory. A cut
   answer remains unusable even if a prefix parses. A cut or invalid
   answer can trigger one correction, with `memory_failed` if no usable
   answer remains. Memory and cast retry a cut or blank answer without
   sending the draft back. A reminder to return the complete JSON object
   goes at the end of the user message if it fits the window. Otherwise
   the correction is skipped. Other corrections include the answer.
   Explicit content refusals follow the
   [generation rules](GENERATION.md). A correction shares the original
   deadline and refusal allowance. Busy, sign-in and quota failures keep
   their own codes. The chapter call follows the same protocol with its
   own instructions, schema and clamp. Its message carries canon matched
   against the members, the notebook as
   already kept, and the members, a chapter among them marked as such, in
   `<canon>`, `<notebook>` and `<memories>`. A chapter's summary has its own
   bound (core `chapterRoom`): a quarter of the recap budget it lives in, four
   characters a token, from `MEMORY_LIMITS.chapterLeast` (1,000) to
   `MEMORY_LIMITS.chapterSummary` (4,000), so a merge lightens a small budget
   too, and its instructions state it.
   A summary past it is not cut: the second call, when the window holds
   it, follows the answer with a correction asking for the same object
   compressed to the bound. Only a correction that overshoots too, or one
   the window has no room for, is cut at a word break; a correction that
   is unusable or fails keeps the first answer, cut so. A cut that leaves
   no valid chapter writes none, and the episode stays the answer.
4. **The writes.** One character's calls run one at a time: the instance
   queues them per character, so a call reads the notebook only once the
   one before it wrote, and a call waiting its turn still ends at its
   deadline. One transaction writes the episode at the next `seq`
   and the notebook with the model's edits applied. Memory turned off or
   forgotten meanwhile writes nothing and answers `memory_off`, even when
   it is on again: the instance counts, per character, how often memory
   went off or was forgotten, and a call that saw another count writes
   nothing. A notebook the owner edited meanwhile takes the model's edits
   where they still fit (`rebasedAnswer`): a line it changes or drops
   must stand as the message showed it, new lines are added, and a situation
   or an opening the owner rewrote stays, and so does a person they put on
   the cast list themselves. The cast's edits are settled on people first
   (`settledCastEdits`), by the notebook the message showed. Every write parses a core schema first.
5. **Roll-up.** What a chat is told is the story before it (the episodes
   and chapters no chapter holds, but the chat's own, in story order: core
   `bookStory`) and its own folded episodes. When the two together weigh
   more than the recap budget by `estimateTokens`, or number more than 40,
   the oldest half of the heavier (never its newest two, and only when that
   is two or more; else of the other) merges into a chapter
   (`rollupDue`), so neither pushes the other out of the prompt and a long
   story keeps fitting, its oldest part merged again and again. The chapter
   comes from a second call, written in its own transaction
   with the members' `chapterId` set. The transaction refuses (`stale`) when
   a member is gone, was edited or joined a chapter since it was read. A
   chapter call that fails or is refused, or an exception anywhere in optional
   roll-up after the episode and notebook commit, is logged by class and leaves
   that committed success with its call accounting. Replaying the attempt returns
   that success without writing another episode; the next memory may try roll-up
   again. Turning memory off or forgetting it during the chapter call
   cancels the chapter write. The answer includes the committed episode
   only while it still exists; Forget everything removes it and the request
   answers `memory_off`. `recapBudget` sets aside a quarter of memory's 12%
   window share for recall, as the prompt does (step 9), then subtracts the
   estimated situation, relationships, facts and threads. The result has a 1,000-token floor and
   an optional `memoryRecapTokens` cap (Automatic by default).
   Held memories, the new one among them, are never members: their turns
   are still sent, and a fold brings them into the recap first, so roll-up
   lags the folds by one call while the story block's share keeps it
   bounded.
   If chapter input leaves too little reply room, it tries the oldest half
   of the proposed members, down to two. If two still do not fit, it keeps
   the new episode and skips the chapter. The server
   knows only the requesting chat's memories, so a book roll-up may take
   another open chat's; that chat then tells the chapter in their place.
   One call writes at most one chapter. The answer carries the episode, the
   notebook, the folded `recap` and any chapter. `recapAfter` reconciles
   the supplied IDs and substitutes a chat chapter for its members (a book
   chapter stays outside the recap); the new episode joins the tab's held
   spans. Requests must supply `held`, even when empty.
6. **Idempotent attempts.** The instance reserves each attempt id when
   its call starts and targets 16 entries per user instance in memory:
   running attempts stay, and when total entries exceed 16, the oldest
   inserted settled entries are evicted. A repeat while the call runs awaits it, a repeat
   after it gets the kept answer, and a refused attempt is dropped so a
   retry calls again. The call ends only once every request awaiting it
   has ended, so a repeat outlives the lost connection that started it. A
   successful attempt retains its character ID, episode, notebook snapshot,
   optional chapter and book-roll-up flag, and call accounting; it is answered, the first time or kept, while its
   episode still exists, without a chapter deleted since, whatever memory
   did meanwhile; once the episode is gone (Forget, a delete) it is
   dropped and answers `memory_off`. So `memory_off` always means nothing
   of the attempt stands, and the tab's retry under a new attempt never
   writes the span twice. Each answer builds the chat's episode list from its own
   request and the book as it is then, so a chapter written since stands
   in place of its members. The
   tab sends the same attempt again after a lost answer, also when a memory
   before it was deleted or folded meanwhile, and a new one after a refusal; so a lost answer says the
   outcome is unconfirmed, that its turns stay read-only until confirmed
   and that Try again recovers it, and only a
   refusal says the memory was not written. An episode's id is a digest of
   its character and attempt (`episodeIdOf`), from which neither can be read:
   a retry after the kept answers are gone (evicted, an idle instance
   flushed, a restart) finds its episode in the store and gets it with the
   notebook as it is, never a second memory of the span.
7. **The hold and the fold.** On success for the current epoch the store
   holds the span (`held`, message indices `[from, to)`, oldest first,
   contiguous from the horizon) and takes the folded list; nothing folds
   yet. Requests and previews send the messages after the horizon, held
   turns first, with `memoryState: { recap, folded, foldedUsers, held, continued }`, each held
   span as its id and the turns it covers as the request sends them. The
   server assembles with nothing folded; only while the fit trims history
   does it fold the oldest held spans (step 9), and the prompt reports
   `memoryFold: { spans, turns }`. A send's fold is applied by the tab when
   its horizon and held spans are still those the request was built at:
   the horizon moves to the last folded span's end and their ids join the
   recap. Otherwise (a Forget, reset or deletion meanwhile) nothing is
   applied and the next request folds again. The prompt's lorebook and
   events states are relative to the history it kept; the tab moves them
   by what its horizon moved since the request less the turns the prompt
   folded, which is zero once applied, so no fold shifts them twice. Only
   a horizon move shifts the states; holding a span never does. A
   preview's fold is only shown: the trim point and the draft's index
   start after its turns. `folded` (the sent turns the horizon holds,
   bounded by `MAX_FOLDED_TURNS`, far past one request's turns) keeps
   lorebook delay counting the whole chat. Unfolded history can reach the
   request bounds (`MAX_CHAT_TURNS`, `MAX_CHAT_BODY_BYTES`, both in core):
   past either, or past `MEMORY_LIMITS.held` (40) memories held, a send or
   preview folds the oldest held span in the tab and builds the request
   again; with none held it goes as before, for the server to refuse. The
   held bound lets roll-up, which takes folded memories only, keep a
   chat's memories far below `RECAP_IDS` when its window never fills. Clear aborts the call, and a late
   answer for an older epoch is dropped while the server's write stands.
   Forget on the seam, or deleting it in its editor, deletes the latest
   memory: a held one's turns stay
   sent and are remembered again by the next call; a folded one moves the
   horizon back. The notebook's edits go with it: a remember answer carries
   what they replaced (`before`), the tab keeps that and what they left with
   the span, and `POST /api/memory/episodes/:id/forget` deletes the episode
   and puts the earlier text back in one transaction while the notebook and
   the opening still say what those edits left (`sameMemoryText`: the words
   decide, so undoing one memory lets the one before it be undone in its
   turn). In other words since, by the owner or another chat's memory, they
   stay, and the dialog says which it will be. An answer read back from the
   store after a restart has no `before`; the notebook as the tab had it when
   the call went out stands in, when the memory's write is the only one since
   (`undoOf`). The cast takes a restored notebook as undone, not as the owner
   forgetting what the chat found out. Memories deleted on the
   Memory screen that are not the open chat's latest leave the notebook. Turning memory off, Forget everything or another
   character unfolds the chat and empties both lists. An episode the
   server no longer has, once the memory query reloads, leaves the lists:
   the latest frees or unfolds its turns, an older held one's turns join
   the next held span, an older folded one only leaves the recap. A memory
   under way or unconfirmed may be written already, so it keeps its attempt,
   and the turns freed before it join its span; so they do, over the whole
   chat, when every memory it carries was deleted elsewhere (`memoriesGone`).
8. **Recall and placement.** For a character with memory on, in a request
   that carries `memoryState` (one without gets no memory),
   `generation.prepare` passes core assembly the notebook, the request's
   folded episodes and the held ones this prompt folds, reconciled with the
   book (`reconcileRecap`), and every other episode as a recall candidate
   but the held ones and any chapter that took one since: a held memory's
   turns are in the history, or its memory is in the story block, so it
   is never recalled. Every request
   also gets the story before the chat: the book's story but the chat's
   own folded and held memories (`bookStory`), its newest whose estimate
   fits the memory blocks' share (`latestWithin`), computed per request and
   never stored; those the story block tells are no recall candidates, and
   those left out of it for room join the candidates, as the recap's do.
   The story block, "The story so far", tells it in the order it happened:
   "Before this chat", this chat's "Earlier in this chat", then the notebook
   as "Where things stand", "Relationships", "What holds true" and "Open
   threads". It goes as a system message right before the history, after every
   preset block before it. While held turns are in the history the notebook
   leaves the block and stands right after the last of them, a user message
   of its own under "Story notes, as of this point in the chat": it says
   where the story had come to there, the newer turns go on from it, and a
   provider's prefix cache keeps everything ahead of it. A memory that lands
   then costs its own span uncached, not the whole history. The first
   memory held, in a new chat or after every held one folded (a window with
   room for little more than one span), takes the notebook out of the block
   and so costs the history once, which is about one span and the newest
   turns then: a second copy kept in the
   block would cost more over the chat and tell superseded facts. After it a
   fold, a changed persona, cast anchors, episode selection or token budget
   changes the prefix.
   While the chat's beginning is still in the history (nothing folded) a line under the heading says it
   is a new scene set some time later, in which everyone keeps what they
   remember and an opening that reads as a first meeting of people who
   know each other is a reunion, and a situation told in the block is headed
   "Where the last scene ended". When the request's `memoryState.continued` is true,
   which the tab sends while the greeting in play is the memory's
   opening, that line is core `CONTINUED_SCENE` instead: the chat opens on
   the day after the last scene ended, its opening message being that day
   as the ending left it, and the block goes in even when the notebook and the book are empty.
   `continued` is required chat state when `memoryState` is present, is
   false unless the memory greeting is in play, and counts only while the
   chat's beginning is in the history. Recalled episodes go in-chat at
   depth 4 as one user message (CLIProxyAPI hoists a mid-chat system
   message into Claude's system prompt, which would change the stable
   prefix), ranked by `rankRecall`, which scans the last 4,000 words across
   the last four turns, ignoring case and normalizing common plurals (`s`,
   `ies`); a cue's
   words in a row, function words such as "the" at its edges left out;
   the last word of a longer cue that did not match, and title words that
   are not function words, of three or more letters, at half weight; one
   cue or two half words the least that recalls,
   each match weighing toward the rank by one over the square root of how
   many candidates hold it, so what one memory holds comes before what thirty
   share, pinned ones first, ties by recency, an episode tied with a chapter that
   holds it ahead of that chapter; `fitRecall` takes every pinned one and
   up to four others, each while it fits, skipping any that a chosen
   chapter holds or that holds a chosen one (members of a chapter in the
   story block stay recallable). The chosen ones, and the story before the
   chat, are told in story order (core `storyOrder`): an episode by
   `seq`, a chapter by the lowest `seq` among the episodes it holds,
   directly or through chapters, its own when none is known. With no room for the recalled block's
   heading nothing is ranked. A preset
   without a history block gets the story block where the history would
   be and the recalled block right after it. Before ranking or fitting, core
   replaces the stored persona placeholder in memory prose and cues with the
   current persona's name. Other macros remain literal.
9. **Budget.** The story block retains nonempty notebook prose within its
   field bounds. Notebook Cast anchors reach the narrator through the cast
   register. The memory's messages together fit 12% of the context in use,
   counted with the request's calibrated estimate: this chat's episodes newest
   first go in while they and the notebook leave a quarter of that
   (`MEMORY_LIMITS.recallReserve`) to recall, so a long story never starves
   the recalled and the pinned memories, then recall in rank order takes
   what is left (the story before the chat fits after
   this chat's episodes, newest first; an episode left out joins the
   recall candidates; a recalled one that does not fit is skipped, not the
   end of the scan). The story block's fit is found by a binary search
   over how many of the newest episodes go in, each try counted exactly. Held spans fold
   first (core `foldToFit`): the prompt is assembled with nothing folded;
   a fit that trims history folds the fewest oldest held spans whose turns
   cover what it trimmed, and is assembled again, until it fits whole or
   every span is folded; one that does not fit at all folds one more.
   Spans past the newest `MEMORY_LIMITS.held` (40) fold from the start, as
   the tab folds them, so that is at most 41 assemblies however many spans
   a request holds, two in the common case, and with the two fallbacks
   below at most 43 per request. Each attempt assembles and scans afresh
   within its own bounds; within the request, token counts are reused by
   text. Each fold drops its turns from the history, moves the lorebook's
   timed state down by them and adds them to the delay count. Negative
   starts preserve sticky and cooldown effects begun inside the fold.
   Folded user turns count toward the Author's Note, and every fit attempt
   recalculates that count from the original history. The request's
   `memoryState.foldedUsers`, bounded by `folded`, carries the folded turns'
   count, and timed records may start inside them; a request without
   `memoryState` keeps only records that start in its live turns. All this
   state is chat content, held only by the tab and the request. Events roll
   once, before any assembly, on the unfolded turns, and their state moves
   down by the chosen fold. Memory off, or a request without
   `memoryState`, folds nothing. A prompt that still does not fit the
   window with every held span folded is assembled again without
   recall (core's `recall: false`, the recap's left-out episodes
   included), then without this chat's episodes and the story before it
   (the notebook alone), and
   refused only when that does not fit either; an attempt that would only
   repeat the one before (nothing recalled, or neither recap nor recall)
   is skipped. Every attempt replays the same sequence of random draws from
   the start (`replayableRandom`) and extends it as needed; changed history
   can change which entries or macros consume a draw.
   The assembly reports the ids that went in, the story before the chat
   apart from this chat's recap.
10. **The inspector.** A memory message has source `memory`. A `notebook`
    source, the notebook after the held turns, is shown as "Memory: where
    things stand" with its depth. A `story`
    source carries whether the notebook is in it and the combined episode count (the
    prompt's separate `before` and `recap` lists identify which episodes
    came from each), shown as "Memory: the story so far (n memories)";
    `recalled`, shown as "Memory: recalled (n memories)". A prompt that folded held
    memories says "n memories folded for this prompt (t turns)", a preview
    "would fold". After a memory lands, is
    edited or forgotten the store asks for a new preview, whose note marks
    where the next prompt first differs from the last one sent.
11. **Regenerating the opening.** `POST
    /api/memory/characters/:id/opening` writes a new opening for the
    memory screen's Regenerate and stores nothing. It carries the persona,
    the memory model and its effort (core `openingRequestSchema`), and
    reads the saved character and selected persona without chat turns: canon
    (`memoryCanon` with no turns, so its
    lorebook entries are the constant ones of the card's and the linked
    books, within the same budget; keyed entries need turns), the
    notebook and the newest of the book's story that the memory blocks'
    share holds (`bookStory`, `latestWithin`), as a new chat's "Before this
    chat" is chosen. Before any call it refuses `memory_off`,
    `nothing_to_remember` (no notebook content and no memory),
    `context_window_unknown` and `prompt_too_long` as the remember route
    does; then it responds 200 with `application/json` immediately and sends
    the opening or refusal as JSON with available call accounting and any
    suggested retry delay (see [Usage accounting](ARCHITECTURE.md#usage-accounting)). The call is the
    remember route's (`objectCall`) with its own instructions
    (`openingInstructions`), which take the opening's rule from the same
    core function as the memory call's (`openingRule`); the answer is
    clamped as a memory call's opening is and its persona's name becomes
    `{{user}}`. A Forget or memory off during the call answers
    `memory_off`. The screen puts the answer in the field through the
    notebook's own edit, so autosave saves it, and keeps the previous text
    in component state for Undo.

Logs carry `memory.remember`, `memory.chapter`, `memory.opening`, their
`.error` and `.abort` events and `memory.refused`, with model, duration,
finish reason, attempt, error class and status only.

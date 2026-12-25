# Product

Choose a [reply model](#models), then write directly or pick a
[character](#characters). A [persona](#personas) is optional. Your library
and settings persist. The [chat](#chat) lasts until you clear it, reload
or close the tab.

- **Authoring** · [Create with AI](AUTHORING.md#create-with-ai) · [AI Rework](AUTHORING.md#ai-rework) · [Collection rework](AUTHORING.md#ai-rework-for-the-whole-collection) · [New art](AUTHORING.md#new-art-for-a-saved-character)
- **Story** · [Memory](#memory) · [Album](#album) · [Figure](#figure) · [Cast](#cast) · [Events](#events) · [Lorebooks](#lorebooks)
- **Controls** · [Presets](#presets) · [Prompting](#prompting) · [World Info](#world-info) · [Settings](#settings)

## Access

[Local setup](../README.md#get-started) shares one configured library with
callers on the same computer. Shared installs rely on a trusted proxy for
sign-in. Each admitted username matching `^[a-z0-9][a-z0-9._-]{0,63}$` gets
a private library on first visit. The operator can set an initial reply
model and disable the editable starter character, Friday Abbams. Ephemera
has no account management or library sharing.

When sign-in expires, choose **Sign in** to renew it in another window.
The original tab keeps your edits and retries pending work once for the
same user. A waiting send or alternate says “The reply hasn't started yet.”
The composer explains why. If the identity changes, the tab discards its
state and reloads for the new user.

## What persists and what vanishes

| Kept on the server, per user and encrypted | Kept in the tab between requests |
|---|---|
| Characters, their avatars and embedded lorebooks | Messages, swipes and edits |
| Personas | The composer draft |
| Prompt presets (their Author's Note included) and sampler presets | Assembled prompts and the prompt inspector view |
| Library lorebooks and the characters each is linked to | Model output, including reasoning |
| UI settings (theme and colour palette, up to three custom palettes, Atmosphere, default model, image prompt model, last chosen character and persona, defaults) | |
| Imported ComfyUI workflows: the graph Ephemera runs, with a placeholder where the prompt goes, its name and its image model family | A workflow file being imported, until Save |
| Events: each instruction, its chance, its cooldown, its scope and whether it is on | The lorebook's timed effects (which entries stay in or rest) |
| | Which event fired on which reply, and the event text as filled for a request |
| Memory, on for every character until the owner turns it off: its notebook and its memories (title, summary, cues) | The turns a memory was written from, which of them are folded, and which memories this chat carries |
| Albums, on for every character until the owner turns them off: the finished pictures of its chats, what each shows, when it was painted, the memory it belongs to and the owner's caption | A picture's place in the chat, and a picture painted while the album is off |
| Cast sheets: the people each character's card names, their fixed details, what the player knows of them and how the card's greetings place them, read from the card | The cast register: who is in the story and how they stand, by reply, with the owner's corrections and removals |
| | [Figures](#figure): the bodies calculated from the cast sheet, until you leave their page |
| | Local and global macro variables, both scoped to this tab's chat |
| | Session's Reasoning, when it overrides the sampler preset's effort |
| | An AI-written card before Keep: its description, the card, a direction for new art, the image prompt and the candidate portraits |
| | An AI rework before Apply: the request, the proposed changes and the review |
| | New art for a saved character before Use as portrait: the direction, the image prompt and the candidate portraits |
| | The source and image prompts written for pictures of scenes, passages and the cast |

Navigation preserves the chat. Reload restores saved choices and starts a
fresh chat. Clear drops the conversation, draft, inspector, the chat's pictures
and cast. Kept pictures stay in the [album](#album).
Session’s reasoning override and separate editor drafts have their own
lifetimes. Replacing a chat with user content or leaving an unkept card
requires confirmation. On page exit Ephemera requests a browser warning.
A reply being written is also held in server memory for its tab, at most
five minutes after its connection was lost unless the operator changed
that, and never stored.
See [retention limits](PRINCIPLES.md#1-zero-retention) for external services,
browsers and operating systems.

## Saved data and native files

Character, lorebook, prompt-preset and sampler-preset files use the formats
`ephemera.character`, `ephemera.lorebook`, `ephemera.prompt-preset` and
`ephemera.sampler-preset`, respectively. Unsupported versions, wrong kinds and
mixed native/foreign envelopes are refused. A malformed native PNG packet never
falls through to foreign chunks.

Startup upgrades existing libraries in place and preserves their records,
links, portraits, notes and timestamps. If the upgrade cannot be saved,
startup stops. Wider legacy text remains readable and reducible, while new writes,
imports and exports keep public bounds. A blank event left after removing old
no-op instructions remains disabled as "No instructions", editable and deletable;
it cannot be enabled until valid instructions are supplied.

## Features

### Characters

- Import SillyTavern Character Card V2 and V3 from PNG (`ccv3` preferred over
  `chara`) and JSON, including embedded lorebooks. Recognized fields become
  native typed data; unknown extensions and transport metadata are discarded.
  Imports report what was kept, changed and left out. Character, lorebook and
  preset imports accept multiple files. They run one at a time and report each
  result. You can leave the screen or add more files while a batch runs.
  Lorebook keywords, entry names and tags past Ephemera's limits are left
  out or shortened rather than refusing the card, and the import says so.
- Create, edit, duplicate and delete characters. Fields are native:
  name, description, first message, alternate greetings, creator notes,
  tags, and the Character's Note (text sent in every chat at its depth and
  role, saved in the card). In the sheet, making an alternate the first message
  swaps the two. Removing an alternate offers Undo.
- A SillyTavern card's personality, scenario, example dialogue, system
  prompt and post-history instructions, and the same text in older saved
  cards, fold into the end of the description as tagged blocks
  (`<scenario>`, `<personality>`, `<example_dialogue>`, and the two prompts
  together in `<instructions>`); macros that read those fields resolve
  empty, as the fields did when empty.
  A SillyTavern card whose folded description passes the text limit is
  refused; older saved text past it is kept. While the description holds
  such blocks, the sheet names them under it and offers **Rework this
  card**, which opens AI Rework with the conversion request written in (a
  request the owner typed is kept). The button waits while the card is
  unsaved, a rework runs or the portrait changes, and while the
  description is past Rework's limit, when the notice asks to shorten it.
  The notice goes once the blocks are gone.
- Export a character as PNG to include its portrait, or as JSON for the card
  data alone. Both include the embedded lorebook and can be imported again.
  Linked books, memories, albums and cast sheets stay in the instance.
- Duplicating a character keeps its links to library lorebooks.
- Search across name, nickname, creator and tags. A card must have every
  selected tag. Sort by Recently edited (default), Name or Recent stories,
  which puts characters with a story first, the one played last on top. Tags
  ignore case on cards, in the gallery and in event scopes.
- Open Characters directly, from the empty chat or from Session. The
  portrait and full-width name form one **Chat** button with a visible cue.
  It reads **Continue** while memory is on and holds a story, and the caption
  is then the title of the story's latest memory. Otherwise the caption is
  the pitch, the first sentence of the creator notes as plain text in up to
  140 characters, or the tags without one. A first sentence that is only the
  character's name is passed over.
  Choosing the current character resumes its chat. Switching asks first if
  you have work to lose. **Edit** beside the caption opens the sheet. Cards
  with the same name also show the creator when known. Cards without art
  show the crescent on a book cover.
- Import, New and Create with AI stay in the header, below the full title
  on phones. An empty library also offers all three beside its illustration,
  with Import first. Search misses offer a way to clear the filter.
- The sheet groups portrait, name and tags. Open Card details for Nickname,
  Creator and Version. On phones, Sections, Link a lorebook and Details sit
  below the identity. Wide sheets have a sticky section index. Save a new
  character before adding a portrait. Use the menu beside New art to replace
  or remove one.
- A description made of the [creator's blocks](AUTHORING.md#a-saved-cards-description)
  opens on the sheet as titled prose, each section edited in place. Text
  shows the same description whole, with its tags. Any other description is
  one plain field.

### Create with AI

[Choose a card kind, brainstorm ideas, generate a card and keep it, with the first finished portrait or without one](AUTHORING.md#create-with-ai)

### AI Rework

[Request changes to a saved character and review each edit](AUTHORING.md#ai-rework)

### AI Rework for the whole collection

[Rework every card or just the filtered selection](AUTHORING.md#ai-rework-for-the-whole-collection)

### New art for a saved character

[Steer new art, generate candidates and replace a portrait as soon as one fits](AUTHORING.md#new-art-for-a-saved-character)

### Personas

- A new chat uses the character’s bound persona, then the optional default,
  then the current persona. The gallery identifies the default and offers
  Make default under other cards. On phones New sits below the full title.
- Select a card to edit its name, portrait and description. A missing
  portrait shows the persona’s initial. Replace and Remove appear directly.
  The sheet offers Undo after changing the default or moving a character
  from another persona.

### Lorebooks

- A library of lorebooks beside the ones embedded in cards: create,
  rename, edit, duplicate (the copy is linked to no character) and delete.
  The Lorebooks screen lists the library by name under its own heading,
  each book with its entries, how many are on, how its enabled entries go
  in and, beside them, the characters it is linked to; then the books in
  character cards, which open in their card's editor and can be copied to
  the library as books of their own; then Events. One Find across the
  column covers book and character names. On phones the full title sits
  above a labelled Import and New toolbar. Linked characters appear below the entry counts on phones and beside them on
  wider screens.
- Link a book to any number of characters, up to 8 books per character.
  A character's chats read its embedded book and its linked books together,
  in link order; deleting a book or a character removes its links. Links
  are made from either side: a book's editor says how many characters it
  is linked to, since an edit reaches all of them, and manages them; a
  character's sheet lists its linked books beside the one in its card,
  links one from the library or a new one, and unlinks one, which keeps
  the book in the library. Link a lorebook offers searchable Link and Unlink
  rows; one successful action closes the picker and names the result in
  place. New lorebook creates and links one without opening its editor.
- An entry goes in one of three ways, each with its own mark wherever the
  entry shows: always, on its keywords, or by chance with a percentage.
  The editor's entries lead the pane; scan depth, token budget and Chaining
  wait under Book settings, with their current values in its summary.
  An entry's Text comes before its activation controls, so writing comes first.
  Folded rows group Placement and order, Timing, Event pool, Chaining and
  Matching; each entry's order is also named in its list row's description.
  Matching names inherited scan depth as "Book's last N messages". Find
  entries searches titles, keywords and text. When a keyword can never match,
  the "to fix" filter shows the entries that need attention.
- Import SillyTavern World Info files or standalone card lorebooks and
  convert them to native data. Export and re-import Ephemera lorebook JSON.
  Reports say what was kept, changed and left out.

### Events

- Open Events from Lorebooks or chat. Both show the same list. On phones,
  More > Events opens a bottom sheet. More > New event starts a blank
  instruction or shows the limit. The collapsed Lorebooks row shows total
  and enabled counts.
- Keep up to 200 events, newest first. Each instruction accepts one line
  of up to 500 characters, with macros as in the Author’s Note. Under
  Advanced, set chance (0 to 100%, one decimal), cooldown (0 to 1,000
  replies) and scope (all cards, up to 100 named characters or matching
  tags). Defaults are enabled, all characters, 5% and ten quiet replies.
  An edited, open row shows save feedback. Failures offer recovery.
- Each new character reply rolls once per enabled, in-scope event off
  cooldown. One hit is chosen at random. A nonempty expanded instruction
  follows the latest turn as a system direction. The inspector labels it
  Event. It stays out of the story display and starts its cooldown.
- Swipes and regeneration roll again. Continue, Write for me, previews
  and chats without a character skip events. [World Info](#world-info)
  pools select lorebook entries independently.

### Memory

- Memory is on by default. Switch it off on the character sheet or Memory
  screen to stop reading and writing without erasing anything. **Forget
  everything** deletes memories, notebook and opening, restores folded turns
  in the open chat and leaves the switch unchanged. A different persona
  continues the story under its own name. A duplicate character starts
  without the original’s memories.

- The notebook tracks the situation, in-story time, relationships (one
  line per pair), facts, open threads and up to 32 recurring NPCs (1,600
  characters each). Edit a cast line as name, gender and optional fixed
  details. Unrecognized lines remain editable as text but cannot seed a
  chat. Seeding excludes the player and defers to the card. Invalid model
  cast edits leave valid notebook edits and summaries intact.
- A scene memory contains a title, prose summary with in-story time when
  known, and cues such as places, objects, people or events. The model
  should record only what changed, avoiding repetition of the notebook,
  card, persona and lorebooks.
- Memory also writes the next day’s opening. A Location line gives place
  and time. One present-tense sentence names and places the people together
  where the ending plausibly leaves them, without dialogue, new plot or
  action for `{{user}}`. The rules cover single characters, groups and
  scenarios.
- Memory asks the model to use `{{user}}` for the persona so a later chat can
  fill the active name. Ephemera also replaces eligible whole-name mentions
  and capitalized given names in the answer, protecting titles, articles,
  initials, other full names and names shared with the character. The
  chat prompt fills in the name of the persona in play before memories
  are recalled or measured, and nothing else in memory is filled.
- Once the unremembered part of a chat passes a size, after a reply, one
  model call writes a memory of the older turns and revises the notebook:
  it rewrites the situation and names only the lines it changes, drops or
  adds, every other line kept word for word, and your own edits made while
  it writes stay. In a small context window it
  is told how much room the notebook has. The newest turns stay out of
  it, so the scene in play is sent as it is. A backlog, from memory turned on
  late in a chat for example, is remembered in parts of at most twice the size.
  After a call that failed, the next automatic one waits for some more turns. Remembered turns stay in the model's history while the history fits the
  model's context and request limits. The oldest spans also fold when more
  than 40 are held or the request would exceed its turn or byte limit. Their
  summaries go before the retained history. The memories still waiting are
  never recalled. Up to four older memories whose cues match the latest
  turns are recalled into the chat near its end, those few memories share
  before those many do, and every memory marked
  Always in the prompt is as well, in story order. The notebook always
  goes in, right after the remembered turns while they are still sent, so
  it reads as where the story had come to there and the turns ahead of it
  stay in the provider's cache. This chat's memories, the earlier ones and
  the recalled ones go in while all of
  it fits 12% of the context in use, a quarter of that kept for recall, a
  memory too large for what is left skipped for smaller ones.
  When folded memories from this chat and memories from earlier
  chats together exceed the recap budget or number more than 40, the oldest half
  of the larger part can merge into a chapter. At least two must merge, and the newest two stay
  separate. A memory and a chapter
  that holds it are never recalled together. Once the episode and notebook are
  written, a failed chapter step leaves that success intact. Repeating the same
  kept attempt returns it without writing another episode, while it still exists.
- A new chat reads as the next scene of the same story. The character's
  memories from before it go in as what came before this chat, in story
  order, the newest that fit, for the whole chat. While the chat's beginning
  is still sent, the model is told that the chat is a new scene set
  some time later, the notebook's situation being where the last scene
  ended, unless its opening or the player picks up from there, and that
  everyone keeps what they
  remember and where they stand with each other, so an opening that
  reads as a first meeting of people who know each other is a reunion.
  Those that go in are not recalled as well; those left out for room may
  be. Once the chat has memories of its own, they go in after the story
  before it and keep their room first.
- With both memory and the opening setting enabled, a new chat starts
  with that opening, filling `{{user}}` for the active persona. The model
  continues the story on the following day. The greeting picker calls it
  **Your story so far**; swipe for the card’s own greetings. An empty
  opening leaves those greetings unchanged.
- Before that opening, **Previously** tells the latest memory’s title and
  summary and up to three open threads, beside the portrait where there is
  one. It folds to its title, starts folded on phones and in low windows,
  and belongs to the page: no message holds it and no request carries it.
- When ending a chat with memory on and unremembered turns, choose
  **Remember and clear** or **Remember and start new** to include all
  remaining turns, even the newest. Finish edits to those turns first.
  The dialog waits for pending replies and memory writes, shows progress
  and offers Try again on failure. You can also clear or start new without
  remembering, or choose Keep chatting.
- After Remember and clear, the start page says **The story rests here**:
  the character’s portrait, the title and summary of the memory the ending
  became, where the next chat opens, and **Continue with** the character. It
  stays until the next chat starts.
- In the chat, a seam marks where the remembered turns end: the latest
  memory's title on a hairline, how many turns are folded and how many
  are still sent. Remembered turns still sent stay in the thread,
  read-only; Show the folded turns brings the folded ones back, dimmed
  and read-only. Edit opens the latest memory; Forget deletes it and frees
  its turns, which return to the story when they were folded. The notebook
  and the next chat's opening go back to what they said before that memory,
  unless they were edited since; the dialog says which. The
  inspector says when a prompt folded memories, and a preview when it
  would. While a memory is being written, the seam shows its progress. A refusal
  leaves its turns editable. If the answer is lost, the affected turns stay
  read-only until a retry resolves the attempt or the chat is cleared. Later
  turns and the composer remain available. When memory is on, the Memory
  link appears in the chat header once the character's memory loads.
  Ephemera sends or writes no memory before then. On tablets and larger
  screens, a count appears beside Memory after the first remembered turn.
  Back returns you to the chat.
- The Memory screen names the character and shows the switch. On phones
  expand What memory keeps for details. The sheet uses this disclosure at
  every width, even before the first save. Edit notebook prose in place.
  Enter, blur or Done on touch saves it and shows feedback beside the edit.
  If another tab turns memory off, the notebook stays until edits are saved.
- Under **Next chat opens with**, Regenerate uses the notebook and newest
  memories to write and save a replacement with the memory model. Undo
  restores the previous opening. Memories appear newest first, grouped
  under chapters where applicable, by the name of the persona in play, with
  how many turns each covers and when it was written. Fields open to edit keep
  `{{user}}` as stored and a line says who it stands for. Open one to edit its title, summary,
  cues or Always in the prompt, or to delete it.
- **Remember now** bypasses the size threshold for this character’s open
  chat. At least one eligible turn must precede the protected recent turns.
  Finish any pending memory or open edit in that span first.
- A Sections menu appears for a visit that starts with memory on and at least
  one relationship, fact, open thread, cast line or memory. Eligibility stays
  fixed for that visit; turning memory off hides it. It sits below the heading
  on phones and before Remember now in wider headers. Choosing a section
  scrolls to and focuses its labelled group or the Memories heading, without
  entering an edit or changing navigation history.
- In **Settings > Memory & cast**, Open new chats where the story left off
  defaults on. Turn it off to start with the card greeting. The memory
  model defaults to the reply model. An unavailable effort falls back to
  the nearest lower supported level or the model default. The keeper and
  cast sheet use memory’s model and effort unless overridden.
- Remember every defaults to 6,000 estimated tokens (1,500 to 32,000).
  Keep recent turns defaults to four (1 to 20). Automatic recap budget uses
  available context in the memory model’s window. A number caps it.
- The opening leaves the card’s greetings and exports unchanged. The prompt
  inspector identifies each part of a memory message. See
  [what persists](#what-persists-and-what-vanishes).

### Album

- Every finished picture of a character's chats is kept in the character's
  album: scenes, passages, selfies and photos, and portraits of the cast.
  It is there after Clear, a reload and a restart. A picture stopped or
  failed is not. The album is on by default. **Keep pictures** on the
  character sheet or at the end of the album turns it off: new pictures
  then leave with their chat, and those in the album stay.
- Pictures keep the size they were painted at, as high-quality WebP. A
  1024 x 1536 picture takes about half a megabyte with its preview, an eighth
  of its PNG. The end of the album says how much room it takes.
- Open it from the character sheet, or from **More** in the chat once it holds
  a picture; Back returns there. Pages come newest first. Pictures painted in
  turns the character remembers stand under that memory, with its title and
  summary by the name of the persona in play. The others stand under their
  day, as do those of a memory you forget. With more than five pages, **Pages** goes
  to one directly.
- A picture opens over the whole window, lit by its own colours. On desktop
  the scene's words face it. On tablets and phones **Details** holds them.
  Swipe, use the arrow keys or the buttons to go through the whole album.
  Closing lays the picture back in its place on the page.
- Under **Caption**, write one line of up to 200 characters. It saves by
  itself and stands on the picture's page. **Download picture** saves the
  WebP as a file. **Delete** and **Delete all pictures** ask first and are final;
  a picture painted while you are asked stays.
- Deleting the character deletes its album. A duplicate starts with an empty
  one. Forget everything leaves the pictures and says so.

### Figure

- See a card's people as lifelike bodies in 3D: true to the card's age, height,
  weight, build, skin, face, eyes and hair, down to pores, brows and single
  strands. It is there for whoever wants it. Nothing of it loads before you
  open it from the character sheet, or from **More** in the chat, where Back
  returns.
- Subject and Multiple Subjects cards have figures, and so do cards that name no
  kind. A Scenario has none. A group stands side by side at true sizes, and each
  can be seen alone.
- A figure is built from the record the cast was [read into](#cast). If the card
  was never read, or changed since, the page offers to read it. Beside the
  picture stands every value the figure uses, with those the card leaves open
  marked as estimates.
- Drag to turn, scroll or pinch to come closer, and use the buttons for Front,
  Side, Back and Face. A still view sharpens over a few seconds.
- Figures stand bare by default; use **Bare / Clothed** in the studio bar to
  switch to plain training shorts, socks and (where a bust applies) a sports
  top. Tattoos and scars are not drawn.
- It is calculated in the browser and saved nowhere. It needs a browser with
  WebGPU, such as a current Chrome or Edge with graphics acceleration on. See
  [how a figure is made](FIGURE.md).

### Cast

- In Settings, under Memory & cast, **Cast updates** defaults to **Every
  reply**. **Every two replies** still reads the greeting and first reply
  right away. The keeper then reads ordinary replies in pairs to save
  calls, so the cast can lag by one reply. **Off** hides the panel and
  stops automatic sheet and keeper requests. The chat leaves cast details
  out of narration, pictures and memory updates. Notebook memory and
  manual sheet actions still work. Turning updates back on restores your
  corrections in this chat. Catching up on skipped replies can cost extra.
- The chat keeps a cast register: one entry per person in the story but
  the persona, men and women alike, each with a fixed record (age,
  ethnicity, skin, face, sexual experience, relationship, height, weight,
  build, hair, eyes, breasts, genitals, ass, personality, fetishes and
  taboos) and
  a state that follows the scene (present or away, outfit garment by
  garment, the clothes' state such as undone, pushed aside, wet or torn
  and where taken-off pieces lie, position, activity, mood, arousal,
  injuries, intoxication). A field holds up to 240 characters; the
  body's three, the outfit and the clothes' state hold up to 480. A part of
  the body is learned and changed on its own, so a first look at one says
  nothing of the others. The fixed anchor is the
  card or initial baseline. Evidence-backed developments can change current
  durable facts, and short voice and goals cues and a list of knowledge items
  carry continuity. Knowledge says who knows what: up to eight items of up to
  160 characters each. A new fact joins the list instead of replacing it, the
  same fact is not listed twice, the oldest leaves past eight, and a fact that
  was disproven or has ended is added as its correction.
  Owner corrections take precedence over developments and the baseline.
  An entry can also hold hidden state, under the state's field names: what
  the turns established of someone that the player cannot perceive, such as
  a concealed injury or object, arousal or intoxication that does not show,
  an unseen action, or a feeling they do not show. Only the narrator and the
  keeper read it. The roster, the record's fields, scene pictures, memory
  calls and cast sheets never carry it; the owner can look at it in the
  record's own folded section and end a field there, never edit one. A concealed fact (clothing, arousal, an injury,
  intoxication) ends when the keeper records that field in the visible
  state or reports that it no longer holds. So does a concealed action,
  which is over in a moment: a new shown activity ends it unless the keeper
  records it again with it. A concealed position or mood stands beside the
  shown one, a surface over what it hides: a new shown value leaves it, and
  it ends only when the keeper reports that it came out or no longer holds.
  When someone leaves the scene, where they stood and what they did unseen
  end with it; a concealed injury, feeling or other fact stays with them
  and returns when they do. Thoughts
  and motives stay with goals and knowledge.
  The sheet reader and the keeper leave unsupported details empty when
  extracting facts. In a Scenario, the keeper also invents NPC details under
  the role rules below. The keeper needs a quote from a single shown turn to
  add a development, continuity cue, discovery or hidden fact. Ending a hidden
  field needs no quote. Matching tolerates differences in typography and
  wording and does not establish that the keeper interpreted the passage
  correctly. By default, after each reply or
  Continue that completes, a keeper call reads the turns since its last
  answer in chronological batches, covering the entire gap before publishing
  a snapshot, and answers with what changed. Each call carries the whole record
  of everyone in the scene or named in its turns, and only the name, role and
  gender of everyone else. It also carries the lorebook entries that are
  constant or keyed by its turns (the greeting for the opening), chosen as
  for memory calls: by the lorebook's own activation without chance or timed
  effects, inside the lorebook budget. The keeper can use matching lore with or without a cast sheet. If expanding
  lore exceeds its work limit, the keeper continues without that lore. A person
  a lore entry describes takes fixed details from it once the turns bring them
  in, and nobody is added for a lore person the turns do not show. A catch-up
  appears only after all its batches succeed. Try again resumes compatible
  work. New replies wait their turn. Changes to helper context restart pending
  work when needed. Editing history or changing branch, character or persona
  cancels it. With nothing pending, changing context leaves a failure
  available for Try again. It fills empty baseline fields
  without rewriting set ones; developments are held separately. Every entry has
  a role, whatever the card's kind: a principal is a continuing figure (a subject
  of the card, a recurring relationship, someone with goals of their own), a
  minor is everyone else, and a minor becomes principal as the story establishes
  their importance. In a Scenario the keeper invents what a new NPC's record
  leaves open, by role: a principal receives one complete hidden canonical
  profile at introduction, a minor only their looks (age, ethnicity, skin, face,
  height, weight, build, hair, eyes). A minor's other fields hold what the turns
  show, and the keeper completes the record when it promotes them. A
  Scenario principal whose record still has empty fields, left partial at
  introduction or read so from the card, is completed too: while they are
  in the scene or named in the newest turns, the keeper's call names them
  and the empty fields and asks for them in that answer. A field the owner
  set to empty stays empty and is not asked for. Only facts
  grounded in what the player sees, is told or observes in conduct become public
  discoveries. A look recorded in the very words of the reply counts as seen. A
  look estimates: a height or weight shows as about so much until the story
  tells it, a cup size only once her breasts are bare, and her experience,
  fetishes and taboos never by looking, only by what is said or done. That a detail is not stated is never kept as one. Someone the keeper gives a state counts as present, so a
  person the story only speaks of stays away. A person who left the scene stays in the register as away. Each reply variant keeps its own
  snapshot: a swipe shows the cast as it stood after that variant, and
  editing or deleting history invalidates dependent snapshots, so catch-up
  starts from the last valid one. Deletion's Undo restores the snapshots.
- The narrator gets a selection from the register. People named in the
  latest turn and those present get priority. When space runs short,
  the selection can shrink or drop out without changing the roster.
  The narrator reads the fixed records in
  the preset's Cast block, after the description in the default preset (a
  preset without the block gets them at the same place, and the preset
  editor can add it back), and who is present and how as a "Cast now"
  message just before the latest turn. Every line names its fields ("hair:
  short black curls; eyes: dark brown hooded eyes"), so a value that holds
  commas stays one value. The Cast block holds a principal's whole record
  and, of a minor, the name, gender, age, build and hair. A minor's other
  details go with Cast now when present or named in the latest turns.
  Naming an absent person keeps them away. The baseline stays in the
  stable block so a provider can reuse it. Current durable overrides
  and continuity join the dynamic state message, each knowledge item as a
  pair of its own, and a present person's hidden state follows their state
  on a line labelled as hidden from the player. When the newest reply has
  no snapshot yet as a message is sent (the keeper is still reading it,
  failed on it, or the reply ended partial), the message says that the cast
  was recorded before the latest reply and that the latest turns win where
  they differ. The default preset does not ask the model to write a present
  block.
- A new chat seeds recurring NPCs from the enabled memory notebook, after
  reading the card's cast sheet. Card anchors win over remembered lines.
  Remembered people get fresh chat ids, minor roles and empty, absent state
  until the story places them. The register holds at most 40 people. When it
  is full and someone new arrives, a person the owner removed makes room
  first, so a removal never costs a live place. Otherwise the away minor who
  was in the scene longest
  ago is retired for them: never a principal, someone present, a person of
  the card's sheet, one the owner corrected, or one the newest
  turns concern. With no such entry the newcomer is not recorded. A retired
  person stays known to the chat, so a return restores their identity and
  fixed record, and nothing learned or changed since: what the chat knows
  of its people spans every branch, and more could bring another branch's
  future into the scene. A removed person who was retired stays removed.
  Seeds and sheets retire no one: they join only while there is
  room. Editing Cast lines, turning memory
  off or Forget everything replaces the notebook overlay; people already
  established in this chat remain. Overlay changes preserve narration and scene
  painting already in progress. The narrator reads remembered anchors
  through this corrected register alone, while memory and opening calls
  read the full notebook. A memory call may also read effective cast context
  from a snapshot at or before its span ends. That input has no scene ids or
  volatile state and is never copied directly into persistence; only the
  validated memory answer can become character data.
- Each character has a cast sheet, read once and kept until the card
  changes: the people its card describes (a
  Subject card's subject, a Multiple Subjects card's subjects; a Scenario has none,
  since its people are invented in play, unless an older card still
  describes some in full),
  read from the card alone by the cast model as soon as the card is saved
  for good: kept from Create with AI, imported on its own, or edited and its
  page left. Leaving the page of a card not read yet reads it too. Cards
  imported together, reworked as a collection or sent from another app wait
  for their first chat, so a library costs nothing until it is used. A card
  is read again once it or the instructions for reading it change. A reading
  with fewer people than the card's kind promises is asked for once more,
  and a card without a description is not read at all. Every chat with cast updates on
  starts with them in the cast. The sheet is character data, kept per
  user and encrypted, never part of an export, and deleted with its
  character. The character sheet's Cast section lists its people by name
  and age, with Read the cast now or Regenerate the cast. **Inspect saved
  details** shows each person's fixed facts and which ones the player knows,
  including any different impression. It flags gaps in ordinary starting
  knowledge and highlights possible omissions using words and measurements
  in the description while the sheet is current. The hints may refer to
  someone else. Inspection runs locally and never changes or regenerates the cast.
- The same reading says what the player knows as the story opens, so a
  record is useful from the first message. Someone the card has the player
  know already is listed at once, with their looks, their personality as they
  show it, and who they are to the player. A stranger's looks show once a
  scene has them in it, with an age as they look and a figure as their
  clothes shape it. What the card keeps from the player, such as a secret, a
  lie or a disguise, is left out or shown as the player takes it to be. What
  the story then reveals takes the place of what was known. Someone the player knows under
  another name or as someone else counts as a stranger. With memory on, what
  the player learned of someone in one chat is known in the next: the notebook
  keeps which details they know, or how they know them, of the people it
  remembers and of the card's own. It shows in the record once the story
  brings the person in. The rest of a remembered person's details appear as
  the story shows them. The last reply of a chat counts once the cast has read
  it: ending with a memory waits for a reading under way.
- **Picture** followed by her name, in someone’s record, paints a portrait of
  her from what the player knows of her: her looks, her temper, and what she
  last wore and how she last seemed. The chat, the card and the card’s
  portrait stay out of it, so it shows no more than the record does. It is a
  plain portrait from the chest up. Her face then stands beside her name in the
  roster, larger in the record and at the end of the chat’s pictures.
  Picture again replaces it once the new one is there. The album keeps each.
  The card’s own character has the
  card’s portrait instead.
- How a card's greeting opens the story is read from the card too, once for
  every chat that starts on it: who is there, what they wear and do. The
  first greeting is read with the card, an alternate the first time a chat
  shows it. A new chat on it starts with the cast in place and no call. In a
  Scenario the people a greeting brings in are invented once and stay the
  same in every chat. It is read again when the greeting, the lore it brings
  in or the sheet changes. A greeting with macros beyond the two names, one
  the player edited, and the memory's opening are read in their chat.
- The cast panel lists introduced women. Someone is introduced once a
  shown turn writes their name (the whole name, an earlier one, or a first
  name no one else in the cast shares), once the
  keeper quotes the turn that brings them to the player unnamed, or from the
  start when the card has the player know them. A gender the card leaves open is
  the keeper's to say. The ordinary record shows only what the player
  knew, discovered or corrected. Later discoveries can refine an approximation.
  While she stays dressed, her figure shows as her clothes
  suggest it, which a binder or padded bra can make misleading, until undressing
  reveals it. Under the portrait, up
  to five present, each with what she is doing and how she seems to feel where
  the column has room, else a line each with how she seems beside her name,
  then the rest and those away behind disclosures. A column too short for a
  single line runs the names on over two, then how many more;
  on phones beside a reply portrait, names and ages fit its column's height,
  each name over at most two lines, with the rest behind a roster action.
  Without that portrait, the band keeps names over at most two lines,
  then how many more. Men and others are kept for the narrator but not listed,
  and with no introduced woman the panel stays hidden, except while the
  card is read and, for a card that names people, until the keeper's first
  answer says who is listed. Present names carry
  a quiet underline that yields to the open-record mark. A name opens
  her record, beside the roster from tablet up and as a drawer on phones;
  the newest message's menu, and on phones a control in the header, open
  the whole roster. The record reads in sections under quiet headings,
  each shown only when it holds something: Now (Last seen once she is
  away) leads with what she is doing, then her mood, outfit, clothing
  state, position and the rest of her state; then Looks, Intimate and
  Character. Intimate has a row for breasts, sex, ass, sexual experience,
  fetishes and taboos, and says so while nothing is known yet. Looks and
  Intimate fold. Intimate opens by itself in an intimate scene or when the
  newest reply showed something of her body; once the owner folds or unfolds
  either, it stays so in every record of the chat. Pressing a value edits it in
  place, its pencil showing under the pointer or the keyboard's focus; Enter or
  leaving the field saves, Done does the same on touch,
  and Escape cancels without closing the record. On touch the record is text
  to read and scroll until Correct details is pressed. Looks includes editable
  ages even when the heading shows one. More details offers missing fixed
  details and empty visible scene fields. Each saved edit shows feedback
  there and keeps the
  owner's correction for this chat, a fixed field for the whole chat and
  a state field until the keeper next answers. On phones the whole roster
  opens with present people's records, and away people's
  records folded under their names; from two people up, a row of their names
  above goes to each. Revert
  takes a corrected field back to what was recorded. **Hidden from you**
  opens only by choice after a spoiler warning. It shows undiscovered fixed
  facts and facts that say more than the player's impression, not the same
  fact in other words. An undiscovered
  value opens for correction with the current fact filled in. Saving a change
  makes that correction visible in this chat. Where a player impression
  exists, edit it in the ordinary record. Hidden scene details stay read only
  with End under each. When the owner ends one for this chat, the narrator
  and the keeper
  read the field no longer, and the record says Ended where it stood, with
  Undo, until the cast next updates. What a later turn establishes again
  is recorded again. Remove from cast
  leaves her out of the chat's cast, for the narrator and the keeper too,
  and the roster says she was removed, with Undo, until the cast next
  updates or the panel is used. While the keeper works, "Updating…" stands
  beside "Cast" and one light passes along a hairline under it, and the
  record surface's header carries both while open. Beside a phone reply
  portrait, one reserved line holds the status or removal message and one
  action row holds roster access, Try again and Undo as needed. Names fill
  the remaining height, so feedback does not move the prose below. While a
  reply streams, that line can say "As of the previous reply" when the
  displayed roster is known to come from an earlier shown reply's snapshot;
  card-only or uncertain mixtures get no freshness caption. The
  other phone band shows only the light, so its names hold still; the
  header's cast control stays still. Under reduced motion the words alone
  say it, the band's included. A failure says so, with Try again, even before
  anyone is listed, and the fields the newest update changed wash briefly.

### Presets

- Prompt presets: main prompt, post-history instructions, order and
  on/off state of each prompt block, role, in-chat depth and insertion order,
  generation-type triggers, and up to 128 custom blocks.
  Every source block, including examples, lorebooks and cast anchors, accepts
  an optional template with `{{content}}` where its text goes. Empty means
  bare text; a nonempty template without that placeholder cannot be saved.
  Empty sources send nothing. Continue and Write for me have separate action
  instructions; empty action text sends no extra instruction.
- The prompt preset sheet keeps a formatting key: each mark the chat draws
  in a reply (narration, speech, actions, thoughts, the four highlight
  tones and quoted lines), written as a block would ask for it and drawn
  as the chat shows it. On wide screens it stays beside the blocks, as the
  character sheet's index does; elsewhere it follows them, with the examples
  folded under Show the marks and the help line always visible.
- The default preset has four instruction blocks. They cover the game
  master's role, NPC behavior, physical consequences and reply format.
  Outcomes follow from the scene without plot armor. The narrator treats the
  player's quoted words as speech and asterisked text as action. The card's
  kind guides play. NPCs act on their own knowledge and motives. Trust and
  attraction must be earned. Relationships and grievances persist, and
  characters start as strangers unless the story establishes otherwise.
  Replies begin with a Location line and distinguish narration, speech, action
  and thought. Speech reflects each character's voice in the story's language
  unless the player requests another. A lorebook keyed only to a translated
  phrase may need another keyword. The `<persona>` block identifies the
  player's character and treats its description as fact. With the default
  preset, put an out-of-character request in double parentheses, such as
  `((recap the scene))`.
- Sampler presets: model, max output tokens, temperature, top-p,
  frequency and presence penalty, seed, reasoning effort (Model default, Off, or Minimal through Maximum, as
  offered) where the model supports it. An effort the reply's
  model does not offer goes as the nearest lower level it offers, never
  Off, or as the model's default when it offers nothing lower; the preset
  keeps its own, and the sheet, Session and the inspector say what is sent. Session's Reasoning
  can override the effort in the open tab. The context window is
  the model's own, not a preset value; Settings can cap it per model. Each
  sampler parameter keeps its label and value on one row, with a slider
  below where offered and save feedback under the whole parameter.
- Import SillyTavern Chat Completion preset JSON as native prompt and sampler
  presets, with recognized instructions converted into blocks, source templates
  and actions. The report names approximations and discarded settings. Valid
  unused prompt-library entries become disabled blocks.
- Export and re-import prompt and sampler presets independently as Ephemera
  JSON files. Native imports create only the exported kind and keep its name. Prompt
  presets retain their Author's Note, actions and source templates. Sampler
  presets retain their model and sampling values. Exports wait for pending
  edits to save; a conflict or an oversized readable legacy item is explained
  inline. On phones, Import, New sampler and New prompt share a toolbar.
- Characters, personas and presets autosave. When another tab saved the
  same one first, the save is refused and the sheet offers Reload or Keep
  mine. Authoring fields show their own Saved feedback, which stays while
  another field is edited; lasting saves and failures are reported in place.

### Chat

- One writing area groups the message, Write for me, and Send or Stop.
  The field says Write to and the character’s name, or Write the first line
  and then Write your reply without a character. The labelled Persona and
  Sampler controls share a row underneath and use Session’s choices.
  In a character chat, a fine line lights up beneath your draft as you type.
- **Session** docks beside the story when it fits at a readable width and
  opens as a sheet otherwise. It lists Character, Persona, Sampler preset,
  Reasoning, Prompt preset, Model and, with an image backend, Image model.
  Explanations fold away. Model and reasoning mismatches stay visible.
  Remove character starts a chat without one after the usual confirmation.
- Sampler choices show their model and settings. Choosing one applies its
  model if specified. Reasoning defaults to Preset’s effort. Override it
  for replies, Continue and Write for me in this tab. Reloading or choosing
  a sampler in either place clears the override. Image model selects the
  same saved workflow as Describe’s Workflow for portraits and scene pictures.
- The header’s **More** holds Prompt, with the next prompt’s size against
  the window, and Clear chat, and on phones Events and New event too. On
  narrow phones, look for the folded page for Memory, the three dots for
  More and the sliders for Session in a character chat. Cast keeps its label.
  The navigation button carries the mark and a menu cue. Its sheet also
  offers the theme switch and Appearance.
- Start from a character's greeting; swipe between alternate greetings.
  If a required character, persona or preset cannot load, the greeting
  waits with **Try again**.
  Starting a new chat with a fine pointer attempts Message focus once after
  navigation, without scrolling. Existing focus, open surfaces, sign-in or
  model blockers and ongoing generation take precedence; an ineligible
  attempt is discarded. Resuming a chat and touch navigation do not request
  this focus. Existing focus restoration remains independent.
- New reply, Continue, Picture and More sit under the latest reply, with
  their words where the row has room and a mark of their own where it does not.
- Stop interrupts streaming. New reply adds an alternate. More > Replace
  this reply replaces the displayed one. Previous and Next appear at two
  alternates. Stepping past the last can generate another. Swiping holds
  the turn’s height until the new text is laid out.
- Continue extends a reply without repeating it. It keeps existing edits
  literal and expands macros in new text only. Send needs a nonblank draft.
  Write for me needs an empty draft and an available model. Edit or send
  the result in the composer.
- Edit or delete an unlocked message, delete it with everything after it,
  or remove the displayed alternate of the latest reply when another
  remains. Undo restores a deletion.
- Deletion and Undo preserve reading intent: a view following the newest
  text stays at the tail; a view reading history returns to the restored
  turn's position, unless the owner has moved elsewhere meanwhile. Undo
  returns keyboard focus to that turn's More control when Undo held focus.
  Latest appears only when newer content lies below the viewport. Reaching
  the bottom by scrolling hides it without restarting automatic following.
- Author's Note owned by the prompt preset: text, an on/off switch,
  placement in the chat at a depth or after the main prompt, role and
  frequency, sent at its frequency for every character while on. The
  default preset ships a behavioral reminder about NPC agency and the limits
  of each person's knowledge.
- Collapsible reasoning display: reasoning the model writes inline (in tags
  such as `<think>`) read out of the reply when the prompt preset says so,
  shown open or closed by default, editable, optionally sent back with the
  latest replies; the thinking time of models that hide their reasoning.
- Replies render Markdown, a single newline as a line break, with
  typographic quotes, dashes and ellipses. Four highlight tones,
  `:rose[words]`, `:sage[words]`, `:iris[words]` and the subdued
  `:mist[words]`, give a preset a shorthand to ask the model to mark parts
  of a reply; the default preset marks sexual actions. The cast panel
  uses the same tones for the keywords in each woman's record: fetishes in
  rose, taboos in iris, personality in sage. What is written as prose there
  stays plain.
- A character's reply reads as four distinct voices, loudest first: spoken
  lines in quotation marks, actions in `*asterisks*`, thoughts in
  `:thought[words]` and unmarked narration. A line's cue, such as
  `Kate (25):`, names its speaker as a play script does: the name in the
  reading sans, a step smaller and quieter than the turn's nameplate, so
  several speakers in one scene read apart at a glance, and the age as a
  quiet aside. A present
  block, from a preset that still asks for one, opens each woman's line
  with her name, upright and semibold in ink. A reply or greeting that
  opens with a Location line shows it as `> Location:` set apart by an
  empty line, even when the model wrote it without the quote mark or the
  empty line; the stored text is unchanged.
- The latest reply carries the character's portrait. When a reply starts,
  stars glint around the portrait. On phones, a crescent moon and stars
  sit beside the portrait until Cast needs the space. Reduced motion keeps
  the stars still. On desktop the portrait stays beside a long reply
  while it scrolls past. The Cast under it shows names alone, and as many
  as fit, when the page is too low for more, so the portrait stays whole. Until the first cast update nobody is called away.
  Atmosphere, off by default, colours the room after the portrait. While the model writes, a light travels around the floating
  portrait on larger screens or along the nameplate on phones and when
  there is no portrait. The portrait and Cast move to a new reply as
  soon as it starts, in a band above it on phones, without replaying
  their entrance. The header title yields whenever the character's nameplate
  is visible in the story, including before it sticks. Replacing a portrait
  keeps the old image until the new one decodes; an image that cannot load
  shows a quiet unavailable face.
- **Picture this scene**: with a character and a saved ComfyUI address,
  Picture sits beside Continue under the latest reply, under a greeting and
  under your own newest line while no reply follows it. It paints one
  2:3 picture when a prompt model and a live turn are available. It waits
  while a reply or another picture is being generated.
  The prompt model (the image prompt model from Settings, else the chat's,
  taken at the press and kept for Paint it again) writes an image prompt from the card, the looks and
  state of the people present as the cast register has them (each field
  under its name, as the narrator reads them), and the
  chat's latest turns (up to 40 turns and about 6,000 tokens), and ComfyUI paints
  it with the workflow last chosen for portraits, in a capture fitted to the era
  the card and the chat give. It is always a POV shot, the scene as the
  persona sees it from where the chat has them. A hand may enter the
  frame when they reach for something. They never appear as a separate
  person. The picture shows only the people they can see from there,
  drawn from the Subject card's character, the Multiple Subjects card's
  people present in the scene, or the person a Scenario focuses on.
  If a closed door blocks the view or the persona is on a voice call,
  the picture shows their side and skips the face reference. For
  Subject and Multiple Subjects cards, the stored portrait goes to the prompt
  model when image support is confirmed or unreported, and on Atelier's
  private worker (an optional hardened ComfyUI backend Ephemera supports),
  when the chosen server workflow has a reference graph the worker can run,
  its top third goes to that graph as the face to keep. For a single
  Subject the prompt writer also carries through established facial
  structure and proportions unless the story changes them. Operators can
  enable [SAM3 face detection](CREATION.md#image-workflows) for H3
  Subject scenes. The private worker then sees the whole portrait to help
  frame the face, hair and shoulders. Scenario cards use
  text alone. One picture per press. On desktop it develops inside the
  portrait’s frame, with its stage and Stop at the frame’s foot, and stays
  beside the reply it shows when the next reply takes the portrait back. On
  tablets and phones, and after a line of your own, it follows the turn: one
  row while it is painted, then the picture, never taller than the visible
  story. Select a picture to see it large. Several pictures of one reply step
  with Previous picture and Next picture on desktop and follow one another
  elsewhere. A try that failed or was stopped says why in place, with Paint
  it again and Hide; asking again takes its place.
  A picture belongs to the alternate it was painted from. It shows with that
  text alone, leaves when the alternate is deleted and returns with Undo. A
  Replace that succeeds takes the old text’s pictures with it. A picture is
  never sent to the text model. In the chat it lives in the open tab only:
  Clear, a reload, leaving the page or deleting the message it follows
  takes it from there. The [album](#album) has it already.
- **Picture this passage**: select words in a reply, and a button beside the
  selection pictures what they tell instead of the end of the story. The
  prompt model reads the story up to that reply, with the passage quoted
  apart, and the picture stands beside the reply it is from. It follows the
  rules of Picture this scene and is offered while that is.
- **Pictures**: any picture opens large and steps through all of the chat’s
  with Previous picture, Next picture or the arrow keys, in the order of the
  story, the portraits of the cast last. The viewer says that a picture is in
  the album and leads there, or that it is not in the album. Clear and a new
  chat say which of them stay. More lists them as
  **Pictures in this chat** with their number once there is one, and the
  character’s **Album** with its own.
- **Develop this photo**: when the newest reply, or your line it answers,
  mentions a selfie, a photo or a picture someone takes, sends or shows, a
  button under that reply offers to develop it, named for a selfie or a
  photo. It uses the same settings and chat limits as Picture this scene.
  The latest photo described sets the pose, clothes, place and framing.
  A photo only asked for is taken as the chat asks. A group photo can show
  the card’s subjects who appear in it. The persona stays out of frame.
  If the photo would show only the persona or someone excluded from the
  frame, the app requests the current POV scene instead.
  The photo follows the turn in the chat on every screen and never takes the
  portrait’s place; the [album](#album) keeps it like any other picture.
  The button arrives once the reply is written, gives way to
  the picture and returns if you hide that picture. The next message about
  something else takes it away. Finding the words happens in the tab, in
  English and for a few words other languages share, and sends nothing
  before the press.
- With an empty draft, Left and Right swipe the latest reply unless a
  focused control owns the arrows. Ctrl+Enter or Command+Enter regenerates.
  Alt+Enter continues. From an empty composer, Up edits the last message and
  Ctrl+Up or Command+Up edits your last one, if that turn can be edited.
  Ctrl+period or Command+period toggles Session. In the composer, Escape stops
  generation. In a message edit, Ctrl+Enter or Command+Enter saves and Escape
  cancels.
- The context meter appears at 75% of the window and stays visible down to
  70%. It shows Full whenever history has been trimmed. The inspector shows
  the prompt estimate even when the meter is hidden.
- A content refusal ends a cloud request immediately. Local models can
  retry up to five times within the same deadline. A new attempt replaces
  any text and reasoning from the previous one. If the provider filters
  the final reply, its footer says so. You can still read text that came
  through, but Continue, memory and later prompts skip that reply.
- A reply cut off at the output limit says so, even if reasoning used all
  the space. You can continue it. An empty or refused Continue or Replace
  leaves the original reply and its ending intact. A partial continuation
  leaves the cast snapshot stale until a complete reply can be processed.
- A reply survives a lost connection. Switch apps or lock your phone
  while it is written: the server keeps writing it, for up to five
  minutes with no tab reading, and the tab picks it up where it stopped
  when you come back. While it reconnects in view, the reply says so.
- A failed reply explains what happened beside Try again. If a reply
  cannot be picked up again, the partial reply stays visible and Ephemera
  waits for you to retry. A reply you stop says Stopped.
- Prompt inspector: the prompt sent and the provider's reported input,
  output, cached and reasoning token counts when available. For the same
  model, the preview marks where it first differs from this tab's last prompt.
  Actual cache use comes from the provider's receipt. It
  names the Cast block and the Cast state line. Usage expands into this
  request's attempts and this tab's session totals by purpose. These include
  narration, cast, memory, openings, scene and cover prompts, cards,
  brainstorming and rework. Repairs and retries count as separate model
  attempts. Image generation is excluded. Failed or aborted calls may
  have used tokens. Missing counters stay unknown.
  Cached tokens appear only when reported, including an explicitly reported
  zero. Counts are not prices. The tab retains at most 512 records and each
  server request or job at most 128, with a notice when accounting truncates.
  Clear, reload and `pagehide` drop the records. Without attempt receipts,
  attempt counts are unknown.
- Clear closes the chat and its character. It skips confirmation only if the
  chat is empty or has just its untouched greeting, with no draft, open edit,
  pending Undo or scene picture.

### Prompting

- Ordered prompt blocks, depth placements and history for Chat Completion models.
- Macros: `{{char}}`, `{{user}}` (the chosen persona's name, or "User"
  without one), `{{time}}`, `{{date}}`, `{{weekday}}`, `{{isotime}}`,
  `{{isodate}}`, `{{datetimeformat::YYYY-MM-DD}}` (browser timezone),
  `{{random::sun::rain}}`, `{{pick::sun::rain}}` (stable within a chat) and
  `{{roll::d20}}`. Random draws uniformly from its choices. Pick stays the
  same for the same chat seed, source text and position.
  Nested and scoped macros, whitespace, conditional branches, local/global
  variable functions and shorthand operators, indexed object/array values,
  card and history fields, runtime limits, reasoning delimiters, UTC offsets
  and relative time differences are handled by the same bounded evaluator.
  Both variable namespaces disappear with the chat; "global" does not mean
  shared between tabs or saved on the server.
  If filling a model reply exceeds the macro limits, a notice explains
  why its text stays literal, and its partial variable changes are discarded.
- History is trimmed in blocks of about one eighth of the prompt budget. A
  stable starting point helps providers reuse a cached prefix. If no block
  fits, Ephemera trims individual messages within the newest block.
- When supported and enabled, chat generations send an affinity ID to help the
  provider reuse its cache. A new chat or Clear gets a new ID. Previews send
  none.

### Models

- Ephemera lists visible models from the configured provider's models
  endpoint. Pick a model per preset or in Session. See
  [Model providers](../README.md#model-providers). The app's text-model pickers
  find a model by typing part of its ID, and accept a whole ID the provider
  does not list. A picker shows up to 200 matches. Type more of the ID to narrow
  the list. A typed ID can contain up to 200 characters. While the first list
  loads or if it fails, you can still type an ID. A failed initial load offers
  Try again. A failed refresh keeps the last list.
- The model catalog can report a context window, output limit, reasoning
  levels, image support and structured response formats. A reported output
  limit caps AI tools and any explicit reply length in your sampler.
  The saved preset keeps your original value. The app hides the reasoning
  control when the catalog rules it out. Until support is known, the
  control stays available and says so. Chat, memory, cast, AI Rework and
  cards created from an image require a
  known context window. If the catalog omits it, enter it in Settings > Model
  setup > Context. Create with AI and Brainstorm check fit when the window is
  known. Writing an image prompt can also proceed without one. Every place that refuses for that reason links to that model's
  window field, and a model picker in Settings notes it under the choice.
- In an empty chat with no character, the writing desk appears beside the
  first steps or above them on narrow screens. **Choose a model to begin**
  offers Browse models. Once chosen, the model name replaces the picker
  without shifting the invitation. Write directly or choose a character.
  Under **Pick up a story**, up to three characters whose memory holds a
  story wait with the title of their latest memory, the one played last
  first; one press continues with that character.
  With an empty library, Create a character opens the gallery.
- Elsewhere a missing model puts the picker above the composer. If the
  chosen model has no known window, use Set a context window or switch
  models there. Enter in a blocked message focuses the first available
  remedy. A usable choice returns focus to the message and keeps the
  draft. The cast waits for a usable model before reading the card.
- Settings also hold a context limit per model, 131,072 tokens unless set
  there. The context in use, which sets the token budget, is the smaller
  of the model's window and its limit.
- Prompt post-processing per model, off unless set in Settings, for models
  whose chat template needs it: merge consecutive roles, one leading system
  message (semi-strict), strict alternation, or a single user message.

### World Info

Embedded and linked lorebooks support these entry settings.

- secondary keys with AND ANY, AND ALL, NOT ANY and NOT ALL;
- recursion: entries bring in entries their text mentions, with the
  non-recursable, prevent further recursion and delay until recursion
  flags, within the scan's work bound;
- positions before or after the character, first or last in the example
  dialogue (the preset's Example dialogue block, which carries only these
  entries), above or below the Author's Note, in the
  chat at a depth with a role; imported outlet entries become disabled text;
- timed effects (sticky, cooldown, delay), whose state lives only in the
  open tab like the rest of the chat;
- trigger chance: an entry that has one is rolled once per request when it
  would go in (always on, a keyword match or a recursive match), and a lost
  roll keeps it out of that request; an entry held by a sticky effect stays
  in without a roll, and an always-on entry with a chance works as a random
  event;
- event pools: of the entries of one pool
  that would go in, at most one is sent per request, a prioritized one with
  the highest order or else one drawn by weight, before its chance and the
  budget; an entry held by a sticky effect keeps its pool, and a pool taken
  once stays taken for the request, also in recursive passes. An entry
  joins up to eight pools, and one name across a character's lorebooks is
  one pool;
- per-entry scan depth, Match case and whole-word overrides;
- budget admission: entries staying in first, direct
  matches before recursed ones, highest orders first.

The lorebook editor exposes the supported settings. The inspector counts
entries by outcome and lists up to 200 per outcome with their reasons. When
several books are read, each listed entry identifies its book and opens it in
the editor. Unsupported imported
settings, including group scoring, automation ids, vector matching, character
filters and unknown metadata, are omitted and named in the import report.
Keys are matched against the chat and, with
recursion, the text of entries already sent; card fields, the persona and
notes are not scanned.

### Settings

On phones, choose a category from the list and use Back to return. Larger
screens keep an index beside the category. Links can open a section directly,
such as `/settings?section=memory`. Most changes save immediately. Failures
appear above the open category.

| Category | Controls |
|---|---|
| Appearance | Theme, palette and optional portrait tint (Atmosphere, off by default) |
| Chat | Default persona, reply model and reasoning display |
| Model setup | Context windows, limits and post-processing per model |
| Memory & cast | [Memory and cast models, effort and timing](#memory) |
| Pictures | Image prompt model, ComfyUI address and workflows |
| What is kept | Saved data and temporary chat content |

**Appearance** shows each palette as a landscape by day and night. Choose
among six built-ins (Tokyo Night by default) or create up to three custom
palettes. Edits preview immediately and persist on Save palette. Desktop
keeps a sample beside the fields. Smaller screens offer Preview and a compact
sample. The sample uses the chat’s names, prose and player messages. The
full preview includes inactive reply actions and composer.

### Prompt and lorebook behavior

- **Macro side effects**: only explicit chat actions commit variable changes.
  Greetings and user text are filled when created; model output is filled
  for display on receipt and its raw text again when a later generation uses
  it as history. Previews run on copies. Background prompt recounts never
  advance variables.
- **Lorebook scan depth, budget and recursion**: Ephemera reads a book's
  own scan depth, token budget and recursive scanning, which its lorebook
  screen edits. There are no global World Info settings: a book that
  sets no depth or budget uses the last 2
  messages and a quarter of the context, and entries bring in other entries
  only when the book turns recursion on.
- **Several lorebooks for one character**: a character's books (the one
  in its card, then its linked library books in
  link order) are read together under each book's own settings: an entry
  uses its own book's scan depth, and only entries of books with recursion
  on bring in, or are brought in by, other entries. The books share one
  budget, the largest any of them allows. One request reads at most 10,000
  entries across the books and reports the rest unscanned.
- **Event pools**: if a pool winner fails its chance, placement or budget
  check, its place stays empty for the request.
- **Highlights in lorebook scans**: keys match a message without its
  highlight markup (`:rose[` and its `]`), so a key such as "Rose" or
  "Mist" fires on the story, not on the tone names.
- **Lorebook Match case and whole words**: plain keywords ignore case by
  default. Whole words is on by default for single-word keys. Keys that
  contain whitespace match as phrases without a word-boundary check. Each
  entry can override case and whole-word matching.
- **A prompt that cannot fit**: if the fixed content and newest turn cannot fit
  after reserving room for the reply, Ephemera explains why and sends nothing.

### Non-goals

- Saving, exporting, importing or backing up chat transcripts or restorable
  chat sessions.
- Extensions, plugins, scripting and slash commands.
- Text Completion backends, image generation beyond card portraits and
  scene pictures, TTS and STT.
- Uploading pictures to an album or sharing one.
- Support outside [current Chromium on desktop and Android](ARCHITECTURE.md#browser-baseline).

## Done means

Users can import their cards and chat. The [retention matrix](ARCHITECTURE.md#retention-matrix)
must pass for tested paths. Operators verify their own [deployed services](ARCHITECTURE.md#deployment-checks)
separately. An uninspected hop remains unverified.

# Authoring characters

## Create with AI

- In Characters, choose **Create with AI**. Describe the card in up to
  20,000 characters and pick the persona `{{user}}` should represent.
  The saved reply model is selected by default, otherwise the first listed
  model if available. Choose another model or an offered reasoning effort
  to override its default. Pick one of three kinds.

  - Subject: one person. The card's description holds one block named
    after them (`<mara_voss>`), with their background, appearance,
    personality and way of speaking
    (`<backgroundstory>`, `<appearance>`, `<personality>`, `<vocabulary>`),
    within about 5,500 tokens. Each block holds only what shapes how
    they act, talk and react, in as few words as that takes: people in
    their life outside the card are short unnamed lines unless the owner
    names them, and no secrets, goals or conflicts are invented that the
    owner did not ask for. The way of speaking says how the voice is
    spelled, since play is text alone: an accent or dialect as it sounds,
    a speech impediment the owner gives them, a non-native speaker's
    mispronunciations and grammar mistakes. Speech holds no words from
    another language beyond those the owner asks for; an origin shows
    only in how the character pronounces and builds the story's language.
  - Multiple Subjects: two or three people, one such block each.
  - A Subject or Multiple Subjects description holds the people alone,
    never a current place, time or scene: only the opening sets where
    and when play begins, so the place can change while the people stay
    the same. How each person dresses is a general style or habit, such
    as practical workwear or always a leather jacket, never one outfit
    or a list of garments.
  - Scenario: a bare, open-ended frame to step into, in four blocks:
    `<Roleplay>` (the premise, `{{user}}`'s role and at most three broad
    pressures), `<Setting>` (the world's outline, or only what departs
    from a franchise's canon), `<People>` (who lives there in general
    terms, their looks first) and `<Tone>`, within about 10,000 tokens.
    It holds no fixed characters: no named or individual people,
    profiles, cast or role list, since the narrator invents every
    person, place and event as play needs them, and its pressures belong
    to factions and institutions. A franchise the owner names is used by
    name, the canon figures the premise needs, any real person named and
    any person the owner explicitly asks for only as one line each in
    `<Setting>`. Explicit requests override the writing defaults. The parser requires a
    name, description, opening and the blocks for the chosen kind. The
    Location line is a writing instruction.
  - A Subject card calls its person `{{char}}`. A Multiple Subjects card
    names each person. A Scenario describes groups, with the Setting
    exceptions above.
  - The text the model reads is terse notation, the most detail in the
    fewest tokens: fragments and `label: value` lines, no filler, word
    limits as ceilings. Only the opening, the pitch, quoted speech and the
    `<Tone>` sample are full sentences.
- Create with AI opens in Describe for a Subject. Change offers the three
  kinds as equals side by side, each with its title and one sentence.
  Model and its recovery message stay visible. Reasoning, persona and
  configured portrait choices sit in a disclosure, initially folded on
  phones and open on larger layouts. Its folded summary names the active
  choices; the owner's toggle lasts for that Describe visit, including
  resizing, and resets on a new arrival. Portrait availability sits beside
  Create. When the saved workflow has no resolved name, its control and folded
  summary distinguish a list still loading (Listing workflows…), a failed list
  (Workflows not listed), and a successful list without that choice
  (Workflow not found).
  Brainstorm is reachable from Describe and from a quieter row below the
  kinds, and turns a mood or a few words
  into ideas: the model reads the request as one of the three kinds and
  writes ten ideas of it, each a one-line pitch with a brief behind it,
  filling in row by row as they arrive. Stop keeps what arrived. Another
  kind brings ten of that kind; feedback such as "keep 3 and 7, make the
  rest darker" brings a fresh ten that repeats the ideas it keeps, with
  the last three lists and what was said about each as context. Picking
  an idea opens Describe of its kind with the brief as the description,
  editable; Back to ideas returns to the list and remembers the edit. A
  short list, a failure or a request of no clear kind says so, and a
  failed round leaves the list before it. Going back to the tiles keeps
  the session, unsent text included. The action above the settled list and
  the one below its feedback both say New ideas when feedback is empty,
  or Send adjustment when it is filled. Options holds Edit request,
  Start over and Adjust ideas.
- The card fills in as the model writes, and Stop ends it. The model is asked for a Location line, a blank line and a short opening:
  where the subjects are and how they appear, or one sensory detail for a
  Scenario. Ephemera normalizes a recognized Location line. A browser-created
  card can have a longer opening or an empty pitch. The model's pitch, when
  present, becomes its tagline. The card has no alternate greetings and gets
  one tag from its kind. A block over its token cap is reported and kept
  intact.
- While the model thinks before writing, the screen says so, and nothing
  of its reasoning is shown. After a completed but structurally incomplete draft, Ephemera retries once
  if the correction fits the model's window and announces the retry. When a card still ends incomplete, the screen names what is
  wrong: sections missing or unfinished, or blocks out of shape. A
  card cut off at the model's output ceiling, one the provider's filter
  stopped and a description too long for the model's context window each
  say so, with what to try instead.
- With a ComfyUI address in Settings, the model writes an image prompt from
  the card (the image prompt model from Settings, when one is set), worded for the image model family of the workflow
  chosen beside the model (MOSS Image, MiniMax H3 Image,
  Ideogram 4.6 or General for any other), and ComfyUI paints a batch of four portraits
  (2:3, 1024 x 1536) with it, one at a time for a model that paints one
  picture per run, such as MiniMax H3 Image; the owner's own imported workflows are offered
  first, under Yours, then every workflow the server has (the built-in
  ones and any its workflows directory adds), each with its family, and the
  choice is kept for the next card. The showcase offers it again under New
  art, folded into Options with the model that writes the image prompt and
  its reasoning effort, the folded line naming all three (the card's until
  others are chosen, kept for the session; the Settings image prompt model,
  when set, in place of the card's model), so the art changes without writing
  the card again. A direction of a sentence or two typed under the four
  portraits, up to 2,000 characters, such as a place, time of day, outfit,
  framing, style or era, steers the next image prompt: the model follows it
  before the card's notes, the portrait, the chosen look and the prompt's own
  rules, all but its exposure, breast sizes, length and wording, and off a
  Scenario poster its available light; Enter paints with it, and it stays
  until the card is dropped. A Subject's portrait defaults to one person in a
  single frame. Its Composition choice, before creation and under New art,
  also offers a Diptych of two tall panels: the same subject a few seconds
  apart, standing, facing the camera on the left and turned around, looking
  back over her shoulder, on the right. The Diptych keeps to her looks: an
  ordinary subject in a private place (the card's Location when someone would
  undress there, otherwise her own bedroom or bathroom), at most two garments,
  and nothing from her job or story. Composition survives Rewrite, Discard or
  back to Describe, and visits to Settings in the same tab; clearing the
  session or choosing another kind resets it to regular.
  Image descriptions end with a line asking for realistic anatomy and
  natural skin. A scene with nobody in sight omits that line.
  The image prompt asks for an amateur capture in available light, without
  flash or staged lighting. An art direction can change the place and the
  time of day, and with them the light found there, but adds no lighting
  of its own; scene pictures keep to the place's own light in the same
  way. Only a Scenario's movie poster has dramatic film light, which its
  art direction may change. Its Look, for Subject and Multiple
  Subjects before creation and under New art, is Auto by default: the
  model fits the capture to the card, an amateur snapshot unless the card
  calls for another, a mirror selfie for someone whose life is posting
  themself, black and white film for the 1900s to the 1940s, 35mm colour
  film for the 1950s to the 1990s, or an early digital snapshot for
  the 2000s. A cover shows someone who could be met in everyday life: an
  earlier era becomes the 1900s, an invented world the present day, and a
  person who is not human a human, each unless the owner's art direction
  asks to keep the era, the world or the kind; scene pictures and AI Rework
  still take that person's kind from the card, not the cover. Choosing one
  outright names the capture only; the card keeps its own era within those
  limits. Look survives Rewrite, Discard, back to Describe and a
  change between Subject and Multiple Subjects; clearing the session or
  choosing Scenario resets it to Auto.
  Every subject on a regular or group cover, a Scenario's unnamed subjects
  included, poses by her dominant personality trait that a picture can
  show: the image prompt names her pose and where she is in the place in
  words. With MOSS Image and Ideogram 4.6 the image prompt also describes
  the place in a few sentences: its surfaces, and the furniture and
  ordinary things such a place holds, with nothing added to what a person
  wears, holds or uses. The other families name the place in one short
  phrase. With MOSS Image, a group cover, a Diptych and a Scenario poster
  also give each person, and the poster's title, a fixed part of the
  frame. A Diptych subject stands relaxed in both panels, her temperament in
  her face and one small gesture. A state the card's notes or the art
  direction give, such as drunk or exhausted, leads over the temperament on every
  cover, shown in visible cues and at most one prop that carries it. A scene picture
  does the same wherever the chat leaves the pose open. Multiple Subjects get one group
  portrait, and a Scenario a movie poster: unnamed subjects of its world,
  three unless the owner's art direction asks for another number, where
  its story begins, under the card's title in poster lettering, a
  film still of the story's era, in black and white before the 1950s. The showcase presents the card with its
  art: pick one of the four, ask for new art, rewrite the card or discard
  it. Each portrait shows as soon as it is finished and can be chosen while
  the rest are made: the first is chosen, later ones move no choice, and
  quiet places hold their room. The first portrait of new art replaces the
  batch before it. While art develops, the screen names the stage (checking
  ComfyUI, writing the image prompt, the queue, sampling with its step count,
  receiving them), says who it waits for after a silence, and Stop
  ends it. A run that fails or is stopped keeps what arrived and says how
  many of the four that is; with none, the portraits before it stay. A
  failure says why. Without an address, or when the art fails, the
  card can be kept without a portrait. Settings shows whether ComfyUI answers and, for
  each workflow, whether it can paint now, with missing requirements under
  What is missing.
- Settings > Pictures lists the workflows: the owner's own under Yours,
  then the server's, each with its family, its status in words (Ready,
  Checking, Missing requirements, Unavailable, No address or Couldn't check).
  The chosen one says Selected followed by the same readiness status. When it cannot
  paint, its reason appears below.
  No address means no picture server address is saved. A failed check replaces
  earlier reasons, remedies and missing requirements. The selected row explains
  the failure using the current sign-in state, unless the list notice already
  gives that cause. Background rechecks retain the previous presentation while
  cached data exists, including a previous failure, until the check settles.
  Add the address or Edit the address goes to the address field when that
  is the remedy; missing requirements offer Choose another. Import takes a ComfyUI workflow file, saved
  from ComfyUI or exported as API, chosen or dropped on the section on
  tablet and desktop; a saved one needs ComfyUI to answer, since its nodes
  are read from it. An owner keeps up to 24. The import panel shows where
  Ephemera fills the prompt, the size and count, the seed and the image
  output, asks which node to use where the file leaves one open, and says
  what the owner's ComfyUI lacks before the mapping. Each file's first answer
  brings the heading and answer into view once, unless
  the owner has already scrolled or moved focus elsewhere. A panel already
  in view stays in place. A fully resolved mapping
  without selectable alternatives folds under "Ephemera fills these four places".
  On phones, "All found in this file" sits below that label; on larger layouts
  it sits beside it. Choices and mapping problems stay open. Changes and omissions wait under Import
  details and the nodes a refusal concerns under a disclosure; it
  saves the workflow under a name and a family (MOSS, MiniMax H3,
  Ideogram 4.6 or General for any other model). Choose Ideogram 4.6 for
  workflows that take a structured JSON caption with a separate description
  for each person. Closing an unsaved import asks whether to
  discard it. If you choose another file during mapping, you can replace the
  current import or keep working on it. Ephemera replaces the source prompt,
  fits the output to the requested size and converts supported image savers
  into outputs that return the picture. It drops unused outputs and refuses a
  graph that still needs a prohibited node.
  Each of the owner's workflows can be renamed, given another family,
  replaced with a new file or deleted; deleting the one in use returns
  portraits to the server's default. A workflow whose node the server later
  stops allowing stays listed, reads Missing requirements once ComfyUI
  answers, and cannot paint.
- Keep saves an ordinary character with the chosen portrait, ready to chat
  with or edit in its sheet. It does not wait for the four: with a portrait
  in hand it saves the chosen one and ends the rest of the run. While
  portraits are being made and none has arrived, the action reads Keep
  without portrait, in a quieter outline, and saves the card alone. If only
  the portrait fails to save, the card is kept and the portrait can be tried
  again. Without a portrait, the card's text leads, with a quiet No portrait
  line and Set up pictures when pictures are off; Keep still names the kind of
  card being kept. Keep returns to the gallery. More > Keep and edit saves the
  card and opens its sheet.
- The description survives Discard and a visit to Settings; a reload,
  closing the tab or Keep clears it. A brainstorm's request, the feedback
  on its ideas and the ideas themselves, unsent text included, live the
  same way: Discard keeps them, while leaving the screen, a reload or
  closing the tab drops them for good. A picked idea's brief becomes the
  description and follows its rule.
- From [Atelier](https://github.com/SneakyShadyLurker/atelier-studio), an optional image generation service Ephemera supports, a
  generated image can be turned into a Subject, Multiple
  Subjects or Scenario card in one click (Subject unless Atelier asks for
  another), tagged with its kind: the image is the description, its prompt
  the notes, an optional direction from the owner steers who the characters
  are, the saved
  model writes it at its default effort, and the card is kept on arrival
  with the image as its portrait. The clothing in the image is one outfit,
  so the description takes only the style of dress it suggests.

## A saved card's description

- On the character sheet a description in the creator's layout reads as
  titled prose without its tags: Background, Appearance, Personality and
  Voice for a person, under each person's name when there are several, or
  a Scenario's Roleplay, Setting, People and Tone. A part the card lacks
  is not shown. Every section is edited in place and grows with its text.
- **Sections** and **Text** switch between that view and the whole
  description with its tags. Sections comes first; the choice lasts while
  the sheet is open. Both edit the one description, which saves, reports
  conflicts and counts toward its character limit as a whole. An edit in a
  section leaves every character outside that section as it was.
- Sections need a description that is nothing but those blocks: no text
  around them, no block twice, unclosed, with attributes or inside another
  part, and at most 20 people. Anything else, blocks folded in from an
  older card format included, shows as Text alone.
- Other markup in a section is plain text. Typing one of the layout's own
  tags into a section shows the whole description as Text with the caret in
  place and says so; nothing typed is lost. Once the blocks stand again the
  choice returns, and Text stays until Sections is chosen.
- While an AI Rework works or is under review the description shows as
  Text with its changes marked. Sections return afterwards.

## AI Rework

- From a saved character's sheet, AI Rework in the header opens a popover on
  tablet and desktop or a bottom drawer on phones. Phones also offer AI Rework
  under More actions. The owner writes what should change, picks a model
  (the saved one by default), its reasoning effort and the persona `{{user}}`
  is. Reasoning offers the model's supported levels and starts at Model
  default; an unsupported choice falls back to the nearest lower level the
  model offers, or to that default when it offers nothing lower. The choice
  stays in tab memory until leaving the sheet, a reload or `pagehide`.
  On phones, Chat and AI Rework share a labelled toolbar below the title,
  leaving room for the character's name and More actions above.
- The model receives the card's fields as the sheet shows them (name,
  description, first message, alternate greetings, creator notes, tags
  and the Character's Note), the embedded lorebook, the
  persona and, under "Include portrait", the stored portrait. The switch is
  on for a model whose catalog entry says it reads images, off and disabled
  for one that reads text only, and off but available when the catalog does
  not say. A model with no known context window, or a card too large for
  it, is refused before the model is called, and the composer reopens
  saying why.
- Unless the request limits it, such as "change only the age" or "keep
  her vague", the model also goes through the whole card: it
  fixes inconsistencies, deepens flat or generic characters into
  believable people without adding secrets, goals or named people the
  card lacks, adds what the card's layout lacks and moves misplaced
  material. Foreign words and phrases in what a character says, or is
  told to say, become the card's language, the origin carried by the
  accent, mispronunciations and grammar mistakes its way of speaking
  spells out. The rule is about how speech is written, never about the
  story: which languages a character speaks there, and who understands
  them, stay facts, and a direction to write lines in another language
  keeps that and asks for the lines in the card's language. Proper names, written text nobody says and a phrase a
  lorebook keyword matches stay word for word. Spelled
  accents, impediments and non-native grammar are never corrected as
  errors. On a subject card, a side character named only in the
  description, and not by the request, becomes a
  short unnamed line; what the card already establishes stays. A scenario card ends up with no fixed characters: each named
  one becomes the faction or kind of people they stand for, in general
  terms, their name, profile and personal hooks dropped, a lorebook entry
  about them rewritten about that group, and a franchise's canon figures
  and the people its <Setting> already holds stay as one line each. A
  converted scenario card is also trimmed to its frame: location tours,
  daily life, role lists, plot hooks, narrator instructions and style
  samples leave its description. A card already in its layout keeps what
  it holds beyond the layout's defaults, such as secrets, deadlines, an
  outfit or a longer opening, unless the request asks to trim it. Rework uses the creator's terse notation and preserves established facts,
  subject to the Scenario cuts above. For a card outside the creator's
  layouts, it replaces the description in full. Blocks folded in from an
  older card format (`<scenario>`, `<personality>`, `<example_dialogue>`,
  `<instructions>`) convert into the layout and leave the description:
  the starting situation becomes each subject's current circumstances in
  `<backgroundstory>`, the relationship with `{{user}}` included, or a
  scenario card's `<Roleplay>`; example dialogue shapes the manner of
  speech and its sample phrases, the exchanges themselves dropped; model
  directives such as format, length or staying in character are dropped,
  since the prompt preset carries them, and the summary says so. The
  first message takes the creator's opening shape for its layout, and
  alternate greetings keep their form. What a longer first message set up
  moves into each subject's current circumstances in `<backgroundstory>`,
  the relationship with `{{user}}` included, but for the place and time
  and where the subjects are and how, or on a scenario card into where
  `{{user}}` starts in `<Roleplay>`. On a subject
  card the place and time play begins in stay in the opening alone: the
  description loses any it holds. A set outfit or list of garments in a
  character's lasting text (description, the
  Character's Note and lorebook entries) becomes the general style or
  habit of dress it shows, a phrase a lorebook keyword matches kept word
  for word as a habit within it, while what someone
  wears in an opening's scene stays; an attached portrait's clothing never
  enters the card. A single subject
  is called `{{char}}` in the card's text, everyone else by name. Speech
  it writes sounds like the character talking, not prose.
- Proposals appear inline beside the passages they change as the model writes,
  with a reason and Reject or Restore. Long removals and unchanged passages
  fold. Reject keeps the original text. A rejected insertion folds away.
  Reduced motion makes tint changes instant while keeping the fold fade.
  Changed lorebook entries appear above their summary, and new entries are
  accepted or rejected whole. The review bar counts accepted and rejected
  changes. Next starts at the first change, Previous at the last. Unmatched
  changes are listed separately, open by default if none could be placed. Stop
  keeps partial results for review. Discard drops them and Apply saves the
  accepted changes.
- While the model works and under review the fields are read-only, and
  Chat, Duplicate, Delete, the portrait picker, New art, Open lorebook, the linked
  lorebooks' links and Add alternate wait; Export stays available. Every change starts accepted.
  The header says Card unchanged in place of Saved until the review ends;
  an unfinished save or save failure still shows its own status.
- Apply writes only the accepted changes through the sheet's normal save.
  Undo stays on offer until Done, another rework or leaving the sheet; it
  restores the fields Apply wrote, except any the owner typed in since,
  which it names.
- The request survives Discard and closing the composer while the sheet is
  shown; Apply, leaving the sheet, a reload or closing the tab clears it.

## AI Rework for the whole collection

- The Characters gallery offers **AI Rework** once the collection holds at least one
  character: in the header after Create with AI on tablet and desktop,
  beside Filter and order on phones. It opens its own screen, which says
  there is nothing to rework when the collection is empty. The owner
  writes one request ("Write every height in centimetres"), picks a model
  and its reasoning as the sheet's composer offers them, and starts the
  run with "Rework N characters".
- Without a search or tag filter in the gallery the run reads every
  character. With one, the screen offers All and Shown, Shown chosen, each
  with its count. The run lists its characters in name order; where names
  repeat, each row adds its creator.
- Each character gets a model call of its own, three at a time, on the
  card as it is stored at that moment, without a persona or the portrait.
  This call asks for only the edits the request names: each one as small
  as it can be, carried through every place in the card and its lorebook
  it makes wrong, and nothing else, the card keeping its layout. Where the
  request does not apply to a card, it asks for no change and a summary
  that says so.
- Each row shows its status as answers arrive, out of order or not, without
  moving: Waiting, Reading, the number of changes, No changes suggested,
  or why it failed (too long for the model, deleted, provider busy, cut
  off and the like). A failure on one card leaves the others running. If the app's sign-in
  expires, the queue pauses and resumes after sign-in. A filter shows
  All, Changed, Unchanged and Failed with their counts, and moves to
  Changed once the run ends with a changed card, unless the owner already chose a filter or
  opened a row. Results arriving never move focus or the scroll position.
- A row with something to show opens to the model's summary, Reject all
  changes (Restore all changes once rejected) and each changed field as
  the sheet's review shows it, Reject and Restore included; changes that
  could not be matched wait behind "N changes won't apply". Every change
  starts accepted, and opening rows is optional. The bar under the list
  counts the changes to apply and the rejected ones, and offers Discard
  and Apply.
- Stop ends the calls under way and keeps what each card received;
  "Rework remaining N" reads the unread cards and sends the stopped, cut
  and failed ones again with the same request, replacing what they held.
  A card that cannot succeed as it is (deleted, too long for the model,
  no change matched) is left out. If neither the catalog nor Settings supplies a context window, every model
  call is refused. The screen links to that model's window field.
- Apply first checks every card as selected. When a selection would leave a
  field empty or too long, nothing is saved: the first such card opens,
  naming the field. Otherwise Apply saves each card's accepted changes in
  turn, "Saving K of M", and the bar then says how many changes it saved
  in how many characters. A card edited elsewhere after the run read it
  is skipped and left as it is ("Edited since, skipped"); a card that
  could not be reached offers Try again. Undo restores each saved card,
  except one edited since Apply, which it leaves and names. Done returns
  to the gallery.
- The request and review live in this tab. Discard and Edit request keep the
  request. Apply clears it. Leaving during a run or review asks first, leaving
  during a save waits for it, and leaving drops the run. A reload or closing
  the tab drops the run.

## New art for a saved character

- A saved character's sheet offers **New art** under its portrait. It opens
  a studio, a dialog on tablet and desktop and a drawer on phones, that
  paints four portraits as Create with AI does, from the card as the sheet
  shows it. Nothing paints until New art is pressed, and until a candidate
  arrives the frame shows the current portrait, when there is one. The form
  starts with the direction, room for a sentence or two; Kind, Match current
  portrait, Composition and Look follow, and Options folds Workflow, Prompt
  model and Reasoning under a line naming the current ones. Without a ComfyUI
  address the studio says portraits are off and links to Settings.
- Kind sets the framing: a Subject portrait, a Group photo or a Scenario
  still, preset from the card's Subject, Multiple Subjects or Scenario tag
  and Subject without one. Subject offers Regular (one frame, the default)
  or Diptych (front and rear) in a session-only Composition choice. Subject
  and Group photo offer the same Look as Create with AI, session-only and
  reset by Scenario still.
  A card in the format Create with AI writes gives
  the same art source as there. Any other card gives its bounded
  description and its opening's Location line, or the opening's first
  sentences when it has none.
- With a stored portrait, **Match current portrait** shows it to the model
  that writes the image prompt, which takes the people's looks from it and
  the rest from the card. The switch follows the model as "Include
  portrait" does in AI Rework. The prompt model starts as the image prompt
  model from Settings, else the saved one; it, its effort, the workflow
  and a direction work as under New art in Create with AI.
- Candidates show as they finish, as in Create with AI. From the first one,
  **Use as portrait** replaces the stored portrait with the chosen one
  through the portrait upload and ends the rest of the run; the studio
  closes and the sheet shows it. A failed upload stays in the studio with
  Retry save. New art stays beside it for another batch. Close stops a paint
  in flight and keeps the candidates until the sheet is left.

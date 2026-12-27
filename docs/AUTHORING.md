# Authoring characters

This guide covers creating cards with AI, editing structured descriptions,
reworking single cards or your whole collection, and generating new portraits.

- [Create with AI](#create-with-ai)
- [A saved card's description](#a-saved-cards-description)
- [AI Rework](#ai-rework)
- [AI Rework for the whole collection](#ai-rework-for-the-whole-collection)
- [New art for a saved character](#new-art-for-a-saved-character)

## Create with AI

Open Characters and choose Create with AI. Enter a description (up to 20,000
characters), pick which persona `{{user}}` represents, and choose a model
(defaults to your saved reply model, or the first listed model) and an
optional reasoning effort.

### Card kinds

Create with AI opens on Describe for a Subject card. Choose Change to switch
between the three kinds:

- Subject creates one person. The description contains one block named after
  them (such as `<mara_voss>`) with `<backgroundstory>`, `<appearance>`,
  `<personality>`, and `<vocabulary>` subsections, targeting up to about 5,500
  tokens. It keeps details concise and focused on what shapes how they act and
  speak: unnamed side people stay brief unless you name them, and the model
  does not invent unrequested secrets, goals, or conflicts. Speech notes
  describe how accents, impediments, or non-native patterns sound in text,
  sticking to the story's language unless you ask for foreign words. Refers to
  the character as `{{char}}`.
- Multiple Subjects creates two or three people, with one structured block
  each, referred to by name.
- Scenario creates an open-ended world frame with four blocks: `<Roleplay>`
  (premise, `{{user}}`'s role, and up to three broad pressures), `<Setting>`
  (world outline, or departures from franchise canon), `<People>` (general
  populations, looks first), and `<Tone>`, targeting up to about 10,000 tokens.
  Scenarios have no fixed character profiles (the narrator invents people and
  places as play needs them); any franchise canon figures, real people, or
  specific characters you request appear as one line each in `<Setting>`.

For Subject and Multiple Subjects cards, the description holds only the people,
not the starting location or time. Only the opening sets where and when the
story begins, so the same card works in any setting. Clothing notes describe a
general style or habit rather than one specific outfit.

Inside the card blocks, the model writes in terse notation (fragments and
`label: value` lines) to pack more detail into fewer tokens. Only the opening,
pitch, quoted speech samples, and the `<Tone>` sample use full sentences.
Explicit instructions in your prompt always override these defaults.

### Describe and Brainstorm

On Describe, the model picker and any recovery notice stay visible. Reasoning
effort, persona, and portrait options sit in a collapsible panel (collapsed by
default on phones, open on larger screens) whose summary shows your active
choices. Your open/closed toggle lasts for that Describe visit, including
across resizes, and resets on a new visit. When the saved workflow name is
unavailable, the selector distinguishes between still loading ("Listing
workflows…"), a failed lookup ("Workflows not listed"), and a missing workflow
("Workflow not found").

If you only have a mood or rough idea, open Brainstorm (from Describe or from
the row under the card-kind tiles):

- Enter a few words or a mood. The model classifies your prompt into one of the
  three kinds and streams ten ideas (each with a one-line pitch and an editable
  brief).
- Press Stop at any time to keep the ideas already received.
- Switch kinds for ten ideas of another type, or send feedback (for example,
  "keep 3 and 7, make the rest darker") to generate a fresh ten that repeats
  kept items, using up to the last three lists and notes as context.
- Pick any idea to load its brief into Describe for editing. Back to ideas
  returns to your list and remembers your edits.
- A short list, failure, or unclear request reports what happened without
  erasing the previous list. Returning to the card-kind tiles keeps your
  brainstorm session and unsent text.
- The primary action reads New ideas when the feedback field is empty and Send
  adjustment when it has text. Options holds Edit request, Start over, and
  Adjust ideas.

### Card generation and validation

The card streams live as the model writes, and Stop ends generation. The model
outputs a `Location:` line, a blank line, and a short opening (where the
subjects are and how they look, or a sensory opener for a Scenario). Ephemera
normalizes the `Location:` line, uses the model's pitch as the tagline when
present, adds no alternate greetings, and tags the card with its kind. Blocks
over their token cap are flagged rather than truncated.

While the model reasons, the screen shows a thinking indicator without exposing
raw reasoning text. If a completed draft is structurally incomplete, Ephemera
automatically retries once (if the correction fits the context window) and
announces the retry. If the result is still incomplete, cut off at the output
limit, filtered by the provider, or too large for the context window, the
screen explains what failed and what to try next.

### Portraits and art direction

Note on generated image prompts: Ephemera's built-in cover, scene, and photo
metaprompts always request explicit nudity with garments opened or displaced
so frontal views expose breasts and genitals and rear views expose buttocks,
even when the character or scene is clothed. Your art direction cannot
override this exposure rule.

When you have a ComfyUI server configured in Settings > Pictures, Ephemera
writes an image prompt from the card (using your Settings image prompt model,
or the card model if unset), worded for the selected workflow's image model
family (MOSS Image, MiniMax H3 Image, Ideogram 4.6, or General), and renders
four 2:3 portraits (1024 x 1536). Single-image workflows such as MiniMax H3
Image render the four portraits one at a time.

The workflow picker lists your imported workflows first under Yours, then all
server workflows (bundled plus any in `EPHEMERA_WORKFLOWS_DIR`), and remembers
your choice for future cards. The kept portrait remembers the workflow that
painted it, so [chat pictures](PRODUCT.md#chat-pictures) match it. On the result screen, New art folds Workflow,
Prompt model, and Reasoning into Options (showing all three in the collapsed
summary) so you can change art settings without rewriting the card.

Type a sentence or two (up to 2,000 characters) under the four portraits as an
art direction to steer place, time of day, clothing, framing, style, or era,
then press Enter. Your direction overrides the card's notes, portrait
reference, chosen look, and most prompt defaults (except exposure, breast-size
wording, length/format rules, and available-light rules on non-poster covers).
It stays until you drop the card.

Subject cards also offer a Composition toggle: Regular (one frame, default) or
Diptych (two tall side-by-side panels of the same person, facing forward on
the left and turned back over their shoulder on the right, in a private
setting with minimal clothing). Composition survives Rewrite, Discard,
returning to Describe, and Settings visits, and resets to Regular on session
clear or kind switch.

Subject and Multiple Subjects cards offer a Look picker that defaults to Auto,
matching the capture style to the card (amateur snapshot by default, mirror
selfie for someone who constantly posts selfies, black-and-white film for
1900s to 1940s, 35mm colour film for 1950s to 1990s, or early digital for
2000s). Covers aim for everyday realism: pre-1900s eras shift to the 1900s,
fantasy worlds to the present day, and non-human subjects to human appearance
unless your art direction asks otherwise (scene pictures and AI Rework still
follow the card's actual species and world). Choosing a specific look sets
only the camera style. Look survives Rewrite, Discard, returning to Describe,
and switching between Subject and Multiple Subjects, and resets to Auto on
session clear or Scenario.

Character covers use natural available light with no studio flash; Scenario
covers render as era-appropriate movie posters with dramatic film lighting
(black-and-white before the 1950s), three unnamed world subjects by default,
and the card title in poster lettering. Every subject's pose reflects their
dominant personality trait (or an explicit temporary state like exhausted or
drunk). MOSS Image and Ideogram 4.6 describe the environment in detail; MOSS
Image also assigns layout regions on group covers, diptychs, and posters. All
image prompts with visible people append a line asking for realistic anatomy
and natural skin.

Each portrait appears as soon as it finishes and can be selected while the
rest generate. The first finished portrait is selected automatically without
moving later choices. Progress displays the current stage (checking ComfyUI,
writing the prompt, queue position, sampling steps, downloading) and names who
it is waiting on during long pauses. Stopping or failing keeps any portraits
already received; if none arrived, the previous batch stays intact. Without
ComfyUI, or if art fails, you can still keep the card without a portrait.

### Managing ComfyUI workflows

In Settings > Pictures, workflows appear under Yours followed by server
workflows, each with its model family and live status (Ready, Checking,
Missing requirements, Unavailable, No address, or Couldn't check). When a
workflow cannot paint, the reason and missing nodes or models appear under
What is missing, with quick actions to edit the server address or choose
another workflow. Background rechecks keep previous cached status visible
until the check finishes.

To import a workflow (up to 24 per user):

1. Select or drag-and-drop a ComfyUI workflow JSON file (standard UI export or
   API export). Standard UI exports require a reachable ComfyUI server so
   Ephemera can read node definitions from `/object_info`.
2. Review where Ephemera maps the prompt, dimensions/count, seed, and image
   output. If all four places resolve unambiguously, they fold under "Ephemera
   fills these four places"; ambiguous choices or missing requirements stay
   open. Changes and skipped nodes appear under Import details.
3. Pick a name and image model family (MOSS, MiniMax H3, Ideogram 4.6, or
   General; pick Ideogram 4.6 for workflows expecting structured JSON
   captions) and save.

Ephemera strips the original prompt text, scales output to the requested size,
converts supported image savers or previews into in-memory WebSocket output,
drops unused outputs, and refuses graphs containing prohibited disk-writing
nodes. You can rename, change family, replace the file, or delete any personal
workflow. Deleting the active workflow falls back to the server default. If
the server later removes a node class from its allowlist, an existing personal
workflow stays listed as Missing requirements and cannot run.

### Keeping a card and session lifetime

Keep saves the card with the selected portrait, cancels any remaining
portraits in the batch, and returns to the gallery. While art is generating
and no portrait has arrived yet, the button reads Keep without portrait. If
only the portrait upload fails, the card stays saved and you can retry the
upload. More > Keep and edit saves the card and opens its sheet.

Your description survives Discard and visits to Settings; reload, tab close,
or Keep clears it. Brainstorm inputs, ideas, and feedback survive Discard but
clear when you leave Create with AI, reload, or close the tab.

Sending an image from [Atelier](https://github.com/SneakyShadyLurker/atelier-studio)
creates and saves a Subject (default), Multiple Subjects, or Scenario card
automatically, using the image as visual reference and portrait, its prompt as
notes, and any optional direction you supplied. The clothing in the image
informs only a general style of dress.

## A saved card's description

When a saved card uses the structured creator blocks, its character sheet
displays them as titled prose sections without XML tags: Background,
Appearance, Personality, and Voice (grouped under each person's name for
multi-subject cards), or Roleplay, Setting, People, and Tone for Scenarios.
Missing sections are hidden, and each section grows as you edit it in place.

Switch between Sections (default) and Text (the full raw description with
tags) while the sheet is open. Both edit the same underlying description,
share its character limit, and preserve surrounding text when editing one
section. Sections view requires clean blocks with no stray text around them,
no duplicate or nested tags, no tag attributes, and at most 20 people. Any
other format (including cards with legacy folded blocks) opens in Text view
only.

If you type one of the layout's own tags inside a section, the editor switches
to Text view at your cursor without losing what you typed. Once the tags are
valid again, the Sections toggle returns. While AI Rework is running or under
review, the description shows in Text view with inline diffs and returns to
Sections afterwards.

## AI Rework

Open AI Rework from a saved character's sheet header (a popover on tablet and
desktop, a bottom drawer or More actions item on phones). Describe what you
want changed, pick a model (defaults to your saved reply model), select a
reasoning effort, and pick the `{{user}}` persona. Unsupported reasoning
levels step down to the nearest lower supported level (or the model default).
Choices last until you leave the sheet, reload, or close the tab.

### What the model sees and rewrites

The model receives the card's current sheet fields (name, description, first
message, alternate greetings, creator notes, tags, and Character's Note), the
embedded lorebook, the chosen persona, and optionally the stored portrait
(Include portrait defaults on for vision-capable models, disabled for
text-only models, and off but toggleable when vision support is unknown). If
the model's context window is unknown or the card does not fit, Rework refuses
before calling the model and explains why.

Unless your request narrows the scope (such as "change only the age" or "keep
her vague"), Rework improves the whole card:

- Fixes inconsistencies and deepens generic descriptions without inventing
  unrequested secrets, goals, or named side characters.
- Converts foreign spoken phrases into the card's language (preserving
  accents, impediments, non-native grammar, proper names, unread written text,
  and lorebook keyword phrases, as well as which languages a character speaks
  in story terms).
- On Subject cards, shortens non-subject side characters who are named only in
  the description (unless your request names or protects them) into brief
  unnamed mentions, and converts Scenario cards so they have no fixed named
  characters (rewriting fixed NPCs into general factions or roles while
  keeping canon figures and existing `<Setting>` one-liners).
- Converts cards outside the creator format (including legacy SillyTavern
  folded blocks `<scenario>`, `<personality>`, `<example_dialogue>`,
  `<instructions>`) into the structured layout: starting setup moves to
  `<backgroundstory>` or `<Roleplay>`, example dialogue shapes `<vocabulary>`
  and is removed, and redundant model directives are dropped because prompt
  presets handle them.
- Moves long opening exposition into `<backgroundstory>` or `<Roleplay>` while
  keeping the starting time and place in the opening alone, converts fixed
  outfits in lasting fields into general dress habits (keeping opening-scene
  outfits and lorebook keyword phrases), and never copies clothing from the
  portrait.
- Uses `{{char}}` for a single subject and names for everyone else. Cards
  already in the structured layout keep extra elements (like secrets,
  deadlines, or longer openings) unless you ask to trim them.

### Reviewing and applying changes

Edits stream inline beside each field with a reason and Reject or Restore
buttons. Every suggestion starts accepted, and long removals or unchanged
passages collapse automatically. Changed lorebook entries appear above their
summary, new entries are accepted or rejected whole, and unmatched edits
appear in a separate list (open by default if none could be placed).

The review bar counts accepted and rejected edits and provides Previous and
Next navigation, Discard, and Apply. Stop keeps partial suggestions for
review. While running or under review, sheet fields are read-only and editing
actions wait (Export remains available), and the header shows Card unchanged
instead of Saved until the review finishes.

Apply writes only accepted edits through normal autosave. Undo stays available
until you click Done, start another rework, or leave the sheet, restoring
applied fields except any you manually edited since. Your rework prompt
survives Discard and closing the composer, and clears on Apply, leaving the
sheet, reload, or tab close.

## AI Rework for the whole collection

Once you have at least one character, open AI Rework from the Characters
gallery header (or beside Filter and order on phones).

1. Write one instruction (for example, "Write every height in centimetres"),
   pick a model and reasoning effort, and choose whether to target All
   characters or only the Shown filtered subset. Characters are listed
   alphabetically, with creator names shown for duplicates.
2. Ephemera runs one focused model call per character, up to three at a time,
   using each card's stored state (no persona or portrait). Unlike single-card
   rework, collection rework makes only the minimal edits your instruction
   asks for (plus any consistency updates those edits require) while keeping
   each card's existing format. Cards where the request does not apply return
   no changes.
3. Rows update in place as results arrive (Waiting, Reading, change count, No
   changes suggested, or failure reason) without moving focus or scroll
   position. A single card failure does not stop other cards, except provider
   busy, sign-out, or quota errors, which pause dispatching new calls while
   active calls finish (separate from an expired app sign-in, which pauses the
   queue and resumes automatically after renewal). Filter tabs (All, Changed,
   Unchanged, Failed) switch to Changed when finished only if at least one
   card changed and you have not already picked a filter or opened a row. Open
   any row to inspect diffs, reject individual edits, or use Reject all
   changes / Restore all changes.
4. Stop cancels in-flight calls and keeps finished results. Rework remaining
   retries unread, stopped, cut-off, or failed cards, skipping deleted,
   oversized, unmatchable, content-refused, invalid-card, invalid-request, and
   unknown-context-window cards. Those terminal exclusions stay out of Rework
   remaining for the rest of the run and need a new run after fixing the card
   or model setting. Before saving, Apply validates all selected edits;
   if any would leave a field empty or over limit, nothing is saved and that
   card opens. Valid edits save one by one, skipping any card modified
   elsewhere since it was read and offering Try again for network errors. Undo
   reverts all saved cards from that Apply run (skipping any edited after
   Apply), and Done returns to the gallery.

All collection rework state lives in tab memory. Discard and Edit request keep
your prompt; Apply clears it. Leaving during a run or review asks for
confirmation, leaving during save waits for saves to finish, and reload or tab
close drops the run.

## New art for a saved character

Click New art under the portrait on any saved character's sheet to open the
art studio (a dialog on tablet and desktop, a drawer on phones). Nothing
generates until you press New art, and the frame shows the current portrait
until new candidates arrive.

Enter an optional direction, then choose Kind (Subject portrait, Group photo,
or Scenario still, preselected from the card's kind tag), Match current
portrait (sends the stored portrait to the prompt writer for visual
consistency, following the same vision-model rules as AI Rework), Composition
(Regular or Diptych for Subject), and Look (same options as Create with AI,
reset by Scenario still). Options folds Workflow, Prompt model (defaults to
Settings' image prompt model, then saved reply model), and Reasoning.

Cards using the structured creator blocks produce the same art source as
Create with AI; other cards send up to 12,000 characters of description plus
the opening `Location:` line (or first sentences of the opening).

As soon as the first candidate finishes, Use as portrait uploads it to replace
the character's portrait, cancels the rest of the batch, and closes the
studio. A failed upload keeps candidates in place with Retry save. Closing the
studio stops active generation while keeping finished candidates until you
leave the sheet.

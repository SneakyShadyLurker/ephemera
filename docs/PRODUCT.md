# Product

Pick a [reply model](#models), then start typing or choose a
[character](#characters). Selecting a [persona](#personas) is optional. Your
library and settings are saved encrypted on the server; the [chat](#chat)
lasts only until you clear it, reload, or close the tab.

- Authoring: [Create with AI](AUTHORING.md#create-with-ai) · [AI Rework](AUTHORING.md#ai-rework) · [Collection rework](AUTHORING.md#ai-rework-for-the-whole-collection) · [New art](AUTHORING.md#new-art-for-a-saved-character)
- Story: [Memory](#memory) · [Album](#album) · [Figure](#figure) · [Cast](#cast) · [Events](#events) · [Lorebooks](#lorebooks)
- Controls: [Presets](#presets) · [Prompting](#prompting) · [World Info](#world-info) · [Settings](#settings)

## Access

A [local install](../README.md#get-started) serves one configured library to
your computer with no login screen. Multi-user installs sit behind a trusted
authentication proxy. Every admitted username matching
`^[a-z0-9][a-z0-9._-]{0,63}$` gets its own encrypted library on first visit.
Operators can configure a default starting reply model and optionally disable
the bundled starter character (Friday Abbams). Ephemera has no built-in
account management or cross-user library sharing.

If your proxy session expires while chatting, click Sign in to renew it in a
popup window without leaving the page. The chat tab keeps your messages and
unsaved edits, then retries pending work once if the same user signs back in.
A send waiting on renewal says "The reply hasn't started yet." If a different
user signs in, the tab clears its state and reloads for the new user.

## What persists and what vanishes

| Saved on the server (per user, encrypted) | Kept in your open tab between requests (transient) |
|---|---|
| Characters, their portraits (with the workflow, image model files, and model family that painted them), and embedded lorebooks | Messages, swipes, and edits |
| Personas | Unsent composer draft |
| Prompt presets (including Author's Note) and sampler presets | Assembled prompts and prompt inspector views |
| Library lorebooks and their character links | Model output, including reasoning |
| UI settings (theme, palette, up to three custom palettes, how characters appear in chat, Atmosphere, default models, last chosen character and persona, context limits, post-processing) | |
| Imported ComfyUI workflows (graph with `{{prompt}}` placeholder, name, image model family) | A workflow file being inspected before Save |
| Events (instruction, chance, cooldown, scope, on/off switch) | Lorebook timed effects (sticky, cooldown, delay state) |
| | Event firing history and expanded event text |
| Memory (on by default per character): notebook, opening, and scene memories (title, summary, cues) | Source turns behind a memory, fold state, and active chat memory list |
| Albums (on by default per character): finished chat pictures, kind, timestamp, linked memory, and captions | Where pictures sit in the thread, and any picture painted while the album is off |
| Cast sheets: fixed character details, starting player knowledge, and greeting readings derived from the card alone | Live cast register: who is in the scene, current state, hidden state, corrections, and removals |
| [Figure profiles](#figure): card readings, measurements, stable per-person variation, manual adjustments and applied face matches | [3D figures](#figure): story changes applied to the fit, meshes, hair and textures in tab memory (cleared on pagehide) |
| | Local and global macro variables (scoped to this tab's chat) |
| | Session Reasoning override (cleared on reload or picking a sampler preset, not on Clear) |
| | Session Image model choice for a character whose portrait Ephemera painted (cleared on reload or with a new portrait) |
| | Unkept AI card creation drafts, brainstorms, art directions, image prompts, and candidate portraits |
| | Unapplied AI Rework requests, diffs, and review state |
| | Unapplied New art directions, image prompts, and candidate portraits |
| | Prompts generated for scene pictures, passages, photos, and cast portraits |

Navigating to other screens preserves your active chat. Reloading or closing
the tab drops all transient tab state and restores saved settings. Clear drops
the conversation, draft, inspector, lorebook timed effects, event history,
macro variables, in-chat pictures, and cast (pictures already saved to the
character's [album](#album) stay in the album, and Session's Reasoning
override and open editor drafts keep their own lifetimes). Replacing a chat
with messages or leaving an unsaved AI card asks for confirmation, and closing
a non-empty tab triggers a browser leave warning.

While a reply is actively streaming, the server holds it in memory for up to
five minutes after a connection drop (configurable via `EPHEMERA_REPLY_HOLD_S`)
so mobile browsers that suspend in the background can reconnect without losing
the reply. Nothing is written to disk. See
[Zero retention](PRINCIPLES.md#1-zero-retention) for external service, browser,
and OS limits.

## Saved data and native files

Native exports use versioned JSON and PNG formats: `ephemera.character`,
`ephemera.lorebook`, `ephemera.prompt-preset`, and `ephemera.sampler-preset`.
Unsupported versions, mismatched file types, mixed native/foreign envelopes,
and malformed native PNG chunks are rejected instead of falling back to
foreign parsers.

At startup, Ephemera upgrades older libraries in place while preserving IDs,
links, portraits, notes, and timestamps. If an upgrade cannot be saved,
startup stops. Legacy fields that exceed current write bounds remain readable
so you can trim them, while new writes, imports, and exports enforce public
limits. An event left blank after legacy cleanup stays disabled as "No
instructions" until edited or deleted.

## Features

### Characters

Import SillyTavern Character Cards (V2 and V3 PNG, preferring `ccv3` over
`chara`, or JSON) with embedded lorebooks, plus native Ephemera character
files. You can queue multiple files at once; imports run one by one and report
what was kept, converted, shortened, or dropped (oversized keywords, entry
names, and tags are trimmed or skipped rather than rejecting the card). You
can leave the screen or add more files while a batch runs.

Character sheets hold native fields: name, description, first message,
alternate greetings (promoting an alternate swaps it with the first message;
removing one offers Undo), creator notes, tags, and Character's Note (sent in
every chat at its configured depth and role). Older SillyTavern fields
(personality, scenario, example dialogue, system prompt, and post-history
instructions) fold onto the end of the description as `<scenario>`,
`<personality>`, `<example_dialogue>`, and `<instructions>` blocks. Cards
containing these blocks show a Rework this card button on the sheet to convert
them into the native structured layout.

Export as PNG (card, portrait, and embedded lorebook) or JSON (card and
embedded lorebook). Linked library lorebooks, memories, albums, and cast
sheets stay on the server. Duplicating a character keeps its linked library
lorebooks.

Gallery search matches name, nickname, creator, and tags (case-insensitive;
selecting multiple tags requires all of them). Sort by Recently edited
(default), Name, or Recent stories (most recently played characters with
memory first). Clicking a character's portrait or name starts or continues a
chat (the badge reads Continue when memory holds a story, with the latest
memory title as the caption; otherwise the caption shows the pitch from
creator notes or tags). Click the pencil (Edit) button beside the caption to
open the character sheet.

The sheet groups portrait, name, and tags at the top, with Nickname, Creator,
and Version under Card details, plus a sticky section index on wide screens.
Save a new character before uploading a portrait. Cards built with
[structured creator blocks](AUTHORING.md#a-saved-cards-description) open in
Sections view for prose editing, with a Text toggle to edit raw tags.

### Create with AI

See [Create with AI](AUTHORING.md#create-with-ai) for card kinds,
brainstorming, portrait batches, and ComfyUI workflow imports.

### AI Rework

See [AI Rework](AUTHORING.md#ai-rework) for reviewing inline edit proposals on
a saved character.

### AI Rework for the whole collection

See [Collection rework](AUTHORING.md#ai-rework-for-the-whole-collection) for
applying one instruction across your whole library or filtered selection.

### New art for a saved character

See [New art for a saved character](AUTHORING.md#new-art-for-a-saved-character)
for generating and selecting a replacement portrait from the character sheet.

### Personas

New chats pick the character's bound persona first, then your default persona,
then whichever persona you used last. The Personas gallery marks your default
persona and offers Make default on other cards. Select any persona to edit its
name, portrait, and description. Changing the default or moving a character
from another persona offers Undo.

### Lorebooks

Manage standalone library lorebooks beside embedded character lorebooks:
create, rename, edit, duplicate (duplicates start unlinked), and delete. The
Lorebooks screen lists library books (with entry counts and linked
characters), then character-embedded books (which can be copied into the
library), then Events. One search bar filters book and character names.

Link up to 8 library lorebooks per character from either the book editor or
the character sheet. Chats evaluate the embedded book followed by linked books
in link order. Deleting a book or character removes its links; unlinking keeps
the book in the library.

Entries activate always, on keywords, or by chance (percentage). The editor
leads with entry text and folds placement, order, timing, event pools,
chaining (recursion), and matching rules below. Book-wide scan depth, token
budget, and chaining live under Book settings. Search filters entry titles,
keywords, and text; a "to fix" filter highlights entries whose regex or
keywords can never match. Import SillyTavern World Info JSON or standalone
card lorebooks, and export native Ephemera lorebook JSON.

### Events

Open Events from Lorebooks or from the chat header (More > Events on phones).
Store up to 200 events (newest first), each a single-line instruction up to
500 characters supporting the same macros as Author's Note. Under Advanced,
configure trigger chance (0 to 100%, one decimal; default 5%), cooldown (0 to
1,000 replies; default 10), and scope (all cards, up to 100 specific
characters, or matching tags).

On each new character reply (including swipes and regenerations, but not
Continue, Write for me, previews, or characterless chats), every enabled
in-scope event off cooldown rolls once. If any hit, one is chosen at random
and injected after the latest turn as a hidden system direction (labelled
Event in the prompt inspector), starting its cooldown.

### Memory

#### Turning memory on, off, and erasing it

**Memory is on by default** for every character. Switch it off on the
character sheet or the Memory screen to stop reading and writing without
erasing existing memories. Forget everything permanently deletes the
character's scene memories, notebook, and saved opening, unfolds any folded
turns in the active chat, and leaves the on/off switch unchanged. Memory
follows the character across personas (using `{{user}}` placeholders filled
with the active persona's name at runtime). Duplicating a character starts
with empty memory.

#### What memory stores

Each character's notebook stores the current situation (with in-story time),
relationships (one line per pair, up to 16), facts (up to 40), open threads
(up to 12), and up to 32 recurring NPC cast lines (1,600 characters each as
JSON with name, gender, and fixed details; invalid owner-edited lines stay
editable as text without seeding chats).

Scene memories store a title, a prose recap (recording only what changed
without repeating the card or notebook), and recall cues (places, objects,
people, events). Memory also writes the next chat's opening: a `Location:`
line plus one present-tense sentence setting up the following day where the
story left off, without dialogue or action for `{{user}}`.

#### Automatic remembering, folding, and recall

Once unremembered turns pass Remember every (default 6,000 estimated tokens,
keeping the newest Keep recent turns, default 4, live), one model call writes
a scene memory and updates only the notebook lines that changed (preserving any
manual edits you made while it ran). Large backlogs process in chunks up to
twice the threshold.

Remembered turns remain in live prompt history until the model's context
window (or the 40-span, turn, or byte request limit) requires trimming. Only
then do the oldest spans fold into summaries at the top of the prompt. Up to
four older memories whose cues match recent turns (prioritizing distinctive
cues) plus any memory pinned with Always in the prompt are recalled near the
end of the prompt in story order. The notebook always goes in (placed right
after held turns while they remain in history so earlier turns stay
prompt-cached). Together, memory blocks fit within 12% of the active context
window, reserving a quarter of that share for recall.

When folded memories and earlier-chat memories exceed the recap budget or 40
entries, the oldest half of the larger group can roll up into a chapter
(merging at least two while keeping the newest two separate). A failed chapter
roll-up leaves the already-saved episode and notebook intact.

#### Continuing stories and managing memories

With "Open new chats where the story left off" on (default in Settings >
Memory & cast), a new chat opens on the saved memory opening ("Your story so
far"), with the card's greetings one swipe away. A collapsible Previously
block above the opening recaps the latest memory and up to three open threads
(UI-only; never sent to the model).

Ending a chat with unremembered turns offers Remember and clear or Remember
and start new to archive every remaining turn (after finishing open message
edits and active replies or cast updates). After Remember and clear, the start
page shows "The story rests here" with a summary and a Continue button until
you start the next chat.

Inside chat, a hairline seam marks where remembered turns end, showing folded
and live turn counts. Show the folded turns reveals them dimmed and read-only;
Edit opens the latest memory; Forget deletes the latest memory, unlocks or
unfolds its turns, and reverts the notebook and opening unless you edited them
afterwards. On the Memory screen, edit notebook prose inline, click Regenerate
(with Undo) to rewrite the next opening, click Remember now to bypass the
token threshold for the open chat, or open any memory to edit or delete it.
Configure memory model, reasoning effort, Remember every (1,500 to 32,000
tokens), Keep recent turns (1 to 20), and Recap budget (Automatic or numeric
cap) in Settings > Memory & cast.

### Album

**Albums are on by default** for every character. Once a chat picture (scene,
passage, developed photo, or cast portrait) finishes rendering, the server
dispatches the PNG to the tab and then encodes a high-quality WebP at its
painted size plus a preview for the album (together about 0.5 MB for a
1024 x 1536 image, roughly an eighth of a PNG). Runs stopped or failed before
dispatch are not saved; disconnecting right after dispatch can still save the
image, while a WebP encoding failure can leave a displayed image unsaved. Turn off Keep pictures on the character sheet
or at the bottom of the album to stop saving new pictures (existing album
pictures remain).

Open the album from the character sheet or from More in chat once at least one
picture is saved. Pages appear newest first, grouped under the memory of their
scene (or by date if unremembered or forgotten). Albums with more than five
pages show a Pages jump menu. Click any picture for a full-window viewer lit
by its own colours (captions and scene notes sit beside it on desktop and
under Details on tablets and phones). Navigate with swipe, arrow keys, or
buttons, add single-line captions (up to 200 characters), click Download
picture to save the WebP, or delete one picture or the whole album. Deleting a
character deletes its album; duplicating starts an empty album; Forget
everything in Memory leaves album pictures intact.

### Figure

View a card's people as interactive 3D bodies built from the age, height,
weight, build, skin, face, eyes, and hair described on the card (down to
pores, brows, and individual hair strands). Open Figure from the character
sheet or More in chat, or keep the figure in view
[while you play](#the-character-in-chat). Nothing loads before that.

Figures work for Subject cards, Multiple Subjects cards, and cards with no
kind tag (Scenarios have no figures). Groups stand side by side at true
relative heights, and you can view everyone together or individually. Figures
read from the card's [cast sheet](#cast). If the card has not been read yet or
changed since, the page offers to read it first. The body model covers
adults (18 or older on the cast sheet). In a mixed group
you can view and edit the other figures. Reading measurements or scanning
faces from the whole card needs a complete cast. The figure appears once its
measurements and first simulated frame are ready. The panel beside the 3D
view lists key traits and marks estimates and edits. A card can describe
the [shape and size of each breast](FIGURE.md#card-measurements)
separately. **Adjust anatomy** shows the average in mL per breast. Changing
it preserves the ratio between stated left and right volumes. The chest
measurement is the circumference of the finished figure. If the card
specifies an underbust, the panel also shows the fitted ribcage measurement.

Two people with the same background still get different faces. Where the
card leaves a feature open, the generator can blend
[facial references](FACIAL-REFERENCES.md) and vary individual details.
Describe the outline and individual features separately. A diamond-shaped
face can have a broad jaw, for example. A portrait match replaces the
generated shape and keeps your choice of locked edits. When many shape
controls approach their extremes together, the viewer reduces their
combined effect while keeping your saved settings.

The **Now** row shows [current physical changes](FIGURE.md#changes-during-a-story),
such as a haircut, a new eye colour, pregnancy or a change in measurements.
The viewer uses the enabled memory notebook and what the player has learned
or corrected in the open chat. The editor keeps the saved measurements.
Manual edits take priority.
Ending a condition removes its effect without a new model call.

The [head upgrade](STORAGE.md#startup-verification-and-upgrades) clears
existing portrait matches once. When you next open a figure, its head
rebuilds from the card using the saved age, measurements, individual
variation and manual edits. The shape can change. Your original portrait
stays available to match again. As with **Remove match**, a locked shift
can become an absolute setting on a generated face.

The head upgrade itself uses no tokens. Figures from much earlier versions
may still need a one-time reading of facial traits or nipple and areola
details by the configured figure model.

On a card with a portrait, choose **Reconstruct face**. Check the crop.
For a group, select a person above the crops. Even a full-body portrait can
work if the face is clear. A second angle helps with depth, especially the
nose, cheeks and jaw. Choose **Add a second photo** and pick the same person
in a three-quarter view. You can add up to four photos from different
angles. They stay on this device. **Undo last photo** restores the previous
fit. **Use portrait only** drops the extra views.

You can match facial details, skin tone and hair colour independently.
Locked shape settings shift the matched features. To use the portrait's
shape alone, choose **Reset shape edits on apply** before the first match.
Choose **Apply face** to save the fit in your encrypted library. Reopening
it uses the saved measurements without scanning again. **Update face**
changes the fit. Changing age after applying a face shifts the soft tissue
relative to the fitted age. **Remove match** returns to the generated face. A locked
shift can then replace a generated feature's original setting. Choose
**Reset shape edits on removal** to clear these locks. Both resets keep
your other edits. The fit works across all physiological states (**Relaxed / Cold / Semi / Aroused**).

The scan runs locally in your browser, needs WebAssembly and uses no tokens.
It downloads about 34 MB from Ephemera on first use. Choose a well-lit face
with both eyes visible. Small faces lose detail and coloured lighting can
skew the samples. Your manual edits take priority. If a feature cannot be
estimated, the figure keeps its existing setting.

The figures stand on a woven rug in a reading room. Sunlight from one tall
window casts moving shadows across the rug and parquet.

Open **Grab** at the top left of the studio or chat figure to choose how
to touch the person.

- **Grab** is the default. Tap to poke, hold to squeeze, drag to pull or
  trace a circle to twist. A quick flick carries more momentum. You can
  still guide an arm briefly or brush a loose lock of hair.
- **Stroke** follows the skin while the figure moves. Glide slowly, rub
  back and forth or trace circles. Lift and start again to cross a gap.
- **Pose** guides a wrist, elbow or knee. Drag a wrist onto the person's
  body to rest the hand there. Let go to keep the pose. Choose **Release
  pose** in the same menu to ease out of it. A new touch, a different
  tool or a change of motion also clears the pose.

Only the person you touch responds. The viewer keeps one pose at a time
and never saves it to the card. **¼ speed** slows both the motion and the
physical response in the studio.

On a keyboard, focus **Touch figure**. Aim with the arrows, using Shift
for small adjustments. Hold Space to press and use the arrows to drag.
Release Space to let go.

Drag the background sideways to turn the figures in place. Hair and soft tissue follow
the turn and settle when you stop. In a group, everyone turns together
and stays in the same spot. **Turn left** and **Turn right** turn them
30 degrees at a time.

Drag the background up or down to change the viewing angle. To turn or
tilt from anywhere on the figure, drag with the left and right mouse
buttons held together, or hold Alt while dragging. Scroll or pinch to zoom.
Use Shift-drag, right-drag or two fingers to pan. **Front**, **Side**,
**Back** and **Face** turn and frame the figures for you.

On touch screens with measurements below the figure, swipe up over the
figure to reach them. Open **Controls** for the camera views, motion,
state and rendering options. Turn on **Free drag** there to tilt and
pull in any direction.

In **Settings > 3D**, choose **Default pose** for the opening animation
and **Starting view** for the camera. **Automatic** uses the usual framing
for that pose. Choose **Front**, **Side**, **Back** or **Face** to open
there instead. These defaults apply to individuals and groups. Changes
in the viewer last only until you leave.

In **Idle**, the default, a single figure moves in a 24-second loop.
Female figures dip forward for a shoulder shimmy, sway their hips
and step around for an over-the-shoulder glance and a playful slap on
the rear. With several people in view, the group follows a 48-second
routine. Neighbours trade looks and smiles. The dancers take turns
leading, each with her own rhythm. Showing one person alone brings back
the solo loop. With reduced motion on, everyone stays in a relaxed
stance. You can still turn the figures with their feet on the rug.

Selecting **Standing** in the viewer turns everyone to the front. Each person
breathes and sways gently, shifting weight between planted feet every
30 seconds. Groups stand close in a shallow stagger. Neighbours exchange
glances and shift their weight at different times. With reduced motion on,
they keep the quiet solo movement. You can still turn the figures or change the view.
**Turn**, **Walk** and **Bend** offer more movement.
**Path tracing** starts on and adds indirect light
while the figure moves. Switch it off to reduce GPU load.

In **Idle** and **Standing**, use **Gesture** to try a wave, laugh,
blush, startle, folded arms, stretch or curious lean. In a group, choose
who moves. When a reply finishes in chat, the person in view can act out
a greeting or a described action. The gesture fades back into the current
motion. Reduced motion turns these gestures off.

Open **Adjust anatomy** and choose a body area. Hover over a label or
tap it for help. Start with a shape, then adjust the curves, fullness,
position and firmness. You can also change the measurements, proportions,
[hair](FIGURE.md#hair), grooming, facial features and skin details.
**Breast shape** offers fourteen profiles, **Nipple shape** ten,
**Butt shape** nine and **Vulva shape** eight. The breast and nipple
presets each set their own shape on both sides. Sliders show the chosen
shape before you apply it.

Choose **Preview** to try your changes in 3D and **Show saved** to compare.
Switching people ends the preview and keeps each person's draft. A dot
marks people with pending changes. Leaving asks before dropping those edits.
**Discard** drops unsaved edits. **Apply** saves them to this person's
figure on the card. They stay in place when you reopen the card or refresh
the reading. **Reset to card** clears all your anatomy edits for that
person and keeps a matched portrait. Choose **From card** to restore
the hairstyle or hair condition separately. Changing the cut replaces
earlier styling adjustments, so choose the cut before fine-tuning it.

Select **Hair** or **Eyes** in the measurements to frame the face and open
that person's controls. On a wide screen, colours, cuts and hair conditions
preview as you choose them. On a smaller screen, choose **Preview** and
**Back to edits** to compare without losing your place.

- In **Hair**, search by style, length or tie. Choose a colour for the
  whole head or set **Roots** and **Tips** separately. Use the second
  colour for ombré, balayage, highlights, lowlights, a split, the fringe
  or the underlayer. Adjust the reach, softness and visible natural roots.
  Dye leaves facial hair alone. **Strand properties** adjusts diameter,
  oil and static.
- In **Makeup**, start with a preset or adjust individual products, from
  foundation and eyeliner to lip gloss and face paint. **None** keeps
  makeup off. **Reset** follows the card again.
- In **Accessories**, choose a position, then a piece. Adjust its colour,
  size and placement. You can copy a piece to the other side or reset a
  single position. Glasses, jewellery and hair ornaments follow the figure.
- Under **Movement**, **Bearing** sets a neutral, confident, shy or tired
  manner. **From card** follows the person's described personality.
- In **Eyes**, edit both irises together or choose the person's own left
  or right. Set the centre and outer rim separately. Selecting **Both**
  copies the selected eye's colour to the other eye. Adjust lashes, iris
  and pupil size here, with eye shape and folds under **Shape & lids**.
- Each palette accepts a colour picker or a six-digit hex value.
  **Reset** on a palette restores its original colour, including a matched
  portrait, and keeps other edits.

Choose **Hair > Style hair on figure** for a close-up. Tap or drag a lock
or choose a section by name from the tool menu. **Dye** colours the chosen
locks independently of the rest of the hair. Use **Hair settings** to
adjust the part, tie and fibre properties. **Done** adds your
[styling](FIGURE.md#styling-a-lock) to the draft. **Apply** saves it.
**Cancel** leaves the draft as it was when you opened the close-up.

Open the eye control on the figure or in the chat view to squint, widen
the eyes, wink on either side or try watery eyes and crying.
Choose the person first in a group.
Expressions last for this visit. **Natural** returns to the usual gaze
and blinking as any remaining tears dry.

Open **Facial features**, choose a region and move a slider to lock a feature.
Sliders marked **Shift** start from the generated shape or matched portrait.
A shift of zero keeps that shape. Choose **Reset** next to a feature to
let it follow the face again. Choose **Apply** to save.

Figures open bare, including cards with portraits or reconstructed faces, and
offer **Relaxed / Cold / Semi / Aroused** live physiological states. (Local
development builds add two tools that production builds leave out: a
**Bare / Clothed** switch and a matte **Clay** view.) The face can carry a
scar and a beauty mark. Body scars and tattoos are omitted.

With a complete, eligible cast sheet, Figure saves each person's measurements,
individual variation and edits in your encrypted library. It uses the card
and cast sheet, with a model reading when configured. The figure extraction model
and reasoning effort each follow the cast setting until you choose another
under **Settings > 3D**. Reopening a figure with a
current reading costs no tokens. A local estimate can gain
a model reading when one becomes available. **Refresh anatomy** reads the
card again and keeps your edits. All 3D simulation and rendering run locally in your
browser tab and require WebGPU (such as current Chrome or Edge with hardware
acceleration enabled). See [Figure](FIGURE.md).

### Cast

#### Update frequency

Configure Cast updates in Settings > Memory & cast:

- Every reply (default) updates after each completed reply or Continue.
- Every two replies reads the greeting and first reply right away, then
  updates ordinary replies in pairs to cut model calls (the panel may lag by
  one reply).
- Off hides the cast panel, pauses automatic sheet and keeper calls, and omits
  cast from narration, scenes, and memory updates while keeping your in-tab
  corrections intact. Turning updates back on catches up on skipped replies.

#### What the cast register tracks

Each non-player character gets a fixed anchor (age, ethnicity, skin, face,
height, weight, build, hair, eyes, breasts, genitals, ass, personality,
relationship, sexual experience, fetishes, and taboos; up to 240 characters
each, or 480 for breasts, genitals, ass, outfit, and clothing state, with each
body part tracked on its own) and a live scene state (present or away, outfit
garment by garment, clothing state such as undone, pushed aside, wet, torn, or
removed pieces, position, activity, mood, arousal, injuries, and
intoxication).

Entries also carry evidence-backed developments, short voice and goal cues,
and up to 8 knowledge items (160 characters each) tracking who knows what.
Hidden state tracks facts established by the story that `{{user}}` cannot
perceive (a concealed injury, unseen action, or hidden feeling). Only the
narrator and keeper read hidden state; it never appears in the ordinary panel,
scene pictures, memory calls, or cast sheets. You can reveal and end hidden
fields behind a spoiler warning. Concealed physical or action facts clear when
revealed or superseded; concealed position or mood lasts until cleared, and
hidden position or activity ends when a character leaves the scene.

#### Cast sheets, keeper updates, and capacity

When you save a card (via Keep, single import, or editing and leaving the
sheet), the cast model reads the card's people, fixed details, starting player
knowledge, and first greeting once and saves them encrypted with the
character. Bulk imports, collection reworks, and Atelier image cards wait
until first chat, and alternate greetings read the first time they are shown.
On the character sheet's Cast section, click Inspect saved details to review
extracted facts and local missing-detail hints, or click Read the cast now or
Regenerate the cast.

After replies, the keeper reads new turns (plus matching lorebook entries) in
batches and updates only what changed, requiring a quote from a shown turn for
any new discovery, development, continuity cue, or hidden fact. Sight-only
discoveries stay approximate (estimated height/weight, cup size only when
bare, and intimate preferences only when told or demonstrated). Entries are
either principal (card subjects and recurring figures) or minor (everyone
else, promoted when they become recurring). In Scenarios, the keeper invents a
full hidden profile for new principals and looks-only details for new minors,
filling remaining empty principal fields as they appear unless you explicitly
cleared them.

A chat holds up to 40 entries, seeded from the cast sheet and then from the
enabled memory notebook. When full, removed entries make room first, followed
by the least-recently-seen away minor (never principals, present characters,
sheet characters, or corrected entries). Retired identities stay indexed so
returning characters keep their fixed baseline without leaking future branch
state. Each reply swipe keeps its own cast snapshot. The narrator receives
selected fixed anchors in the preset's Cast block (stable prefix for caching)
and live state, developments, continuity, and hidden state in a `[Cast now]`
message just before the latest turn.

#### Using the cast panel

The panel lists introduced female characters (male and other characters are
still tracked for the narrator). Click any name to open her record (beside the
roster on tablet/desktop, a drawer on phones; open the full roster from the
latest message menu or phone header). Records group details into Now (or Last
seen when away), Looks, Intimate, and Character, showing only what your
persona knows, discovered, or corrected. Looks and Intimate collapse by
default (Intimate opens automatically during intimate scenes or body
discoveries until you toggle it).

Click any field to edit it inline (on touch screens, press Correct details
first so scrolling does not open inputs); use More details for empty fields.
Fixed-field edits last for the whole chat; scene-state edits last until the
next keeper update. Revert restores the recorded value. Hidden from you sits
behind a spoiler warning to inspect undiscovered facts, prefill corrections,
or End hidden scene details (with Undo). Remove from cast excludes a character
from the panel, narrator, and keeper (with Undo).

When [Chat pictures](#chat-pictures) are set up (a saved ComfyUI address and a
selected character), a cast record with visible notes that does not match the
card's own portrait shows a `Picture <name>` button (available once an image
prompt model is configured and no reply or picture is running). It paints a
chest-up portrait based strictly on what the player knows of her (no card
portrait or chat spoilers). Her face then appears beside her name in the
roster, and saves to the character's album when the album is on.

### Presets

Prompt presets control the main prompt, post-history instructions, block order
and on/off state, roles, in-chat depth/order, generation-type triggers, and up
to 128 custom blocks. Every source block (examples, lorebooks, cast anchors)
accepts an optional template with `{{content}}`. Continue and Write for me
have separate editable action instructions. A formatting key on the preset
sheet displays every chat directive (speech, action, thought, four highlight
tones, and quoted lines).

The default prompt preset ships with four instruction blocks covering game
master behavior, NPC agency, physical consequences, and reply format (a
`Location:` line plus speech/action/thought formatting, and `((...))` for
out-of-character requests), plus an Author's Note reinforcing NPC agency and
knowledge limits.

Sampler presets store an optional model binding, max output tokens,
temperature, top-p, frequency and presence penalties, seed, and reasoning
effort (Model default, Off, or Minimal through Maximum; unsupported efforts
step down to the nearest lower supported level, never Off). Context window
limits live per model in Settings, not in presets.

Import SillyTavern Chat Completion preset JSON (splits into native prompt and
sampler presets with a report), and export or re-import prompt and sampler
presets independently as native JSON. All editors autosave with
revision-conflict detection (Reload or Keep mine).

### Chat

#### Composer, Session, and replies

The composer groups the message box, Write for me (generates your next message
when the draft is empty), Send or Stop, and a compact Persona and Sampler row
underneath. Session docks beside the story on wide screens and opens as a
sheet on smaller screens, controlling Character, Persona, Sampler preset,
Reasoning override (tab-local, resets on reload or sampler change), Prompt
preset, Model, and (with ComfyUI enabled) Image model. The header's More menu
holds Prompt (the prompt inspector with token usage), Clear chat, Pictures in
this chat / Album, and (on phones) Events and New event.

Swipe between character greetings (or "Your story so far" when memory has a
saved opening). Under the latest reply sit New reply (adds an alternate),
Continue (extends without repeating), Picture, and More (which includes
Replace this reply). Swipe alternates with Previous and Next, or edit and
delete unlocked messages (single message, message and everything after, or one
alternate) with Undo.

The chat follows new text and pictures while you are at its end. Scrolling up
stops that and holds your place; scrolling back down to the end, sending, or
Latest, which shows while more lies below, follows again.

Collapsible reasoning displays model thinking (inline tags like `<think>` when
Auto-Parse is enabled in the prompt preset, or provider reasoning parts),
editable and optionally sent back with recent replies, plus elapsed thinking
time for hidden reasoning models. Replies render inert Markdown with
typographic quotes, dashes, and ellipses, distinct styling for spoken lines,
`*actions*`, `:thought[thoughts]`, and narration, play-script speaker cues
(such as `Kate (25):`), styled `> Location:` headers, and four highlight tones
(`:rose[...]`, `:sage[...]`, `:iris[...]`, `:mist[...]`). The latest reply
carries the character's portrait (sticky on desktop, above the reply on phones)
and the cast summary underneath.

#### The character in chat

**Settings > Appearance > Character in chat** offers three views, saved with
your other settings:

- **Portrait**, the default: the card's picture with the latest reply. No 3D
  code or data loads.
- **Portrait and figure**: the portrait stays in the story and the
  [3D figure](#figure) stands beside it at full height.
- **Figure**: the figure alone, where the portrait stood. Chat pictures get a
  frame of their own beside their reply.

By night the room fades into the page around the figure; by day it is a
window in the portrait's frame. Where the story would get too narrow beside
it (phones, small windows, a docked Session on a mid-size one), the figure
opens the latest reply as a band instead. Touch the figure as in the
studio, or drag the background sideways to turn it. The wheel and a
vertical swipe over the band scroll the story. On a touchscreen, select
**Free drag** to move in all directions over the figure. The controls
over the figure let you turn it, open its page and choose who appears
in a group. **Standing** opens with everyone together. For other motions,
a group of more than three opens on its first person. Your choice of who
appears follows you between the chat and its figure page until you clear
the chat or reload the tab. Pose and starting
view come from **Settings > 3D**, and current changes in the story apply as
they do on the figure's page.

The chat draws a figure from its saved measurements and never asks a model
for them. For a card without current ones the portrait stays, with **Set up
the figure** leading to the page that reads it. The portrait also stays for
Scenarios, for cards where anyone lacks a confirmed adult age and in browsers
without WebGPU.

#### Chat pictures

With a character and a ComfyUI server saved in Settings > Pictures:

- Picture under the latest reply, greeting, or your own newest message paints
  one 2:3 first-person POV scene from the card, present cast state, and recent
  turns (up to 40 turns / ~6,000 tokens). For Subject and Multiple Subjects
  cards with a stored portrait, Ephemera sends a vision JPEG of that portrait
  to the upstream image-prompt model unless the catalog explicitly marks that
  model text-only (even on plain ComfyUI and before view visibility is
  decided; Scenario cards and cast-person portraits never send a card
  portrait). Only visible people appear (obstructed views or voice calls skip
  face references). On Atelier's private worker with a compatible reference
  workflow, the stored portrait's top third (or full portrait with
  `EPHEMERA_SCENE_REFERENCE=sam3` on H3 Subject scenes) also guides face
  consistency on the image worker; plain ComfyUI runs text-only on the image
  worker. On desktop the picture develops inside the portrait frame and stays
  beside its reply when you continue; on phones and tablets it renders below
  the turn. Pictures attach to their reply alternate and are never sent to the
  text model.
- A portrait painted in Ephemera remembers its workflow, image model files, and
  model family, and every chat picture of that character uses the closest match
  that can paint now: the same workflow, else one with the same image model,
  else one of the same model family (General counts as no family), else your
  default workflow. While ComfyUI is unreachable the closest listed match stays
  selected. Session's Image model shows which one applies and why, and lets you
  pick another for that character in this tab, until its portrait changes.
  Uploaded and imported portraits, and portraits painted before this was
  recorded, use your default workflow; there Image model changes the default
  itself.
- Selecting text inside any reply offers Picture this passage to paint that
  specific moment instead of the end of the story.
- When the latest exchange mentions someone taking, sending, or showing a
  selfie or photo, a Develop button appears under the reply to render the
  described selfie or photo below the turn (including `{{user}}` or others when
  depicted, falling back to the current POV scene only if no actual photo is
  described). Detection runs locally in the tab.
- Click any picture to open the full-screen viewer and step through all
  pictures from the chat (followed by cast portraits).

#### Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Left` / `Right` | Swipe the latest reply (when the composer draft is empty and no other control owns arrow keys) |
| `Ctrl+Enter` / `Cmd+Enter` | Replace the current reply (or save while editing a message) |
| `Alt+Enter` | Continue the latest reply |
| Return on an on-screen keyboard | Start a new line (Send sends) |
| `Up` | Edit the last message (when the composer is empty) |
| `Ctrl+Up` / `Cmd+Up` | Edit your last message (when the composer is empty) |
| `Ctrl+.` / `Cmd+.` | Toggle the Session panel |
| `Escape` | Stop streaming (in composer) or cancel a message edit |

#### Reliability and prompt inspector

If your phone locks or switches apps mid-reply, the server keeps streaming in
memory for up to 5 minutes (`EPHEMERA_REPLY_HOLD_S`) and the tab picks up
where it left off when you return. Cloud refusals stop immediately; recognized
local models retry up to five times within the deadline. Final filtered
replies stay readable but are skipped by Continue, memory, and later prompts;
replies cut off at the output limit can be continued.

A context meter appears at 75% usage (staying visible down to 70%) and reads
Full when history trims. Open More > Prompt to inspect the exact prompt last
sent, the next preview (marking the first difference to estimate cache reuse),
lorebook outcomes, Cast blocks, and session token usage by purpose (up to 512
records in tab memory; never priced or saved).

### Prompting

Supports ordered prompt blocks, in-chat depth placement, and history for Chat
Completion models. Built-in macros include `{{char}}`, `{{user}}` (active
persona name, or "User" without one), `{{time}}`, `{{date}}`, `{{weekday}}`,
`{{isotime}}`, `{{isodate}}`, `{{datetimeformat::YYYY-MM-DD}}` (browser
timezone), `{{random::sun::rain}}`, `{{pick::sun::rain}}` (stable per chat),
`{{roll::d20}}`, nested and scoped macros, conditionals, local and global
variables (both scoped strictly to the open tab), indexed objects and arrays,
card and history lookups, UTC offsets, and relative time differences.

History trims in stable blocks of roughly one eighth of the prompt budget so
providers can reuse cached prefixes, falling back to per-message trimming if
even one block does not fit. Chat sends also include a per-chat session
affinity ID unless disabled.

### Models

Ephemera lists visible models from your configured provider's `/models`
endpoint. Search by typing any part of a model ID (up to 200 matches), or type
an unlisted model ID directly (up to 200 characters). Catalog entries can
supply context windows, output limits (capping AI tools and sampler limits
without altering your saved preset), supported reasoning levels, vision
support, and structured output formats.

Chat, memory, cast, figure extraction, AI Rework, and Atelier image cards require a known context
window. If your provider does not report one, set it in Settings > Model setup
> Context (refusal notices link directly to that model's field). By default,
Ephemera caps prompt context at 131,072 tokens per model (the smaller of the
model's window and your configured limit). Adjust limits and optional
post-processing (merge consecutive roles, semi-strict, strict alternation, or
single user message) per model in Settings > Model setup.

On an empty chat with no model chosen, the start screen leads with "Choose a
model to begin", and "Pick up a story" lists up to three characters with
active memories ready to continue in one click.

### World Info

Embedded and linked lorebooks support:

- primary and secondary keys with `AND ANY`, `AND ALL`, `NOT ANY`, and
  `NOT ALL` logic, plus per-entry scan depth, case-sensitivity, and whole-word
  overrides;
- recursive scanning (entries triggering other entries) with non-recursable,
  prevent-further-recursion, and delay-until-recursion flags;
- placements before or after character, top or bottom of Example dialogue,
  above or below Author's Note, or in-chat at a specific depth and role
  (imported outlet entries become disabled text);
- timed effects (sticky, cooldown, delay), held in tab memory between requests
  and processed transiently by the server during prompt assembly;
- trigger chance (rolled per request; sticky entries bypass the roll;
  always-on + chance acts as a random entry) and event pools (at most one
  entry per pool name across all a character's lorebooks wins per request, by
  priority or weight; up to 8 pools per entry);
- budget priority putting sticky entries first, then direct matches, then
  recursive matches, highest insertion order first.

The prompt inspector lists up to 200 entries per outcome with activation
reasons and links straight to the owning book. Unsupported SillyTavern
settings (group scoring, automation IDs, vector matching, character filters)
are omitted and listed in the import report.

### Settings

On phones, Settings opens as a category list; on tablets and desktops, the
category sidebar stays visible beside the active panel. Deep-link to any
section with `/settings?section=<id>` (such as `/settings?section=memory`).
Most changes save automatically.

- Appearance controls Theme (Match system, Light, Dark), six built-in palettes
  (Tokyo Night default) plus up to three custom palettes with live day/night
  previews, [how the character appears in chat](#the-character-in-chat), and
  optional Atmosphere portrait tint (off by default).
- Chat sets the default persona, reply model, and reasoning display options.
- Model setup configures per-model context windows, context limits, and prompt
  post-processing.
- Memory & cast sets memory openings, timing, cast update frequency and
  the model and reasoning effort for each feature.
- 3D sets the viewer's default pose and starting view, plus the model
  and reasoning effort for figure extraction.
- Pictures sets the image prompt model, ComfyUI server address, and built-in
  or imported workflows.
- What is kept summarizes saved library data versus transient chat data.

### Prompt and lorebook behavior

Only explicit chat actions commit macro variable changes. Greetings and user
messages expand when created; model replies expand on display and re-expand
from raw text in later prompts. Previews run on copies and never mutate
variables.

Each lorebook owns its scan depth (default 2 messages), token budget (default
25% of context), and recursion toggle; there are no global World Info
overrides. When a character has multiple lorebooks, they share one combined
budget (the largest allowed by any of them) and scan up to 10,000 entries
total per request. If an event pool winner fails its chance, placement, or
budget check, that pool stays empty for that request.

Lorebook scans strip highlight markup (`:rose[...]`) so keys match story words
rather than directive names. Plain keywords ignore case by default;
single-word keys default to whole-word matching, while multi-word phrases
match without word-boundary checks unless overridden. If required blocks and
the newest turn cannot fit after reserving reply space, Ephemera explains why
and sends nothing.

### Non-goals

- Saving, exporting, importing, or backing up chat transcripts or restorable
  chat sessions.
- Third-party extensions, plugins, scripting, or slash commands.
- Text Completion backends, TTS, STT, or image generation beyond character
  portraits and chat pictures.
- Uploading external pictures to albums or sharing albums between users.
- Browsers outside [current Chromium on desktop and Android, and Safari on iPhone](ARCHITECTURE.md#browser-baseline).

## Done means

You can import cards and chat without errors, the
[retention matrix](ARCHITECTURE.md#retention-matrix) passes for all tested
paths, and operators verify their own
[deployed services](ARCHITECTURE.md#deployment-checks) separately. Any hop that
cannot be inspected is reported as unverified, never as clean.

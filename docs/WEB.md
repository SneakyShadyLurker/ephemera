# Web interface

## Presentation

Paths here are relative to `apps/web/src`. See [design principles](PRINCIPLES.md#4-a-premium-calm-experience)
for reading width, scaling and accessibility.

- **Theme.** `styles.css` defines each palette as `light-dark()` pairs. Tokyo
  Night comes first on `:root`. `data-palette` selects colours and
  `color-scheme` chooses light or dark. Each half of a landscape in
  `app/PalettePicker.tsx` scopes both attributes locally because the built
  CSS resolves tokens where declared. Core’s `customPaletteCss` supplies
  both the server stylesheet and live preview. `CONTRAST_FLOORS` drives
  built-in tests and custom warnings.
- **Type and art.** Marcellus covers the wordmark, screen and section
  titles. Story headings and prose use Atkinson. Interface text uses Geist.
  The crescent in `../brand` has a small cut in `../public` and `MarkIcon`.
  `components/illustration.tsx` uses day and night WebP luminance masks
  with palette fills. Only the active scheme loads. `components/Frontispiece.tsx`
  adds a decorative, noninteractive SVG around the writing desk and
  illustrated empty states. Compact search misses omit art.
- **Atmosphere.** Optional portrait tint also follows the creator’s selection.
  Sample a 24 × 36 canvas, cache by portrait version in the tab and derive
  a chroma-weighted OKLab hue from colourful midtones. Below 8% colourful
  pixels, skip tint. Mix surfaces in OKLab toward the portrait’s hue at
  their own lightness, up to `TINT_CAP` (`portraits/tint-cap.ts`) scaled by
  squared hue agreement; selected ground takes half. A test holds every
  palette’s contrast floors at the cap for hues all round the wheel. Animate
  `--tint-mix` on the root.
- **Layout.** The form-factor hook reads tablet, desktop and dock breakpoints
  from the theme. Session also needs room for the story, rail, dock and insets.
  Use container, radius, layer, type and icon tokens. Keep the shared
  `:focus-visible` outline inset where clipping requires it. `app/Header.tsx`
  shares screen and sheet frames. `components/ui/editor-shell.tsx` keeps
  footer actions above the safe area outside the scroller. Phone editors,
  pickers, Events and Rework use Base UI virtual keyboard handling. `row-layout.ts`
  separates row actions. `app/NoticeCard.tsx` supplies `InlineStatus`.
- **Motion.** Read CSS timing via `app/motion-tokens.ts`. Base UI owns popup
  presence. Closing surfaces become inert immediately. Drawers close on
  `--duration-panel-out`, fading only under reduced motion. Measured
  Collapsible panels resize Session. Native details use `interpolate-size`
  and discrete `content-visibility`. `NoticeSlot` retains outgoing content
  and animates height and opacity with the Web Animations API, exposing
  presence through `useNoticePresent` so Motion stays out of the initial
  bundle. Rework docks and Events Undo retain outgoing content with
  `AnimatePresence` and `useIsPresent`. Reduced motion holds size through
  the fade. Keep domain timers independent. Motion loads `domMax` lazily
  through `app/motion-loader.ts` (warmed by `app/preload.ts`). Avoid
  `popLayout` and Motion view helpers that inject style tags.
- **Transitions.** Gallery order and tag changes use typed React transitions.
  Search applies immediately. Creation and portrait viewing start native
  transitions manually (`creator-complete`, `portrait-viewer`). Only the
  portrait or picture is named in the latter, by `portraits/travel.ts`, which every viewer opens and
  closes through. Touch swipes hold height through layout.
  Greeting and prompt reorders apply immediately with layout animation.
  Observe sheet titles with `IntersectionObserver` and a timed transition.
  Avoid scroll-linked title transitions that can rest half faded.
- **Story markup.** Parse only text directives. Allow core’s `HIGHLIGHT_TONES`
  as `data-tone` and `:thought[words]` as `data-voice="thought"`. Restore
  unknown directives literally. During streaming, remend closes open marks
  and holds back an emphasis marker until its first word, and `opensCue`
  withholds partial cues. After sanitization, rehype uses `splitCue` and
  marks quoted speech and character lines. Streamdown tags new words for CSS
  fades.
- **Activity.** Lamplight in `styles.css` drives the SVG rim (path length
  100), hairline and crescent. The Web Animations API changes the drip’s
  speed in place and closes or fades the rim (`components/lamplight.tsx`).

## Editor arrival and navigation

`sheet/fields.ts` owns boxed, single-line, compact, title, request and open
prose faces, their shared focus treatment, review passages and heading and
label roles. A text limit counts characters (code points, core's
`textLength`), the unit the schemas count. `charLimit` (`lib/text.ts`) sets
native `maxLength` to the code-point limit plus one UTF-16 unit for each
surrogate pair already in the field, and fits an
edit past the limit by cutting what the edit put in, before the field's own
`onChange` reads it; the field wrappers and every bounded input use it. `sheet/FieldFeedback.tsx` gives authoring fields their own save
state through the sheet's context; an edited field keeps its Saved note
while another is edited. `sheet/InlineSave.tsx` renders local save feedback,
delaying the pending word for fast saves. `sheet/ProseField.tsx` owns the
open prose edit cue and Enter or blur to finish, with Done on touch; memory
uses it and flushes the notebook on blur.

`characters/Description.tsx` owns the sheet's description, one autosaved
string with two faces. Core's `descriptionSections` (`card/sections.ts`)
gives each section's exact range or null for raw text, and `sectionProse`
the prose inside its white space margins. An edited section keeps the
margins it was shown with, so white space typed at its edges stays in the
field. `replaceRange` splices one section, and `withStoredLines` keeps
stored CRLF line ends, which a textarea reads as LF. A section's limit is
what the rest of the description leaves. An edit that no longer parses
moves focus and caret to the raw field. Rework's lock always shows the raw
field, whose tracked view reads the whole text. `goToSection` skips the
view's radio inputs to reach the first text field.

Shared sheet headers show save status below the title on phones and beside
the actions on wider screens. A phone save failure replaces the title
(Memory retains an `sr-only` heading for focus restoration);
only one save-status subtree and failure announcement renders at a time.
During a locked Rework, saved card state reads Card unchanged without a
check or announcement; pending saves and failures retain precedence.

`app/Navigation.tsx` groups Chat, collections and Settings. Compact rails
retain labels. Phones open a lazily loaded sheet (`app/NavSheet.tsx`, warmed
by `app/preload.ts`) with theme and Appearance controls, falling back to a
native modal `<dialog>` with the same controls if the drawer chunk fails to
load.
Collection headers keep a labelled toolbar below the title on phones and
hide redundant button icons on narrow tablets. `app/Browse.tsx` spans the
portrait and name with one Chat button, named Continue with a story. Its
decorative cue shares the portrait grid row and passes clicks through. Edit
has a separate target. `tileCaption` (`characters/filter.ts`) picks the
caption: story title with the memory icon, pitch, then tags. Its row always
reserves two lines, so a caption that changes moves nothing. `refreshMemory`
(`memory/queries.ts`) also invalidates the character list, so every memory
change updates the tiles.
Persona tiles link to their sheets. Find matches every query word across
the searched fields, ignoring case and accents. Name sorting uses locale
and numeric order with exact spelling as the tiebreaker (`lib/find.ts`).

`chat/EventsSheet.tsx` shares `events/EventsSection.tsx` with Lorebooks.
Delete event and Remove from cast use the borderless `remove` role. Reserve
bordered danger buttons for irreversible actions. `MemorySwitch` serves
both sheet and Memory. `memory/Sections.tsx` resolves target refs after menu
close, including after a notebook revision remount. Focus the labelled
group or heading without entering edit mode. See [Memory](PRODUCT.md#memory)
for menu eligibility.

The seven editor routes for characters, personas, prompt and sampler presets,
library lorebooks, character lorebooks and memory load existing records before
navigation commits. Their routes set `preloadStaleTime: 0`; blocking loaders use
`queryClient.query` with `staleTime: 0`. Memory awaits character and memory reads
in parallel. Mounted observers use `staleTime: Infinity` and
`refetchOnMount: false`, with focus and reconnect refetches set to `"always"`;
invalidation also refreshes them. A failed background refresh preserves the
loaded editor and its unsaved edits. The characters, personas and library
list routes await their lists the same way (`queryClient.query` with
`staleTime: "static"` and no retries), so a list screen arrives with its
cards and a failure renders at once, where the screen's own query retries.

The current page stays visible while a destination loads, with a delayed
pending edge for a lasting wait. Outgoing editor controls become inert while
Back remains available. A new character or persona starts locally; its first
save keeps the mounted editor under its logical saved pathname, so replacing
`/new` with the created id preserves typing and focus. Search-only book entry
navigation stays local and does not fetch the book again.

## Album

`album/pages.ts` gathers an album's pictures on pages, by the memory they
belong to or else by day, and composes each page: `mosaic` gives every print
its columns of twelve and its rows, opening on a lead and filling every row.
Column gaps are two thirds of the row gaps, so a lead over two rows keeps 2:3.
Two columns on phones, where an odd page opens on a print across both. The
prints' width follows the window's height, so a lead is seen whole.
`AlbumImage` hands the browser both files through `srcset` with `sizes="auto"`,
so a place loads the smaller one that has its pixels, near the screen only.

`AlbumViewer.tsx` holds the whole album in one native scroll-snap row that
mounts images beside the picture shown or aimed at. Swipes, arrow keys and
buttons all scroll it, and its words, light and position follow at `scrollend`.
The light is the picture's preview, blurred, around the print alone. Words
stand on solid canvas. Closing brings the print's place into view behind the
viewer, then travels there and gives it focus. A caption (`CaptionField`)
settles before the page turns, Details closes or the viewer closes
(`leaving.ts`). Words that could not be saved hold the first attempt after each edit, and a row
moved by hand goes back to them; leaving the album asks. Nothing is awaited
between the row's rest and the change of its words, so what stands beside a
picture is about that picture. When the album's order changes, the row
follows the picture it showed. A caption another tab changed waits for Reload
or Keep mine.

A question to delete names its pictures when it opens, and only those go. A
change whose answer failed or was lost is checked against the album by a read
of its own (`changing` in `album/queries.ts`), so the page says it was made, was
not, or is not confirmed, offline too.

## Art session

`creator/ArtStack.tsx` holds the regions the showcase and the sheet's studio
(`sheet-art/ArtStudio.tsx`) lay out. One layout runs from a first run's start
to its whole batch: the alternates row holds a quiet leaf for each portrait on
its way, the progress note keeps its height and Stop stays the same button, so
arrivals move neither content nor focus. The stage sits in the frame's caption
until a portrait takes the frame, then only in the note. The showcase brings
in the direction and the choices once the first run is over, with the run's
status between them. The studio keeps the current portrait in the frame until
a candidate arrives, sets the status under the art on phones and under the
form elsewhere, and keeps New art as one button in its footer, primary until
Use as portrait joins it. `creator/OptionsSummary.tsx` names the folded
choices here and in Describe.

## Chat layout

`chat/frame.ts` aligns header, notices, thread and composer. The maximum
width sums the portrait column, gap, prose measure and insets in `styles.css`.
`chat/Thread.tsx` places the desk beside the invitation from 44rem of story
width. `ModelStep` and `ModelNotice` share a picker and focus handoff. The
first-run step reserves height and hides the chosen model until the outgoing
notice unmounts. `Composer` owns the message field, Write for me, the
Send/Stop slot and the fixed Persona/Sampler row (`ChatChoices`): two inline
pickers at its start, each as wide as its words, captioned from 768px and
marked with an icon below. Touch gives them 44px.
`EmptyStory` chooses between the invitation, with the stories to pick up
(`StoryShelf`), and the story just put to rest (`StoryRest`), which reads
the chat store’s `rest`: the character and the episode id, set by Clear’s
dialog once the ending is remembered and dropped by the next `clear`, which
every start of a chat calls. The text itself comes from the memory query,
which takes the episode as it is written (`publishMemoryState`), so an edit
shows and a forgotten episode ends the page. Focus then goes to its Continue.
`Previously` stands before the greeting’s text in its turn, outside the
swiped and edited prose. The greeting keeps the memory it goes on from and
the notebook’s revision then (`Reply.after`), so it tells that memory
whatever the chat remembers since, with the open threads only while the
notebook is still the one it opened on. A forgotten memory leaves the cache
with the server’s answer (`dropEpisode`), before any reload.
`story-text.ts` fills the persona’s placeholder in both, with “you” where no
persona is chosen.
In character chat, a line grows above that row while the message field
has focus and contains a draft. It takes no space in the layout.

The phone header uses the chat container's width. With a character
selected, Memory, More and Session switch to icons below 30rem, and the
header portrait gives its slot to the title while no nameplate in view
says the name. Below 24rem the portrait and the navigation cue leave.
`Presence` draws stars around the floating portrait or a moon chart
beside the phone portrait when Cast is absent. The stars glint once
per reply, even if the reply finishes first. A retry restarts only the
art. Hiding the tab or enabling reduced motion cancels the glint.

The chat title yields while at least half of a character name remains
readable below the story's 0.75rem top-edge fade, stuck or not; `Thread`
observes the name text against its scroller and sets `data-name-shown`.
The latest reply owns the portrait and Cast on every
screen, including while waiting for text; moving them there does not replay
their entrance. Focus on the portrait or its viewer holds that placement
until focus leaves. On phones, the in-reply Cast stack measures the portrait
column before paint and fits names around a shared action row and a reserved
status line. Once all present names fit, a single away woman's name is used
only when its full phrase fits two note lines beside retry and Undo;
otherwise the tail keeps its count. Removal, retry and keeper feedback use
those slots without growing the group; the full roster remains reachable.
`Presence` floats the picture column. On desktop, a docked Session
included, it is sticky under the nameplate and the prose keeps a column of
its own. `Scene.tsx` places pictures: `placeScenes`
gives a reply's own to the column's frame on desktop, over the portrait,
which turns inert, or in a frame of their own (`PictureColumn`) beside an
earlier reply, and everything else, a developed photo included, to a row or
plate after the turn, capped by `--picture-tallest`. An item keeps its `replyId`; one still being
painted keeps its row whichever alternate shows. A picture anchors to the
newest turn it is written from, so never to a failed reply. During Continue
the pictures after the turn step aside, and as they return the view stops
following, which keeps the last words in place. An alternate being written
holds no more of the old one's height than the visible story (`Swipe.tsx`).
`rosterFit` in `Cast.tsx` reads the room under the frame from the story's
height, never from the roster's own: state lines, else as many one-line
names as fit, each with how she seems beside it, else the names run on over
two lines as the phone's band sets them (`BandRoster`), and on touch one
control opens the whole roster.
Reply actions sit below the prose inside the turn, with a reserved row
while streaming. New reply, Continue, Picture and More lead the alternate
pager, keeping their positions when the first alternate arrives. Under
24rem Picture stands last and moves into More to make way for the pager. Pager endpoints retain keyboard focus; after
a keyboard New reply, focus returns there only if no newer input or focus
owner has taken over. On phones, Latest has a reserved row during a chat.
It floats over the phone welcome screen and all tablet and desktop views.
`Conversation` coordinates native anchoring with the existing scroll library:
while following, layout changes keep the tail in view; an upward escape
restores native history anchoring and survives content or viewport resizing.
Latest or sending explicitly rejoins, adopting the current scroll origin so
an already-queued adjustment does not masquerade as a new escape.
Latest visibility uses the physical scroll gap independently of follow
intent. `chat/deletion-view.tsx` keeps a transient bookmark in the mounted
thread around the existing delete and Undo mutations. Successful Undo
restores the tail or reading offset, respects newer upward input or an
explicit rejoin, and returns focus only when Undo owned it. A refused Undo
keeps the bookmark and leaves scroll and focus alone; the bookmark is never
stored with the chat.
`portraits/Portrait.tsx` holds the decoded image through replacement and
sign-in renewal. `portraits/fit.ts` measures the leaf before first paint and
on size, density or zoom changes, upgrading from thumbnail to medium when
needed (including non-2:3 art) and never trading back down. Gallery tiles load
lazily and chat portraits eagerly. See the [Images row](ARCHITECTURE.md#stack)
for rendition sizes.

# Web interface

Paths in this document are relative to `apps/web/src`. See
[design principles](PRINCIPLES.md#4-a-premium-calm-experience) for reading
width, responsive scaling, and accessibility goals.

## Presentation

`styles.css` defines each palette with `light-dark()` pairs (Tokyo Night is
the default on `:root`). `data-palette` picks colours and `color-scheme` picks
light or dark. Inside `app/PalettePicker.tsx`, each half of a day/night
preview scopes both attributes locally so CSS tokens resolve per scheme.
Core's `customPaletteCss` generates both the live preview and the server
stylesheet, and `CONTRAST_FLOORS` drives both built-in tests and custom
palette warnings.

Marcellus is used for the wordmark and headings, Atkinson Hyperlegible Next
for story headings and prose, and Geist for UI controls.
`components/illustration.tsx` renders day and night WebP luminance masks
tinted by palette tokens (loading only the active scheme).
`components/Frontispiece.tsx` adds non-interactive decorative SVG framing for
welcome and empty states; compact search misses omit art.

Optional Atmosphere portrait tinting applies to chat and Create with AI. It
samples a 24 x 36 canvas (cached per portrait version in tab memory), computes
a chroma-weighted OKLab hue from colourful midtones (skipping tint below 8%
colourful pixels), and mixes surface tokens toward that hue at their original
lightness up to `TINT_CAP` (`portraits/tint-cap.ts`, scaled by squared hue
agreement; selected surfaces use half). Tests check every palette's contrast
floors across all hues at the cap. The transition animates `--tint-mix` on
`:root`.

The form-factor hook reads tablet, desktop, and dock breakpoints from theme
tokens (docking Session requires room for story, rail, dock, and insets).
Shared frames live in `app/Header.tsx` and `components/ui/editor-shell.tsx`
(keeping footer actions outside scrollers above safe areas). Phone editors,
pickers, Events, and Rework use Base UI virtual-keyboard handling. On a page
too short for a second row (a phone on its side), `short:` puts the
composer's choices in the message's row; under a sideways phone's keyboard,
`sliver:` leaves the one remaining line to the field.
`row-layout.ts` separates row actions, and `app/NoticeCard.tsx` provides
`InlineStatus`.

Timing values come from `app/motion-tokens.ts`. Base UI owns popup presence
and makes closing surfaces inert immediately; drawers close on
`--duration-panel-out` (fading only under reduced motion). Collapsible panels
resize Session; native `<details>` use `interpolate-size` and discrete
`content-visibility`. `NoticeSlot` animates height and opacity via the Web
Animations API (`useNoticePresent`) to keep Motion out of the initial bundle.
Rework docks and Events Undo use Motion's `AnimatePresence` and `useIsPresent`,
loaded lazily via `app/motion-loader.ts` (preloaded by `app/preload.ts`).
Avoid `popLayout` and helpers that inject inline style tags.

Gallery sort and tag changes use React transitions; search updates
immediately. Creation completion and portrait viewers start native View
Transitions manually (`creator-complete`, `portrait-viewer`), with
`portraits/travel.ts` naming the active portrait or picture for every viewer.
Sheet title visibility uses `IntersectionObserver` with timed transitions
rather than scroll-linked animations that can pause half-faded.

Story Markdown parses only text directives, mapping core's `HIGHLIGHT_TONES`
to `data-tone` and `:thought[...]` to `data-voice="thought"` while restoring
unknown directives as plain text. During streaming, `remend` closes open marks
and withholds partial emphasis, and `opensCue` holds back partial speaker
cues. After sanitization, rehype runs `splitCue` to style quoted speech and
speaker lines, and Streamdown fades in newly streamed words. Lamplight styles
in `styles.css` animate the SVG portrait rim (path length 100), hairline, and
crescent through the Web Animations API (`components/lamplight.tsx`).

## iPhone

`app/soft-keyboard.ts` owns the on-screen keyboard. `interactive-widget` ends
the page at the keys, but Safari also scrolls the window to reveal the field,
so a tapped field takes focus without that scroll, its own scroller brings the
tapped line into view, and any window scroll left is undone. While the keyboard
is up `<html>` carries `data-soft-keyboard`: `--safe-bottom` drops the home
bar's inset, the composer makes way for a turn being edited, and Return writes
a new line (a hardware keyboard's still sends). Send puts the keyboard away,
and no action raises it unasked (`chat/composer-focus.ts`).

Safari paints its status bar in the header's colour and does not notice a
scrim. `status-edge` in `styles.css` lies on that edge in the dimmed colour
while any backdrop marked `data-slot="scrim"` or `"viewer-scrim"` is open, so a
new kind of backdrop needs the mark.

A download inside a Home Screen app replaces the app, chat included, with a
page about the file. On iPhone and iPad exports therefore go through the share
sheet (`signin/download.ts`), the one place allowed to call it. A file that took
too long for its tap waits in memory for the next one, which first compares the
route's `X-Ephemera-Content` so an older version is never shared.

## Editor arrival and navigation

`sheet/fields.ts` provides shared input faces, focus treatment, and review
passages. Character limits count Unicode code points (`textLength`);
`charLimit` (`lib/text.ts`) adjusts native `maxLength` for surrogate pairs and
truncates overflow before `onChange`. `sheet/FieldFeedback.tsx` and
`sheet/InlineSave.tsx` show per-field save feedback (delaying "Saving" for
fast saves). `sheet/ProseField.tsx` handles click-to-edit prose (Enter, blur,
or Done on touch; memory flushes on blur).

`characters/Description.tsx` edits one autosaved string in either Sections or
Text view using core's `descriptionSections` (`card/sections.ts`). Editing a
section preserves surrounding whitespace margins and CRLF line endings
(`replaceRange`, `withStoredLines`). Typing a structural tag that breaks block
parsing moves focus and cursor into the raw Text field without losing text.
Rework always locks the field to Text view for inline diffs.

Shared sheet headers show save status below the title on phones and beside
actions on wider screens (phone save failures replace the title while Memory
keeps an `sr-only` heading for focus). Only one save-status subtree renders at
a time. During Rework, saved status reads Card unchanged without hiding
pending saves or failures.

`app/Navigation.tsx` groups Chat, collections, and Settings with visible
labels at every desktop width; phones open a lazy drawer (`app/NavSheet.tsx`,
falling back to a native `<dialog>` if the chunk fails to load) that also
hosts theme controls. In `app/Browse.tsx`, character tiles combine portrait
and name into one Chat (or Continue) button, with a separate pencil (Edit)
link beside the two-line caption (`tileCaption` in `characters/filter.ts`:
story title, pitch, then tags). `refreshMemory` invalidates the character list
so story badges stay current. Search matches all words across searchable
fields ignoring case and accents; name sorting uses locale numeric order
(`lib/find.ts`).

`chat/EventsSheet.tsx` shares `events/EventsSection.tsx` with Lorebooks.
Borderless `remove` styling marks reversible or list removals; bordered danger
buttons are reserved for irreversible actions. `MemorySwitch` is shared
between character sheets and Memory; `memory/Sections.tsx` focuses section
headings without entering edit mode.

The seven editor routes (characters, personas, prompt and sampler presets,
library and character lorebooks, and memory) preload records before committing
navigation (`preloadStaleTime: 0`, `queryClient.query` with `staleTime: 0`;
memory fetches character and memory in parallel). Mounted observers keep
`staleTime: Infinity` and `refetchOnMount: false`, refreshing on focus and
reconnect (`"always"`) and invalidation while keeping unsaved edits if a
background refresh fails. List routes await their lists with
`staleTime: "static"` and no loader retries so failures render immediately with
screen-level retries. While a destination loads, the current page stays
visible and inert (with Back active). Saving a new `/new` character or persona
replaces the pathname in place without losing focus or typing.

## Album

`album/pages.ts` groups pictures by linked memory (or by date) and computes a
12-column responsive mosaic (`mosaic`, two columns on phones) sized against
viewport height so lead prints fit on screen. `AlbumImage` uses `srcset` with
`sizes="auto"` to load only the smaller rendition needed near the viewport.

`AlbumViewer.tsx` renders a single native scroll-snap strip mounting images
near the active index. Swipes, arrow keys, and buttons update text, ambient
blurred glow, and position on `scrollend`. Closing scrolls the grid tile into
view behind the viewer and transitions back to it with focus restored.
Captions (`CaptionField`) flush before navigating or closing (`leaving.ts`);
failed caption saves prevent accidental navigation loss and warn on leave, and
concurrent edits trigger Reload or Keep mine.

Delete confirmations snapshot the exact picture IDs shown when opened so newly
arriving pictures are never deleted unintentionally. Uncertain mutations
reconcile against a fresh album read (`changing` in `album/queries.ts`).

## Art session

`creator/ArtStack.tsx` shares layout across the Create with AI result view and
the saved-sheet studio (`sheet-art/ArtStudio.tsx`). One fixed frame layout
runs from the start of a batch so arriving portraits never shift content or
focus: placeholder slots wait for each candidate, the progress line keeps a
fixed height, and Stop stays in place. The stage caption sits in the main
frame until the first portrait arrives, then moves to the status note.
Folded, Options lists its choices in the pickers' own columns, and that list
folds away as the pickers unfold (styles.css `disclosure-gist`). Describe's
folded choices run as one wrapping line (`creator/OptionsSummary.tsx`).

## Chat layout

`chat/frame.ts` aligns header, notices, thread, and composer to one shared max
width. `chat/Thread.tsx` puts the desk illustration beside the invitation at
44 rem and above. `ModelStep` and `ModelNotice` share the model picker and
focus handoff. `EmptyStory` toggles between the start invitation (with
`StoryShelf` active stories) and `StoryRest` (shown after Remember and clear
until the next chat starts). `Previously` renders above the memory opening
outside the message array and pins the memory and notebook revision it opened
on (`Reply.after`); `story-text.ts` substitutes the active persona name (or
"you").

`Composer` groups message input, Write for me, Send or Stop, and `ChatChoices`
(Persona and Sampler pickers, 44 px tall on touch). A zero-height focus line
glows above that row when typing to a character. On phones below 30 rem in
character chat, Memory, More, and Session collapse to icons; below 24 rem the
header portrait and nav cue hide. The header title steps aside
(`data-name-shown`) whenever at least half a character nameplate is visible
below the top fade.

The latest reply owns the portrait and Cast block without replaying entrance
animations (holding position while focused). `Presence` floats the portrait
column (sticky on desktop) and draws starry or crescent accents when Cast is
absent (accents stay static without the glint animation under reduced motion).
On phones beside a portrait, Cast
measures available column height to fit present names, one action row, and a
reserved status/undo line without shifting prose below; `rosterFit` in
`Cast.tsx` adapts desktop density from story height. `Scene.tsx`
(`placeScenes`) renders a reply's scene picture inside the desktop portrait
column (and in a `PictureColumn` beside earlier replies) and places developed
photos and mobile or tablet scenes below the turn capped by
`--picture-tallest`.

Under each turn, New reply, Continue, Picture, and More precede the alternate
pager (below 24 rem, Picture moves into More). Pager endpoints retain focus,
and `Swipe.tsx` holds turn height while generating an alternate. `Conversation`
coordinates auto-follow with native scroll anchoring: scrolling up detaches
without jumping and survives resizes; Latest, sending, a picture asked for at
the end, or scrolling back down near the end rejoins without false escapes. A
return by hand rejoins at `scrollend` and comes only from the reader's wheel,
touch, scroll keys, or scrollbar, never from anchoring, a deletion, or focus.
A page zoom does not detach: a changed view width counts as layout, and a wheel
with Ctrl or a pinch as zooming, not scrolling.
Safari also moves the view by itself, while a draft grows, when the keyboard
closes and as a finished reply takes its final render; `KeepTail` puts it back
before the library reads it as the reader leaving.
On zoomed or dense screens rounded `scrollHeight` and `clientHeight` can miss
the true end, so compare through `atEnd` and scroll to the whole
`scrollHeight`. `chat/deletion-view.tsx` keeps an in-memory scroll and focus bookmark
across delete and Undo. `portraits/Portrait.tsx` and `portraits/fit.ts` hold
decoded images across updates and upgrade from thumbnail to medium once based
on rendered size and DPR (lazy in galleries, eager in chat; see
[Images](ARCHITECTURE.md#stack)).

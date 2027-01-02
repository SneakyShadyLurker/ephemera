# Figure

Ephemera renders a card's characters as 3D bodies built from the card's
[cast sheet](CAST.md). See [Product](PRODUCT.md#figure) for how to open and
use the viewer. This page covers how figures are built, where they run, and
how to rebuild the body model data.

Paths below are relative to `apps/web/src/figure/` unless noted.

<p align="center">
  <img src="images/figure.png" alt="Two 3D figures of different heights standing side by side in the sunlit reading room">
</p>

- [Who has one](#who-has-one) · [From words to numbers](#from-words-to-numbers) · [The body](#the-body) · [Portrait fitting](#local-portrait-fitting) · [Hair](#hair) · [The picture](#the-picture) · [Eyes](#eyes)
- [Where it runs](#where-it-runs) · [Limits](#limits) · [Rebuilding the data](#rebuilding-the-data) · [Anatomical shape references](#anatomical-shape-references)

## Who has one

`cardHasFigures` (`packages/core/src/figure/read.ts`) enables figures for
Subject cards, Multiple Subjects cards, and cards with no kind tag. Scenario
cards invent characters during play, so they have no Figure section on the
sheet, no chat menu entry, and a notice if you open their figure URL directly.

If the card changed since its cast sheet was last read, the page prompts you
to reread the card first so the figure matches the current text.

The current saved cast sheet must state an adult age (`anchor.age`, 18 or
older, or an adult decade such as “late twenties”). The page lists anyone
missing an adult age on the card. In a mixed group the server matches profiles
against the whole cast, then returns only the people shown. An individual edit
keeps other people's saved profiles intact without fitting anyone hidden.
Card-wide analysis and portrait scans need a complete cast.

All figures open bare with sculpted chest, nipple, pelvic, gluteal and
five-toe foot anatomy. Pubic hair follows the fitted grooming. A portrait
or reconstructed face leaves these defaults intact. The studio bar's **State**
switch (**Relaxed / Cold / Semi / Aroused**) morphs physiological state live
across nipples, areolae, and pelvic anatomy in every view, including with
reconstructed faces.

**Settings > 3D** sets **Default pose** and **Starting view** for individuals
and groups. They start at **Idle** and **Automatic**. An explicit view
(**Front / Side / Back / Face**) overrides the initial framing, including
Standing's front view. The viewer's **View** and **Motion** switches affect
only that visit. All five motions (**Idle / Standing / Turn / Walk / Bend**)
drive the 88-joint skeleton, blinking, small eye movements, breathing
and soft-tissue dynamics.

In local development builds
(`import.meta.env.DEV`), a **Bare / Clothed** switch is also available to
toggle plain training shorts, socks, and (for female or unspecified body types
with a bust) a sports top (`render/garment.ts`) while keeping the same
animation and pose. The matte **Clay** view, a tool for judging the sculpture
while working on it, is there too. Production builds always render the figure
bare in its own skin and offer neither control.

## From words to numbers

The encrypted `figure_profiles` row holds one character's resolved anatomy.
It contains no chat content, mesh or hair buffers. It stores the following
values.

- `appearanceHash` covers the cast's physical fields, card kind, extraction
  instructions and source format. On a single Subject with one principal
  and one complete `<appearance>` block it also covers the block text.
  An edit there invalidates a reading even when the summary stays the same.
  A rename, greeting or backstory edit alone leaves the fit intact.
- A per-subject `version` tracks the sculpt separately. Increment
  `FIGURE_PROFILE_VERSION` when the fit from measurements changes. The first
  eligible visit resolves older subjects again using their saved measurements,
  seeds and edits. GET flags `needsSave`, then a non-forced
  analysis persists the upgrade. A fit-only change costs no model calls.
  After the [face data upgrade](STORAGE.md#startup-verification-and-upgrades),
  `facePending` survives local refits. The next successful analysis with
  a configured model reads facial traits and facial hair once, then clears
  the flag even if the answer names neither. The saved body and edits still apply.
  After the 10-shape nipple upgrade, `nipplesPending` follows the same one-time
  path, updating `intimate.nipples` on the next model analysis while preserving
  saved measurements, facial traits, portraits and edits.
  Version 15 can resolve the earlier hair and eye reading locally. It keeps
  measurements and colour samples and reads additional details from the
  existing cast and eligible appearance block. Refreshing anatomy also lets
  the model supply named styles, strand properties and separate irises.
  Version 16 rebuilds generated heads with all 170 face directions and
  age-dependent soft tissue. The [library upgrade](STORAGE.md#startup-verification-and-upgrades)
  removes earlier portrait matches once, including matches in groups.
  A fresh match can be applied immediately and survives later edits.
- Each subject has a stable `seed` and a sparse model extraction
  snapshot (`extracted`), canonical resolved `spec` + `facts`, user-locked
  manual `overrides`, and optional locally reconstructed `portraitFace`
  (170 GNM Head identity coefficients, optional colour and feature samples,
  the age at application, the portrait version when known and, for a joint fit, the source crop key).

Choose **Figure extraction model** and **Figure reasoning effort** under
**Settings > 3D**. Each follows its cast setting until
you choose a separate value. Reading the cast sheet still uses the cast model.
Changing a setting leaves saved readings intact. Use **Refresh anatomy**
to apply the new choice to a saved figure.

With a complete current cast and a configured figure model,
`POST /api/figure/:characterId/analyze` runs a single prefix-cacheable structured
extraction (`figure.extract`) over the saved card and cast anchors, merges it
with deterministic local readings, and caches the result. With no model,
the same endpoint saves the local fit once the sheet establishes eligibility.
Subsequent visits reuse the stored values. Configuring a model later allows
a local fit to gain an extraction. **Refresh anatomy** re-runs extraction
while keeping each subject's seed, portrait and edits. **Adjust anatomy**
groups measurements and sliders by body area. Open a label for a short
explanation. The editor starts from the saved fit, even during story changes.
Changing age, height, weight or training updates estimates as you edit.
For example, after changing weight you can enter the previous waist to keep it.

- **Build & limbs** sets training and the relative size of the shoulders,
  arms, legs and thighs. **Waist & abdomen** sets the waist target and belly.
  A circumference is a fitting target. The measured result above the editor
  can differ, especially at the limits of the model.
- **Breasts** sets a mean volume in mL, the left share, underbust and
  shape. Clear the underbust field to use the card or fitted measurement.
  Adjust the upper and lower curves, spacing, angle, projection,
  taper, drop, firmness and position separately. **Chest** offers a chest
  circumference on builds without breast controls. **Nipples & areolae**
  sets shape, dimensions, colour, texture, firmness, inversion and balance.
  Choosing a nipple shape replaces the previous inversion setting.
- **Hips & buttocks** sets the hip measurement and seat shape. Hip width
  changes the span from side to side. Glutes changes rear projection. At a
  fixed circumference, either can affect the other. The finer controls
  change fullness, lift, width, depth, hip dips, cleft and dimples.
- **Pelvis & grooming** sets external anatomy, its dimensions, contours,
  colour and pubic hair. Changing anatomy keeps the other body measurements.
- **Eyes** sets the colour of the centre and rim of either iris, lash
  length, iris and pupil size, eye shape and lids. The left and right
  sides belong to the person facing you.
- **Hair** sets the cut, condition, crown and side lengths, curl, volume,
  parting, fringe, tousle, strand properties, root and tip colour, and
  facial hair. A new cut replaces previous styling adjustments and keeps
  the hair colour, condition and facial hair.
- **Skin details** sets tone, undertone, freckles, tan lines, sheen,
  grain, sun exposure, moles, stretch
  marks, veins, blemishes, body hair, cellulite and scars.

**Preview** fits the pending edits in this tab with the same seed, reading,
measurements and portrait. **Show saved** returns to the saved figure.
With the figure and editor side by side, choosing a palette, hairstyle or
hair condition updates the preview directly. Other edits end the preview.
**Discard** drops the pending changes.
**Apply** sends only the changes to
`PATCH /api/figure/:characterId/subjects/:subjectId` with the profile revision.
The server merges the locks into that person's encrypted profile on the
card. Individual dimensions take priority over presets and later readings.
A shared slider changes that dimension on both sides while preserving
other differences. A shape choice replaces both sides of that shape.
The editor shares the limits in `packages/core/src/figure/sculpt.ts`
with the stored profile and request schemas.

Under **Facial features**, moving a slider locks it. **Shift** measures a
change from the generated shape or the portrait. Locking a shift at zero
keeps that shape. A first portrait match treats existing shape locks as
shifts. Removing a match can turn a shift back into an absolute setting.
**Reset shape edits on apply** and **Reset shape edits on removal** clear
only shape locks in the same save as the match change.
**Reset** on a row clears just that lock. **Reset to card**
clears all manual edits while keeping a matched portrait. Neither reset uses
tokens.

The studio loads its device and assets while the measurements resolve. It waits
for the saved profile and any automatic extraction before building the selected
people. The server can ask once for a correction if the answer omits a listed
person or returns duplicates. A partial edit that carries an older fit keeps it
marked stale until the whole cast can be measured. If the profile itself could
not be read, the page offers a retry. An unavailable model or failed extraction
uses local measurements from `readFigure` (`packages/core/src/figure/read.ts`).
**Refresh anatomy** replaces the measurements. Both readings use only saved
card data.

### Changes during a story

The viewer applies current measurements to a copy of the saved figure.
It starts with the card, then reads the enabled [notebook](MEMORY.md),
then applies changes the player has discovered or corrected in the open
chat. The sheet, character and cast revision must match. Hidden state and
unrevealed developments stay out. An explicit end cancels the corresponding
earlier change. A Cast correction replaces the discovery for that field,
even when you clear it. **Adjust anatomy** edits the original fit and its
locks take priority. The **Now** row shows current changes and flags an
abdominal adjustment that prevents growth.

- The profile response can carry a separate notebook revision, sheet
  revision and bounded changes for visible people. The server reads current
  cast fields marked as known, named facts and the situation. An explicit
  known description takes precedence over that field's canonical value.
  A first name or alias must identify just one person. Historical episodes,
  plans and relationship lines are excluded. The reader recognises direct
  statements in English.
- A known change to hair or eyes carries only supported measurements,
  palette values, flags and named choices. The notebook uses the known
  field and the chat uses the matching discovery or correction. A new cut
  can keep an earlier dye. A length alone gives loose hair with matching
  sides unless a separate trim or manual edit applies.
  Repeating the original colours preserves portrait
  samples and contrasting tips. A single colour can replace a distinct pair
  of irises when the change explicitly covers both eyes. Manual cut, condition
  and colour choices take priority independently. The editor always starts
  with the saved person.
- The viewer reads makeup, accessories and bearing from the card when
  presenting each person. A confirmed change to a product, piece or
  personality can update that look. A manual makeup choice holds the whole
  palette. Jewellery and other pieces have independent locks per position,
  including a choice to leave one ear bare. Resetting that position releases
  its lock. Neither a change nor its reset remeasures the face.
- A change in the notebook or shown reply updates the affected person's
  build key. Applying a change again starts from the saved measurements.
  The viewer makes no model call for it and writes no change to the profile.
  Live discoveries and corrections stay in this tab and their builds bypass
  the reusable figure cache. Turning off or clearing memory removes its
  contribution. Clearing the chat removes the live contribution.
- Pregnancy follows the stated week, month or trimester. An unspecified
  stage uses an estimated 21 weeks. The story determines progression.
  An expectant father needs an explicit physical description. A reported
  birth or pregnancy loss ends the effect, including one from the card.
  The abdomen grows locally after week eight. Its shape varies by frame
  and seed, with a tighter upper edge for a measured ribcage. The added
  volume stays separate from body fat. The [observed variation in abdominal
  growth](https://pmc.ncbi.nlm.nih.gov/articles/PMC3981908/) makes this an
  approximation. Breast growth uses a linear estimate up to the
  [reported mean gain of 96 mL per side](https://pubmed.ncbi.nlm.nih.gov/24100511/).
  Current measurements already stated for that stage take priority. The
  fitter separates the local projection from the measured waist before
  fitting the frame, then checks the circumference on the shaped skin.
  A measurement taken before pregnancy remains a starting waist.
  A later stage adds only the growth since the measurement. When the
  pregnancy ends, the reader releases that waist and estimates the earlier
  breast volume. A waist set in the editor holds its circumference across
  stages while the abdomen changes shape. The separate belly control
  overrides that change in shape.
- A completed augmentation selects the augmented shape and firmness.
  A stated final size takes priority over an added volume. With no
  measurements, a size description gives an estimated result. Without
  either, the estimate uses [a survey median of 300 mL per
  side](https://pubmed.ncbi.nlm.nih.gov/26116968/). A procedure on one
  side changes only that breast. The viewer tracks each dose separately
  so a replacement applies only the difference and a repeated description
  adds nothing. A recorded removal restores the saved figure. If the
  card already described the implants, the reader subtracts their volume
  and estimates the unaugmented shape from the same seed. A chest
  measurement on a male frame adjusts the torso alone. Explicit changes
  to weight, waist and hips also apply.

### Card measurements

- `age`, `height`, and `weight` take exact metric or imperial values. Decades
  or life-stage words map to a typical age and are marked as estimates.
- When height is missing, the starting point is the adult median for
  the age group and body statistics in [NHANES 2021–23, table 7](https://stacks.cdc.gov/view/cdc/174595/cdc_174595_DS1.pdf).
  A [regional estimate](#starting-proportions) and stature words can
  shift it. A known weight pulls it toward the described
  build by at most 7 cm, or 3 cm beside a stature word. A stated BMI and
  weight together determine an otherwise missing height. Editing weight
  alone preserves that height.
- Missing weight uses height and the build. A measured waist or hips
  can adjust this estimate after accounting for the shape words. A lone
  tape carries less weight than a stated build. Neutral estimates stay
  below BMI 25 even after rounding. Age, appearance groups and inferred
  BMI alone cannot choose a heavy build. Stated measurements, manual
  edits and explicit heavy or muscular builds can exceed that default.
  Explicit size terms carry more weight than shape or width. For example,
  a petite, waifish build uses both the shorter stature and the lighter
  frame. A whole-body description in unfamiliar wording can support a model's
  estimate. Regional features and a waist measured during pregnancy do
  not establish overall mass. These estimates stay out of the cast sheet.
- `build` sets fallback height, BMI and muscle share. Both `build` and
  `ass` can describe a waist, hips or individual body parts. The reader
  resolves regional targets (`shoulders`, `legRatio`, `thighs`, `arms`,
  `glutes`, `hipBreadth`, `belly`) in text order, including negation.
  The reader accepts either word order (`narrow shoulders` or
  `shoulders are narrow`). A model can refine the strength of a named
  trait without reversing it. Explicit user edits apply last.
- Labelled girths work separately (`waist about 62 cm`, `36 inch hips`)
  and in triples (`90-60-90`). Literal measurements in the single Subject
  block take priority over the model and cast summary. A partial tape
  leaves the other measurement free. The facts identify which girth is
  estimated. Groups use each person's own fields.
- Volume is the mean in mL **per breast** before asymmetry. An explicit
  total, such as `12,000 cc combined`, gives 6,000 mL per side, as does
  `6 L each`. A stated final volume takes priority over a cup. The cast
  keeps an implant amount separately, so a stated cup or bust girth
  already accounts for it. Without a final size, the fitted volume
  combines the implant and a frame-based tissue estimate. An implant
  on a named side adds volume and support to that breast alone. A
  350 mL left implant increases the editable mean by 175 mL when the
  card gives no final size. The reader skips amounts given as milk
  output or a rate. For each field
  the original card's extraction takes priority over the cast summary.
  When upgrading an older reading at the former 1,600 mL or 165 cm limit,
  the reader recovers a larger measurement if the sheet still states it.
  Older `breastMl` fields can contain estimates, so they come after cups.
  Literal volumes and edits start at zero. Positive estimates start at
  80 mL. Volume and full bust girth have no anatomical ceiling. Both use
  the safe integer limit to preserve whole units.
- Cup labels are estimates. The reader uses the stated band, then the
  underbust, then a band estimated from body mass index. It recognises
  UK doubled letters even without a country or band and accepts plurals
  such as `36GGs`. For nonstandard letters like `HHH` it counts each
  additional repeat after the double as one extra step. On a 75 cm band,
  `GG`, `UK 34GG` and `EU 75J` give 1,560 mL per side. `UK 38GG` gives
  2,130 mL. The [size chart](https://media.freyalingerie.com/uk/en/active/firm-support/c/firm-support/)
  supplies letter equivalents. [Fittings on 104 participants](https://www.emerald.com/ijcst/article-abstract/23/5/351/121735/Breast-volume-and-bra-size)
  show considerable overlap between cup volumes. Beyond the table the
  reader continues the last step in cube root of volume for cup labels.
  A full bust tape without an underbust allows for the typical chest of
  that height and build before estimating how much volume it adds.
  Beyond the last tabulated cup, about 6 cm more tape adds 1 cm
  to the cube root of volume. Shape and build affect the final tape. A band in
  `34DD-25-36` leaves the full bust girth unspecified. The reader treats
  `34L` as a cup. Write `34 L each` or `34 litres` for the volume.
- Without a cup or volume, size words usually come before stated girth
  and body mass index. For an augmentation, a measured bust or implant
  amount takes priority over words. The reader prefers comparisons and
  descriptions of the breasts over adjectives describing clothing or
  other features.
  Head-sized and torso-sized are artistic estimates (4 and 20 L per side).
  The model treats macromastia and gigantomastia as rough size cues
  (1.5 and 4 L) even alongside adjectives like heavy. These figures are
  artistic choices. Specify a volume for a precise scale.
- `breasts` also selects one of fourteen silhouettes (`round`, `perky`, `augmented`, `full`,
  `teardrop`, `bell`, `athletic`, `eastWest`, `sideSet`, `closeSet`, `slender`,
  `conical`, `relaxed`, `asymmetric`) with upper/lower fullness, spacing,
  splay, projection, conicality, ptosis, firmness, and asymmetry variations,
  plus ten nipple and areola phenotypes (`classic`, `petite`, `puffy`, `prominent`,
  `broad`, `conical`, `flat`, `inverted`, `bumpy`, `saucer`) with areola and
  papilla scale, papilla width, puffiness, border softness, firmness, asymmetry,
  surface texture, inversion grade, Montgomery tubercle prominence, and tone
  (`intimate.ts`).
  The field and appearance prose share a vocabulary. For example, “huge
  torpedo-shaped boobies with tiny nipples” gives a large volume, a conical
  contour and the petite nipple profile. “Pert” and “youthful” describe
  lift. “Hanging”, “pendulous” and “ptotic” describe descent. Neither
  determines age or volume. Mild droop retains more upper fullness.
- A named side can have its own contour, areola and papilla. Shared
  traits carry over where the side is silent. For example, “flat nipples,
  left areola wide” changes the width on the left and keeps both papillae
  flat. With “left breast 540 mL, right breast 380 mL” the editable
  mean is 460 mL. The measured ratio takes precedence over seeded variation
  and survives volume edits. Changing only droop preserves both contours'
  other parameters. Resetting an edit restores the card reading.
- `ethnicity` sets the four group shares in the face model and baseline
  skin tone and undertone. A recognised background can also select one
  or more of 50 [starting references for the face](FACIAL-REFERENCES.md).
  They supply measurements and vary the individual draw. The estimates
  stay separate from the features stated on the card.
- [Facial features](../packages/core/src/figure/features.ts) cover 84 controls
  across eight regions. The reader pairs adjectives with nearby nouns and
  checks negations. A face field can give just the outline, such as
  `oval` or `diamond-shaped`. A named jaw or chin takes priority over
  the outline. Brow hair, brow ridge, lid folds and eye opening have
  separate controls. Iris colours come from the eye description.
- `skin` parses tone, warm/cool undertone (`-1..+1`), freckles (respecting
  negations), non-human colours when stated, and regional body skin traits
  (`freckleZones`, `moles`, `sunExposure`, `tanLines`, `sheen`, `grain`,
  `vascularity`, `stretchMarks`, `blemishes`, `bodyHair`, `cellulite` and
  `scars`, keeping face-only scars and moles separate from body marks).
  Deterministic `skinDetails` (`packages/core/src/figure/spec.ts`) fills
  unstated fields from age, sex, tone, BMI and seed.
- `hair` reads [named cuts and conditions](#hair), crown and side length,
  curl, volume, parting, fringe, ties and root and tip colours.
- `genitals` parses pubic grooming (`full`, `natural`, `trimmed`, `triangle`,
  `landingStrip`, `regrowth`, `shaved`, `waxed`, plus legacy bare alias `none`),
  shown in Figure facts by label (marked as an estimate when unstated) and
  read from either the genital field or pubic-scoped appearance prose with
  negation handling, plus male size, curvature, foreskin, and scrotal hang and
  distinct female vulva/labia silhouettes (`closed`, `tulip`, `horseshoe`,
  `curtain`, `butterfly`, `asymmetric`, `puffy`, `open`) with majora fullness,
  cleft spread, mons contour, minora length/peak/flare/ruffling/thickness,
  asymmetry, hood coverage, and margin pigmentation (`intimate.ts`) calibrated
  by skin tone, ancestry, and seed.

The local reader accepts these descriptions in the genital field. In a
card's `<appearance>` block it requires a nearby anatomical noun, so an
innie navel, facial lips or a butterfly tattoo do not set a profile.
Short descriptions can share that noun, as in "her labia minora are dark
and flared". Negations include contractions such as "isn't an innie".

| Profile | Example descriptions |
|---|---|
| `closed` | tucked or hidden labia minora, innie, closed bud |
| `tulip` | peeking inner lips, peekaboo petals, flower bud |
| `horseshoe` | anteriorly parted, open at the top, V-shaped cleft |
| `curtain` | pendulous labia minora, dangling lips, ribbon petals |
| `butterfly` | flared or winged labia, frilly petals |
| `asymmetric` | uneven labia, one-sided, right labium minus longer |
| `puffy` | plump labia majora, pillowy outer lips |
| `open` | separated outer lips, exposed vestibule, wide cleft |

An outie (also spelled outtie) indicates prominent inner folds. The seed
selects a flared or draped profile unless the card is more specific.
An explicit left or right side also applies to a named profile.
The reader honours exclusions and keeps a conflicting automatic estimate
from replacing a stated shape. A saved shape edit takes precedence.

The seat reader recognises these descriptions in the `ass` field or
attached to a regional noun in the build or appearance text.

| Shape | Examples on a card |
| --- | --- |
| `round` | rounded buttocks, globular glutes, apple bottom |
| `bubble` | round bubble butt, bubblebutt, upper shelf, high-set booty |
| `heart` | inverted heart, A-shaped rear, peachy tush |
| `pear` | pear, bottom-heavy backside |
| `square` | H-shaped derrière, boxy or rectangular buttocks |
| `vShape` | V-shaped, inverted triangle, tapered rear |
| `athletic` | muscular glutes, toned bum, buns of steel |
| `saggy` | low-hanging, drooping, pendulous or ptotic buttocks |
| `flat` | flat glutes, pancake butt, almost no ass |

Size and contour can vary independently. A small bubble butt keeps its
high crown. Words like big, fat and thicc describe local fullness and leave
whole-body mass alone. A stated hip tape still controls circumference.
The local reader chooses a named shape before filling in the proportions.
A saved shape edit takes precedence over the card, and the card takes
precedence over a conflicting model suggestion. A matching suggestion
can supply individual details. The seed varies upper and lower fullness,
projection, width, hip dip, cleft depth, lift and dimples.

Shared vocabulary lives in `packages/core/src/figure/words.ts`. The
seat reader in `intimate.ts` uses the same patterns for exclusions.
The `facts` list summarises the main traits and marks estimates and user
edits. New seeds use the card ID and normalized cast name so namesakes on
different cards vary even before their first save.
Saved seeds follow the matched subject through renames and cast rereads.
The seed drives the face, fine body contours, hands and hair while the
fitter holds the stated measurements.

## The body

`Engine` (`sim/engine.ts`) builds one body at a time in five steps:

1. Composition (`compose`) splits weight into fat and lean mass from BMI, age,
   and sex ([Deurenberg 1991](https://pubmed.ncbi.nlm.nih.gov/2043597/)),
   shifted by athletic cues, then computes body volume (Siri). The composition
   estimate stops extrapolating at 83, the upper age of the study. Unstated
   waist, hip and chest girths scale with height as well as BMI using the
   existing [ANSUR II](https://dacowits.defense.gov/LinkClick.aspx?fileticket=EbsKcm6A10U%3D&portalid=48)
   approximations (`packages/core/src/figure/anthropometry.ts`, `body/person.ts`).
   The datasets describe different populations. Their summaries guide the
   fit without identifying any individual's proportions.
2. Shape (`Fitter`) fits height, volume, girths,
   and regional proportion targets (`shoulders`, `legRatio`, `thighs`, `arms`,
   `glutes`, `hipBreadth`, `belly`, plus explicit chest/bust girth). It uses 169 directions
   from the [GNM Body v4.0 identity basis](https://github.com/google/GNM/blob/main/gnm/shape/README_BODY.md).
   Of these, 61 change skeletal proportions, 100 change shape on a fixed
   skeleton and eight describe both hands together. The fitter samples
   finer contours and hands from separate seeded streams. It fades random
   body detail out through the neck and limits body and hand coefficients
   to three standard deviations. Fitting the same skeleton and fine contours
   at lean mass separates the fat layer. An explicit chest measurement constrains the scan
   even when the card also gives a cup size. The fit limits the target to
   2.5 standard deviations from the expected chest for the body composition.
   On builds without separate breast volume, it limits the change to 1.25
   standard deviations and directs growth into the ribcage.
   The original measurement stays on the card.
   A stated underbust constrains
   a separate ring of ribs tracked from the template, clear of overhanging
   tissue. This adjustment is bounded to 1.25 standard deviations from the
   fitted ribcage. A bra band alone never sets this measurement. A manual
   volume edit keeps the ribcage target and releases the inherited full
   chest measurement unless the user also specifies a girth.
   After gravity and contact, the engine measures displaced volume and a
   horizontal tape at the chest landmark. A separate breast mound can move
   the fullest point, so the engine follows its settled position. It can
   repeat the fit to correct both volume and girth together. When a chest
   measurement still misses by more than 0.5 cm, a final bounded adjustment
   uses the observed response to the first change. It skips this last pass
   for reference outlines, incompatible responses and scans at the limit.
   Without a chest tape, a smaller replacement for the scanned chest
   can use up to 1.5% of body volume as local variation. Small changes
   then keep the same underlying torso. The volume adjustment is
   capped at 6% and excludes local changes to the head and upper arms.
   When the volume of one side alone exceeds this
   allowance, a fit without a stated bust or outline starts at the lower
   volume target and checks the result after settling.
   `Shape.chest` reports the measured result in cm.
   Incompatible measurements can still miss their targets.
3. [Faces](../apps/web/src/figure/body/face.ts) draws one identity from
   GNM Shape's conditional decoder using the person's stable seed. New and
   upgraded subjects store `faceModel: 2` and use all 170 Head directions. The bake
   stores the decoder's final layer and the similarity transform for each
   direction alongside the original projection. Each active condition uses
   the same latent coordinates. Subtracting each condition's centre before
   blending the results lets the body add the group mean once. The eye and
   dental directions use that same draw. Faces originally drawn with 100
   Body directions can change shape even with the same seed. Without a stated
   group the facial prior mixes the four groups equally. This leaves the skin and hair
   defaults alone.
   For a generated head, each [reference](FACIAL-REFERENCES.md) rotates
   pairs of the 64 random coordinates without changing their distribution.
   Up to nine survey distances shift the centre of this draw. The fit
   accounts for the part already supplied by the group shapes and skips
   features the card specifies. The same seed gives stable variation in
   individual features such as the eyelids, lips and brows. A portrait
   match bypasses these adjustments. Removing it restores them.
   Twenty measurements constrain the active face directions. If the card
   leaves one open, its slider shifts the generated feature. On a head
   with a reference, the viewer fits and limits the starting shape first.
   It then applies the shift while constraining the stated measurements.
   Without a reference it fits the stated measurements after the shift.
   On a matched portrait it applies shape edits once after registration.
   The 60 shape controls share a limit on their combined strength. On
   generated heads with references, the fit also bounds the model
   root mean square of the coefficients at 1.2 and checks their effect
   on the nine distances.
   Smooth local offsets of less than 5 mm refine the eyelids, nose tip,
   lips and ears.
   [Facial age](../apps/web/src/figure/body/age.ts) shapes generated
   heads from 18 through the late seventies. Youthful cheek and lip fullness,
   thinning at the temples and midface, outer brow and lower cheek descent and the two
   stages of creasing follow separate continuous curves. Regional timing
   stays with the seed. Composition affects volume and descent. Stated
   measurements hold their landmarks, with a soft transition to mobile
   tissue. The fold over the outer lid relaxes during blinks and downward
   gaze without shifting the lash line. On a new portrait match only
   changes since the recorded age move the fitted surface. Adding another
   angle to the same original crop preserves that age. The eyelid crease
   slider shifts the sampled fold relative to its fitted position. Matches without a recorded age keep their
   original shape as surface details age.
   The nose wings retain the fitted width. Two rings of neighbours at
   radii of 5 and 11.5 mm sharpen the resting cheek, jaw and nasal planes
   by at most 0.68 mm. The measurement anchors, lips, eye sockets and
   inner lining stay fixed in this pass. Before animation, a signed area
   check on the resting skin corrects near-folds along the jaw, eyelids
   and lip corners in generated and reconstructed heads. Each eye pivot
   follows the final displacement of its globe.
4. Tissue estimates the unloaded shape that would settle into the standing
   scan under gravity. The engine adds the breast and gluteal contours,
   adjusts the inner wall and skin to keep the tissue cells open, then
   solves for equilibrium again. Each Newton step updates the arm contact
   planes and balances pressure on both surfaces. A line search and
   preconditioned conjugate gradients solve for the displacement. The
   motion solver receives the same rest geometry, node masses, elastic
   constants, attachments and skin fibres in `DynamicRigData`
   (`sim/dynamic.ts`).
5. Cloth pulls a separate clothing copy across hollows underneath it when
   **Clothed** is selected, leaving bare tissue untouched.

### Checking body outlines

The CPU engine accepts optional `BodyOutline` measurements as the third
argument to `Engine.build`. Each upright view supplies the waist and hip
rows, hip width and sparse pairs of row and width in pixels, excluding arms.
Rows run downwards from the waist to one waist-to-hip span below the hips.
Use at most 24 samples total. Give yaw in radians from the front and, if
known, camera distance in metres for horizontal perspective. The default
projection is orthographic. Correct for tilt and pose before sampling and
omit obscured rows. Each crop has its own scale. The fitter uses width
relative to the hip in that view alongside the other GNM constraints.
After settling it can correct those widths in the same repeat fit.

Without explicit outlines, `body/sections.ts` supplies weak constraints
from the preset's rear and side reference widths. Their influence fades
as the build and waist-to-hip ratio diverge from the reference. When
either tape is estimated, the preset has less influence on the fit.
Explicit outlines replace these constraints. The model stores only the sampled
widths and existing contour data. The viewer never loads the plates.

Use `Engine.outlineErrors(shape, views)` to check separate rows on the
settled clothing envelope. Positive errors mean excess width in pixels.
This measures projected cross sections. It does not estimate a pose or
camera from a general photo, or score a rendered image.

Run `bun scripts/figure/outlines.ts [path-to-figure-references]` for the
optional local comparison. The default directory is `docs/figure-references`.
The script reads the nine neutral rear and side pairs from `butt/`, estimates
waist and hip rows on the grey backgrounds and omits known arm occlusions.
For each full shape preset, it compares a fixed 168 cm, 60 kg, 90-70-95
profile using the preset alone and then with explicit outlines. It reports
mean absolute width errors on intervening rows withheld from the width fit.
These are other rows of the same plates, so the comparison measures contour
agreement for that build. It cannot establish accuracy on unseen people.
No images are saved or uploaded.

### Starting proportions

When stature or leg-to-torso balance is missing, the reader can use
regional terms in a subject's own `ethnicity` field. It never uses
the name, face, skin colour or a location mentioned in a story to
choose a body. Mixed backgrounds average the matched references.
An unknown background leaves the age curve and
ordinary body fit alone.

- **Height.** [The reference table](../packages/core/src/figure/references.ts)
  groups [NCD-RisC height estimates](https://www.ncdrisc.org/data-downloads-height.html)
  at age 19 in 2019. Within each group, the countries represented by
  the labels have equal weight. The reader adds 60% of the difference
  from the young-adult reference to the age curve. This leaves room for
  variation within each population. A measured height replaces the estimate.
- **Legs and torso.** The
  [worldwide adult proportions study, supplementary tables 1 and 2](https://www.repository.cam.ac.uk/items/d4192de5-ac68-4ffc-ad1a-a0fcabaa8433/full)
  reports sitting height and stature for 839 samples. The table uses
  sex-specific medians of their ratios from 1970 onward. Coverage
  differs from the height data. The Nordic and Baltic groups share the
  European ratio. Central Asia uses the Asian pool. Central and South
  America and the Caribbean share a pool, as do West Asia and North
  Africa, and the sub-Saharan regions.
  The US and Canada use the ANSUR II reference. At fixed height and
  BMI, each extra centimetre seated predicts about 0.83 cm less crotch
  height in ANSUR II. The fit applies half that difference. A description
  such as `long legs` or `long torso` replaces it.

The regional estimates say nothing about a particular person's weight,
muscularity, hip width or gluteal shape. The same builds work with every
reference. An hourglass emphasizes the waist, a pear or spoon shifts
fullness toward the seat and thighs, and an inverted triangle favours
the shoulders. A rectangular frame has less taper. An apple or oval
carries more fullness at the waist. The reader uses these
[apparel silhouettes](https://www.ergo-eg.com/uploads/digi_lib/128.pdf#page=11)
as descriptions. A local cue like `narrow hips` takes priority over a
whole-body shape.

### Standing measurements

The fitter starts with the person's mass, height and girths, then keeps
those constraints while fitting softer observations. The linear estimates
in [anthropometry.ts](../packages/core/src/figure/anthropometry.ts) use
separate least-squares fits for each sex in centimetres.

- [ANSUR II](https://dacowits.defense.gov/LinkClick.aspx?fileticket=EbsKcm6A10U%3D&portalid=48)
  supplies shoulder breadth across the deltoids and crotch height from
  stature and BMI. Hip breadth and buttock depth use stature and buttock
  circumference at the rear buttock landmark, measured with heels
  together. The 1,986 women and 4,082 men were military personnel.
- [NHANES 2003–04](https://wwwn.cdc.gov/Nchs/Data/Nhanes/Public/2003/DataFiles/BMX_C.htm)
  supplies relaxed mid-arm, mid-thigh and maximal calf tapes from height
  and BMI. The unweighted fits use 2,561 complete records, ages 20–64,
  BMI 17–35, excluding known pregnancies. The mesh thigh ring is above
  mid-thigh and its inseam hangs below a pressed measuring bar. The fit
  allows for these landmark differences and fades the limb estimates
  toward the ends of the BMI range.

A [hip tape](https://www.who.int/docs/default-source/ncds/ncd-surveillance/steps/part3-section5.pdf#page=13)
encircles the fullest part of the buttocks. The fitter samples horizontal
sections from just above the outline's hip row down to the crotch and
uses the largest circumference. The model stands with feet apart, so a
horizontal ring can be wider than in the surveys. The reference row stays in place for
photo alignment. The tape alone leaves the side view undetermined.
The fitter uses the predicted breadth-to-depth ratio to
divide the available span. A larger tape at the same build favours rear
projection. Broad hips move more of it sideways. A round, projecting seat
can coexist with narrow hips.

The lower abdomen is measured forward from the waist. With a pronounced
waist-to-hip taper, a second measurement relates the waist to the lower
ribs so the abdomen and waist cannot drift forward together. The final
seat sculpt shares the fitted circumference. It corrects the sides and
rear while leaving the front of the abdomen free. In
[Size Korea scans, table 5](https://kftrj.org/_PR/view/?aidx=42667&bidx=3868),
the three groups of women averaged 0.62 to 1.34 cm of forward relief.
At the abdomen, breadth had gained about half the difference between
waist and hip breadth. These observations guide the transition into the
upper thighs. As BMI rises from 32 to 35, the fit fades out the pelvis
estimates and relies on the scan and local cues. The span conversion,
strength of each cue, sex adjustments and landmark offsets are modelling
choices. The surveys describe groups with different ages, postures
and sampling methods. They cannot establish
a single correct silhouette for an individual.

### Shape and load

`body/sections.ts` records relative contours from the adult references.
The front and side views differ in scale and angle. As in this
[3D shape analysis](https://www.jstage.jst.go.jp/article/jte/52/6/52_6_243/_article/-char/en),
shape can vary independently of size. For each of the 14
breast profiles, `body/anatomy.ts` fits four curves to each side of the
ribcage. The upper, lower, inner and outer contours are cubic B-splines
with ten spans each. They meet at a level peak and flatten to zero slope
and curvature at the attachment. The fitter blends adjacent curves by
direction and samples each skin control at its centre and six points
around it. The sample radius follows the local surface area. This smooths
the turn under the lower pole before the volume fit.

A thin-plate spline through the perimeter of the whole
anterior chest reconstructs a continuous rib wall, including the sternum.
It preserves the broad arc of a measured chest. Each side grows from that
wall toward its own projection axis. A firm, full upper pole curves back
into its attachment. Increasing projection narrows and shortens its footprint
and deepens the cap. The profile also sets the taper and lower fullness.
The cap's contribution decreases as the load outgrows the attachment.
Width and height grow with volume and fitted ribcage size.
The surface spreads sideways along the chest wall and around the lower curve,
tapering at the sternum and arm. Spacing controls attachment and splay changes
direction. The surface landmark and lower fold emerge gradually from the
flat chest through 80 mL per side. The centre of the attachment moves more
slowly to keep small volume edits from shifting the entire mound. It is
halfway to the profile's placement at 80 mL and reaches it at 160 mL.
As a natural breast grows, the upper curve extends farther up the chest
and tapers toward the shoulder. The lower curve carries more of the volume.
The fitter measures displacement on each side after spreading, preserving
asymmetry as the volume grows.

The [three-view ptosis scale](https://drstevens.nl/files/source/wetenschap/omschrijving/Rainbow%20Scale%20breast%20ptosis.pdf)
helps distinguish the height of the nipple from the depth of the lower
contour. The [comparison of implant profiles](https://pubmed.ncbi.nlm.nih.gov/30601325/)
and [3D measurements of augmentation](https://pubmed.ncbi.nlm.nih.gov/35011890/)
show substantial overlap in the resulting shapes. A round contour alone
does not imply an implant. On an augmented figure the dual-plane upper slope
blends tangentially into the upper chest wall without a stepped crease while
retaining firmer upper-pole fullness and projection.

The attachment grows more slowly as it fills the available ribcage.
Outside it, the surface wraps around a rounded pole. Its width, length,
tilt and fullness follow the profile. The blend depends on excess volume
above 365 mL divided by the elliptical attachment area. At 5 cm of
excess depth, the two profiles contribute equally away from the rim. Spacing and splay govern
how much of this growth goes inward. Where the free poles would overlap,
the fit leaves an elastic indentation for the contact solve. It spreads
the remaining volume over the free surface by measuring each side again
at every trial scale. The full bust tape follows a low
pole, while the waist, hip and pelvic outlines use trunk edges below
the ribs to exclude the overhang.

The front and side references guide contours. Absolute scale comes from
measurements, with substantial variation by cohort and method. In
[a standing scan study, tables 3 and 4](https://www.frontiersin.org/journals/sports-and-active-living/articles/10.3389/fspor.2022.821210/full),
97 soldiers standing in fitted sports bras averaged 365 mL per side, 15.8 cm
wide, 15.2 cm high and 4.4 cm in projection. Width and height are straight
distances between anatomical borders in 3D. Mean bust and underbust girths
were 89.7 and 76.9 cm. In a [different 3D scan study of 58 preoperative
patients](https://pmc.ncbi.nlm.nih.gov/articles/PMC11951940/), manual and
automatic landmark placement gave different widths and volumes. These are
scale checks. The model's displacement from the curved chest wall and the
study's measured projection use different landmarks.

[Scans of 356 women](https://pubmed.ncbi.nlm.nih.gov/28532249/) covered
48 to 3,100 mL. [Clinical cases](https://pubmed.ncbi.nlm.nih.gov/15959687/)
report still larger amounts of tissue removed per side. Resection mass
does not give the starting volume. Extreme proportions extrapolate the
sculpt and support rules beyond measured anatomy.

For the nine gluteal profiles, `body/sections.ts` supplies rear width and
side projection from waist to fold. In `body/glutes.ts` each side has its
own crown, inner wall, lower pad and curved attachment to the thigh. The
shape sets the height and sideways sweep of the crown, the cross section
toward the flank and the length and rise of the lower fold. A small seeded
difference in height and projection stays with the person. The two sides
turn inward and meet along the sacrum on one continuous skin. Where the
upper fans merge, a tapered attachment to the sacrum limits how far
pressure on one side moves the other. The estimated response time at
the centre is 8 ms.

The engine applies the difference from a neutral contour to the fitted
pelvis and compensates for circumference after sculpting. The strength of
an inferred tape follows the pelvis estimate. Additional outward relief
at the lower fold tapers toward 9 mm per side at a 96 cm hip girth and
scales with hip size. The positions of internal landmarks and fine folds
are sculpting estimates.

The nipple close-ups inform the proportions of the papilla and areola.
The ten profiles in `body/sections.ts` include estimates for shapes without
a plate. A [study of 600 adult breasts](https://pubmed.ncbi.nlm.nih.gov/18626683/)
gives a scale check for the diameters. After gravity and contact each side
locates the attachment on its own settled surface. Spacing and splay guide
the outward angle. Profile pitch, support and droop guide the vertical angle.
The attachment follows the locally subdivided skin through level six in
`render/areola.ts` and `render/nipples.ts`. Each side has its own surface
frame, curvature, relief and pigment. The local scale sets the
areola's outline, 16 per-person seeded 3D Montgomery tubercles, smooth-muscle
puckering, and dome or inversion dimple. The inversion control draws the tip
in gradually. The surface and contact solver share the same retraction
through changes of state. A raised collar blends into the
skin around the 96×128 papilla mesh. Its outer skirt extends under the
curved surface. In motion, the base stretches and shears with the skin while
a viscoelastic cantilever and contact solver (`sim/nipple.ts`, mirrored in
`render/dynamics.ts`) integrates inertia, firmness- and state-dependent bending
and axial resistance, subareolar cushion compliance, volume-preserving Poisson
radial bulge, and Coulomb sliding friction against moving palms, upper-arm and
thigh capsules, the opposing breast medial cleavage plane, and the floor.
The [fibrous papilla and more pliable areola](https://pmc.ncbi.nlm.nih.gov/articles/PMC4115772/)
share a normal load like two springs in series. Papilla radius and projection
affect bending and shortening. The area of the surrounding ellipse sets a
separate recovery rate. A soft, puffy patch yields more and a broad patch
returns more slowly. Each layer has its own travel limit. Even under deep
compression the tip is measured from the moving base. The volume mesh
already carries the breast's mass, so only the raised layer adds local
inertia. Its displacement carries the collar and tapers into the skin
around the rim. The rates and relative stiffnesses are estimates.

`sim/material.ts` estimates density, stiffness and damping in two layers
between the muscle wall and the skin. The breast mixture uses nominal
densities of 930 kg/m³ for fat and 1,040 kg/m³ for glandular tissue,
within the ranges in PMCID PMC9143271. Each cell distributes its mass
(rest volume times density) among its four corners. Age, fat depth,
muscle tone and local support affect how far tissue settles and how
it moves. The lean wall supports thin tissue on the limbs. The abdomen
and inner upper arm yield more. The same regional properties apply when
removing and restoring gravity. Skin fibres resist stretch more strongly
along the directions of support. They progressively stiffen under tension.
The standing solver uses the energy and its derivatives, while the CPU and
GPU dynamics use the corresponding stretch constraint. Studies of
[regional variation](https://pubmed.ncbi.nlm.nih.gov/29942420/) and
[dermal stiffening](https://pmc.ncbi.nlm.nih.gov/articles/PMC11101527/)
inform the behaviour. In the attachment zones at the
[sternum](https://pubmed.ncbi.nlm.nih.gov/24469163/) and
[sacrum](https://onlinelibrary.wiley.com/doi/10.1002/ca.23988), the same
weight increases stiffness and reduces sliding against the deep fascia.
The multipliers, boundaries and transition strains are estimates.

Natural tissue can shear under its own weight while retaining its resistance
to compression. The upper skin has room to stretch before the fibres pull
taut. The lower surface can shorten and rest against the ribs. Measurements
of [displacement under gravity](https://pubmed.ncbi.nlm.nih.gov/27776740/)
and [skin strain](https://pubmed.ncbi.nlm.nih.gov/28987871/) guide the scale
and direction of these changes. They do not predict an individual's shape.
The [distribution of strain during movement](https://pubmed.ncbi.nlm.nih.gov/32699646/)
also varies with location and volume. Each side uses its own load and
firmness. Support varies along its fitted upper and lower curves so that
the thin attachment stays close to the moving ribs while the thicker,
softer lower layer can shear and recover with a delay.

The unloaded lower contour turns back towards its own attachment before
the volume fit. A thicker layer of fat over the ribs makes the turn
shallower. The inner contours return separately to the sternum. Skin
is continuous across the bone, but the two lobes do not share a displacement
average across it. The same separation applies over the sacrum. Each mobile
column in these regions has a deep insertion. The connecting tissue can
shorten or rotate freely. Stretching past its unloaded length produces
tension. The standing solve includes that energy and both motion solvers
apply the corresponding constraint against the moving insertion.

For natural breasts, the lower surface hangs from higher on the ribs.
This approximates the
[fascial support above the lower fold](https://pubmed.ncbi.nlm.nih.gov/34998682/).
The rise grows with local projection and ptosis, levels off at 60 mm
and tapers to zero at the rim. The solver treats this rise and a
load-scaled 15 mm reference span as the two legs of a right triangle.
Tensile stiffness per unit mass falls with the square of its hypotenuse.
These dimensions and rates are estimates for the cage. The actual
unloaded length comes from the fitted surface and insertion.

The insertion turns with the ribs at each substep. As the torso leans
forward, more of gravity acts away from the ribs. The lower surface can
swing clear while the thin rim stays close. Inertia lets the tissue lag
behind a turn, and damping acts relative to the moving wall.
[Forward-lean measurements and simulations](https://ira.lib.polyu.edu.hk/bitstream/10397/80599/1/Sun_Optimization_method_determination.pdf)
guide the pattern of movement. The measured change in spacing does
not specify how far an individual's tissue should project.

This separation of attachment, sliding and contact follows the approach
used in [breast mechanics models](https://pmc.ncbi.nlm.nih.gov/articles/PMC4826386/)
and [Houdini's tissue solver](https://www.sidefx.com/docs/houdini/muscles/overviewvellum).
As in [Chaos Flesh](https://dev.epicgames.com/documentation/unreal-engine/chaos-flesh-overview?lang=en-US),
the volume mesh moves the much finer display surface.

Thin tissue follows the ribs closely. Farther from the chest wall, motion
persists longer after a step. [Treadmill measurements](https://pubmed.ncbi.nlm.nih.gov/21077006/)
give a scale check for walking. [Running measurements](https://pubmed.ncbi.nlm.nih.gov/22705551/)
also relate motion to breast mass. Augmented profiles keep a firm core and
attachment at every age. The surface layer shears more easily than the
deeper layer, with the same resistance to volume loss. This lets a rapid
turn load the two sides differently. Deeper implants have more support
to carry the extra weight, and a saved low attachment stays low.

For each side, the excess depth above also estimates the load per unit
area at the attachment. Increasing it recruits deeper support at the
lower fold, limits slip near the ribs and stiffens the tissue and skin.
The unloaded attachment follows the ribs as the spine twists. The fitter
leaves more room for both layers at the fold as contact extends downward.
The damping time grows with the load so the free pole can keep moving.
The mass still comes from the actual cells. [Running measurements](https://pubmed.ncbi.nlm.nih.gov/40489959/)
inform the direction of the size effect. The multipliers are animation
estimates and do not predict an individual's motion.

The live solver splits the constraints across several passes. To measure
how much support this loses, the fitter runs one motion tick from standing
equilibrium. It weights the vertical error by mass and fits a restoring
force for each side. Both CPU and GPU apply it along the moving torso,
leaving sideways motion and contact free.

`sim/engine.test.ts` checks height, girths, displaced volume and the named
shapes at rest, `sim/contact.test.ts` the contact model, and
`sim/dynamic.test.ts` motion: settling, contact, planted feet, clip changes
and that no breast or gluteal cell of an extreme body turns inside out.
`render/anatomy.test.ts` checks attachment geometry through deformation
and state changes.

### Local portrait fitting

**Reconstruct face** reads the full-size card PNG in a dedicated local worker.
It loads its own copy of the same head basis as the viewer, the detector, landmark model
and WebAssembly runtime from Ephemera. Only a usable face triggers the 15 MB colour model
(`parts.gnm`). Opening the viewer never starts a scan.

Choose a person and check the crop. **Add a second photo** accepts a local
PNG, JPEG or WebP up to 32 MB and 25 megapixels. Add up to four local
photos, selecting the same person in each group picture. Different
three-quarter angles can help with depth. For each addition the worker
remeasures the original crop and checks earlier choices against the same
sequence of views. It releases each decoded image before opening the next.
**Undo last photo** restores the preceding selection. **Use portrait only**
drops all the extra views.

**Apply face** saves 170 neutral identity coefficients, age at fitting and
the chosen appearance measurements in the encrypted `figure_profiles` row.
A joint fit stores the digest of the original single-view coefficients
so a group crop remains assigned to one person. Reloads and edits use the
2.70 MB `head.gnm` basis, cached in tab memory. Changing a joint fit with
the primary portrait alone replaces it with a single-view fit.
**Remove match** returns to the generated face with any retained edits.
**Discard crops** and `pagehide` clear temporary crops. The worker keeps all extra photos,
landmarks, camera and expression estimates off the network. All physiological
states share the fit.

1. [BlazeFace](../apps/web/src/figure/body/prediction/detect.ts) searches the whole picture and overlapping
   windows for small, off-centre heads. It ranks up to eight distinct
   candidates and falls back to the full frame if it finds none.
2. The small v4 [GNM Head Prediction](https://github.com/google/GNM/tree/main/gnm/prediction)
   landmark regressor (GLR) predicts 729 positions and their uncertainty
   on a 448 × 448 crop. Following [PhotoHuman](https://github.com/super3/photohuman/blob/fdcc34f76512f52f04f68a2f833ccf0905864f4a/docs/PHOTO.md),
   the worker refines the crop and checks mirrored and wider views. Disagreement
   reduces a point's weight. The worker uses 383 central skin points for
   quality checks, up to 151 additional surface points for the outline and
   16 iris points for colour and scale. Faces below roughly 80 pixels
   across, strong profiles and unreliable detections are rejected.
3. [The fitter](../apps/web/src/figure/body/prediction/solve.ts) solves
   for a shared neutral identity in all 170 Head face directions. Each
   view has its own perspective, position, orientation and 48 expression
   directions. A robust weighted least-squares fit first aligns the camera,
   then releases the strongest identity modes and finally the full set.
   The more oblique view carries less weight. When the cameras point
   in nearly the same direction, the fitter discounts repeated evidence
   so adding the same photo twice leaves the shape unchanged. For sufficiently
   large crops at distinct angles the last three passes also check the
   projected cheek and jaw against nearby image edges. Only an isolated,
   consistent contrast change along the outline contributes. Its constraint
   acts across the edge, leaving motion along the edge free.
   The [studio](../apps/web/src/figure/body/dense.ts) aligns the fitted head
   to the body with one scale and translation. The group mean continues
   into the scalp and throat without adding another random identity. The
   matched jaw carries its movement across the hidden side of the mandible.
   Manual shape offsets build on that surface. The fit blends into the scalp and neck and caps
   displacement at 8 mm. Under the chin, the fitted offset tapers linearly
   with depth to the fixed throat. This keeps the character's own contour
   there even when the portrait moves the chin. A smooth local limit keeps
   an outlier inside the mouth from weakening the fit elsewhere. Both eyes
   use a common scale.
   Hair and eyes follow the fitted head. Body measurements still come
   from the character.
4. [Colour sampling](../apps/web/src/figure/body/prediction/colour.ts) uses
   the six-class Selfie Multiclass segmenter on a larger crop. Confident
   cheek and forehead pixels inform skin tone and undertone. Hair samples
   drive root and tip colours. [Facial details](../apps/web/src/figure/body/prediction/appearance.ts)
   use local contrast and chromaticity to reduce the effect of lighting.
   When there is enough evidence, they describe iris colours, brow shape
   and colour, hairline, lip pigment, cheek warmth, orbital shadow,
   pore contrast, sheen, creases, freckles, a cheek mark and facial hair.
   The brow fit follows the curve that places the hairs. Freckles retain
   up to 16 positions, sizes and strengths on the cheeks and nose bridge.
   The clearest available samples of the eyelid crease and relative
   warmth at both cheeks, nose, chin and forehead feed the local shading.
   The largest crop supplies each available sample. Smaller ones fill gaps.
   Manual locks, fantasy skin tints and baldness take priority. All three
   matching options are independent. Unavailable samples leave the card
   values in place.

One view cannot reveal hidden depth. A second angle helps constrain shape
but cannot recover obscured features or separate all lighting from pigment.
Use clear, evenly lit pictures with both eyes visible. Enlarging a small
crop cannot restore lost detail.

### Bearing and gestures

**Movement > Bearing** sets the posture and gaze in Idle and Standing.
The neutral setting keeps the original motion. `body/acting.ts` fits arm
targets to the person's own joints and trunk, then layers a gesture over
the current pose before direct contact and the physical solve. The regular
foot supports remain in use. A second gesture lets the first ease out.
Direct contact interrupts a gesture, quiets the posture and discards new
cues until release. A placed arm stays under the player's control. A
stretch uses the free arm and shares the reach with the collarbone and
spine. Reduced motion skips this layer.

The **Gesture** menu plays a cue for the selected person. In chat, the
visible stage checks a newly finished character reply once for the same
cues. It recognises English greetings and actions. With several people
it requires a name that identifies one person. The viewer keeps only the
gesture and its timing in memory. Reopening the stage or selecting another
swipe does not replay the action.

### Motion and live soft-tissue physics

The WebGPU pipeline (`render/dynamics.ts`, `body/pose.ts`, `body/motion.ts`)
advances physics at 240 Hz in bounded batches. Only the displayed step needs
the full Catmull-Clark surface pass. The solver uses one body in both outfits.
The dressed surface adds the fitted garment offsets in the current joint
frame before subdivision.

- **Direct contact.** The studio and chat share `render/pointer.ts`. On
  pointer down, `render/pick.ts` intersects a camera ray with the current
  GPU skin control quads, the visible pelvic mesh in its moving frame and
  free hair guides of nearby figures. The closest hit owns the gesture.
  Input that arrives during readback retains
  its timestamps. A missed drag turns the row. The same ray serves keyboard
  input. A stationary mouse can also request one hit for the cursor.
  Camera motion and continued dragging require no further readback.
- **Stroke.** `render/contact.ts` traces a moving ray in short steps.
  The same bone bins used for arm clearance narrow the search. Candidate
  vertices follow their weighted bone transforms since the pick. Barycentric
  coordinates map the hit back to the captured surface, where tangential
  stretch builds up, slips and relaxes on reversal. Losing the surface ends
  the stroke. The figure's motion clock keeps running.
- **Pose.** The poser reuses the two-link arm reach for wrist guidance
  and aims the upper arm for elbow guidance. It excludes the moving arm
  when picking a support for its palm. A placed hand follows the support's
  local point and normal. A knee follows the tangent of its swivel about
  the hip-to-ankle axis, keeping the foot on its path. The viewer holds
  one placement until release, another touch or a change of tool or motion.
- **Resistance.** `render/response.ts` turns speed, travel at the picked
  depth and time under pressure into bounded moments along the joint chain.
  Damped springs yield about the authored pose. Changes in trunk velocity
  feed the neck spring so the head lags a sudden tug. The poser applies them
  after reaches and before skin correctives. An arm grab keeps the picked
  surface for the duration of the response. `sim/hand-clearance.ts` fits pads
  to the posed fingers and bins the surface triangles by moving bone. The
  forearm, palm and pads sweep from the last accepted pose against the trunk,
  legs, head, neck and opposite arm. Shoulder and elbow corrections resist
  inward motion while letting the hand slide along the surface.
  A knee can swivel about the hip-to-ankle axis without moving the foot.
  A grab slows that person's motion, including their part in a group
  gesture, while breathing and blinking continue.
  A raised sole settles towards its current footprint. Poses keyed directly
  on the legs use the same fitted sole landmarks and lower the hips only as
  far as reach requires. Release resumes the interrupted motion. Quarter
  speed changes the clock rate and keeps the solver step intact. Contact
  direction, speed and pressure influence gaze, facial movement, breathing
  and posture. Reduced motion leaves the expressive reactions off.
- **Indentation and shear.** `sim/pressure.ts` grows a connected patch from
  the hit triangle on the posed surface. Its size, compliance and recovery
  depend on the fitted column depths, masses and tissue properties.
  `render/pressure.ts` loads the outer layer of the volume during each
  substep, before the existing contact and recovery projections. A press
  acts inward. A sustained grab closes two pads on opposite sides of the
  contact, displacing tissue between them. A drag tensions the grip in the
  camera plane and signed angular travel twists it. The volume and fine
  skin use the same pad weights. Moving a stroke updates the patch while
  each column's fitted load turns with the body and skin retains its velocity. Finer
  damped skin modes resolve the fingertip and displaced rim before attachment
  limits, surface contact, strain and subdivision. Each point keeps its own
  velocity on release, even if the next gesture catches hair. Direct
  contact on the separate pelvic mesh loads its own spring or tissue
  field, leaving the skin behind it free to settle. A brush loads mobile
  hair guides before their length and body constraints. All of these
  interactions live only in the open viewer.
- **Player turns.** Dragging sideways on the background, holding Alt while
  dragging or using a turn button changes the heading of every visible
  figure. Dragging with both mouse buttons turns the row even over a figure
  and cancels any pending or active grab. The studio advances one shared angle on the
  240 Hz clock, limiting angular acceleration and speed. After fitting the
  footprints, the poser rotates the root and its travel about each person's
  own place on the rug. A planted sole swivels with the figure. The resulting
  joints drive contact, skin and hair through the turn and after release.
  The selected animation keeps playing.
  An instant preset change carries the standing load into the new orientation
  without adding an impact.
- **Idle.** A single figure follows a 24-second loop (`body/idle.ts`).
  Female figures face front for most of the dance. They bend at the hips,
  shimmy through the ribs and shoulders, rise into a hip sway and step
  around for a glance over the shoulder and a quick palm strike.
  The hand opens beside the face on the return.
  With two or more people in view, a separate 48-second loop
  (`body/ensemble.ts`) pairs glances, invitations and replies across the
  row. The dancers take turns leading. One steps out for a deep dip while
  another frames her face. They turn in opposite directions and reach
  with opposite hands, each fitted to that side of the settled hip.
  Companions can return a look without stepping. As the player turns
  the figures in place, the glance stays directed along the row and
  the inviting hand changes sides through profile. Changing the visible row
  refits the parts and resets motion history only where the pose changes.
  The clock runs through each loop so tissue and hair keep their velocities.
  Chest width and forward load limit the bend, twist and reach. The group
  routine also allows room for the thighs and abdomen in the fold.
  The solver fits each step to the legs and soles. Only the lifted foot
  turns, with the heel rising first and the toes flexing through the step.
  With reduced motion on, everyone shifts weight between planted feet.
- **Standing.** Selecting it in the viewer frames the group from the front once.
  Both soles stay planted as the pelvis sways gently. Weight shifts every
  30 seconds. A solo starts with a full hold. In a group the holds start
  at different points, the outer stances turn slightly inward and the eyes
  lead a glance between neighbours. A small nod and smile answer it.
  Reduced motion keeps the formation and uses the solo movement.
  The loaded hip rises, the other knee softens and the spine counters
  the tilt. The ribs and hands follow a little later. The transfer eases
  in and out with zero speed and acceleration. Breathing, gaze, hair
  and tissue keep running through each change of support.
- **Walk.** Each foot supports the body for 60% of a stride. Both feet
  briefly carry weight as the leading heel lands and the trailing foot
  rolls onto its toes. The solver uses the fitted soles and leg lengths
  to place both ankles before it bends the knees. This keeps a change of
  support from jolting the torso and driving a false impact into the skin.
- **Face.** The bake fits seven actions to GNM expression directions.
  Idle and movement drive asymmetric smiles, independent brow lifts, jaw
  opening, lip pursing and compression, nostril flare and cheek tension.
  A seeded resting expression, gaze and pupil changes give each person
  a distinct rhythm. The [eye controls](#eyes) change the live pose only.
  Brow hairs lie along the fitted skin and beard roots follow
  the same actions as the face. The teeth, gums and tongue sit inside
  the fitted arch, where lip separation controls illumination.

- **88-joint hybrid DQS-LBS + swing-twist + correctives.** The
  [GNM Body release](https://google.github.io/GNM/body/index.html) supplies
  the rig. Ephemera computes the pose corrections and tissue response.
  Twenty-four procedural limb twist helper joints (`0.25 / 0.50 / 0.75` along upper arms,
  forearms, thighs, and shins) are derived analytically from GNM's 64-joint
  skeleton and blended with hemisphere-aligned Dual Quaternion Skinning
  (hip-localized hybrid DQS-LBS for bulge-free deep hip flexion) plus
  pose-space musculoskeletal correctives (costal/diaphragmatic breathing,
  deltoid/pec/axilla, biceps/olecranon/cubital anti-bulge, gluteal
  preservation/inguinal anti-bulge, patella/calf/popliteal anti-bulge, and
  lumbar/oblique waist volume).
- **GPU volumetric XPBD soft tissue.** The studio advances the solver
  in 1/240 s ticks and carries fractional ticks to the next frame. It
  samples the skeleton at most five ticks apart. At 60 Hz each frame
  takes four ticks. Long stalls advance at most 1/15 s per frame.
  At a motion change each column carries the share of the standing load
  still aligned with gravity. Turning in place preserves the full load.
  A horizontal torso starts without a standing pull towards the feet.
  The solver clears the old velocity and applies gravity in world space.
  A new or rejoining figure runs this reset offscreen. If no tick is due,
  it solves one tick at the current pose without advancing the shared clock.
  The canvas appears after the GPU completes a frame with the entire selected row.
  The solver updates the active cells of the 38,400-tetrahedron cage and
  9,838 tension-only fibres in conflict-free batches, grouping each column's
  six tetrahedra into register-resident phased column passes and fusing
  small tail batches and inverted-cell star recovery into single-pass
  kernels. When WebGPU `subgroups` is available, interface contact and
  strand prefix scans use subgroup reductions with a portable shared-memory
  fallback. Each pass uses at most eight storage buffers. The solver couples
  shear and volume constraints and increases resistance to severe compression. Thin,
  stiff cells can oscillate even in a fixed pose. Each cell has a bound
  on its shear frequency from the rest geometry, shear modulus and node
  masses. The solver limits its shear correction at long time steps
  relative to that frequency while keeping the volume correction intact.
  Deep overhangs have broad cells whose volume ratio changes slowly
  with displacement. Recovery scales its reference length with unloaded
  tissue depth. Each live correction can move a node by up to 3.5 mm,
  or 5 mm when repairing an inverted cell. Only nodes next to a reversed
  cell get extra passes to resolve a fold against the floor and the inner
  wall. The solver checks neighbouring cells before accepting a correction.
  Each layer damps velocity relative to its own moving attachment.
  The shoulder attachment tapers to zero before the mobile breast and arm.
  Its springs act in two half steps around the elastic solve.
  The attachment damps motion relative to
  the muscle before contact, with an estimated damping ratio of 0.5.
  During deep flexion the back of the hip uses a larger linear skinning
  contribution. The solver relaxes compressed and overstretched cells in
  each pose before the moving tissue responds. At the front of the hip,
  the correction tapers over 3.6 mm to reduce sudden shifts in a deep bend.
- **Pressure and recovery.** An extra spring and dashpot in series follow
  the distance between the two mobile layers. A fast change in thickness
  meets extra resistance. During a sustained press the spring relaxes,
  leaving the elastic tissue to carry the load. A clip change clears this
  history. A [study of gluteal compression](https://pubmed.ncbi.nlm.nih.gov/22360834/)
  motivates the distinction between rapid and sustained loads. The single
  relaxation time per column and the 30% share of local shear stiffness
  are animation estimates.
- **Floor support.** The foot samples include the soles and the tops of
  the articulated toes for face-down contact. If the rest
  of the body reaches the floor, the pose solver also tests the rigid
  silhouette, the deep wall and the unloaded tissue columns. It sums the
  projected contact areas times their estimated pressure until the floor
  supports the fitted weight. Following the
  [elastic foundation model](https://artisynth.org/doc/html/modelguide/modelguide.html),
  a patch of thickness `h` indented by `d` has pressure
  `-M log(1 - d/h)`, continued along the tangent beyond 90% compression.
  The two layers act in series. Their constrained moduli `K + 4μ/3` come
  from the same material as the volume solver. The cage ends at the
  fascia. Over the shoulder, hip, thigh, calf and waist, an additional
  muscle layer can yield under pressure. An [MRI study of seated
  loading](https://cds.ismrm.org/protected/23MProceedings/PDFfiles/2778_XuiTUTQfN.html)
  shows appreciable deformation beneath the fat. The depth inferred
  from fitted girths, equal effective modulus and 60% compression limit
  for that layer are estimates. Rigid contact can carry the remaining
  weight. A forward bend keeps its stance while the legs support the
  pelvis. Near horizontal, unkeyed limbs relax and the skeleton can
  pitch to balance the support moment about the fitted centre of volume,
  carried with the pelvis. On the side the lower arm can rest behind
  the ribs. The unkeyed legs can swing together at the hips until a shin
  or sole touches down. An unkeyed neck can bend towards the floor
  on the side. Both swings have angular limits. Explicit limb rotations
  take precedence over these resting poses.
  The moving cage then resolves contact with the plane and redistributes
  tissue. The pressure estimate sets the pose, so the cage never receives
  a second copy of the body weight. Breathing and joint motion still
  leave room for both tissue layers against the floor, even over rigid
  ribs. At each step the deep and surface
  layers can shear relative to their moving attachments. Under pressure
  their travel parallel to the wall narrows as the pad flattens. This
  follows the direction of the [increase in shear stiffness under
  compression](https://pubmed.ncbi.nlm.nih.gov/37276651/). The strain
  limits and extra damping at high relative speeds are estimates.
  A cell resting on the floor can recover volume by moving along the
  plane. The contact solve interpolates the ribs, arms and legs with the
  same timing as the moving wall.
- **Hand contact.** The wrist and two outer knuckles define a moving,
  rounded pad on each palm. The solver measures penetration and relative
  motion against the same side of the trunk, hip and thigh. Contact area
  and node mass set the pressure response. Friction follows the moving
  hand and falls to zero on release. In Idle the hand draws back, strikes
  the rounded rear of the hip and lifts clear on the rebound. The reach
  eases near full elbow extension. Hand width and local tissue depth limit
  how far the palm presses into the settled surface. The solver drives
  compression and recoil in both mobile layers.
- **Sliding and contact.** The inner layer slides along the muscle wall
  within limits set by local thickness, attachment spacing and anatomy.
  The skin follows the ribcage surface through a height field. Opposing
  breasts, the gluteal cleft and each lower fold against the thigh use
  pairs of skin patches. The solver tests their travel over the substep,
  shares the correction by inverse mass and limits friction by the normal
  reaction. Limb capsules handle deeper arm, thigh and calf contacts.
  A limb's attached skin is excluded from its own capsule at the joint.
  Overhanging tissue can meet either thigh. During a deep squat the
  forward moment of the settled mass relative to body weight and leg
  length brings the trunk more upright. As the settled chest fills the
  space between the elbows, the arms swing outward before the hands
  reach forward and stay wide on the return. Idle and Walk also shift
  the swing back as width and forward load increase. Full-body framing
  leaves room for turns and for the hands during a squat or Idle dance.
  In a group, Face allows for the drop and forward travel of each dip.
  Camera clearance follows the fitted volume with the ribs.
  After smoothing, the lower breast stays supported by the ribs and
  the two sides of the gluteal cleft stay on their sides of the pelvis.
  The thigh separator follows the knees so it clears the stepping leg.
- **Breast contact.** The skin at the sternum stays attached. The two
  free surfaces can meet, flatten, slide and separate. A common tangent
  pivots about the fitted sternum. It balances moments of the indenting
  patches by area at rest and by mass in motion. Compression of the
  nearly incompressible layers displaces neighbouring tissue. The solver
  releases the load when a gap opens. Skin smoothing and subdivision
  preserve the indentation, with 0.05 mm per side to distinguish coincident
  faces. The final correction fades out before the fixed sternal strip
  so that neighbouring contact cannot pull that skin onto the tangent.
  This is a reduced model. [MRI measurements of compression](https://pubmed.ncbi.nlm.nih.gov/21452705/)
  show substantial variation in deformation between individuals.
- **Upper-arm shape and pressure.** The standing pose samples the fitted
  ribs and inner arm at the depth of the humerus. The forearm angles
  out as needed to clear the hip. The model caps that contribution at
  about 13 degrees, an estimate informed by [measurements of elbow
  carrying angle](https://pubmed.ncbi.nlm.nih.gov/16338730/). The fitted
  arm tape and muscle tone set the outer contour between shoulder and
  elbow. The muscle wall follows the same adjustment as the skin.
  Contact acts on the free surfaces. The lateral ribs support the
  weight of the flank, and the crease opens as the shoulder lifts.
  Standing and moving contact use the same skin patches on the chest,
  lateral ribs and inner arm. The humerus sets the direction of compression.
  The solver measures separation along that direction. Flank contacts
  share the 1.2 mm subdivision clearance even after sliding or lifting
  the arm. The breast uses a 5 mm envelope. A light spring carries the
  relaxed fold from first touch. A stiffer spring engages as compression
  exceeds the fitted resting depth. Both keep acting when motion stops
  and set the friction limit as the arm slides. The tissue layers
  provide damping. The inner capsule leaves the outer tenth of the
  fitted radius for two-way contact before it supports the flank.
  Pressure depends on the geometric mean of the two patch areas and
  their distance across the surface. Both sides can indent and rebound
  without changing the arm pose. The armpit fold scales with stature
  and arm girth. In the armpit the shoulder takes a smooth share of
  arm rotation before twist is distributed along the bone. The upper
  arm follows the bone and the breast root stays on the ribs. The
  narrowest wall triangles limit deep shear. At fixed insertions the
  same strain limit lets the skin travel twice as far sideways.
  The skin follows each joint, with a correction capped
  at 35% of the upper-arm radius. Two passes correct overlap from
  smoothing on the control mesh and a local estimate of the subdivided
  surface. They leave the simulated masses and velocities alone.
- **Pelvic motion.** During a bend, `sim/pelvic.ts` fits a shared position and
  pitch to the central skin controls so the folds, lining and underlying
  skin move together. The inner thighs yield against the current outer
  contour during a stride. Four elastic modes approximate the response to
  changes in gravity, inertia and thigh pressure. The material parameters
  are estimates.
- **Dynamic skin strain shading.** Per-half-edge rest length comparison
  (`strainPass`) refines stretch, compression, and a frame-independent 3D
  symmetric nematic stretch tensor across Catmull-Clark levels and packs
  quantized strain into `traits.w` (`render/surface.ts`, `render/visible.ts`)
  so `render/skin.ts` drives subtle capillary paling, directional pore
  elongation without tangent-frame seams, and taut specular lift under stretch,
  plus organic compression micro-creases with fold cavity darkening under
  buckling.

## Hair

In **Adjust anatomy > Hair**, **From card** restores the cut or condition
independently. Shortening the crown trims the sides to match and releases
ties the hair can no longer reach. Named cuts on a card fit the shortest
length they need. Trimming below 24 cm releases cornrows, below 22 cm
releases ties and below 14 cm releases box braids and locs. Lengthening
the crown restores the style and any longer side setting. The sides can
be trimmed separately under locs and box braids. Cornrows gather the
whole scalp, so the side control is hidden. A short fringe follows
the crop. Long Afro coils pack together as they grow.

Named styles in `packages/core/src/figure/hair.ts` supply defaults for cards,
including older profiles. Cuts keep the root and tip colours and change
texture or parting only when specified. Explicit measurements take
precedence. A parting or thinning hair preserves the existing cut length.
A breeze changes the resting drape and applies gusts during motion. Wet
hair hangs in tighter, darker clumps.

The palette and card reader share pigments. The editor shows sRGB and
stores linear RGB. A hair colour edit locks both stops separately from
the cut. The undyed root still supplies the brows and other body hair.
A reset releases the colour and allows a saved portrait swatch to apply
again. Only manual strand settings override the card's fibre properties.
For a colour-only preview the studio updates the pigments on the existing
figure and leaves its moving strands in place.

**Dye reach** moves the transition towards the scalp and **Transition
softness** sets its width. **Natural roots** reveals the undyed colour at
the base. Ombré uses the same transition across the head. Balayage varies
the reach by lock. Highlights, lowlights, split dye, fringe and underlayer
select locks at their roots. Both strand passes read the same colours and
stops from each guide. Earlier two-colour fits keep their original blend
from 26% to 93% along the strand.

### Styling a lock

**Style hair on figure** frames one head. Tap a lock or drag in the
direction it should go. **Brush** redirects the free lengths and **Comb**
also smooths the curl. **Curl** winds a section, **Trim** shortens it,
**Pin** clips it to the head and **Tie** gathers a little tail. **Release**
pulls a lock free. **Mist** dampens just that section. **Dye** paints a
lock from root to tip over the head's colour pattern. The menu beside the
tool name sets the radius and strength and can apply a stroke to a named
section without pointing at the figure.

In **Hair settings**, place a part or shift a tie using the figure or
the sliders. **Move tie** lets you tap a new position or drag from the
current one. Low ties stop at the nape. **Wash** wets the hair, removes
oil and keeps trim, tie, pin, release and dye strokes. **Dry** removes
moisture. **Clear styling** resets all hand styling while keeping the
hair condition. Undo and redo stay within the open session.

The profile stores up to 32 ordered strokes per person. They refer to the
roots in template millimetres, so a lock follows its wearer through head
fits and changes of pose. The studio fits a replacement scalp against the
same skin when only the dressing or condition changed. It swaps in the new
guides after compilation, leaving the pose and facial animation intact.

The groomer smooths abrupt bends after shaping a lock, holding both ends
in place. It checks the resulting length and turn angles and backs off
when the lock would fold or shorten too far.

### How hair grows

Nothing of a hairstyle is modelled by hand. Every cut is grown on the
finished head, so it fits whatever skull, ears, neck and shoulders the card
gives it.

1. **The scalp** (`body/scalp.ts`) has a hairline with temples, sideburns, an
   arch over the ear and a nape, a whorl at the crown, and a part that bends
   on its way back to it. Roots are planted by area. They thin out over the
   last millimetres and stand closer around the whorl, where hair turns away
   on all sides. The portrait fit or **Hairline height** adjustment shifts the
   front and temples within the cut. The skin shader reads the same line
   as the roots to tint the scalp.
2. **About 1,500 guides** grow from an even scatter of those roots
   (`body/groom.ts`). Long hair leaves the skin the way it is combed, rides on
   the hair already below it, and gives in to gravity where the skull turns
   down. It meets the skin through a distance grid, slides off the shoulder to
   the front or the back, and ends at the hem. Hair that is drawn back passes
   over the ear, and the sideburn hangs down before it. Short hair holds the
   angle it grows at and is brushed down onto the rest. Tails and braids fall
   from their tie (`body/ties.ts`). Each guide spends its own length getting
   to the tie, including its route over the skull. The rest can hang,
   coil or weave. A lock that falls short slips along its swept path and
   hangs free.
3. **A cut** (`body/cuts.ts`) is a handful of numbers: which way the hair is
   combed, its angle at the root and the tip, how far it stands off the skull,
   layers, a fringe, tips that turn in or out. Measurements on the card set
   the lengths. A cut that is combed towards the face and has outgrown it is
   swept aside. Recipes in `body/recipes.ts` section the roots and combine
   sweeps, gathers, twists, wraps and loose tendrils. The French twist rolls
   up a seam, the waterfall ponytail leaves the underlayer free, the crown
   updo winds several coils, the romantic bun sits low and pinned waves
   draw back two sections from the temples.
4. **Strands** follow up to three guides. Towards the tips they gather in
   wisps around one of their own. Two guides on either side of a part, or that
   go different ways at the shoulder, share no strand. A head has at most
   110,000 strands and 4.2 million points. Distant heads draw a stable subset
   with wider fibres. Up to 124 fine hairs move independently on guides
   reserved from the same budget. Each carries just one strand.

To change a cut, edit its entry in `body/cuts.ts`. Compare it from the front,
the side, the back and above on several heads and in every clip.

`body/beard.ts` grows facial hair in the same way, without guides: the cheek
line from the sideburn to the mouth, the moustache with its groove, the patch
under the lip and the neckline each have their own length and grain. Stubble
is drawn by the skin shader along the same lines.

### How hair moves

`render/hair.ts` advances 24 points per guide on WebGPU using the studio
pose clock, with steps of at most 1/120 s. Each guide has pinned roots and
optional ties, XPBD length constraints and a preferred curvature.
`body/fibre.ts` derives mass per length and bending rigidity from a circular
fibre. Their ratios to a dry 70 µm hair set the bundle response. Water adds
mass, softens the fibre and narrows locks. Surface oil reduces slip resistance.
Cohesion attracts nearby locks at their edges while density pressure resists
crowding. Static charge separates dry strands, especially fine hairs.
These are calibrated bundle approximations.

The roots follow the head. Loose lengths below the neck take part of their support
from the shoulders, so a glance back does not drag the entire lock around
the neck, or a braid through the back. Tails swing more freely from their
tie. Each substep
interpolates the touched surface point between its last two displayed
positions. Friction slows the hair relative to that moving point. A 48³
grid holds nearby posed skin samples, average velocity and density. Every
node keeps the reach of its own lock from the skin, so a coil or a braid
stays out as well as its centre line does, and even short hair gives way to a
neck that bends into it. Locks rotate with their moving guides. The same
interpolation supplies the strand positions and their previous-frame offsets.
Contact is approximate. Fine flyaways can still cross the skin or each other.

### How hair takes the light

`HairLighting` (`render/light.ts`) works out the three paths of
[Marschner's fibre model](https://graphics.stanford.edu/papers/hair/) with
the lobes of [Karis](https://blog.selfshadow.com/publications/s2016-shading-course/karis/s2016_pbs_epic_hair.pdf):
a white highlight off the surface, a coloured one from inside the fibre, and
light that shines through from behind. Each strand's scales lift a little
differently, which breaks the bands up into glints.

- **Sunlight** fades with the depth of hair between a point and the first
  strand in the sun's shadow map (`render/sunlight.ts`). One lock shades the
  next softly, and a hand or the head altogether.
- **Light of the room** reaches a point through what the hair and skull leave
  open. `render/shelter.ts` measures that once per head: it adds up the
  strands' areas in a grid, looks out from every point in 18 directions and
  keeps the mean and the way most light comes from, in four bytes. As in
  [Indiana Jones and the Great Circle](https://advances.realtimerendering.com/s2025/content/Strand%20Hair%20in%20IJGC%20-%20Final%20Slides%20(Post-Conference).pdf),
  the result still holds in motion because hair keeps its neighbours.
- **Scattered light** takes on the hair's colour as it goes deeper. Pale hair
  passes on most of what it meets, so its shade fills up again.
- **Fine strands** are drawn a whole pixel wide or not at all, by a lot that
  belongs to the strand. As many are drawn as together cover what all would.
  A smaller blended pass softens the edges.

## Makeup and accessories

**Makeup** has six editable presets plus **None**. The saved edit contains
the individual settings. Foundation, blush, contour, highlighter, freckles,
marks and paint use the moving skin's material coordinates. Liner and
shadow follow the fitted lids. Mascara changes the lashes themselves.
Lip colour follows the mouth, with finish and gloss controlling roughness
and reflection. Moisture thins pigment under the tear film. These controls
leave the portrait fit, original complexion and skin marks intact.

**Accessories** fits glasses, earrings, nose and brow jewellery, necklaces,
wrist pieces and rings to landmarks on the reconstructed body. The studio
moves each mount with its joint. Drops and pendants swing under gravity
with a fixed link and contact against nearby fitted skin samples. The
approximation uses the local resting surface and does not resolve individual
strands against the jewellery. Hairpins, barrettes, ribbons and scrunchies
rest on the groom. A three-by-three patch estimates the local slope.
The headband follows the crown and presses down the guides under its arc.
Changing its fit updates the scalp without rebuilding the person.

## The picture

`Studio` (`render/studio.ts`) renders with three.js on WebGPU. Compute passes
subdivide each skin mesh twice globally, to level three across the full trunk,
neck, legs above the ankles, arms above the wrists and facial landmarks, to
level four across the breasts, upper chest and anterior shoulder transition,
sternum, buttocks, full mons and inguinal groin, navel bowl and fine
facial contours, and to level five around the eyes, nose, lips, breast and
gluteal folds, midline and groin. A sixth level doubles sampling along the
sternum, gluteal cleft and anal margin and around each papilla attachment. The renderer combines levels three through six into a single sparse operator
from level two, compresses subdivision level pairs with an exact 32-bit
weight dictionary, shares one `INDEX | STORAGE` triangle buffer across
tiers, and alternates between two position buffers across displayed poses.
Visibility-buffer rendering selects among three conforming tiers with
hysteresis by projected pixel size: the full 2.52M-vertex, 5.03M-triangle
level-six mesh partitioned into 15 anatomical frustum bands (alongside
frustum culling of off-screen pelvis, foot and nipple meshes) on close-ups
(`< 0.90 mm/px`), the conforming level-three mesh (about 1.20M vertices and
2.41M triangles) at high-DPI full-body solo distances (`0.90` to `1.85 mm/px`),
and the conforming level-two mesh (about 508k vertices and 1.02M triangles)
at wide group and lower-DPI distances (`>= 1.85 mm/px`, returning below
`1.70 mm/px`). Each breast has a level-five
patch across the pole, inner curve and lower fold. The two surfaces form the
cleft without a carved groove. Local refinement also covers the ear,
jaw, clavicles and navel. Between levels the renderer checks how far the
control points moved along the surface normal. It refines sharply curved
areas and uses both faces of each shared edge at a resolution boundary.
The shared mesh refines the full range of seeded forehead
grooves, including the shoulders on either side of each groove.
The renderer caches fixed facial relief in
template space and updates expression folds with the pose. The passes add
muscle, anatomical landmarks (clavicles, suprasternal notch, sternocleidomastoid
and spinal furrow, patella and Achilles tendon), cellulite dimpling, areola,
mons, labia majora, gluteal, perianal, cloth, seam, and nail relief. In `render/glutes.ts` each fine crease follows the same curved
attachment as its pad. The recessed anal opening, rolled margin and radial
folds follow the centre and slope of the subdivided pelvic floor. The
width scales with the fitted height and hip girth. The transition
fades before the rising cleft as the legs flex. Pigment and relief use
the same coordinates. The opening is closed at rest with no interior passage.

Closed high-poly individual bare toes with
overlapping interdigital web patches (`render/feet.ts`), bilateral high-poly 3D
nipple papillae anchored to the refined chest limit surface
(`render/nipples.ts`), and pelvic anatomy (`render/anatomy.ts` and
`render/vulva.ts`) share the body's skin shader and screen-space subsurface
scattering.
Switching **State** updates the relief buffers in place. **Clothed** adds
knit training clothes and 2×2 ribbed cotton crew socks with elastic bands
and flatlock seams.

**Clay**, a development-only view, uses the same fit and motion with a matte
blue-grey finish and soft fill light. It skips skin textures, skin scattering
and pubic strands.
The camera can tilt lower and magnify up to 3× without crossing the floor
or body. A view preset resets magnification.

Both finishes use the same closed pelvic mesh. In `render/vulva.ts`,
417 cross sections run from the mons to the perineum. Each inner fold
has two walls and a rolled free edge. A groove separates it from the
outer fold. The hood rolls over a rounded glans. The vestibule includes
the urethral recess, an entrance rim and a folded,
blind-ended lining. Neighbouring parts share edges. Separate UV charts
meet at the fold roots so the depth of the lining does not stretch
surface detail on the exterior. The shoulders and both ends blend back
into the body's surface. Only the sculpted folds form the central crease.
The shadow mesh samples the same positions at every other row and column.

The body follows each outer edge's position, width and slope. The central
skin turns underneath the folds and sits behind the lining. At either end,
the join tapers back to the moving body. Thigh contact
uses the measured width on each side and the lower of the two margins
so a crossing thigh clears the longer fold. All passes keep the skin
intact when a moving thigh crosses the axis of the entrance.

The eight profiles in `body/sections.ts` vary the outline of the free margins
independently of outer coverage. They draw on [adult labial contours](https://www.frontiersin.org/journals/surgery/articles/10.3389/fsurg.2022.961247/full).
The photographs show the folds extended sideways. Resting projection,
thickness, drape and response to movement are modelling estimates.

Skin colour combines melanin, blood and warm or cool undertones across
Fitzpatrick tones I through VI. Synthesized linear maps describe regional
variations on the shared template, unpacked into WebGPU `DataArrayTexture`
layers so each regional tile wraps seamlessly with independent mipmaps and no
extra texture binding slots. The person's seed places the detail before shaping
or motion.

- **Body.** `detail.avif` (4096 × 4096, unpacked into four 2048 × 2048 layers)
  separates supple torso and inner-limb micro-relief (layer 0), sebaceous
  upper-back, shoulder and outer-glute pores (layer 1), follicular thigh, shin
  and forearm relief (layer 2) and pleated joint/flexor creases (layer 3).
  Two incommensurate oblique octaves with subtle rest-space domain warp blend
  across three projections without tiling. `tint.avif` (4096 × 2048, two
  2048 × 2048 layers) carries fine epidermal melanin, lacy reticular
  capillaries and tapered body hair in layer 0, plus anatomical stretch marks
  (striae), perifollicular stippling and dry-versus-sebum micro-roughness
  breakup in layer 1. `body.avif` (4096 × 2048, two 2048 × 2048 layers)
  separates organic freckle clusters, solar lentigines and pinpoint angiomas
  in layer 0 from sparse melanocytic moles, body blemishes and healed linear
  micro-scars in layer 1. Regional shading adds Voigt's/Futcher's ventral-dorsal
  limb lightening, joint and crease hyperpigmentation (knees, elbows, axilla,
  inner thighs, navel, ankles and posterior neck), optional tan-line masks,
  anatomical dermal veins, ear translucency, flexion creases, and GNM
  joint-anchored flush and sun exposure (`render/paint.ts`).
- **Face.** The 2048 × 2048 GNM Head chart locates pigment, warmth and surface
  oil (`face.avif`). The bake measures distance along both chart axes to set
  slope strength. The pore maps soften over eyelids and give way to lip
  furrows, with visible forehead micro-texture. `face-age.avif` (2048 × 2048)
  adds smooth broken folds around the eyes, brow, cheeks and mouth. Age,
  expression and the individual's crease strength control their depth. The
  solver measures the resting eyelids, brow, cheeks and mouth from the
  assembled head. The left and right folds follow those measurements in
  the mesh and surface shading. Forehead shading follows the same seeded
  bends as the mesh. Pigment spots grow in place as deep creases develop. A
  [512 × 512 layer](../apps/web/src/figure/render/complexion.ts) per person
  adds crisp two-lobe facial freckles, beauty marks, local pigment, warmth,
  oil and relief from the recipe and optional measurements. These marks follow
  the resting surface through movement. No photograph is used as a texture.
- **Light.** The renderer carries height gradients into the posed tangent
  plane. Fitted muscle relief, local fat depth, regional sebum crests and
  micro-cavity specular occlusion control highlight width, roughness breakup,
  vein visibility and hollow depth across pores and body landmarks. Fine relief
  that falls below pixel size broadens the reflections. Screen-space scattering
  softens diffuse light separately from the surface film and fine hair sheen.
  Skin shadows bias along the smooth geometric normal rather than micro-bumped
  pores, apply grazing-only slope relief with 6-tap rotated Vogel PCSS
  filtering (using a single hardware 2×2 PCF lookup on clear sunlit skin and
  a 4-tap rotated Vogel room-shadow filter when blockers are present),
  compile only each material's shadow path (skin, clay, hair, veil/brow or
  room) against the shared depth maps, and gate back-facing subsurface
  transmission on a 4-tap rotated Vogel thickness test so backlit ears and
  thin ridges glow smoothly without terminator artifacts.
  Local UV scale, directional arm veins and highlight filtering adapt
  techniques from humanLab to the GNM mesh.

The separate 4096 × 2048 linear `areola.avif` (2048 × 2048 relief and
pigment/vascular/pucker panels), 4096 × 2048 linear `vulva.avif`
(2048 × 2048 micro-relief and melanin/vascular/moisture panels across three
gutter-isolated charts for left exterior, centre lining and right exterior),
and 4096 × 4096 linear `pubic.avif` (four 2048 × 2048 modular layers at an
82 mm tile unpacked into a WebGPU `DataArrayTexture` carrying mons Langer's
grain and angled follicle ostia, co-registered shaved root pips and curved
regrowth micro-hairs, post-shave micro-erythema with pelvic mottling and satin
roughness breakup, and bikini-border vellus with micro-vascularity and inguinal
tension lines, all generated by `scripts/figure/complexion.py`) use their own
local coordinates, alongside `intimate.avif` for the male sculpt. Both body
skin and outer keratinized labia majora evaluate `pubic.avif` through one
shared `evalPubicSkin` pass calibrated across Fitzpatrick I to VI and aligned
to `pubicProfile` (`body/pubic.ts`), where coiled 3D mons strands snap to
`joinVulvaPoint` on `hipsMount` and outer-majora/commissure strands ride
`pelvisMount`. On the female
sculpt, piecewise-monotone longitudinal UVs lock the hood, glans, frenulum,
urethral meatus, canal rugae and fourchette onto canonical atlas landmarks
across all eight profiles and four states, while outer majora flanks and ends
blend back into the body's resting surface and capillary maps. Each breast has
its own seeded rotation, its attached mesh and surrounding skin share the same
fitted coordinates, texture filtering follows the projected chart, and both
surfaces use unit tangents for the normal map so widening the patch does not
introduce a step in relief at the collar.

### Eyes

`body/eyes.ts` fits each lid to the measured corners, eye pivot and resting
contour. The shared displacement in `render/eyes.ts` follows a curved section
of the globe with a small corneal correction. A residual keeps the fitted
open and closed shapes. Vertical gaze moves the upper lid farther than the
lower. The fold follows the margin and lash tips rotate as their roots move.
Skin, lashes, wet rims and the shadow on the eye use the same pose.

The lower rim collects fluid near its lowest point in the current head
pose. The curved pool refracts the iris and reflects the room as the eye
turns beneath it. **Watery** holds it below the spill level. During **Crying** each
eye fills at its own rate and a blink squeezes more fluid into the rim.
A spill follows projected gravity down the cheek. The moving highlight
and drying trail stay in the skin's coordinates when the head turns.

The centre and rim are shared by default. When the card or editor
distinguishes sides, the first pair colours the left eye and the additional
pair colours the right. For an explicit pair such as “one blue eye and one
green eye”, the local reader assigns colours in that order unless the cast
names the sides. A single portrait sample cannot overwrite a two-colour pair
or a manual choice. The expression control in the studio and chat directs
one person at a time and saves nothing to the profile.

Each iris has its own texture orientation. Fine radial fibres bunch as
the pupil expands. The cornea reflects the sun,
the window and the cooler ceiling above the warm floor. The moving lids
shade the reflection.
The eye shader traces a ray through a spherical surface to the recessed
iris using a [reduced eye model](https://opg.optica.org/ao/abstract.cfm?uri=AO-46-26-6595).

### The reading room

The rug meets the soles at the simulation's ground plane. The parquet lies
just below the pile. The bookcases, settee, writing desk and record cabinet stand
outside the movement area. For a wide group the walls move out with the
furniture, keeping each piece at its original size. The camera can pass
through the near side of the room. Anything hidden for the camera still
casts shadows (`render/room.ts`).

The browser builds the furnishings in metres and batches their geometry by
wall (`render/furniture.ts`, `render/joinery.ts`). It draws the grain, cloth,
rug, print and distant trees into one texture atlas and projects the low
parts of the furniture onto a separate floor occlusion map
(`render/finishes.ts`). Neither needs an asset request.

One directional light shines through the window. It stays fixed as the
camera moves. It has two orthographic shadow maps (`render/sunlight.ts`).
One holds the people alone and is fitted to the row, with room for a squat
and raised hands (`stageOf`). What reaches further casts no shadow, so check
a new clip against it. One person gets about 0.8 mm a texel, and a wider row
shares the same seven million texels. The other holds the room, which never
moves, so it is drawn once for each cast. Every surface reads both. Nobody
appears in the coarse map, which would draw stripes on skin and cloth.
The distance to the blocker controls the softness of the shadow edge (PCSS).
Skin follows its own slope between samples, so that a tilted surface does not
shade itself. The depth of a point behind the first surface also estimates
how far light travels through thin skin, where blue attenuates faster than red.

`render/daylight.ts` computes what a chest-high eye sees of the unfurnished
room: the bright window, the plaster and textiles, and the sunlit part of the
far wall. This environment map gives the diffuse fill and the reflections.
It knows nothing of the people, so skin and cloth subtract what the limb
ellipsoids of `render/rays.ts` hide of the window, by an analytic cone test
without noise. The lamps are unlit.

### How a frame is drawn

A figure has more triangles and strand pieces than the picture has pixels, so
most of the work is in not shading what nobody sees:

- **Numbers first.** Body skin, attached high-poly anatomy (nipples, bare feet,
  and pelvic anatomy), and opaque hair are drawn once for the number of their
  triangle or strand piece alone (`render/visible.ts`, WebGPU's
  `primitive-index`). A pass over the picture then works out position, normal,
  and analytic texture/UV gradients from that number and shades every pixel
  once, eliminating quad overshading and depth overdraw. Stencil marks tell
  skin, attached parts, hair and people apart. Clay draws untextured
  attachments directly. On devices without the feature or with too few
  bindings, the studio shades all materials as it draws them.
- **Hidden strands stay out.** Off-screen hair keeps moving and casting
  shadows, but skips the visibility pass. For visible volumes, `render/sieve.ts`
  pre-culls sub-threshold solid scalp segments, draws surviving early and late
  segments as 4-vertex indexed indirect quads with analytic solid widths (no
  fragment discard), and emits a separate order-preserving Hi-Z-culled
  translucent edge veil with 2-tap TAA transmittance shadows. Short stubble
  blends directly over the picture, leaving underlying skin diffusion and
  motion intact.
- **Only what shows is worked out.** The skin materials (`render/skin.ts`)
  region-guard anatomical masks, garment SDFs, and hand/face/pelvic features,
  fuse base triplanar skin fetches into one 3-axis pass, use single-cell
  jittered procedural spots, exact 2x2x2 Worley follicles, and 3D cold
  goosebump papules instead of 27-cell Worley loops. Multi-octave 3D
  Perlin mottling (`render/mottle.ts`) is computed once per vertex (packed into
  24-bit float32 channels and preserved across Bare/Clothed and State toggles).
  After fitting, `traits.x` packs fat depth and signed muscle relief together.
  Both paths decode them before interpolation. Total displacement retains
  full precision in `traits.y`.
  The body shadow caster samples the moving, displaced skin at level-one
  edge midpoints across the whole body and quarters the edge spacing (level
  two) across the anterior chest, breasts, neck and clavicles, navel, front of
  the hips and groin, gluteal folds, and level-three-plus facial contours
  (ears, nose, lips, eyes and jaw).
  Both sides of an edge use the same samples. This keeps the mesh closed
  and lets light reach the bottom of narrow creases. Attached anatomy
  and long hair strands use stride-2 decimation.
- **Indirect light.** Short rays against the visible depth buffer add 4-step
  millimetre contact shadows, ambient occlusion and diffuse colour bounce
  (`render/transport.ts`). They run at half width and height with decoupled
  azimuth and elevation noise across all surfaces. Skin samples two
  antithetic stratified directions for occlusion and bounce; static room
  geometry and the floor sample one. Hair stands in the way of these rays and has
  [light of its own](#how-hair-takes-the-light).
  A depth-aware 9-tap (3×3) bilateral filter smooths indirect bounce across
  curved limbs while preserving silhouettes for each full-resolution pixel.
  In a fold, the opposite surface may be hidden from the camera.
  `render/folds.ts` estimates its share of blocked sky with
  [oriented surface discs](https://developer.nvidia.com/gpugems/gpugems2/part-ii-shading-lighting-and-shadows/chapter-14-dynamic-ambient-occlusion-and),
  using a single pre-loop bitmask pass to cull non-overlapping tiles.
  The discs follow the current contact area, orientation and separation.
  This attenuates indirect light as the surfaces approach each other.
  The effect fades at the patch boundary and leaves skin pigment unchanged.
- **Path tracing** starts on. It adds one diffuse bounce beyond the
  visible surface. Secondary rays test the floor and per-person bounding
  spheres before moving ellipsoids fitted to the skeleton and body
  measurements (`render/rays.ts`). Each hit checks visibility along the sun
  direction. The furnishings contribute to the screen-space pass only.
  Secondary rays cannot see offscreen furniture or individual triangles.
  Tracing costs more GPU time, especially with several people.
- **Focus.** Power-spaced separable screen-space skin diffusion passes also
  soften the room behind the camera's focus point. A separate coverage value
  keeps the room filter from pulling skin or hair into the background
  (`render/darkroom.ts`).
- **Temporal antialiasing.** Each frame uses a new subpixel offset and
  independent light samples (`render/samples.ts`). Motion from the last
  displayed surface and camera reprojects the previous full-resolution
  image. Depth checks reject newly exposed areas and nearby colours limit
  ghosting. When a lock moves, neighbouring hairs can cover the same pixel
  and share its lighting history. Tracing retains more samples where motion
  permits, including a second coverage cycle for hair when the pose stays
  still. Camera cuts, resizes and changes to the subject or materials clear
  the history.
- **Nothing for nothing.** Buffers that only shaders write are made by the
  graphics chip itself (`render/blank.ts`), and not filled with zeros from the
  page.
- **Frame pacing.** The renderer queues at most two frames and reuses the people's
  shadow map until the pose or scene changes. It suspends drawing when the tab is
  hidden or the canvas has zero width.

The page's current theme colours (`render/tone.ts`) tint the room finishes
and the backdrop beyond the cutaway. The camera faces the row from the
front and can tilt, pan and zoom. People keep their fitted heights and cast
order. In Standing the shorter of two alternating lines comes forward.
Spacing follows the radius of the fitted body through a turn, with room
for the weight shift. The camera fits each person at their own depth
and holds that distance through the movement. Other clips leave space for
a sideways stride even in profile. The solo Face
view frames the fitted chin, crown and ears once, then follows the live
head without zooming as the person moves.

## Figure Lab

With the web development server running, open `/figure-lab.html` in a
WebGPU browser. The lab uses clothed synthetic adults and the studio's
normal renderer and physics with a controlled clock. Capture A, change one
setting, then capture B. **Use settings** restores the choices for either
take. Play or scrub both together, click a point to mark a frame or click
a guide to track that lock. The lab samples 15 times per second at display
rates of 30, 60 or 120 fps. Takes stay in the page's memory.

Inspect peaks on the actual frames. Guide motion is measured relative to
the head and tissue motion relative to the driven skin. Nearby surface
samples estimate contact, depth and slip. The footprint check measures
the pelvis against the grounded feet. Changes in image brightness include
intentional movement. None of these alone establishes a visible defect.
For an identity comparison keep the same build and check measurements
and the maximum difference between resting contours. Timings include a
GPU fence and exclude readback frames. Memory counts the resources tracked
by the renderer.

## Where it runs

All simulation and rendering run in the browser tab. Meshes, hair buffers
and textures stay there. The encrypted library stores only the compact
[profile](#from-words-to-numbers).

Opening a figure loads three.js, the simulation engine, the 10.19 MB
`assets/body.gnm` model, the shared 2.70 MB `head.gnm` basis and 9.69 MB of AVIF surface textures through
`loader.ts` (decoded with bounded concurrency and freed from CPU memory after
GPU upload). `app/preload.ts` never prefetches them.

`use-studio.ts` keeps a studio on a canvas while its component is mounted.
The figure's page and the chat's stage (`../chat/Stage.tsx`) each put their
own controls around it. The chat keeps one canvas for a visit and moves its
element between the places that can hold it (`../chat/character-view.tsx`),
so a new reply or a docked Session never opens a second studio. Out of view
the canvas is hidden, which stops its frames. `use-reading.ts` gives both the
saved people; only the page asks for a new reading.

The first textured close-up requests `assets/face-hd.avif` (4.11 MB). Its 4096 × 4096
GNM Head chart and the 512 × 512 base map (`pores.avif`) come from the same
height field. The studio shares one GPU upload across people and switches
the existing pore sampler between near and distant views. The base material
remains available while loading or if decoding fails.

The decoded model, static Catmull-Clark `WeaveTopology`, packed scans
and a small LRU of built figures stay in tab memory until `pagehide`.
Reopening a cached fit skips subdivision and simulation setup, but the new
device compiles its shaders again. Figures
with live chat changes bypass the LRU. The studio releases the GPU device
when you leave the page and the figure's buffers when another takes its place.
Device and model load side by side. The scans follow the model, while the
calculation can start as soon as the model and measurements are ready.
The browser unzips the model and refines the mesh while the rest arrives.

Shaders are the slowest part of a first visit: a graphics driver compiles what a
frame meets one after another, which takes seconds for the first figure a
machine ever draws. So a figure is made from its description first, without a
body, with a stand-in for everything that will grow on it (`Figure.rehearse`).
`Darkroom.prepare` compiles the stand-ins while the body is calculated.
Each studio does this once per finish and pelvic anatomy. The female
sculpt binds an additional buffer for its moving outer contour.
Once the scalp is fitted, it compiles the selected hairstyle's materials and
compute passes with the same directional light before drawing the first frame.
Only small shadow shaders are left to the frames. A new material belongs
among the stand-ins or the fitted meshes. `e2e/figure-studio.spec.ts` fails
if a frame has to compile a large shader itself. It drives the production
build, so Clay's shaders are not covered.

Only the on-demand portrait worker runs WebAssembly. The page passes it
the image and model bytes and terminates it on completion, cancellation or
timeout. The [production policy](PRINCIPLES.md#2-private-per-user) blocks
network requests from the worker. The main thread runs long calculations,
including the body simulation, as generators (`Work`) scheduled by `paced`
(`body/work.ts`) in 9 ms slices that let every waiting task go first, so the UI
stays responsive and downloads are heard of in between. The soft-tissue
cage (which needs mesh simplification) is precomputed while packing the data.

On browsers without WebGPU, the page still lists the parsed facts and explains
what is missing, and loads neither model nor textures. If the browser reclaims
the GPU device, Try again opens a new one. `e2e/figure-studio.spec.ts` draws a
group in full Chromium under the production CSP and needs a machine whose GPU
offers `primitive-index`.
`e2e/figure-portrait.spec.ts` runs the real inference and renderer on a
pair of synthetic characters in Chromium.

## Limits

- Picking follows the posed control mesh, pelvic mesh and hair guides.
  Very fine silhouettes and details such as lashes can differ from these surfaces.
  The pose resists a bounded load. It cannot fall, take an extra step or
  be lifted off its supports. Resistance and local skin response are
  approximations, and a sampled reach constraint can miss thin contacts.

- The reference views constrain surface shape. They provide no measured
  tissue composition, stiffness, contact forces or motion trajectories.
  The model has no clinical validation. The solver excludes degenerate
  or inverted rest cells. Sparse patches can miss contact between samples.
  A few thin cells behind the arm can still invert when the hand reaches
  the hip in Idle. Deep bends can also invert cells near the armpit or
  abdomen. The smoothed skin can overlap in a fold. The mesh has fixed
  resolution in the volume solver. Extra surface samples smooth contours
  and carry detail without adding independent moving masses.
  At scales many times larger than the body, thin cells at
  the attachment can collapse. Floor support assumes a firm level plane,
  assumes uniform density for the centre of mass and solves only height and
  a limited pitch. It does not simulate a mattress or passive articulation
  of every joint. An explicitly braced limb can unload nearby tissue.
  Nipple-areola dynamics approximate the papilla with a viscoelastic
  cantilever and the surrounding tissue with a yielding base. Local contact
  samples the tip. Contact is within one body. The palm
  approximates pressure over a patch. Individual fingers and garment
  thickness have no separate collision solve.
- Supported ranges are ages 18 to 90, heights 145 to 205 cm, and BMI 15 to 55.
  Out-of-range heights and BMIs clamp to the nearest edge. The numerical
  age parser also clamps recognized ages up to 120 and defaults to 30
  for unknown ages. The Studio checks the cast's original age separately
  before using any of these estimates.
- The source scans come mostly from North American and European adults, and
  the face model defines four base groups; other ancestries blend those four.
- The face can show a scar and a beauty mark, and body skin supports scattered
  healed micro-scars, moles, blemishes, stretch marks, vascularity, body hair
  and tan lines. The viewer omits placed custom body scars, tattoos,
  horns, tails and custom outfits. In bare mode, sculpted five-toe
  forefeet replace the scan mesh's smooth toe caps.
- The extraction model can read cards in any language. The local fallback
  recognises numeric measurements but uses English vocabulary for descriptions.

## Rebuilding the data

The normal build uses the checked-in assets. To rebuild the prediction
assets, keep the same `facial.npz` used for the body. The packer checks
SHA-256 digests of the pinned networks, weights, point data and notices.
It verifies the selected landmarks against the body within 10 micrometres.
The bake maps 10,891 shared vertices between Head and Body. The identity
field uses 2 micrometre steps and fades over 22 mm at its boundary.

`apps/web/src/figure/assets/body.gnm` is derived from GNM Body and GNM Head
(Apache-2.0; see `apps/web/src/figure/assets/NOTICE`). Rebuilding requires a
checkout of <https://github.com/google/GNM>, [uv](https://docs.astral.sh/uv/),
and Blender. Set `GNM` to the checkout directory. The first bake downloads
the Body v4.0 and Head v3.0 weights into the selected cache if absent.

```sh
export GNM_CACHE_DIR="${GNM_CACHE_DIR:-.gnm}"
uv run --no-project scripts/figure/pack.py "$GNM" raw.npz
blender -b --factory-startup -P scripts/figure/openness.py -- raw.npz openness.npy
uv run --no-project scripts/figure/pack.py "$GNM" raw.npz openness.npy
uv run --no-project scripts/figure/facial.py "$GNM_CACHE_DIR" "$GNM/gnm/shape/data/landmarks/head_sparse_68.txt" "$GNM/gnm/shape/data/semantic_sampler/identity_decoder_model.npz" facial.npz
bun scripts/figure/pack.ts raw.npz facial.npz apps/web/src/figure/assets/body.gnm
bun scripts/figure/prediction.ts facial.npz
```

`body/packing.ts` quantizes shape directions to 2 or 4 micrometre steps and
stores differences between neighbouring vertices. The browser decompresses
the gzip file natively. The bake preserves the original GNM surface density
over the chest, rear of the hip and front of the shoulder when simplifying
the simulation mesh. Other moving vertices follow the closest point on a
nearby triangle with a compatible surface normal.

For a face-only rebuild, run `facial.py` against the cached models, then
pass the existing `body.gnm` in place of `raw.npz` to preserve the original
body arrays, rig, eyelid basis and simulation cage. Rebuild the prediction
assets from the same data.

Rebuild the synthesized skin maps from the shipped `body.gnm` with `avifenc` on
the path. The script encodes full-range 4:4:4 data with identity matrix
coefficients to keep the channels separate. Supply an output directory
as the optional argument to compare a bake without replacing the assets.

```sh
uv run --no-project scripts/figure/complexion.py
```

## Anatomical shape references

The optional plates in `docs/figure-references/` guide sculpting in
`body/anatomy.ts`, `body/glutes.ts` and `render/nipples.ts`. Git and Docker
exclude them.
The app never reads them. Names follow `packages/core/src/figure/spec.ts`.
Each neutral pose pairs a right profile (`<shape>_side.png`) with a front
or rear view (`<shape>_front.png` or `<shape>_rear.png`).

- `breasts/` covers all 14 `BREAST_SHAPES` from the front and side.
- `nipples/` includes front and side close-ups of the `classic`, `flat`,
  `prominent` and `puffy` profiles.
- `butt/` covers all nine `BUTT_SHAPES` from the rear and side.

`manifest.json` lists dimensions, views and summaries. Open `gallery.html`
offline to compare the plates.

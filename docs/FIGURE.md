# Figure

A card's people as lifelike bodies in 3D, built from the record its
[cast sheet](CAST.md) holds. [Product](PRODUCT.md#figure) says what the owner
sees. This page covers how a figure is made, what it may rest on, and how its
data is rebuilt.

<p align="center">
  <img src="images/figure.png" alt="Two people of one card standing side by side at their true heights, beside what the card says of each">
</p>

- [Who has one](#who-has-one) · [From words to numbers](#from-words-to-numbers) · [The body](#the-body) · [Hair](#hair) · [The picture](#the-picture)
- [Where it runs](#where-it-runs) · [Limits](#limits) · [Rebuilding the data](#rebuilding-the-data)

## Who has one

`cardHasFigures` (`packages/core/src/figure/read.ts`) gives a figure to Subject
and Multiple Subjects cards and to cards that name no kind. A Scenario leaves
its people to play, so its sheet has no Figure section, the chat's menu has no
entry, and the page at its address says so.

Only adults are drawn. The body model holds adults from 18 to 90 alone, so it
would draw anyone younger as a grown body that is not theirs. `readAge`
therefore accepts only what it fully understands. Every clause of the record's
age is one of the forms it lists. An age counts as theirs only where it opens
the text or is said outright ("is", "actually", "aged"), since any other may
speak of how they look. Every number is 18 or more, and 21 or more where it is
only about right. No word for a child stands among the looks. "Almost 18",
"18 (in a year)", "looks older (around 20)" and "circa 2010" are refused, and so
is anything the list does not know. The page names whoever is left out and why,
and still shows the others.

A record the card has moved past draws nobody, since its people may be of
another age by now. The page then offers to read the card again.

Everyone wears the same training shorts and socks, with a sports top for whoever
has or may have a bust. The clothes are part of the drawing (`garment.ts`), and
there is no way to take them off.

## From words to numbers

`readFigure` turns one sheet entry's fixed record into a `FigureSpec`. It makes
no model call. Chat state, discoveries and corrections never reach it: a figure
shows whom the card describes.

| Field | Read as |
|---|---|
| `age`, `height`, `weight` | Stated values to the unit, in metric or imperial. A decade or a time of life becomes a typical year, marked as an estimate |
| `build`, `ass` | Body mass index and height where none is stated, how much of the weight is muscle, and girths. What is said of one part counts for that part alone, and stated girths hold as they are |
| `breasts` | A cup size by its band, or a size word, as millilitres |
| `ethnicity` | Shares of the four groups the face model names |
| `face`, `eyes` | Twelve measures of a face in standard deviations, each adjective for the noun beside it; the iris's colours |
| `skin` | Tone, freckles and, for someone not human, a colour |
| `hair` | Length at the crown and the sides, curl, volume, parting, fringe, how it is tied, colour of roots and tips |

`words.ts` holds the vocabulary. The spec's `facts` list what the figure uses
and whether the card or an estimate gave it, and the page shows that beside
the picture. What no word settles in a face comes from a seed made of the name,
so a person looks the same on every visit.

## The body

`Engine` (`apps/web/src/figure/sim/engine.ts`) builds one body at a time:

1. **Composition.** `compose` splits the weight into fat and lean mass from
   BMI, age and sex (Deurenberg 1991) and shifts it by how trained the build
   sounds. Body volume follows from both (Siri).
2. **Shape.** `Fitter` looks for the most typical body with that height, volume
   and those girths in the 88 shape directions of
   [GNM Body](https://github.com/google/GNM), a statistical model learned from
   3D scans. The same skeleton is fitted again with its lean mass alone, and the
   gap between both surfaces is the fat.
3. **Face.** `Faces` starts from the average of the person's groups, varies it
   by the seed and reaches the named features the most typical way.
4. **Tissue.** The scans were of people standing, so their weight is in the
   shape already. The engine finds the weightless body that sags into this one,
   lays breasts on it, and lets a finite-element solver bring 31,200 cells to
   rest. How a body hangs follows from that, not from a stored shape.
5. **Cloth** spans the hollows under it.

A finished body meets the stated height within 7 mm and measured girths within
about a centimetre. `engine.test.ts` holds height, volume and balance.

## Hair

`groom.ts` plants up to 90,000 strands along a hairline. Some 900 guides are combed
from the part and brought to rest on the head and shoulders. The strands
between them are drawn into locks and curled. Tied hair runs along the scalp
to its tie and goes on as a tail, a braid or a bun. Beards, brows and lashes are
strands too.

## The picture

`Studio` (`render/studio.ts`) draws with three.js on WebGPU. A compute pass
refines each skin to 507,970 points, a little over a million triangles, and
embosses muscle, cloth and nails. Skin colour comes from two pigments, and its
light scatters below the surface in screen space. While nothing moves, 160
frames lit from different points of the lamps and the sky are averaged into one
picture. Then drawing stops until something changes.

The backdrop takes the page's own colours (`tone.ts`), so it follows every
palette. Several people stand side by side at their true sizes and face the
camera, since a turned row would make the nearest look the tallest.

## Where it runs

Everything is calculated in the tab. Nothing is sent to a model or service,
and nothing is saved.

- The page is a small route. three.js, the engine and the 5.9 MB body model load
  when a figure is opened, through `loader.ts`. `app/preload.ts` never asks for
  them. The model stays in the tab's memory. The graphics device is released
  when the page is left.
- The [policy](PRINCIPLES.md#2-private-per-user) allows no workers and no
  WebAssembly. Long calculations are generators (`Work`) that `paced` runs in
  slices of about 9 ms, so the page stays responsive. The soft tissue's cage,
  which needs a mesh simplifier, is laid when the data is packed.
- A browser without WebGPU gets the facts and a sentence that says what is
  missing. If the device is taken back, **Try again** opens a new one.

`e2e/figure-studio.spec.ts` draws a group in full Chromium under the
production policy and needs a machine with a graphics device.

## Limits

- Heights from 145 to 205 cm and BMI from 15 to 55. Values outside are drawn
  at the edge and marked as estimates.
- The scans are mostly of adults in North America and Europe, and the face model
  names four groups only. Other origins are blends of them.
- Tattoos, scars, piercings, glasses, horns, tails and the like are not drawn. Feet
  wear socks because the scans have no separate toes.
- The vocabulary is English. A record in another language keeps its numbers
  and gets estimates for the rest.

## Rebuilding the data

`assets/body.bin` is built from GNM Body and GNM Head (Apache-2.0, see
`assets/NOTICE`). You need a checkout of <https://github.com/google/GNM>,
[uv](https://docs.astral.sh/uv/) and Blender. The first step downloads the
model weights.

```sh
uv run --no-project scripts/figure/pack.py <GNM checkout> raw.npz
blender -b --factory-startup -P scripts/figure/openness.py -- raw.npz openness.npy
uv run --no-project scripts/figure/pack.py <GNM checkout> raw.npz openness.npy
bun scripts/figure/pack.ts raw.npz apps/web/src/figure/assets/body.bin
```

`packing.ts` owns the format. Shape directions are kept as whole steps of 2 or
4 micrometres, each vertex as the difference from its neighbours, and the file is
gzipped for the browser to unpack itself.

# Figure

Ephemera renders a card's characters as 3D bodies built from the card's
[cast sheet](CAST.md). See [Product](PRODUCT.md#figure) for how to open and
use the viewer. This page covers how figures are built, where they run, and
how to rebuild the body model data.

Paths below are relative to `apps/web/src/figure/` unless noted.

<p align="center">
  <img src="images/figure.png" alt="Two characters from one card standing side by side at their true relative heights, with their card traits listed beside them">
</p>

- [Who has one](#who-has-one) · [From words to numbers](#from-words-to-numbers) · [The body](#the-body) · [Hair](#hair) · [The picture](#the-picture)
- [Where it runs](#where-it-runs) · [Limits](#limits) · [Rebuilding the data](#rebuilding-the-data)

## Who has one

`cardHasFigures` (`packages/core/src/figure/read.ts`) enables figures for
Subject cards, Multiple Subjects cards, and cards with no kind tag. Scenario
cards invent characters during play, so they have no Figure section on the
sheet, no chat menu entry, and a notice if you open their figure URL directly.

If the card changed since its cast sheet was last read, the page prompts you
to reread the card first so the figure matches the current text.

Figures stand bare by default with sculpted chest, nipple, pelvic, gluteal,
and five-toe foot anatomy plus strand-based pubic hair. In bare mode, the
studio bar's **State** switch (**Relaxed / Cold / Semi / Aroused**) morphs
physiological state live across nipples, areolae, and external pelvic anatomy.
The **Bare / Clothed** switch toggles immediately to plain training shorts,
socks, and (for female or unspecified body types with a bust) a sports top
(`render/garment.ts`).

## From words to numbers

`readFigure` (`packages/core/src/figure/read.ts`) parses each cast sheet
entry's fixed anchor into a `FigureSpec` locally with no AI call. Live chat
state, discoveries, and chat corrections never enter it: a figure always shows
who the card describes.

- `age`, `height`, and `weight` take exact metric or imperial values. Decades
  or life-stage words map to a typical age and are marked as estimates.
- `build` and `ass` set fallback height, BMI, muscle share, and waist/hip
  offsets. Part-specific phrases apply only to that part, and stated girths
  override defaults.
- `breasts` reads cup sizes (adjusted for band size) or descriptive words into
  millilitres, distinct breast silhouettes (`round`, `teardrop`, `bell`,
  `athletic`, `eastWest`, `sideSet`, `closeSet`, `slender`, `conical`,
  `relaxed`, `asymmetric`) with upper/lower fullness, spacing, splay,
  projection, ptosis, and asymmetry variations, plus nipple and areola shape,
  size, and tone (`intimate.ts`).
- `ethnicity` divides proportions across the four ancestry groups in the face
  model.
- `face` and `eyes` extract twelve facial traits in standard deviations
  (matching each adjective to the nearby noun) plus iris colours.
- `skin` parses tone, freckles, and non-human colours when stated.
- `hair` parses crown and side length, curl, volume, parting, fringe, tie
  style, and root/tip colours.
- `genitals` parses pubic grooming (`natural`, `trimmed`, `none`), shown in
  Figure facts as Natural, Trimmed, or No pubic hair (marked as an estimate
  when unstated), plus male size, curvature, foreskin, and scrotal hang and
  distinct female vulva/labia silhouettes (`closed`, `tulip`, `horseshoe`,
  `curtain`, `butterfly`, `asymmetric`, `puffy`, `open`) with majora fullness,
  cleft spread, mons contour, minora length/peak/flare/ruffling/thickness,
  asymmetry, hood coverage, and margin pigmentation (`intimate.ts`) calibrated
  by skin tone, ancestry, and seed.

The parser vocabulary lives in `packages/core/src/figure/words.ts`. The
resulting `facts` list shows every value used and whether it came from the
card or an estimate. Any unstated facial trait is seeded from the character's
name so they look the same on every visit.

## The body

`Engine` (`sim/engine.ts`) builds one body at a time in five steps:

1. Composition (`compose`) splits weight into fat and lean mass from BMI, age,
   and sex (Deurenberg 1991), shifted by athletic cues, then computes body
   volume (Siri).
2. Shape (`Fitter`) finds the most typical body matching that height, volume,
   and girth across the 88 shape directions of
   [GNM Body](https://github.com/google/GNM), a statistical model learned from
   3D scans. Fitting the same skeleton again with lean mass alone separates
   the fat layer.
3. Face (`Faces`) blends the ancestry group averages, adds the name-seeded
   variation, and moves toward any stated facial features.
4. Tissue solves for the weightless rest body that sags under gravity into the
   standing scan shape, adds breasts if present, and settles 31,200
   finite-element cells so gravity sag is simulated rather than baked in.
5. Cloth pulls a separate clothing copy across hollows underneath it when
   **Clothed** is selected, leaving bare tissue untouched.

Finished bodies match stated heights within 7 mm and stated girths within
about 1 cm. `sim/engine.test.ts` tests height, volume, and force balance.

## Hair

`body/groom.ts` plants up to 90,000 strands along the hairline. Roughly 900
guide strands are combed from the part and settled onto the head and
shoulders; the rest cluster into curled locks around them. Tied styles follow
the scalp to the tie point and continue as a ponytail, braid, or bun. Beards,
pubic hair, brows, and lashes use strands too.

## The picture

`Studio` (`render/studio.ts`) renders with three.js on WebGPU. A compute pass
subdivides each skin mesh to 507,970 vertices (just over a million triangles)
and adds muscle, areola, mons, labia majora, gluteal, perianal, cloth, seam,
and nail relief. Closed high-poly individual bare toes with overlapping
interdigital web patches (`render/feet.ts`), bilateral high-poly 3D nipple
papillae (`render/nipples.ts`), and closed high-poly variable male and female
external pelvic anatomy (`render/anatomy.ts`) anchor directly to each posed
body's Catmull-Clark limit surface and share the same two-pigment skin shader
and screen-space subsurface scattering so junctions disappear. Skin colour
combines two pigments with photographic micro-detail, pore, chromophore,
canonical head, trunk, areola, and intimate skin (`face.avif`, `face-age.avif`,
`body.avif`, `areola.avif`, `intimate.avif`), and macro iris maps, plus
screen-space subsurface scattering and subtle vellus or textile sheen.
Switching **State** updates nipple, pelvic, and surface relief buffers in place
in a few milliseconds; switching to **Clothed** re-runs the surface compute
pass and swaps to knit training clothes and 2×2 ribbed cotton crew socks with
elastic bands, flatlock seams, and contact shadows. While nothing moves, the
renderer averages 160 frames with jittered lights and sky, then stops until
you move the view.

The backdrop reads the page's current theme colours (`render/tone.ts`) so it
follows every palette. Multiple characters stand side by side at true relative
heights facing the camera so perspective never skews who is taller.

## Where it runs

All simulation and rendering run in the browser tab. Nothing is sent to a
server or saved.

The figure route itself is small. three.js, the simulation engine, the 5.9 MB
`assets/body.bin` model, and about 2.8 MB of AVIF surface textures
(`assets/detail.avif`, `assets/pores.avif`, `assets/tint.avif`,
`assets/face.avif`, `assets/face-age.avif`, `assets/body.avif`,
`assets/areola.avif`, `assets/intimate.avif`, `assets/iris.avif`,
`assets/cloth.avif`, `assets/socks.avif`) load lazily
through `loader.ts` only when you open a figure. `app/preload.ts` never
prefetches them. The decoded model stays in tab memory, and the GPU device is
released when you leave the page.

Because the [CSP](PRINCIPLES.md#2-private-per-user) disallows workers and
WebAssembly, long calculations run as generators (`Work`) scheduled by `paced`
(`body/work.ts`) in 9 ms slices so the UI stays responsive. The soft-tissue
cage (which needs mesh simplification) is precomputed while packing the data.

On browsers without WebGPU, the page still lists the parsed facts and explains
what is missing. If the browser reclaims the GPU device, Try again opens a new
one. `e2e/figure-studio.spec.ts` draws a group in full Chromium under the
production CSP and needs a machine with a GPU.

## Limits

- Supported ranges are ages 18 to 90, heights 145 to 205 cm, and BMI 15 to 55.
  Out-of-range heights, BMIs, and recognized ages under 18 or between 91 and
  120 clamp to the nearest edge and show as estimates. Unparsed ages, or
  lifespans over 120 without an apparent age, default to an estimate of 30.
- The source scans come mostly from North American and European adults, and
  the face model defines four base groups; other ancestries blend those four.
- Tattoos, scars, piercings, glasses, horns, tails, and custom outfits are not
  drawn. In bare mode, sculpted five-toe forefeet replace the scan mesh's
  smooth toe caps.
- Parsing vocabulary is English-only. Other languages still parse numeric
  measurements and fall back to estimates for descriptive words.

## Rebuilding the data

`apps/web/src/figure/assets/body.bin` is derived from GNM Body and GNM Head
(Apache-2.0; see `apps/web/src/figure/assets/NOTICE`). Rebuilding requires a
checkout of <https://github.com/google/GNM>, [uv](https://docs.astral.sh/uv/),
and Blender. The first command downloads the model weights.

```sh
uv run --no-project scripts/figure/pack.py <GNM checkout> raw.npz
blender -b --factory-startup -P scripts/figure/openness.py -- raw.npz openness.npy
uv run --no-project scripts/figure/pack.py <GNM checkout> raw.npz openness.npy
bun scripts/figure/pack.ts raw.npz apps/web/src/figure/assets/body.bin
```

`body/packing.ts` owns the binary format: shape directions quantize to 2 or 4
micrometre steps, vertices store neighbour deltas, and the file is gzipped for
native browser decompression.

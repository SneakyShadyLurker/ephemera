import type { PortraitDetails, Rgb } from "@ephemera/core";
import { brow } from "../brows.ts";
import { solve } from "../fit.ts";
import { clamp, smooth } from "../model.ts";
import { type Photo, zoom } from "./detect.ts";
import type { Measurement } from "./landmarks.ts";
import { band, dye, light, linear } from "./samples.ts";

type Point = readonly [number, number];
type Sample = (u: number, v: number) => Rgb | undefined;
const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]!;
const shade = (pixels: Rgb[]) =>
  band(
    pixels.sort((a, b) => light(a) - light(b)),
    0.5,
  );
const round = (v: number) => Math.round(v * 1000) / 1000;
const trait = (v: number) => round(clamp(v, -2.25, 2.25));
const colour = (c: Rgb, s = 1): [number, number, number] => [
  round(clamp(c[0] * s, 0, 1)),
  round(clamp(c[1] * s, 0, 1)),
  round(clamp(c[2] * s, 0, 1)),
];

/** Take the sides of each measured limbus, clear of lashes and pupil.
 * Reject small irises, glints, and rings the network cannot place. */
function eyes(head: Measurement, read: Sample, details: PortraitDetails) {
  const { iris, scale } = head;
  const samples: Rgb[] = [],
    outer: Rgb[] = [],
    whites: Rgb[] = [],
    radii: number[] = [],
    pupils: number[] = [];
  for (const start of [0, 24]) {
    let cx = 0,
      cy = 0;
    for (let i = start; i < start + 24; i += 3) {
      cx += iris[i]! / 8;
      cy += iris[i + 1]! / 8;
    }
    const r = Math.hypot(iris[start]! - cx, iris[start + 1]! - cy);
    if (!(r >= 6 && r >= 4 * iris[start + 2]! && r / scale > 3.6 && r / scale < 8)) continue;
    const startCount = samples.length,
      rimStart = outer.length;
    // The upper arc is often darkened by the lid. Sample lateral and
    // lower stroma in the local iris frame, excluding the pupillary ruff.
    const ux = iris[start]! - cx,
      uy = iris[start + 1]! - cy;
    const vx = iris[start + 6]! - cx,
      vy = iris[start + 7]! - cy;
    const white: Rgb[] = [];
    for (const t of [-1.52, -1.34, 1.34, 1.52])
      for (const offset of [0, 0.16, 0.3]) {
        const v = read(cx + ux * t + vx * offset, cy + uy * t + vy * offset);
        if (v && light(v) > 0.04 && Math.max(...v) < 1.9 * Math.min(...v)) white.push(v);
      }
    if (white.length < 3) continue;
    for (const side of [-1, 1])
      for (const angle of [0.1, 0.38, 0.64, 0.89, 1.15]) {
        for (const t of [0.57, 0.68, 0.76, 0.82, 0.91, 0.98]) {
          const a = t * side * Math.cos(angle),
            b = t * Math.sin(angle);
          const v = read(cx + a * ux + b * vx, cy + a * uy + b * vy);
          if (v && light(v) > 0.007 && light(v) < 0.44) (t > 0.8 ? outer : samples).push(v);
        }
      }
    const local = samples.slice(startCount);
    if (local.length < 10 || light(shade(white)) < light(shade(local)) * 1.13) {
      samples.length = startCount;
      outer.length = rimStart;
      continue;
    }
    // Estimate a resting size only when the two eyes have a clear and
    // consistent pupil boundary. A radial median ignores the catchlight.
    if (r >= 13) {
      const profile: number[] = [];
      for (let j = 0; j < 13; j++) {
        const ring: number[] = [];
        const t = 0.1 + 0.06 * j;
        for (const sign of [-1, 1])
          for (let i = -2; i < 8; i++) {
            const a = t * sign * Math.cos(i * 0.1),
              b = t * Math.sin(i * 0.1);
            const p = read(cx + a * ux + b * vx, cy + a * uy + b * vy);
            if (p) ring.push(light(p));
          }
        if (ring.length >= 10) profile.push(median(ring));
      }
      if (profile.length === 13) {
        const dark = median(profile.slice(0, 3)),
          rise = median(profile.slice(-4)) - dark;
        const edge = profile.findIndex(
          (v, i) => i > 1 && i < 9 && Math.min(v, profile[i + 1]!) > dark + 0.28 * rise,
        );
        if (rise > 0.019 && edge > 1) pupils.push(0.07 + 0.06 * edge);
      }
    }
    whites.push(...white);
    radii.push(r / scale);
  }
  if (samples.length >= 16) {
    const white = shade(whites);
    // Estimate the two radial zones independently. Comparing chromaticity
    // with the nearby sclera reduces colour casts. A darker limbus and the
    // eyelid shadow are already supplied by the eye shader.
    const ring = (pixels: Rgb[]): Rgb => {
      const l = light(shade(pixels));
      const channel = (k: number) =>
        median(pixels.map((p) => p[k]! / (light(p) + 0.003))) *
        l *
        clamp((light(white) / white[k]!) ** 0.4, 0.84, 1.15);
      return [channel(0), channel(1), channel(2)];
    };
    const c = ring(samples);
    // Keep dark eyes dark. The synthetic corneal reflection already
    // supplies the bright part of a photographed iris.
    const gain =
      (1.03 + 1.01 * smooth(0.018, 0.11, light(c))) * clamp(0.24 / light(white), 0.85, 1.15);
    details.iris = colour(c, gain);
    if (outer.length >= 16) {
      const edge = ring(outer);
      if (light(edge) < Math.min(1.7 * light(c), light(white) * 0.81))
        details.irisRim = colour(edge, 0.74 * gain);
    }
    if (pupils.length === 2 && Math.abs(pupils[0]! - pupils[1]!) < 0.09)
      details.traits.pupil = trait((median(pupils) - 0.33) / 0.065);
    if (radii.length === 2 && Math.abs(radii[0]! - radii[1]!) < 0.9)
      details.traits.irisSize = trait((median(radii) - 5.65) / 0.55);
  }
}

/** Fit the same curve as the root generator. A shadow at one temple or a
 * stray strand should not raise the whole arch or tilt the opposite side. */
function browCurve(columns: { x: number; y: number; contrast: number }[], gap: number) {
  const inner = brow.start(gap);
  const samples = columns.map(({ x, y, contrast }) => {
    const s = clamp((Math.abs(x) - inner) / (brow.end - inner), 0, 1);
    const a = brow.crest(s),
      t = brow.outer(s);
    return {
      row: [brow.lift, brow.bend * a, brow.tail * s, brow.balance * Math.sign(x)],
      height: y - brow.height - brow.arch * a + brow.drop * t,
      confidence: Math.min(1, contrast),
    };
  });
  let offsets = [0, 0, 0, 0];
  for (let pass = 0; pass < 4; pass++) {
    const normal = offsets.map((_, i) => [0, 0, 0, 0, 0].map((_, j) => (i === j ? 1.6 : 0)));
    for (const { row, height, confidence } of samples) {
      const error = height - row.reduce((y, c, i) => y + offsets[i]! * c, 0);
      const weight = confidence / (1 + error ** 2 / (pass === 0 ? 36 : 4));
      for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) normal[i]![j]! += weight * row[i]! * row[j]!;
        normal[i]![4]! += weight * row[i]! * height;
      }
    }
    offsets = solve(normal);
  }
  return {
    browHeight: trait(offsets[0]!),
    browArch: trait(offsets[1]!),
    browTail: trait(offsets[2]!),
    browBalance: trait(offsets[3]!),
  };
}

/** Local image measurements in millimetres on the template. Work relative
 * to nearby skin so a change of exposure or a side light is not a permanent
 * change of pigmentation. Only compact, bounded attributes leave the job. */
export function detailsOf(
  photo: Photo,
  head: Measurement,
  mean: Float32Array,
  probability: (u: number, v: number, part: number) => number,
): PortraitDetails | undefined {
  const {
    size,
    observations: { points },
    roll,
    scale,
    yaw,
  } = head;
  if (size < 145 || Math.abs(yaw) > 0.6 || !Number.isFinite(scale)) return;
  const region = zoom(head.box, 1.35);
  const side = Math.min(768, Math.ceil(region.side));
  const pixels = photo.crop(region, side);
  const read: Sample = (u, v) => {
    const x = Math.floor(((u - region.x) * side) / region.side),
      y = Math.floor(((v - region.y) * side) / region.side);
    if (!(x >= 0 && y >= 0 && x < side && y < side)) return;
    const i = 4 * (y * side + x);
    if (pixels[i + 3]! < 250 || Math.max(pixels[i]!, pixels[i + 1]!, pixels[i + 2]!) > 251) return;
    return [linear[pixels[i]!]!, linear[pixels[i + 1]!]!, linear[pixels[i + 2]!]!];
  };
  const details: PortraitDetails = { traits: {} };
  const traits = details.traits;
  eyes(head, read, details);
  // Interpolate the locally observed displacement from a rolled frontal
  // projection. Neighbouring anchors follow both lens distortion and pose.
  const c = Math.cos(roll) * scale,
    s = Math.sin(roll) * scale;
  const project = (x: number, y: number): Point => {
    let u = 0,
      v = 0,
      w = 0;
    for (let i = 0; i < points.length; i += 3) {
      const dx = x - mean[i]!,
        dy = y - mean[i + 1]!;
      const d = dx * dx + dy * dy;
      if (d > 900 || mean[i + 2]! < 79) continue;
      const weight = 1 / ((16 + d) ** 1.5 * (1 + (points[i + 2]! / scale) ** 2));
      u += weight * (points[i]! + c * dx + s * dy);
      v += weight * (points[i + 1]! + s * dx - c * dy);
      w += weight;
    }
    return [u / w, v / w];
  };
  const patch = (x: number, y: number, r = 1.2) => {
    const [u, v] = project(x, y);
    const rgb: Rgb[] = [];
    for (const [a, b] of [
      [0, 0],
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const p = read(u + a * r * scale, v + b * r * scale);
      if (p) rgb.push(p);
    }
    return rgb.length >= 3 ? shade(rgb) : undefined;
  };
  // Smooth log-luminance field, estimated on both sides, away from hair
  // and vermilion. Interpolate in log space to divide out broad lighting.
  const lit: { x: number; y: number; l: number; c: number }[] = [];
  const redness = (p: Rgb) => Math.log((0.01 + p[0]) / (0.01 + p[1]));
  for (const sign of [-1, 1])
    for (const [a, y] of [
      [18, 1644],
      [35, 1638],
      [51, 1580],
      [35, 1557],
      [24, 1515],
      [43, 1540],
    ] as const) {
      const x = sign * a,
        p = patch(x, y, 2);
      if (!p || light(p) < 0.022 || light(p) > 0.84 || probability(...project(x, y), 3) < 0.66)
        continue;
      lit.push({ x, y, l: Math.log(light(p)), c: redness(p) });
    }
  if (lit.length < 6) return details.iris ? details : undefined;
  const level = (x: number, y: number) => {
    let w = 0,
      l = 0,
      chroma = 0;
    for (const a of lit) {
      const t = 1 / (250 + (x - a.x) ** 2 + (y - a.y) ** 2);
      l += t * a.l;
      chroma += t * a.c;
      w += t;
    }
    return { l: Math.exp(l / w), chroma: chroma / w };
  };
  const relative = (x: number, y: number) => {
    const p = patch(x, y);
    if (!p) return;
    const { l, chroma } = level(x, y);
    return { shade: Math.log((l + 0.005) / (light(p) + 0.005)), red: redness(p) - chroma };
  };
  const compare = (x: number, y: number, key: "shade" | "red") =>
    [-1, 1].flatMap((sign) => {
      const v = relative(sign * x, y);
      return v ? [v[key]] : [];
    });
  const lips = [
    ...compare(8, 1539, "red"),
    ...compare(7, 1528, "red"),
    ...compare(13, 1529, "red"),
  ];
  const cheek = compare(39, 1569, "red"),
    eye = compare(31, 1591, "shade");
  const upper = [...compare(5, 1538, "shade"), ...compare(11, 1538, "shade")];
  const lower = [...compare(5, 1529, "shade"), ...compare(11, 1529, "shade")];
  if (upper.length === 4 && lower.length === 4)
    traits.lipContrast = trait((median(upper) - median(lower) - 0.18) * 2.1);
  if (lips.length >= 4) traits.lipColour = trait((median(lips) - 0.26) * 3.2);
  if (cheek.length === 2) traits.flush = trait(median(cheek) * 6);
  if (eye.length === 2) traits.underEye = trait((median(eye) - 0.1) * 2.1);
  // Local chromatic contrasts survive broad changes in illumination.
  // Require several samples of unobscured skin in each distinct region.
  const warmth = (x: number, y: number) => {
    const samples: number[] = [];
    for (const [dx, dy] of [
      [0, 0],
      [4, 2],
      [-4, -2],
      [1, -3],
      [-1, 3],
    ] as const) {
      if (!(probability(...project(x + dx, y + dy), 3) > 0.78)) continue;
      const p = relative(x + dx, y + dy);
      if (p && Math.abs(p.shade) < 0.48) samples.push(p.red);
    }
    return samples.length >= 3 ? median(samples) : undefined;
  };
  // Flush accounts for both cheeks. Store only their difference here.
  const left = warmth(40, 1571);
  const right = warmth(-40, 1571);
  const local = (red: number) => round(clamp(red * 5, -1, 1));
  let contrast = 0;
  if (left !== undefined && right !== undefined) {
    traits.flush = trait((left + right) * 3);
    contrast = local((left - right) * 0.5);
  }
  const chromaField: [number, number, number, number, number] = [
    contrast,
    -contrast,
    local(warmth(0, 1570) ?? 0),
    local(warmth(0, 1505) ?? 0),
    local(warmth(0, 1641) ?? 0),
  ];
  if (chromaField.some((v) => Math.abs(v) > 0.05)) details.warmth = chromaField;
  // Look for a narrow valley above the lid, never the lash line or brow.
  // Require agreement across both eyes. A flat or tiny crop gives no cue.
  if (scale >= 1.8 && Math.abs(yaw) < 0.38) {
    const heights: number[] = [];
    for (const sign of [-1, 1]) {
      const offsets: number[] = [];
      for (const u of [25, 28, 31, 34, 37]) {
        const centre = 1604.5 + 7.9 * (1 - ((u - 31) / 15) ** 2) + 0.095 * (u - 31);
        let best = 0,
          contrast = 0.1;
        const samples = Array.from({ length: 11 }, (_, i) =>
          patch(sign * u, centre + (i - 5) * 0.7, 0.42),
        );
        for (let i = 2; i <= 8; i++) {
          const a = samples[i - 2],
            b = samples[i],
            c = samples[i + 2];
          if (!a || !b || !c) continue;
          const v = Math.log((Math.min(light(a), light(c)) + 0.006) / (light(b) + 0.006));
          if (v > contrast) {
            best = (i - 5) * 0.7;
            contrast = v;
          }
        }
        if (contrast > 0.1) offsets.push(best);
      }
      if (offsets.length >= 3) heights.push(median(offsets));
    }
    if (heights.length === 2 && Math.abs(heights[0]! - heights[1]!) <= 1.4)
      traits.lidCrease = trait((heights[0]! + heights[1]!) * 0.5);
  }
  // Sample brow cross-sections, measuring thickness independently of
  // darkness. Ignore long, unbroken bands of shadow or fringe.
  const columns: { x: number; y: number; width: number; contrast: number }[] = [];
  const hairs: Rgb[] = [];
  for (const sign of [-1, 1])
    for (const a of [10, 14, 18, 22, 27, 34, 39, 43, 48]) {
      const x = sign * a;
      const floor = 1610,
        top = 1636;
      const values: { y: number; w: number; p: Rgb }[] = [];
      for (let y = floor; y <= top; y += 0.75) {
        const p = patch(x, y, 0.55);
        if (!p) continue;
        const w = Math.log((0.01 + level(x, y).l) / (0.01 + light(p)));
        values.push({ y, w, p });
      }
      if (values.length < 28) continue;
      const baseline = values.map((sample) => sample.w).sort((a, b) => a - b)[6]!;
      const peak = values.reduce((best, p) => (p.w > best.w && p.y <= 1632 ? p : best));
      const contrast = peak.w - baseline;
      if (contrast < 0.48 || peak.w < 0.14 || peak.y < 1612) continue;
      const half = baseline + contrast * 0.48;
      const peakIndex = values.indexOf(peak);
      let lo = peakIndex,
        hi = peakIndex;
      while (lo > 0 && values[lo - 1]!.w > half) lo--;
      while (hi + 1 < values.length && values[hi + 1]!.w > half) hi++;
      const width = (hi - lo + 1) * 0.75;
      if (width < 1.5 || width > 11) continue;
      const y = 0.5 * (values[lo]!.y + values[hi]!.y);
      columns.push({ x, y, width, contrast });
      hairs.push(peak.p);
    }
  const ends = columns.filter((p) => Math.abs(p.x) < 23),
    centre = columns.filter((p) => Math.abs(p.x) >= 27 && Math.abs(p.x) <= 41);
  if (
    ends.length >= 2 &&
    centre.length >= 3 &&
    columns.some((p) => p.x > 0) &&
    columns.some((p) => p.x < 0)
  ) {
    traits.browGap = trait((Math.min(...ends.map((p) => Math.abs(p.x))) - 14) / 3.9);
    Object.assign(traits, browCurve(columns, traits.browGap));
    traits.browThickness = trait((median(columns.map((p) => p.width)) - 5.5) / 2.1);
    traits.browDensity = trait((median(columns.map((p) => p.contrast)) - 1.22) / 0.8);
    details.brow = colour(dye(shade(hairs)));
  }
  // Infer a hairline only when a clear skin to hair transition is
  // present across the forehead. Do not treat a fringe as a low scalp.
  const edges: number[] = [];
  for (const x of [-30, -14, 0, 14, 30]) {
    if (!(probability(...project(x, 1646), 3) >= 0.7)) continue;
    for (let y = 1648; y <= 1684; y += 2) {
      if (!(probability(...project(x, y), 1) >= 0.7)) continue;
      if (y >= 1658) edges.push(y);
      break;
    }
  }
  if (edges.length >= 3 && Math.max(...edges) - Math.min(...edges) <= 14)
    traits.hairline = trait((median(edges) - 1669) / 4.5);
  if (size < 235 || Math.abs(yaw) > 0.42) return details;
  // Require bilateral evidence and a chroma change to distinguish hair
  // from a cast shadow. Preserve the existing style if this is uncertain.
  const dark = (x: number, y: number) =>
    [-x, x].every((u) => {
      const a = relative(u, y);
      return a && a.shade > 0.85 && a.red < -0.12;
    });
  const moustache = dark(12, 1547) && dark(18, 1545);
  const chin = dark(10, 1501) && dark(16, 1508);
  const jaw = dark(40, 1521) && dark(47, 1537);
  if (chin && jaw) details.beard = moustache ? "short" : "stubble";
  else if (moustache) details.beard = chin ? "goatee" : "moustache";

  // Local skin contrast relative to the same cheeks under the same
  // lighting. Ignore resolved lines, pigment spots and highlights when
  // estimating grain, and work on the well-resolved frontal views only.
  if (size >= 365 && Math.abs(yaw) < 0.32) {
    const small: number[] = [],
      gloss: number[] = [];
    for (const sign of [-1, 1])
      for (const [x, y] of [
        [35, 1566],
        [41, 1574],
        [23, 1642],
        [10, 1652],
      ] as const) {
        const [u, v] = project(sign * x, y);
        if (!(probability(u, v, 3) > 0.86)) continue;
        const levels: number[] = [];
        for (let i = -6; i <= 6; i++)
          for (let j = -6; j <= 6; j++) {
            const a = u + i * scale * 0.75,
              b = v + j * scale * 0.75;
            const p = read(a, b),
              l = read(a - 1.6, b),
              r = read(a + 1.6, b);
            if (!p || !l || !r) continue;
            levels.push(light(p));
            small.push(Math.abs(Math.log((0.01 + (light(l) + light(r)) / 2) / (0.01 + light(p)))));
          }
        if (levels.length >= 100) {
          const mid = median(levels);
          gloss.push(Math.log((0.012 + levels[Math.floor(levels.length * 0.95)]!) / (0.012 + mid)));
        }
      }
    if (small.length >= 600) traits.skinGrain = trait((median(small) - 0.043) * 19);
    if (gloss.length >= 5) traits.sheen = trait((median(gloss) - 0.16) * 4);
  }
  // A short crop of facial hair can be as bright as skin on average.
  // Look for repeated dark follicles above the lip and on the chin,
  // relative to the same person's cheeks, at native pixel scale.
  if (size >= 320 && !details.beard) {
    const texture = (x: number, y: number) => {
      const [u, v] = project(x, y);
      const dark: number[] = [];
      for (let i = -8; i <= 8; i++)
        for (let j = -8; j <= 8; j++) {
          const a = u + i * 0.6 * scale,
            b = v + j * 0.6 * scale;
          const p = read(a, b),
            l = read(a - 1.6, b),
            r = read(a + 1.6, b);
          if (p && l && r)
            dark.push(Math.log((0.01 + (light(l) + light(r)) / 2) / (0.01 + light(p))));
        }
      return dark.sort((a, b) => a - b)[Math.floor(0.975 * dark.length)] ?? 0;
    };
    const rough = (texture(36, 1572) + texture(-36, 1572)) / 2;
    const threshold = Math.max(0.24, 1.18 * rough);
    if (
      texture(-14, 1547) > threshold &&
      texture(14, 1547) > threshold &&
      Math.max(texture(8, 1509), texture(-8, 1509)) > threshold
    )
      details.beard = "stubble";
  }

  // Compare each small core to a surrounding ring on verified facial skin.
  // Local contrast rejects broad shadows. A contiguous core rejects pores
  // and a light surround on every side rejects creases and beard edges.
  const spots: { x: number; y: number; depth: number; solid: number; red: number }[] = [];
  const lines: number[] = [];
  const zones: [number, number, number, number][] = [[28, 51, 1518, 1584]];
  // Keep the bridge between the inner canthi, above the nostrils.
  // Limit this high-curvature area to well resolved frontal views.
  if (size >= 320 && Math.abs(yaw) < 0.27) zones.push([0.4, 11, 1570, 1598]);
  for (const sign of [-1, 1]) {
    for (const [x0, x1, y0, y1] of zones)
      for (let x = x0; x <= x1; x += 0.85)
        for (let y = y0; y <= y1; y += 0.85) {
          const [u, v] = project(sign * x, y);
          const p = read(u, v);
          if (!p || probability(u, v, 3) < 0.86) continue;
          const ring: Rgb[] = [],
            core: number[] = [];
          for (let i = 0; i < 8; i++) {
            const a = (i * Math.PI) / 4;
            const dx = scale * Math.cos(a),
              dy = scale * Math.sin(a);
            const q = read(u + 2.65 * dx, v + 2.65 * dy);
            const small = read(u + 0.66 * dx, v + 0.66 * dy);
            if (q) ring.push(q);
            if (small) core.push(light(small));
          }
          if (ring.length < 8 || core.length < 7) continue;
          const opposed = ring.slice(0, 4).map((p, i) => (light(p) + light(ring[i + 4]!)) * 0.5);
          const rim = shade(ring);
          const mid = 0.01 + light(p);
          const depth = Math.log((light(rim) + 0.01) / mid);
          if (depth < 0.27 || Math.log((light(ring[1]!) + 0.01) / mid) < depth * 0.44) continue;
          const solid = Math.log((light(rim) + 0.01) / (0.01 + median(core)));
          if (solid < 0.13 || Math.min(...opposed) < light(rim) * 0.88) continue;
          spots.push({ x: sign * x, y, depth, solid, red: redness(p) - redness(rim) });
        }
    // Measure coherent horizontal furrows, discounting pores, hair,
    // isolated highlights and the broad gradient of the forehead.
    if (size >= 320)
      for (let y = 1633; y < 1659; y += 0.8) {
        const ridge: number[] = [];
        for (let x = 4; x <= 32; x += 3) {
          const u = x * sign,
            h = y - 0.001 * x * x;
          if (probability(...project(u, h), 3) < 0.8) continue;
          const a = patch(u, h - 1.6, 0.6),
            b = patch(u, h, 0.6),
            c = patch(u, h + 1.6, 0.6);
          if (a && b && c)
            ridge.push(Math.log((0.01 + Math.min(light(a), light(c))) / (0.01 + light(b))));
        }
        if (ridge.length >= 6) lines.push(median(ridge));
      }
  }
  if (lines.length >= 32) {
    const contrast = lines.sort((a, b) => b - a)[2]!;
    traits.lines = trait(1.3 * Math.log((0.014 + Math.max(0, contrast)) / 0.026));
  }

  const isolated: typeof spots = [];
  for (const spot of spots.sort((a, b) => b.depth + b.solid - a.depth - a.solid))
    if (!isolated.some((p) => Math.hypot(p.x - spot.x, p.y - spot.y) < 2.8)) isolated.push(spot);
  // A field of small, warm spots high on the cheeks is better described
  // by its coverage than by a single arbitrary mark. Keep an isolated mark
  // lower down when clear, outside the folds of the nose and mouth.
  const scatter = isolated.filter((p) => p.y >= 1550 && p.red > 0.1);
  if (scatter.length >= 4) {
    details.freckles = round(clamp(scatter.length / 12, 0.15, 1));
    details.spots = scatter
      .slice(0, 16)
      .map((p) => [
        round(p.x),
        round(p.y),
        round(clamp(0.44 + (1.16 * p.solid) / p.depth, 0.45, 1.96)),
        round(Math.min(0.96, p.depth * 0.87)),
      ]);
  }
  const blemishes = isolated.filter((p) => p.red > 0.4 && p.solid > 0.22);
  if (blemishes.length >= 3) traits.blemishes = trait(blemishes.length / 7);
  const mark = isolated.find(
    (p) =>
      Math.abs(p.x) >= 28 &&
      p.depth > 0.56 &&
      p.solid > 0.26 &&
      p.red > -0.03 &&
      (p.y >= 1550 ? scatter.length < 4 : !details.beard && Math.abs(p.x) > 32),
  );
  if (mark) {
    details.mark = [round(mark.x), round(mark.y)];
    traits.beautyMark = trait(mark.depth * 1.72);
  }
  return details;
}

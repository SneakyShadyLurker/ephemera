import type { FigurePubic } from "@ephemera/core";
import type * as THREE from "three/webgpu";
import { random } from "./face.ts";
import { type BodyModel, clamp, long, mix, smooth } from "./model.ts";
import { empty, plant, type Root, type SkinSurfaceSource, type Strands } from "./plant.ts";
import { majoraHalfWidth, majoraZone } from "./sections.ts";
import type { Vec } from "./vec.ts";
import type { Work } from "./work.ts";

/** Outer female vulva relief parameters matched 1:1 with `surface.ts`. */
export interface VulvaOuterRelief {
  majoraFullness: number;
  majoraSpread: number;
  monsFullness: number;
  cleftLength: number;
}

/**
 * Shared style geometry and dermal-shading parameters consumed by both CPU strand planting
 * (`growPubic` / `growMajoraPubic`) and GPU pelvic skin shaders (`skin.ts`) so 3D hairs,
 * follicle ostia, root shadow, regrowth micro-hairs, and groomed flanks align to the millimetre.
 */
export interface PubicProfile {
  /** `(topY, topHalfWidth, botHalfWidth, edgeCrispness [0 feathered..1 crisp])`. */
  readonly geom: readonly [number, number, number, number];
  /** `(bedShadow, stubbleDots, regrowthMicro, shaveIrritation)`. */
  readonly look: readonly [number, number, number, number];
  /** `(follicleRelief, waxedSatin, outerGroomed, trailAmount)`. */
  readonly extra: readonly [number, number, number, number];
  /** Coverage of hair down the outer labia majora cushions below the anterior commissure. */
  readonly majoraCover: number;
}

/** Single source of truth for every grooming style's pelvic silhouette and skin appearance. */
export function pubicProfile(pubic: FigurePubic, anatomy: "male" | "female"): PubicProfile {
  const isMale = anatomy === "male";
  switch (pubic) {
    case "full":
      return {
        geom: isMale ? [0.884, 0.07, 0.032, 0.0] : [0.868, 0.064, 0.028, 0.0],
        look: [0.84, 0.42, 0.34, 0.0],
        extra: [0.76, 0.0, 0.0, isMale ? 0.78 : 0.16],
        majoraCover: 1.0,
      };
    case "natural":
      return {
        geom: isMale ? [0.872, 0.058, 0.028, 0.12] : [0.858, 0.054, 0.025, 0.12],
        look: [0.68, 0.38, 0.3, 0.0],
        extra: [0.72, 0.0, 0.0, isMale ? 0.38 : 0.04],
        majoraCover: 0.92,
      };
    case "trimmed":
      return {
        geom: isMale ? [0.86, 0.048, 0.023, 0.45] : [0.848, 0.046, 0.022, 0.45],
        look: [0.44, 0.42, 0.28, 0.0],
        extra: [0.76, 0.0, 0.0, isMale ? 0.12 : 0.0],
        majoraCover: 0.72,
      };
    case "triangle":
      return {
        geom: isMale ? [0.86, 0.039, 0.017, 0.85] : [0.85, 0.038, 0.014, 0.85],
        look: [0.48, 0.42, 0.26, 0.2],
        extra: [0.82, 0.42, 1.0, 0.0],
        majoraCover: 0.0,
      };
    case "landingStrip":
      return {
        geom: isMale ? [0.866, 0.013, 0.01, 0.92] : [0.854, 0.0115, 0.0085, 0.92],
        look: [0.44, 0.42, 0.24, 0.22],
        extra: [0.84, 0.46, 1.0, 0.0],
        majoraCover: 0.0,
      };
    case "regrowth":
      return {
        geom: isMale ? [0.87, 0.056, 0.028, 0.1] : [0.858, 0.053, 0.025, 0.1],
        look: [0.24, 0.78, 0.96, 0.3],
        extra: [0.95, 0.08, 0.0, isMale ? 0.16 : 0.0],
        majoraCover: 0.86,
      };
    case "shaved":
      return {
        geom: isMale ? [0.87, 0.056, 0.028, 0.12] : [0.858, 0.053, 0.025, 0.12],
        look: [0.28, 0.98, 0.12, 0.44],
        extra: [1.0, 0.3, 0.0, isMale ? 0.14 : 0.0],
        majoraCover: 0.86,
      };
    case "waxed":
    case "none":
      return {
        geom: isMale ? [0.868, 0.054, 0.026, 0.12] : [0.856, 0.052, 0.024, 0.12],
        look: [0.0, 0.0, 0.0, 0.0],
        extra: [0.15, 0.9, 0.0, 0.0],
        majoraCover: 0.82,
      };
  }
}

interface StrandSpec {
  readonly count: number;
  readonly majoraCount: number;
  readonly points: number;
  readonly baseLen: number;
  readonly lenSpread: number;
  readonly thickness: number;
  readonly curlTurns: number;
  readonly liftBase: number;
  readonly clumpShare: number;
  readonly shortRegrowth: boolean;
}

function strandSpecFor(pubic: FigurePubic): StrandSpec | null {
  switch (pubic) {
    case "shaved":
    case "waxed":
    case "none":
      return null;
    case "full":
      return {
        count: 4000,
        majoraCount: 820,
        points: 13,
        baseLen: 0.0245,
        lenSpread: 0.56,
        thickness: 1.24,
        curlTurns: 1.38,
        liftBase: 0.25,
        clumpShare: 0.74,
        shortRegrowth: false,
      };
    case "natural":
      return {
        count: 3000,
        majoraCount: 620,
        points: 12,
        baseLen: 0.0195,
        lenSpread: 0.52,
        thickness: 1.18,
        curlTurns: 1.15,
        liftBase: 0.24,
        clumpShare: 0.7,
        shortRegrowth: false,
      };
    case "trimmed":
      return {
        count: 2200,
        majoraCount: 420,
        points: 9,
        baseLen: 0.0092,
        lenSpread: 0.36,
        thickness: 1.12,
        curlTurns: 0.56,
        liftBase: 0.3,
        clumpShare: 0.58,
        shortRegrowth: false,
      };
    case "triangle":
      return {
        count: 2150,
        majoraCount: 0,
        points: 9,
        baseLen: 0.0108,
        lenSpread: 0.38,
        thickness: 1.14,
        curlTurns: 0.64,
        liftBase: 0.28,
        clumpShare: 0.62,
        shortRegrowth: false,
      };
    case "landingStrip":
      return {
        count: 1350,
        majoraCount: 0,
        points: 8,
        baseLen: 0.0098,
        lenSpread: 0.34,
        thickness: 1.14,
        curlTurns: 0.54,
        liftBase: 0.3,
        clumpShare: 0.6,
        shortRegrowth: false,
      };
    case "regrowth":
      return {
        count: 1850,
        majoraCount: 460,
        points: 5,
        baseLen: 0.0036,
        lenSpread: 0.72,
        thickness: 0.88,
        curlTurns: 0.34,
        liftBase: 0.25,
        clumpShare: 0.38,
        shortRegrowth: true,
      };
  }
}

interface FlowGuide {
  readonly x: number;
  readonly y: number;
  readonly phase: number;
  readonly sweepBias: number;
  readonly pitchBias: number;
  readonly curlSign: number;
}

/** Inguinal V-crease lateral boundary matching `surface.ts` so hair never spills onto inner thighs. */
function inguinalBoundary(y: number): number {
  const ingT = clamp((y - 0.752) / 0.165, 0, 1);
  return mix(0.026, 0.112, ingT);
}

function buildGuides(
  next: () => number,
  isStrip: boolean,
  topHalfW: number,
  topYBase: number,
): FlowGuide[] {
  const guideCount = isStrip ? 24 : 56;
  const guides: FlowGuide[] = [];
  for (let g = 0; g < guideCount; g++) {
    guides.push({
      x: (next() * 2 - 1) * Math.max(0.015, topHalfW * 1.1),
      y: 0.752 + next() * (topYBase - 0.745),
      phase: 2 * Math.PI * next(),
      sweepBias: (next() - 0.5) * 0.56,
      pitchBias: (next() - 0.5) * 0.24,
      curlSign: next() < 0.5 ? -1 : 1,
    });
  }
  return guides;
}

/** Shared curved 3D helical strand synthesis used by both mons (`growPubic`) and outer majora (`growMajoraPubic`). */
function fillStrand(
  outAt: Float32Array,
  outOwn: Float32Array,
  i: number,
  root: Root,
  localDens: number,
  crisp: number,
  cfg: StrandSpec,
  guides: readonly FlowGuide[],
  next: () => number,
  hairCurl: number,
  initialLift: number,
  lengthScale = 1,
): void {
  const { p, n, t } = root;
  const own = next();
  const lockShade = next();
  const { points, baseLen, lenSpread, thickness, curlTurns, liftBase, clumpShare, shortRegrowth } =
    cfg;
  const invPts = 1 / (points - 1);
  const curlFactor = 0.74 + 0.56 * clamp(hairCurl, 0, 1);

  let bestG = guides[0]!;
  let bestD2 = Infinity;
  for (let g = 0; g < guides.length; g++) {
    const cand = guides[g]!;
    const dx = t[0] - cand.x;
    const dy = t[1] - cand.y;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestG = cand;
    }
  }
  const follow = next() < clumpShare ? 0.48 + 0.28 * next() : 0.08;

  const edgeFactor = mix(0.42 + 0.58 * localDens, 0.84 + 0.16 * localDens, crisp);
  const lengthRand = shortRegrowth
    ? 0.36 + (0.28 + 0.72 * next() * next()) * (1 + lenSpread)
    : 1 - lenSpread * 0.45 + next() * lenSpread;
  const len = baseLen * lengthScale * edgeFactor * lengthRand;

  const radiusMul = (0.78 + 0.44 * own) * (0.74 + 0.26 * edgeFactor);
  outOwn[4 * i + 3] = 0.000088 * thickness * radiusMul;

  const nx = n[0];
  const ny = n[1];
  const nz = n[2];
  const downRawX = ny * nx;
  const downRawY = -1 + ny * ny;
  const downRawZ = ny * nz;
  const invDown = 1 / (long(downRawX, downRawY, downRawZ) || 1);
  const downX = downRawX * invDown;
  const downY = downRawY * invDown;
  const downZ = downRawZ * invDown;
  const acRawX = downY * nz - downZ * ny;
  const acRawY = downZ * nx - downX * nz;
  const acRawZ = downX * ny - downY * nx;
  const invAc = 1 / (long(acRawX, acRawY, acRawZ) || 1);
  const acX = acRawX * invAc;
  const acY = acRawY * invAc;
  const acZ = acRawZ * invAc;

  let ax = p[0] + initialLift * nx;
  let ay = p[1] + initialLift * ny;
  let az = p[2] + initialLift * nz;

  // Natural anatomical sweep curving gently downward and inward toward midline / commissure.
  const sideSign = t[0] === 0 ? (next() < 0.5 ? -1 : 1) : Math.sign(t[0]);
  const inwardStream = -sideSign * (0.22 + 0.24 * smooth(0.01, 0.055, Math.abs(t[0])));
  const sweepBase = mix((next() - 0.5) * 0.52, bestG.sweepBias, follow) + inwardStream;

  // Smooth full-arc 3D curls (dTheta <= 0.52 rad per segment -> silky coils, never jagged zig-zags or straight pins).
  const totalAngle =
    2 * Math.PI * curlTurns * curlFactor * (0.64 + 0.72 * next()) * (0.58 + 0.42 * edgeFactor);
  const clampedAngle = Math.min(totalAngle, (points - 1) * 0.52);
  const curlDir = next() < 0.68 ? bestG.curlSign : -bestG.curlSign;
  const phase = mix(2 * Math.PI * next(), bestG.phase, follow * 0.65);
  const curlAmp = shortRegrowth
    ? 0.28 + 0.24 * next()
    : (0.68 + 0.46 * curlFactor * (0.55 + 0.45 * next())) * (0.6 + 0.4 * edgeFactor);
  const outArch = liftBase * (0.72 + 0.55 * next()) + bestG.pitchBias * 0.1;
  const step = len * invPts;
  const baseAt = 4 * i * points;

  for (let s = 0; s < points; s++) {
    const f = s * invPts;
    const o = baseAt + 4 * s;
    outAt[o] = ax;
    outAt[o + 1] = ay;
    outAt[o + 2] = az;
    outAt[o + 3] = f;
    if (s + 1 >= points) break;

    const theta = phase + curlDir * clampedAngle * f ** 1.05;
    const liftArch =
      outArch * (1 - 1.15 * f) + 0.14 * curlAmp * Math.sin(theta * 0.9) * (1 - 0.45 * f);
    const lift = Math.max(-0.03, liftArch);
    // Full 360-degree tangent-plane swing produces authentic overlapping soft pubic curls.
    const curlWeight = 0.28 + 0.72 * f;
    const sweep = sweepBase * (0.52 - 0.24 * f) + 0.88 * curlAmp * Math.cos(theta) * curlWeight;
    const fall = shortRegrowth
      ? 0.84 + 0.28 * curlAmp * Math.sin(theta)
      : 0.38 + 0.76 * curlAmp * Math.sin(theta) * curlWeight;

    const dx = lift * nx + fall * downX + sweep * acX;
    const dy = lift * ny + fall * downY + sweep * acY;
    const dz = lift * nz + fall * downZ + sweep * acZ;
    const invL = step / (long(dx, dy, dz) || 1);
    ax += dx * invL;
    ay += dy * invL;
    az += dz * invL;
  }

  const o4 = 4 * i;
  outOwn[o4] = own;
  outOwn[o4 + 1] = 0.55 + 0.45 * edgeFactor;
  outOwn[o4 + 2] = mix(lockShade, (bestG.phase / (2 * Math.PI)) % 1, follow * 0.5);
}

/** Body-mesh pubic strands carrying each root's template rest coordinates for post-deform snapping. */
export interface PubicStrands extends Strands {
  readonly roots: Float32Array;
}

/** Grows organic clumped multi-tier strand-based pubic hair on the body skin; null when shaved, waxed or bare. */
export function* growPubic(
  model: BodyModel,
  skin: Float32Array,
  pubic: FigurePubic,
  anatomy: "male" | "female",
  vulvaOuter: VulvaOuterRelief,
  seed: number,
  surface?: SkinSurfaceSource,
  hairCurl = 0.5,
): Work<PubicStrands | null> {
  const cfg = strandSpecFor(pubic);
  if (cfg === null) return null;

  const prof = pubicProfile(pubic, anatomy);
  const [topYBase, topHalfW, botHalfW, crisp] = prof.geom;
  const trailAmt = prof.extra[3];
  const next = random(seed ^ 0x7a31c9);
  const isMale = anatomy === "male";
  const isStrip = pubic === "landingStrip";
  const isTriangle = pubic === "triangle";

  const spread01 = clamp((vulvaOuter.majoraSpread - 0.55) / 0.9, 0, 1);
  const cleftClearInner = Math.max(
    0.0112 + 0.0048 * spread01,
    0.00094 * majoraHalfWidth(vulvaOuter.majoraFullness, spread01),
  );
  const cleftClearOuter = cleftClearInner + 0.0085;

  const pubicDensityAt = ([x0, y, z]: Vec): number => {
    const x = Math.abs(x0);
    // Extend body-mesh planting down over the outer labia majora cushions (`y >= 0.758`) while
    // `snapPubicToSurface` discards tucked backing roots under `pelvis.shown` and `inguinalBoundary`
    // guards the inner-thigh crease without overhanging below the silhouette.
    const bot = isMale ? 0.784 : isStrip ? 0.788 : isTriangle ? 0.778 : 0.758;
    if (z < 0.036 || y < bot - 0.006 || y > 0.955) return 0;

    // Hard inguinal V-crease guard prevents any hair from spilling onto the inner thighs.
    const ingX = inguinalBoundary(y);
    const ingKeep = smooth(ingX + 0.002, Math.max(0.012, ingX - 0.012), x);
    if (ingKeep <= 0) return 0;

    const archScale = mix(0.01, 0.0025, crisp);
    const arch =
      archScale * Math.cos(clamp(x / Math.max(0.018, topHalfW), 0, 1) * Math.PI * 0.5) -
      mix(0.0055, 0.001, crisp) * (x / Math.max(0.025, topHalfW)) ** 2;
    const top = topYBase + arch;

    const tY = smooth(bot, top - 0.006, y);
    const roundTop = 1 - mix(0.22, 0.04, crisp) * smooth(top - 0.022, top + 0.006, y);
    const halfW = mix(botHalfW, topHalfW, tY ** (isStrip ? 0.65 : 0.92)) * roundTop;
    const latFeather = mix(0.02, 0.0036, crisp);
    const topFeather = mix(0.024, 0.0055, crisp);
    const botFeather = isStrip ? 0.0065 : 0.012;

    const main =
      smooth(halfW + latFeather, Math.max(0, halfW - latFeather * 0.85), x) *
      smooth(bot - botFeather * 0.4, bot + botFeather, y) *
      smooth(top + topFeather, top - topFeather, y) *
      smooth(0.034, 0.072, z);

    const trail =
      trailAmt > 0
        ? trailAmt *
          0.32 *
          smooth(0.017, 0.002, x) *
          smooth(0.955, topYBase - 0.005, y) *
          smooth(topYBase - 0.02, topYBase + 0.012, y) *
          smooth(0.105, 0.132, z)
        : 0;

    let clear: number;
    if (isMale) {
      const dy0 = y - 0.802;
      clear = smooth(0.02, 0.031, Math.sqrt(x * x + dy0 * dy0));
    } else {
      // `snapPubicToSurface` discards roots tucked underneath `pelvis.shown`, so mons strands can
      // reach smoothly across the anterior commissure apron without leaving a bare crescent.
      const belowCommissure = smooth(0.778, 0.758, y);
      const cleftMask = smooth(cleftClearInner * 0.72, cleftClearOuter * 0.85, x);
      const lowerMajoraFade = mix(1, prof.majoraCover, belowCommissure);
      clear = (1 - (1 - cleftMask) * belowCommissure) * lowerMajoraFade;
    }

    let patch = 1;
    if (cfg.shortRegrowth) {
      const wave =
        0.5 +
        0.24 * Math.sin(x0 * 145 + y * 92 + (seed & 255)) +
        0.18 * Math.cos(x0 * 230 - y * 175 + ((seed >> 8) & 255));
      patch = 0.74 + 0.26 * clamp(wave, 0, 1);
    }

    const combined = (main ** mix(1.18, 0.92, crisp) + trail) * clear * ingKeep * patch;
    return clamp(combined, 0, 1);
  };

  const roots = yield* plant(model, skin, cfg.count, pubicDensityAt, next, 0.75, 0.96, surface);
  if (roots.length === 0) return null;

  const guides = buildGuides(next, isStrip, topHalfW, topYBase);
  const base = empty(roots.length, cfg.points, cfg.thickness);
  const rootRest = new Float32Array(3 * roots.length);
  const femalePelvis = isMale ? 0 : 1;
  const majWidth = 0.0106 + clamp(vulvaOuter.majoraFullness - 0.75, 0, 0.8) * 0.0038;
  const sulcusDepth = 0.0024 + clamp(vulvaOuter.majoraFullness - 0.65, 0, 1) * 0.0014;

  for (let i = 0; i < roots.length; i++) {
    if (i % 450 === 0) yield;
    const root = roots[i]!;
    const { t } = root;
    rootRest[3 * i] = t[0];
    rootRest[3 * i + 1] = t[1];
    rootRest[3 * i + 2] = t[2];
    let femaleLift = 0;
    if (femalePelvis !== 0) {
      const vulvaZone = majoraZone(t[1], t[2], vulvaOuter.cleftLength);
      const upperPart = smooth(0.062, 0.108, t[2]) * Math.max(0, vulvaOuter.majoraSpread - 0.98);
      const majCenterX = 0.0114 + spread01 * 0.0086 + upperPart * 0.0044;
      const sulcusX = majCenterX + majWidth * 1.48;
      const ax = Math.sqrt(t[0] * t[0] + 0.00000225);
      femaleLift =
        0.0052 *
          vulvaOuter.monsFullness *
          Math.exp(-((t[0] / 0.048) ** 2 + ((t[1] - 0.828) / 0.035) ** 2)) *
          smooth(0.084, 0.118, t[2]) +
        0.0066 *
          vulvaOuter.majoraFullness *
          Math.exp(-(((ax - majCenterX) / majWidth) ** 2)) *
          vulvaZone -
        sulcusDepth * Math.exp(-(((ax - sulcusX) / 0.0065) ** 2)) * vulvaZone;
    }
    fillStrand(
      base.at,
      base.own,
      i,
      root,
      pubicDensityAt(t),
      crisp,
      cfg,
      guides,
      next,
      hairCurl,
      0.00016 + femaleLift,
    );
  }
  return { ...base, roots: rootRest };
}

/** Snapped body-mesh pubic strands retaining all base slots so state switches update buried/uncovered membership in place. */
export interface SnappedPubic extends Strands {
  activeCount: number;
}

/** Surface deformation callback mirroring `joinVulvaPoint` (returns `true` if root is tucked under vulva shell). */
export type SurfaceDeform = (
  rx: number,
  ry: number,
  rz: number,
  px: number,
  py: number,
  pz: number,
  out: [number, number, number],
) => boolean;

/**
 * Snaps body-mesh pubic strands to a post-emboss surface deformation (e.g. `joinVulvaPoint`).
 * Keeps all base strand slots and sets width (`own[4*i + 3]`) to `0` for roots tucked underneath
 * the attached vulva shell so later physiological state switches can bury or uncover roots in place.
 */
export function snapPubicToSurface(
  pubic: PubicStrands,
  deform: SurfaceDeform,
): SnappedPubic | null {
  const { count, points, own } = pubic;
  if (count === 0) return null;
  const out = empty(count, points, 1);
  out.own.set(own);
  const snapped: SnappedPubic = { ...out, activeCount: 0 };
  resnapMonsPubic(pubic, snapped, deform);
  return snapped;
}

/**
 * Re-snaps all body-mesh pubic strands in place after `vulvaBed.rows` changes on a state switch,
 * recomputing both root offsets and active/buried membership (`own[4*i + 3]`).
 */
export function resnapMonsPubic(
  base: PubicStrands,
  snapped: SnappedPubic,
  deform: SurfaceDeform,
): number {
  const { count, points, at: srcAt, own: srcOwn, roots } = base;
  const { at: dstAt, own: dstOwn } = snapped;
  const delta: [number, number, number] = [0, 0, 0];
  let activeCount = 0;
  for (let i = 0; i < count; i++) {
    const baseOff = 4 * i * points;
    const buried = deform(
      roots[3 * i]!,
      roots[3 * i + 1]!,
      roots[3 * i + 2]!,
      srcAt[baseOff]!,
      srcAt[baseOff + 1]!,
      srcAt[baseOff + 2]!,
      delta,
    );
    const dx = delta[0];
    const dy = delta[1];
    const dz = delta[2];
    for (let s = 0; s < points; s++) {
      const o = baseOff + 4 * s;
      dstAt[o] = srcAt[o]! + dx;
      dstAt[o + 1] = srcAt[o + 1]! + dy;
      dstAt[o + 2] = srcAt[o + 2]! + dz;
      dstAt[o + 3] = srcAt[o + 3]!;
    }
    dstOwn[4 * i + 3] = buried ? 0 : srcOwn[4 * i + 3]!;
    if (!buried) activeCount++;
  }
  snapped.activeCount = activeCount;
  return activeCount;
}

const MAJORA_ROOT_LIFT = 0.00022;

/** Outer-majora pubic strands retaining planting triangle indices & barycentric coordinates for state updates. */
export interface MajoraStrands extends Strands {
  readonly baseAt: Float32Array;
  readonly triVerts: Uint32Array;
  readonly bary: Float32Array;
  readonly origRoot: Float32Array;
}

/**
 * Grows seamless outer-labia-majora & anterior-commissure strands directly onto the exposed
 * keratinized dome triangles of the attached female pelvis geometry so pubic hair continues
 * organically across the commissure and outer labia majora cushions, and rides locked to
 * `pelvisMount` through physiological states and deep flexion (`Walk`, `Bend`).
 */
export function growMajoraPubic(
  pelvisGeom: THREE.BufferGeometry,
  pubic: FigurePubic,
  seed: number,
  uvScale = 4,
  hairCurl = 0.5,
): MajoraStrands | null {
  const cfg = strandSpecFor(pubic);
  if (cfg === null || cfg.majoraCount <= 0) return null;
  const posAttr = pelvisGeom.getAttribute("position");
  const normAttr = pelvisGeom.getAttribute("normal");
  const restAttr = pelvisGeom.getAttribute("rest");
  const uvAttr = pelvisGeom.getAttribute("uv");
  const anatAttr = pelvisGeom.getAttribute("anat");
  const anat2Attr = pelvisGeom.getAttribute("anat2");
  const idxAttr = pelvisGeom.getIndex();
  if (!posAttr || !normAttr || !restAttr || !uvAttr || !anatAttr || !anat2Attr || !idxAttr) {
    return null;
  }

  const pos = posAttr.array;
  const norm = normAttr.array;
  const rest = restAttr.array;
  const uv = uvAttr.array;
  const anat = anatAttr.array;
  const anat2 = anat2Attr.array;
  const idx = idxAttr.array;

  const prof = pubicProfile(pubic, "female");
  const [topYBase, topHalfW, , crisp] = prof.geom;
  const invUvScale = 1 / uvScale;

  // Collect weighted candidate triangles strictly on the EXPOSED keratinized anterior commissure
  // and outer labia majora domes: excludes the buried `BACK` wall (`uNorm >= 0.972`), buried
  // `SKIRT` columns (`uNorm < 0.036 || uNorm > 0.964`), inward-facing normals, mucosa, minora,
  // and interlabial sulcus.
  const tris: number[] = [];
  const cdf: number[] = [];
  const triDens: number[] = [];
  let total = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t]!;
    const b = idx[t + 1]!;
    const c = idx[t + 2]!;
    const muc = (anat[4 * a]! + anat[4 * b]! + anat[4 * c]!) * (1 / 3);
    const open = (anat[4 * a + 3]! + anat[4 * b + 3]! + anat[4 * c + 3]!) * (1 / 3);
    const crepe = (anat2[4 * a]! + anat2[4 * b]! + anat2[4 * c]!) * (1 / 3);
    if (muc > 0.01 || crepe > 0.015 || open < 0.5) continue;

    const uNorm = (uv[2 * a]! + uv[2 * b]! + uv[2 * c]!) * (invUvScale / 3);
    const vNorm = (uv[2 * a + 1]! + uv[2 * b + 1]! + uv[2 * c + 1]!) * (invUvScale / 3);
    // Strictly reject buried BACK closing sheet (`u >= 0.98`) and buried SKIRT (`c > JOIN`).
    if (uNorm >= 0.966 || uNorm <= 0.034) continue;
    // Strictly stay between anterior mons transition (`vNorm = 0.06`) and lower outer majora (`0.72`).
    if (vNorm < 0.06 || vNorm > 0.72) continue;

    // Reject only buried upward-facing internal faces; lateral flanks face +/-X (nz near 0) and
    // lower outer majora face downward (-Y), so do NOT filter by nz.
    const tny = (norm[3 * a + 1]! + norm[3 * b + 1]! + norm[3 * c + 1]!) * (1 / 3);
    if (tny > 0.55) continue;

    // Exterior transverse coordinate `sExt` matching `vulva.ts` (`SHOULDER=0.825`, `CROWN=0.915`, `JOIN=0.958`).
    const isExt = uNorm <= 0.345 || uNorm >= 0.655;
    const sExt = isExt ? (uNorm < 0.5 ? (0.34 - uNorm) / 0.32 : (uNorm - 0.66) / 0.32) : 0;

    // Anterior commissure (`vNorm <= 0.28`) bridges smoothly across midline right down to the
    // clitoral hood (`crepe`/`muc` already clear the hood itself); below `vNorm = 0.22 -> 0.30`,
    // strands stay strictly on the outer labia majora domes (`sExt >= 0.75`).
    const belowHood = smooth(0.22, 0.3, vNorm);
    const outerDome = smooth(0.74, 0.84, sExt);
    const cleftKeep = 1 - (1 - outerDome) * belowHood;
    if (cleftKeep <= 0.02) continue;

    const ry = (rest[4 * a + 1]! + rest[4 * b + 1]! + rest[4 * c + 1]!) * (1 / 3);
    const rx = (rest[4 * a]! + rest[4 * b]! + rest[4 * c]!) * (1 / 3);
    const ax = Math.abs(rx);
    const ingX = inguinalBoundary(ry);
    const ingKeep = smooth(ingX + 0.002, Math.max(0.011, ingX - 0.008), ax);
    if (ingKeep <= 0.02) continue;

    // Taper softly into the mons above (`vNorm < 0.11`) where body-mesh strands take over,
    // and fade smoothly down the lower posterior outer majora (`vNorm = 0.42 -> 0.66`).
    const frontBlend = smooth(0.055, 0.115, vNorm);
    const rearFade = smooth(0.68, 0.42, vNorm);
    let patch = 1;
    if (cfg.shortRegrowth) {
      const wave =
        0.5 +
        0.24 * Math.sin(rx * 145 + ry * 92 + (seed & 255)) +
        0.18 * Math.cos(rx * 230 - ry * 175 + ((seed >> 8) & 255));
      patch = 0.52 + 0.48 * clamp(wave, 0, 1);
    }
    const w = cleftKeep * ingKeep * frontBlend * rearFade * prof.majoraCover * patch;
    if (w <= 0.02) continue;

    const axp = pos[3 * a]!,
      ayp = pos[3 * a + 1]!,
      azp = pos[3 * a + 2]!;
    const ux = pos[3 * b]! - axp,
      uy = pos[3 * b + 1]! - ayp,
      uz = pos[3 * b + 2]! - azp;
    const vx = pos[3 * c]! - axp,
      vy = pos[3 * c + 1]! - ayp,
      vz = pos[3 * c + 2]! - azp;
    const area = 0.5 * long(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    if (area <= 1e-10) continue;

    total += area * w;
    tris.push(t);
    cdf.push(total);
    triDens.push(w);
  }
  if (total <= 0 || tris.length === 0) return null;

  const next = random(seed ^ 0x51e9a3);
  const guides = buildGuides(next, false, topHalfW, topYBase);
  // Match mons follicle areal density (~38-58 strands/cm^2 depending on style) so the transition is seamless.
  const targetDensity = (cfg.count / 0.0066) * 0.94;
  const extraCount = Math.min(cfg.majoraCount, Math.max(0, Math.round(total * targetDensity)));
  if (extraCount === 0) return null;
  const out = empty(extraCount, cfg.points, cfg.thickness);
  const triVerts = new Uint32Array(3 * extraCount);
  const bary = new Float32Array(2 * extraCount);
  const origRoot = new Float32Array(3 * extraCount);

  for (let k = 0; k < extraCount; k++) {
    const pick = next() * total;
    let lo = 0;
    let hi = cdf.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cdf[mid]! < pick) lo = mid + 1;
      else hi = mid;
    }
    const t = tris[lo]!;
    const a = idx[t]!;
    const b = idx[t + 1]!;
    const c = idx[t + 2]!;
    let u = next();
    let v = next();
    if (u + v > 1) {
      u = 1 - u;
      v = 1 - v;
    }
    const w0 = 1 - u - v;
    const p: Vec = [
      w0 * pos[3 * a]! + u * pos[3 * b]! + v * pos[3 * c]!,
      w0 * pos[3 * a + 1]! + u * pos[3 * b + 1]! + v * pos[3 * c + 1]!,
      w0 * pos[3 * a + 2]! + u * pos[3 * b + 2]! + v * pos[3 * c + 2]!,
    ];
    const rVec: Vec = [
      w0 * rest[4 * a]! + u * rest[4 * b]! + v * rest[4 * c]!,
      w0 * rest[4 * a + 1]! + u * rest[4 * b + 1]! + v * rest[4 * c + 1]!,
      w0 * rest[4 * a + 2]! + u * rest[4 * b + 2]! + v * rest[4 * c + 2]!,
    ];
    const nx = w0 * norm[3 * a]! + u * norm[3 * b]! + v * norm[3 * c]!;
    const ny = w0 * norm[3 * a + 1]! + u * norm[3 * b + 1]! + v * norm[3 * c + 1]!;
    const nz = w0 * norm[3 * a + 2]! + u * norm[3 * b + 2]! + v * norm[3 * c + 2]!;
    const invN = 1 / (long(nx, ny, nz) || 1);
    const nVec: Vec = [nx * invN, ny * invN, nz * invN];

    triVerts[3 * k] = a;
    triVerts[3 * k + 1] = b;
    triVerts[3 * k + 2] = c;
    bary[2 * k] = u;
    bary[2 * k + 1] = v;
    origRoot[3 * k] = p[0] + MAJORA_ROOT_LIFT * nVec[0];
    origRoot[3 * k + 1] = p[1] + MAJORA_ROOT_LIFT * nVec[1];
    origRoot[3 * k + 2] = p[2] + MAJORA_ROOT_LIFT * nVec[2];

    // Taper hair length gently down the lower outer labia majora so strands hug organically.
    const vAt = (w0 * uv[2 * a + 1]! + u * uv[2 * b + 1]! + v * uv[2 * c + 1]!) * invUvScale;
    const lenScale = 0.56 + 0.38 * smooth(0.56, 0.15, vAt);
    fillStrand(
      out.at,
      out.own,
      k,
      { p, n: nVec, t: rVec },
      triDens[lo]!,
      crisp,
      cfg,
      guides,
      next,
      hairCurl,
      MAJORA_ROOT_LIFT,
      lenScale,
    );
  }
  return { ...out, baseAt: out.at.slice(), triVerts, bary, origRoot };
}

/**
 * Re-anchors outer-majora pubic strands directly onto updated `pelvis.shown.geometry`
 * triangles after a physiological state change (`relaxed` / `cold` / `semi` / `aroused`),
 * keeping every strand root at the exact `MAJORA_ROOT_LIFT` normal clearance with zero drift.
 */
export function resnapMajoraPubic(majora: MajoraStrands, pelvisGeom: THREE.BufferGeometry): void {
  const posAttr = pelvisGeom.getAttribute("position");
  const normAttr = pelvisGeom.getAttribute("normal");
  if (!posAttr || !normAttr) return;
  const pos = posAttr.array;
  const norm = normAttr.array;
  const { count, points, at, baseAt, triVerts, bary, origRoot } = majora;
  for (let k = 0; k < count; k++) {
    const a = triVerts[3 * k]!;
    const b = triVerts[3 * k + 1]!;
    const c = triVerts[3 * k + 2]!;
    const u = bary[2 * k]!;
    const v = bary[2 * k + 1]!;
    const w0 = 1 - u - v;
    const px = w0 * pos[3 * a]! + u * pos[3 * b]! + v * pos[3 * c]!;
    const py = w0 * pos[3 * a + 1]! + u * pos[3 * b + 1]! + v * pos[3 * c + 1]!;
    const pz = w0 * pos[3 * a + 2]! + u * pos[3 * b + 2]! + v * pos[3 * c + 2]!;
    const nx = w0 * norm[3 * a]! + u * norm[3 * b]! + v * norm[3 * c]!;
    const ny = w0 * norm[3 * a + 1]! + u * norm[3 * b + 1]! + v * norm[3 * c + 1]!;
    const nz = w0 * norm[3 * a + 2]! + u * norm[3 * b + 2]! + v * norm[3 * c + 2]!;
    const invN = 1 / (long(nx, ny, nz) || 1);
    const dx = px + MAJORA_ROOT_LIFT * nx * invN - origRoot[3 * k]!;
    const dy = py + MAJORA_ROOT_LIFT * ny * invN - origRoot[3 * k + 1]!;
    const dz = pz + MAJORA_ROOT_LIFT * nz * invN - origRoot[3 * k + 2]!;
    const base = 4 * k * points;
    for (let s = 0; s < points; s++) {
      const o = base + 4 * s;
      at[o] = baseAt[o]! + dx;
      at[o + 1] = baseAt[o + 1]! + dy;
      at[o + 2] = baseAt[o + 2]! + dz;
      at[o + 3] = baseAt[o + 3]!;
    }
  }
}

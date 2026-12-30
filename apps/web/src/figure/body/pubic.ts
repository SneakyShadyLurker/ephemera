import type { FigurePubic } from "@ephemera/core";
import { random } from "./face.ts";
import { type BodyModel, clamp, long, mix, smooth } from "./model.ts";
import { empty, plant, type SkinSurfaceSource, type Strands } from "./plant.ts";
import type { Vec } from "./vec.ts";
import type { Work } from "./work.ts";

/** Outer female vulva relief parameters matched 1:1 with `surface.ts`. */
export interface VulvaOuterRelief {
  majoraFullness: number;
  majoraSpread: number;
  monsFullness: number;
  cleftLength: number;
}

/** Grows naturally curled strand-based pubic hair; null when shaved. */
export function* growPubic(
  model: BodyModel,
  skin: Float32Array,
  pubic: FigurePubic,
  anatomy: "male" | "female",
  vulvaOuter: VulvaOuterRelief,
  seed: number,
  surface?: SkinSurfaceSource,
): Work<Strands | null> {
  if (pubic === "none") return null;
  const trimmed = pubic === "trimmed";
  const next = random(seed ^ 0x7a31c9);
  const isMale = anatomy === "male";
  const count = trimmed ? 950 : 1450;
  const spread01 = clamp((vulvaOuter.majoraSpread - 0.55) / 0.9, 0, 1);
  const cleftClearInner = 0.0132 + 0.0055 * spread01;
  const cleftClearOuter = cleftClearInner + 0.01;
  const pubicDensityAt = ([x0, y, z]: Vec): number => {
    const x = Math.abs(x0);
    if (z < 0.04 || y < 0.76 || y > 0.92) return 0;
    // Gently domed organic upper hairline with wide feathered perimeter fade so hair blends into skin.
    const arch = 0.011 * Math.cos(clamp(x / 0.056, 0, 1) * Math.PI * 0.5) - 0.006 * (x / 0.06) ** 2;
    const top = (isMale ? (trimmed ? 0.854 : 0.868) : trimmed ? 0.842 : 0.852) + arch;
    const bot = isMale ? 0.785 : 0.768;
    const tY = smooth(bot, top - 0.008, y);
    const roundTop = 1 - 0.24 * smooth(top - 0.024, top + 0.008, y);
    const halfW = mix(trimmed ? 0.019 : 0.024, trimmed ? 0.044 : 0.058, tY) * roundTop;
    const tri =
      smooth(halfW + 0.026, halfW - 0.024, x) *
      smooth(bot - 0.008, bot + 0.02, y) *
      smooth(top + 0.028, top - 0.028, y) *
      smooth(0.045, 0.095, z);
    // Subtle sparse lower-belly midline trail on natural male builds.
    const trail =
      isMale && !trimmed
        ? 0.2 *
          smooth(0.016, 0.002, x) *
          smooth(0.94, 0.855, y) *
          smooth(0.84, 0.875, y) *
          smooth(0.11, 0.135, z)
        : 0;
    const dy0 = y - 0.802;
    const clear = isMale
      ? smooth(0.021, 0.032, Math.sqrt(x * x + dy0 * dy0))
      : 1 - (1 - smooth(cleftClearInner, cleftClearOuter, x)) * smooth(0.812, 0.798, y);
    return clamp((tri ** 1.25 + trail) * clear, 0, 1);
  };
  const roots = yield* plant(model, skin, count, pubicDensityAt, next, 0.72, 0.96, surface);
  if (roots.length === 0) return null;
  const points = trimmed ? 5 : 7;
  const invPts = 1 / (points - 1);
  const baseLen = trimmed ? 0.0076 : 0.0155;
  const out = empty(roots.length, points, 0.78);
  const outAt = out.at;
  const outOwn = out.own;
  const femalePelvis = isMale ? 0 : 1;
  const zLo = 0.012 - (vulvaOuter.cleftLength - 1) * 0.008;
  const zHi = 0.118 + (vulvaOuter.cleftLength - 1) * 0.012;
  const majWidth = 0.0106 + clamp(vulvaOuter.majoraFullness - 0.75, 0, 0.8) * 0.0038;
  const sulcusDepth = 0.0024 + clamp(vulvaOuter.majoraFullness - 0.65, 0, 1) * 0.0014;
  const cleftBroadDepth = 0.0052 + spread01 * 0.0042;
  const cleftSharpDepth = 0.0036 + spread01 * 0.002;
  const curlRate = trimmed ? 3.2 : 7.5;
  const liftBase = trimmed ? 0.44 : 0.3;
  const sweepBase = trimmed ? 0.45 : 0.78;
  for (let i = 0; i < roots.length; i++) {
    if (i % 400 === 0) yield;
    const { p, n, t } = roots[i]!;
    const own = next();
    const curlPhase = 2 * Math.PI * next();
    const edgeFade = 0.25 + 0.75 * pubicDensityAt(t);
    const len = baseLen * edgeFade * (0.65 + 0.52 * next());
    // Tangent frame on the pelvic skin so tightly curled strands hug the mons without poking through it.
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
    const step = len * invPts;
    // Exact closed-form match to the sculpted female mons/majora/sulcus/cleft relief in surface.ts.
    let femaleLift = 0;
    if (femalePelvis !== 0) {
      const vulvaZone =
        smooth(zLo, zLo + 0.017, t[2]) *
        smooth(zHi, zHi - 0.018, t[2]) *
        smooth(0.816, 0.788, t[1]);
      const upperPart = smooth(0.062, 0.108, t[2]) * Math.max(0, vulvaOuter.majoraSpread - 0.98);
      const majCenterX = 0.0114 + spread01 * 0.0086 + upperPart * 0.0044;
      const sulcusX = majCenterX + majWidth * 1.48;
      const cleftBroadW = 0.0046 + spread01 * 0.0058 + upperPart * 0.003;
      const cleftSharpW = 0.0024 + spread01 * 0.0026;
      const ax = Math.abs(t[0]);
      femaleLift =
        0.0052 *
          vulvaOuter.monsFullness *
          Math.exp(-((t[0] / 0.048) ** 2 + ((t[1] - 0.828) / 0.035) ** 2)) *
          smooth(0.084, 0.118, t[2]) +
        0.0066 *
          vulvaOuter.majoraFullness *
          Math.exp(-(((ax - majCenterX) / majWidth) ** 2)) *
          vulvaZone -
        sulcusDepth * Math.exp(-(((ax - sulcusX) / 0.0065) ** 2)) * vulvaZone -
        cleftBroadDepth * Math.exp(-((t[0] / cleftBroadW) ** 2)) * vulvaZone -
        cleftSharpDepth * Math.exp(-((t[0] / cleftSharpW) ** 2)) * vulvaZone;
    }
    const lift0 = 0.0004 + femaleLift;
    let ax = p[0] + lift0 * nx;
    let ay = p[1] + lift0 * ny;
    let az = p[2] + lift0 * nz;
    const inward = -Math.sign(t[0] || 1) * 0.25;
    const baseAt = 4 * i * points;
    for (let s = 0; s < points; s++) {
      const f = s * invPts;
      const o = baseAt + 4 * s;
      outAt[o] = ax;
      outAt[o + 1] = ay;
      outAt[o + 2] = az;
      outAt[o + 3] = f;
      const angle = curlPhase + f * curlRate;
      const lift = liftBase * (1 - 0.74 * f) + 0.12 * Math.sin(angle);
      const sweep = sweepBase * Math.cos(angle) + inward * (1 - f);
      const fall = 0.65 + 0.45 * Math.sin(angle * 0.75 + own * 5);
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
    outOwn[o4 + 1] = 0.72 + 0.28 * own;
    outOwn[o4 + 2] = next();
  }
  return out;
}

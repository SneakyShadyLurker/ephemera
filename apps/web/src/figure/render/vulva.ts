import type { FigureSpec, FigureState } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { type BodyModel, clamp, mix, smooth } from "../body/model.ts";
import { LABIA, majoraHalfWidth, majoraZone, section } from "../body/sections.ts";
import { PelvicTissue } from "../sim/pelvic.ts";
import {
  evalSpine,
  measureFemalePelvis,
  type PelvisRig,
  pelvicLayout,
  pelvicShell,
} from "./anatomy.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";

/** A closed section swept from the mons to the perineum. The centre
 * runs into the canal and out again. The two sides turn independently
 * over the inner margins, through the sulci and over the outer folds.
 * Neighbouring parts own a single common edge, also on the shadow mesh.
 * Section dimensions are millimetres on a 168 cm body. */
const ROWS = 416;
const CONTACT = ROWS + 1;
// Each module spans an even number of columns so the stride-two
// caster retains the edges of the grooves.
const FLOOR = 36;
const FILLET = 4;
const WALL = 30;
const MARGIN = 14;
const SULCUS = 10;
const CUSHION = 24;
const DOME = 14;
const FLANK = 8;
const SKIRT = 6;
const ROOT = FLOOR + FILLET;
const LIP = ROOT + WALL;
const RETURN = LIP + MARGIN + WALL;
const OUTER = RETURN + SULCUS;
const SHOULDER = OUTER + CUSHION;
const CROWN = SHOULDER + DOME;
const JOIN = CROWN + FLANK;
const HALF = JOIN + SKIRT;
const BACK = 16;
const SEGMENTS = HALF * 2 + BACK;
const STRIDE = SEGMENTS + 1;
let layout: ReturnType<typeof pelvicLayout> | undefined;

// Displacement along (0, -1, SLOPE) leaves z + SLOPE * y unchanged. This
// gives the body, the sculpt and the aperture a common longitudinal chart.
const SLOPE = 0.42;
const THIGH_BAND = 0.068;
const THIGH_BASE = 0.645;
const sq = (v: number) => v * v;
const bell = (v: number) => Math.exp(-sq(v));

/** Scale factor applied to canonical `[0, 1]` vulva UVs so triangle UV areas keep high precision. */
export const VULVA_UV_SCALE = 4;

/** Exterior chart split U coordinates (matching `complexion.py` gutters `0.34..0.36` and `0.64..0.66`). */
const VULVA_SPLIT_U: readonly [number, number] = [0.34 * VULVA_UV_SCALE, 0.66 * VULVA_UV_SCALE];

// Piecewise-linear exterior transverse parameterization matching `scripts/figure/complexion.py` 1:1.
const EXT_U_KNOTS: readonly (readonly [col: number, s: number])[] = [
  [FLOOR, 0.0],
  [ROOT, 0.045],
  [LIP, 0.285],
  [LIP + MARGIN, 0.395],
  [RETURN, 0.615],
  [OUTER, 0.695],
  [SHOULDER, 0.825],
  [CROWN, 0.915],
  [HALF, 1.0],
];

function exteriorS(c: number): number {
  for (let j = 0; j < EXT_U_KNOTS.length - 1; j++) {
    const [c0, s0] = EXT_U_KNOTS[j]!;
    const [c1, s1] = EXT_U_KNOTS[j + 1]!;
    if (c <= c1) return s0 + ((c - c0) / (c1 - c0)) * (s1 - s0);
  }
  return 1;
}

const columnU = Float32Array.from({ length: STRIDE }, (_, k) => {
  if (k > 2 * HALF) {
    return (0.98 + ((k - 2 * HALF) / BACK) * 0.016) * VULVA_UV_SCALE;
  }
  const c = Math.abs(k - HALF);
  if (c <= FLOOR) {
    return (0.5 + ((k - HALF) / FLOOR) * 0.14) * VULVA_UV_SCALE;
  }
  const sExt = exteriorS(c);
  const u = k < HALF ? 0.34 - 0.32 * sExt : 0.66 + 0.32 * sExt;
  return u * VULVA_UV_SCALE;
});

/** Monotone piecewise-linear evaluation through strictly increasing `(row, v)` knots. */
function evalMonotoneKnots(row: number, rows: readonly number[], vals: readonly number[]): number {
  const last = rows.length - 1;
  if (row <= rows[0]!) return vals[0]!;
  if (row >= rows[last]!) return vals[last]!;
  for (let j = 0; j < last; j++) {
    const r0 = rows[j]!;
    const r1 = rows[j + 1]!;
    if (row <= r1) return vals[j]! + ((row - r0) / (r1 - r0)) * (vals[j + 1]! - vals[j]!);
  }
  return vals[last]!;
}

/** Enforces minimum row spacing between interior landmark knots so `dv/drow > 0` everywhere. */
function spaceKnots(raw: readonly number[], minStep = 4): number[] {
  const n = raw.length;
  const out = raw.slice();
  out[0] = 0;
  out[n - 1] = ROWS;
  for (let i = 1; i < n - 1; i++) {
    out[i] = Math.max(out[i - 1]! + minStep, Math.min(ROWS - (n - 1 - i) * minStep, out[i]!));
  }
  for (let i = n - 2; i >= 1; i--) {
    out[i] = Math.min(out[i + 1]! - minStep, out[i]!);
  }
  return out;
}

// The role of a column follows its place on the section. Compute these
// weights once for all rows, state changes and characters.
const channels = Array.from({ length: STRIDE }, (_, k) => {
  const c = Math.abs(k - HALF);
  const fold = smooth(OUTER, RETURN, c);
  return {
    c,
    fold,
    lining: c <= FLOOR,
    join: smooth(SHOULDER + 4, JOIN, c),
    hood: smooth(ROOT + 14, FLOOR - 2, c),
    // Broad rolled-margin & outer-labia envelope (eliminates sharp perimeter outlining).
    edge: smooth(LIP - 10, LIP + 6, c) * smooth(OUTER - 2, RETURN - 8, c) * fold,
    edgePeak: bell((c - LIP - MARGIN * 0.5) / (MARGIN + 10)) * fold,
    // Hart's line reaches smoothly onto the upper medial slope so mucosa and margin meet seamlessly.
    mucosal: smooth(LIP + 6, LIP - 14, c) * fold,
    latWall: smooth(LIP, LIP + MARGIN + 6, c) * smooth(OUTER - 2, RETURN, c),
    sulcus: bell((c - RETURN - 0.5 * SULCUS) / SULCUS),
  };
});

/** The skin and the attachment share a moving frame. The first band stores
 * shoulder slope, y, z and half width. The second stores the width and
 * lowest y of each side for thigh contact, sharing one storage binding. */
export interface VulvaBed {
  rows: THREE.StorageBufferAttribute;
  mount: Uniform<THREE.Matrix4>;
  inverse: Uniform<THREE.Matrix4>;
  /** Rest midline and body scale. */
  chart: Uniform<THREE.Vector2>;
  /** Standing coordinates to the ellipse around the recessed lining. */
  opening: Uniform<THREE.Matrix4>;
}

export function vulvaBed(matrix: THREE.Matrix4): VulvaBed {
  return {
    rows: new THREE.StorageBufferAttribute(new Float32Array(8 * (ROWS + 1)), 4),
    mount: tsl.uniform(matrix),
    inverse: tsl.uniform(matrix.clone().invert()),
    chart: tsl.uniform(new THREE.Vector2(0, 1)),
    opening: tsl.uniform(new THREE.Matrix4()),
  };
}

/** Resolve the medial thigh against the live shoulder. A thigh can travel
 * across the entire cleft in a stride or deep bend. Use its original side
 * and its current position along the fold, not the original row of skin. */
function thighContact(bed: VulvaBed, r: N, displaced: N, support: N, data: N) {
  const { abs, float, If, mix, smoothstep, uint, vec4 } = tsl;
  If(r.y.lessThan(0.797).and(abs(r.x).greaterThan(0.004)).and(support.lessThan(1)), () => {
    const live = bed.inverse.mul(vec4(displaced, 1)).xyz.toVar();
    const along = (v: N) => v.z.add(v.y.mul(SLOPE));
    const front = along(data.element(uint(0)));
    const back = along(data.element(uint(ROWS)));
    // The spine is sampled by arc length. Correct the projected row
    // against the fitted curve before looking up its contact width.
    const span = front.sub(back);
    const t = front.sub(along(live)).div(span).toVar();
    const guess = uint(t.clamp(0, 1).mul(ROWS));
    const corrected = float(guess).add(
      along(data.element(guess)).sub(along(live)).mul(ROWS).div(span),
    );
    const at = corrected.clamp(0, ROWS);
    const i = uint(at.min(ROWS - 1));
    const sample = (j: N) =>
      mix(data.element(j), data.element(j.add(uint(1))), at.sub(float(i))).toVar();
    const row = sample(i);
    const bounds = sample(i.add(uint(CONTACT)));
    const scale = bed.chart.y;
    const depth = live.y.sub(row.y).div(scale);
    const side = r.x.sign();
    const radius = mix(bounds.z, bounds.x, side.mul(0.5).add(0.5));
    const gap = live.x.sub(bed.chart.x).mul(side).sub(radius);
    // A crossing thigh may pass the longer, opposite edge before it
    // reaches its own side. Keep contact down to the lower of the two.
    const reach = row.y.sub(bounds.y.min(bounds.w)).div(scale).max(0.011);
    // A soft contact band keeps the profile rounded without clamping
    // neighbouring skin vertices to a common plane.
    const load = scale.mul(0.0058).sub(gap).max(0);
    const travel = load.mul(load).div(load.add(scale.mul(0.0047)));
    const free = smoothstep(0.004, 0.011, abs(r.x))
      .mul(smoothstep(THIGH_BAND, 0.049, abs(r.x)))
      .mul(smoothstep(THIGH_BASE, 0.691, r.y))
      .mul(smoothstep(0.797, 0.77, r.y))
      .mul(smoothstep(-0.055, -0.024, r.z))
      .mul(smoothstep(0.17, 0.136, r.z))
      .mul(smoothstep(1, 0.6, support))
      .mul(smoothstep(0.042, 0.254, t))
      .mul(smoothstep(1.109, 0.913, t))
      .mul(smoothstep(-0.026, -0.003, depth.add(reach)))
      .mul(smoothstep(0.032, 0.008, depth));
    displaced.addAssign(bed.mount.mul(vec4(travel.mul(side).mul(free), 0, 0, 0)).xyz);
  });
}

/** Let the fine body skin roll under both margins of the sculpture. Work
 * from the rest chart so motion never slides a vertex across the seam. */
export function joinVulva(bed: VulvaBed, r: N, displaced: N, bare: N): void {
  const { abs, float, If, mix, smoothstep, storage, uint, vec3, vec4 } = tsl;
  const x = r.x.mul(bed.chart.y);
  If(
    bare
      .greaterThan(0)
      .and(abs(r.x).lessThan(THIGH_BAND))
      .and(r.y.greaterThan(THIGH_BASE))
      .and(r.y.lessThan(0.91))
      .and(r.z.greaterThan(-0.055))
      .and(r.z.lessThan(0.17)),
    () => {
      // At the two end landmarks the template projects to 145 and 33 mm.
      const t = float(0.145)
        .sub(r.z.add(r.y.sub(0.77).mul(SLOPE)))
        .div(0.112)
        .toVar();
      const u = t.clamp(0, 1).mul(ROWS);
      const i = uint(u.min(ROWS - 1));
      const data = storage(bed.rows, "vec4").toReadOnly();
      const row = mix(data.element(i), data.element(i.add(uint(1))), u.sub(float(i))).toVar();
      const edge = abs(x).sub(row.w);
      const apron = mix(bed.chart.y.mul(0.033), 0.017, smoothstep(0.015, 0.47, t));
      const support = smoothstep(-0.362, 0.188, t)
        .mul(smoothstep(1.162, 0.928, t))
        .mul(smoothstep(-0.051, -0.017, r.z))
        .mul(smoothstep(0.735, 0.762, r.y))
        .mul(smoothstep(0.91, 0.89, r.y))
        .mul(smoothstep(mix(apron, 0.021, smoothstep(0.65, 0.89, t)), 0.0015, edge));
      const d = edge.max(-0.0012);
      // Turn the backing more tightly under the fold than on the exposed
      // side. Both arcs meet on the same tangent, even at the narrow ends.
      const fall = d.mul(row.x).div(d.mul(190).max(d.mul(-800)).add(1));
      // Sink the backing only under raised folds. An unrelated axial
      // fade can put a pinhole in the mons beyond the end of the cleft.
      const bedWidth = row.w.mul(mix(0.34, 1, smoothstep(0, 0.38, row.x)));
      // Ease across the centre so the narrowing support never cuts a V into the mons.
      const distance = x
        .mul(x)
        .add(0.0007 ** 2)
        .sqrt()
        .sub(0.0007);
      const roll = smoothstep(-0.00168, -0.00505, distance.sub(bedWidth))
        .mul(row.x)
        .mul(smoothstep(0.055, 0.18, row.x))
        .mul(0.042)
        .mul(bed.chart.y)
        .add(fall);
      // Recess the complete backing behind the blind end. Cutting fragments
      // along this axis also used to remove thigh skin entering the projection.
      // Work only on the fitted strip, before transforming into the live pose.
      const place = vec3(x.add(bed.chart.x), row.y, row.z);
      const local = bed.opening.mul(vec4(place, 1)).xz;
      const inset = smoothstep(2.15, 0.94, local.length())
        .mul(smoothstep(-0.001, -0.004, edge))
        .mul(0.068)
        .mul(bed.chart.y);
      const flare = edge.max(0);
      const arc = flare
        .mul(flare)
        .div(flare.mul(3).add(0.078))
        .mul(smoothstep(0.39, 0.19, t).add(smoothstep(0.79, 0.95, t)));
      const tuck = roll.add(inset).add(arc);
      // Extend over the front tangent only for the short buried turn.
      // Continue at the rest chart's full longitudinal rate behind the
      // last row. Compressing that distance bunches skin into a shelf.
      const forward = data
        .element(uint(0))
        .yz.sub(data.element(uint(16)).yz)
        .mul(t.min(0).mul(-ROWS / 16));
      const behind = t.sub(1).max(0).mul(-0.112).mul(bed.chart.y);
      const target = place.add(
        vec3(0, tuck.add(forward.x), tuck.mul(-SLOPE).add(forward.y).add(behind)),
      );
      // Release the abdomen's width independently from its depth. Preserve
      // the live curvature all the way across both buried ends.
      const live = bed.inverse.mul(vec4(displaced, 1)).xyz.toVar();
      const delta = target.sub(live).toVar();
      const front = smoothstep(0.227, -0.164, t);
      const outside = smoothstep(0.001, 0.021, edge).mul(
        smoothstep(0.45, 0.167, t).add(smoothstep(0.766, 0.932, t)),
      );
      const rear = smoothstep(0.912, 1.15, t);
      const axial = delta.z.add(delta.y.mul(SLOPE));
      const follow = front.max(outside).max(rear);
      const keep = delta.y
        .sub(axial.mul(SLOPE / (1 + SLOPE * SLOPE)).mul(smoothstep(0.5, 0.23, t)))
        .mul(follow);
      const move = delta.sub(vec3(delta.x.mul(follow), keep, keep.mul(-SLOPE))).mul(support);
      displaced.addAssign(bed.mount.mul(vec4(move, 0)).xyz);
      thighContact(bed, r, displaced, support, data);
    },
  );
}

/**
 * Exact CPU mirror of `joinVulva` in standing pose (`mount = I`, `bare = 1`).
 * Writes the `(dx, dy, dz)` surface offset for a rest-template point `(rx, ry, rz)` at
 * displaced standing position `(px, py, pz)` into `out`, and returns `true` when the body
 * backing is tucked underneath `pelvis.shown` (where outer-majora strands own the surface).
 */
export function joinVulvaPoint(
  bed: VulvaBed,
  rx: number,
  ry: number,
  rz: number,
  px: number,
  py: number,
  pz: number,
  out: [number, number, number],
): boolean {
  out[0] = 0;
  out[1] = 0;
  out[2] = 0;
  if (Math.abs(rx) >= THIGH_BAND || ry <= THIGH_BASE || ry >= 0.91 || rz <= -0.055 || rz >= 0.17) {
    return false;
  }
  const scale = bed.chart.value.y;
  const midX = bed.chart.value.x;
  const x = rx * scale;
  const t = (0.145 - (rz + (ry - 0.77) * SLOPE)) / 0.112;
  const u = clamp(t, 0, 1) * ROWS;
  const i = Math.min(ROWS - 1, Math.floor(u));
  const frac = u - i;
  const rows = bed.rows.array;
  const i0 = 4 * i;
  const i1 = 4 * (i + 1);
  const rowX = mix(rows[i0]!, rows[i1]!, frac);
  const rowY = mix(rows[i0 + 1]!, rows[i1 + 1]!, frac);
  const rowZ = mix(rows[i0 + 2]!, rows[i1 + 2]!, frac);
  const rowW = mix(rows[i0 + 3]!, rows[i1 + 3]!, frac);

  const edge = Math.abs(x) - rowW;
  const apron = mix(scale * 0.033, 0.017, smooth(0.015, 0.47, t));
  const support =
    smooth(-0.362, 0.188, t) *
    smooth(1.162, 0.928, t) *
    smooth(-0.051, -0.017, rz) *
    smooth(0.735, 0.762, ry) *
    smooth(0.91, 0.89, ry) *
    smooth(mix(apron, 0.021, smooth(0.65, 0.89, t)), 0.0015, edge);

  let buried = false;
  if (support > 0) {
    const d = Math.max(edge, -0.0012);
    const fall = (d * rowX) / (Math.max(d * 190, d * -800) + 1);
    const bedWidth = rowW * mix(0.34, 1, smooth(0, 0.38, rowX));
    const distance = Math.sqrt(x * x + 0.0007 * 0.0007) - 0.0007;
    const roll =
      smooth(-0.00168, -0.00505, distance - bedWidth) *
        rowX *
        smooth(0.055, 0.18, rowX) *
        0.042 *
        scale +
      fall;

    const placeX = x + midX;
    const placeY = rowY;
    const placeZ = rowZ;
    const m = bed.opening.value.elements;
    const locX = m[0]! * placeX + m[4]! * placeY + m[8]! * placeZ + m[12]!;
    const locZ = m[2]! * placeX + m[6]! * placeY + m[10]! * placeZ + m[14]!;
    const locLen = Math.hypot(locX, locZ);
    const inset = smooth(2.15, 0.94, locLen) * smooth(-0.001, -0.004, edge) * 0.068 * scale;
    const flare = Math.max(edge, 0);
    const arc =
      ((flare * flare) / (flare * 3 + 0.078)) * (smooth(0.39, 0.19, t) + smooth(0.79, 0.95, t));
    const tuck = roll + inset + arc;

    const fwdScale = Math.min(t, 0) * (-ROWS / 16);
    const fwdY = (rows[1]! - rows[4 * 16 + 1]!) * fwdScale;
    const fwdZ = (rows[2]! - rows[4 * 16 + 2]!) * fwdScale;
    const behind = Math.max(t - 1, 0) * -0.112 * scale;
    const targetX = placeX;
    const targetY = placeY + tuck + fwdY;
    const targetZ = placeZ - tuck * SLOPE + fwdZ + behind;

    const deltaX = targetX - px;
    const deltaY = targetY - py;
    const deltaZ = targetZ - pz;
    const front = smooth(0.227, -0.164, t);
    const outside = smooth(0.001, 0.021, edge) * (smooth(0.45, 0.167, t) + smooth(0.766, 0.932, t));
    const rear = smooth(0.912, 1.15, t);
    const axial = deltaZ + deltaY * SLOPE;
    const follow = Math.max(front, outside, rear);
    const keep = (deltaY - axial * (SLOPE / (1 + SLOPE * SLOPE)) * smooth(0.5, 0.23, t)) * follow;

    out[0] = (deltaX - deltaX * follow) * support;
    out[1] = (deltaY - keep) * support;
    out[2] = (deltaZ + keep * SLOPE) * support;
    // Body skin inside the recessed backing (under `pelvis.shown`) is covered by `growMajoraPubic`.
    buried = t > 0.14 && t < 0.92 && edge < -0.0005 && (roll - fall > 0.0004 || inset > 0.0004);
  }

  // Exact CPU mirror of standing `thighContact` (runs even when `support === 0`).
  const ax = Math.abs(rx);
  if (ry < 0.797 && ax > 0.004 && support < 1) {
    const liveX = px + out[0];
    const liveY = py + out[1];
    const liveZ = pz + out[2];
    const alongLive = liveZ + liveY * SLOPE;
    const frontAlong = rows[2]! + rows[1]! * SLOPE;
    const backAlong = rows[4 * ROWS + 2]! + rows[4 * ROWS + 1]! * SLOPE;
    const span = frontAlong - backAlong;
    if (Math.abs(span) > 1e-9) {
      const tc = (frontAlong - alongLive) / span;
      const guess = Math.min(ROWS, Math.max(0, Math.floor(clamp(tc, 0, 1) * ROWS)));
      const guessAlong = rows[4 * guess + 2]! + rows[4 * guess + 1]! * SLOPE;
      const corrected = guess + ((guessAlong - alongLive) * ROWS) / span;
      const at = clamp(corrected, 0, ROWS);
      const ci = Math.min(ROWS - 1, Math.floor(at));
      const cf = at - ci;
      const r0 = 4 * ci;
      const r1 = 4 * (ci + 1);
      const cRowY = mix(rows[r0 + 1]!, rows[r1 + 1]!, cf);
      const b0 = 4 * (ci + CONTACT);
      const b1 = 4 * (ci + 1 + CONTACT);
      const bx = mix(rows[b0]!, rows[b1]!, cf);
      const by = mix(rows[b0 + 1]!, rows[b1 + 1]!, cf);
      const bz = mix(rows[b0 + 2]!, rows[b1 + 2]!, cf);
      const bw = mix(rows[b0 + 3]!, rows[b1 + 3]!, cf);
      const depth = (liveY - cRowY) / scale;
      const side = rx < 0 ? -1 : 1;
      const radius = mix(bz, bx, side * 0.5 + 0.5);
      const gap = (liveX - midX) * side - radius;
      const reach = Math.max((cRowY - Math.min(by, bw)) / scale, 0.011);
      const load = Math.max(scale * 0.0058 - gap, 0);
      const travel = (load * load) / (load + scale * 0.0047);
      const free =
        smooth(0.004, 0.011, ax) *
        smooth(THIGH_BAND, 0.049, ax) *
        smooth(THIGH_BASE, 0.691, ry) *
        smooth(0.797, 0.77, ry) *
        smooth(-0.055, -0.024, rz) *
        smooth(0.17, 0.136, rz) *
        smooth(1, 0.6, support) *
        smooth(0.042, 0.254, tc) *
        smooth(1.109, 0.913, tc) *
        smooth(-0.026, -0.003, depth + reach) *
        smooth(0.032, 0.008, depth);
      out[0] += travel * side * free;
    }
  }
  return buried;
}

type Vulva = FigureSpec["intimate"]["vulva"];
type Put = (column: number, x: number, height: number, slide?: number) => void;

interface Section {
  v: Vulva;
  s: number;
  phase: number;
  swelling: number;
  foot: number;
  root: number;
  lift: number;
  put: Put;
}

const FILLET_RADIUS = 0.34;

// A sagittal profile rolls out over the hood, under its free edge and
// back to the neck. The glans has its own rounded pole and short return.
// Sample both in mm, not in fractions of the length of the entire cleft.
const HOOD = {
  height: [0, 0.2, 0.48, 0.74, 0.91, 1, 0.99, 0.85, 0.56, 0.27, 0],
  turn: [0, 0.04, 0.13, 0.28, 0.48, 0.74, 0.97, 1, 0.65, -0.07, 0],
};
// Radial samples from the pole to its base. The rounded head turns
// back towards the neck around its whole circumference.
const GLANS = {
  height: [1, 0.989, 0.959, 0.909, 0.819, 0.68, 0.49, 0.28, 0.107, 0.026, 0],
  turn: [0, 0.128, 0.267, 0.39, 0.46, 0.41, 0.275, 0.13, 0.04, 0.008, 0],
};

function clitoralSection(edge: number, size: number, tucked: number, coverage: number) {
  const hood = (edge + 9.65) / 11.65;
  const pole = (edge - 4.85) / 2.85;
  const arch = (10.91 - 1.09 * tucked) * size;
  const cover = arch * section(HOOD.height, hood);
  const lip = (2.72 + 1.08 * coverage) * size * section(HOOD.turn, hood);
  const tip = (7.53 - 0.89 * tucked - 0.78 * coverage) * size;
  const frenulum = bell((edge - 7.84) / 2.9) * size;
  // The rolled edges project into later rows. Reserve the full arch along
  // the return before the outer cushions are allowed to meet above it.
  const clearance =
    Math.max(cover, arch * bell((edge + 1.5) / 5.3)) + 8.3 * size * bell((edge - 4.9) / 3.65);
  return { cover, lip, tip, pole, size, frenulum, clearance };
}

/** The central strip joins the roots on both sides. The opening is a
 * rolled rim and a folded, blind-ended lining, never an omitted face. */
function vestibule(
  row: Section,
  head: ReturnType<typeof clitoralSection>,
  q: number,
  width: number,
  reach: number,
) {
  const { s, foot, root, lift, phase, put } = row;
  const longitudinal = (q / reach) * (1 + 0.115 * smooth(0, -0.83, q / reach));
  const arch = 1 + 0.085 * longitudinal + 0.1 * bell((longitudinal - 0.3) / 0.3);
  const divergence = 1.01 + 1.74 * smooth(0.39, 0.63, s);
  const ridge = bell((s - 0.465) / 0.139);
  const outlet = bell((s - 0.527) / 0.019);
  const posterior = bell((s - 0.551) / 0.016);
  const rimWave = 0.12 * Math.sin(2.4 * q + phase) + 0.14 * Math.sin(1.2 * q - phase);
  for (let col = -FLOOR; col <= FLOOR; col++) {
    const a = col / FLOOR;
    const x = (root - FILLET_RADIUS) * a;
    const inside = sq(1 - a * a);
    const r = Math.hypot((x / width) * arch, longitudinal);
    // Vary the radius along the walls. Keep the two rims and the blind
    // end fixed so corrugations cannot close the entrance or cross the back.
    const deep = smooth(0.87, 0.07, r);
    const canal =
      (56 * sq(deep) * (3 - 2 * deep) + 13 * sq(smooth(1.31, 0.385, r))) *
      smooth(1, 0.82, Math.abs(a));
    const folds =
      deep > 0 && deep < 1
        ? 0.069 * Math.sin(12 * Math.PI * deep + phase) * sq(Math.sin(Math.PI * deep)) * inside
        : 0;
    // Two rounded shoulders turn down into the lining. The small offset
    // varies around the circumference instead of repeating on both sides.
    const relief = rimWave + 0.17 * Math.sin(1.9 * q + 1.3 * x + phase);
    const rim =
      (1.54 - 0.38 * longitudinal + relief) * bell((r - 1.13) / 0.195) +
      (0.74 - relief) * bell((r - 0.916) / 0.081);
    const meatus = 0.87 * bell(x / 1.21) * posterior - 2.24 * bell(x / 0.56) * outlet;
    const rails =
      (1.38 * bell(x / 2.28) +
        1.82 * (bell((x - divergence) / 0.71) + bell((x + divergence) / 0.71))) *
      ridge;
    const fourchette = (1.66 + 1.25 * a * a) * bell((s - 0.797 + 0.027 * a * a) / 0.032);
    // Roll the pole across its width, letting the two branches of the
    // frenulum climb around it. The hood has a broader, arched margin.
    const span = sq(1 - sq(a * a));
    const radial = x / Math.min(root - FILLET_RADIUS, 2.87 * head.size);
    const radius = Math.hypot(radial, head.pole);
    const tip = radius < 1 ? head.tip * section(GLANS.height, radius) : 0;
    const roll = radius > 0 && radius < 1 ? section(GLANS.turn, radius) / radius : 0;
    const branch = head.frenulum * bell((Math.abs(x) / head.size - 1.42) / 0.71);
    const h =
      foot +
      lift -
      canal +
      inside * (rim + meatus + rails + fourchette + 1.36 * branch) +
      (head.cover - lift) * mix(inside, span, 0.46) +
      tip;
    const rimTurn = mix(inside, span, 0.54) * (0.82 + 0.97 * a * a);
    const slide = -head.size * head.pole * roll - head.lip * rimTurn;
    put(col, x * (1 + folds + 0.36 * roll), h, slide + q * folds);
  }
}

interface FoldSection extends Section {
  hood: number;
  headClearance: number;
  glansEdge: number;
  cold: number;
  fullness: number;
  spread: number;
  tucked: number;
  margin: number;
  gap: number;
  rootWidth: number;
  depth: number;
  summit: number;
  separation: number;
  shoulderWidth: number;
  slope: number;
  taper: number;
}

type Vertex = (col: number, x: number, h: number) => void;

/** Model each inner fold from the root, over the free margin and back
 * down its opposite wall. Return its occupied span for the outer fold. */
function innerFold(row: FoldSection, side: number, vertex: Vertex) {
  const {
    v,
    s,
    phase,
    hood,
    glansEdge,
    cold,
    swelling,
    spread,
    tucked,
    margin,
    gap,
    root,
    rootWidth,
    foot,
    lift,
    depth,
    summit,
  } = row;
  const profile = LABIA[v.shape];
  const skew = side * v.asymmetry;
  const u = (s - 0.19) / (0.694 + skew * 0.073);
  const peak = clamp(v.minoraPeak + 0.19 * skew, 0.2, 0.8);
  const lobe = section(
    profile.margin,
    u < peak ? (0.5 * u) / peak : 0.5 + (0.5 * (u - peak)) / (1 - peak),
  );
  const sweep = section(profile.sweep, u);
  const theta = 2 * Math.PI * u + 0.059 * Math.sin(2 * Math.PI * u + phase);
  const wave =
    v.minoraRuffle *
    (0.68 * Math.sin(3.2 * theta + side * phase) +
      0.185 * Math.sin(6.7 * theta - side * 0.73 * phase) +
      0.073 * Math.sin(11.4 * theta + 1.53 * side * phase));
  // Grow past the hood gradually. It shelters the anterior roots.
  const freeLobe = lobe * (0.18 + 0.82 * smooth(-9, 9.25, glansEdge));
  const scale = freeLobe * v.minoraScale * (1 + 0.86 * skew) * (1 - 0.22 * tucked);
  const baseline = 1.18 + 1.42 * hood + scale * (profile.reach + 1.35 * swelling - 0.63 * cold);
  const reach = baseline + 1.02 * scale * wave;
  const height = 0.5 * (lift + 0.84 + reach + Math.sqrt(sq(lift + 0.84 - reach) + 0.35));
  // Keep the entire rounded edge clear of the arch, including when a
  // thick, early peak overlaps the hood of a short cleft.
  const radius = Math.min(
    (0.52 + 0.91 * lobe) * v.minoraThickness * (1 + 0.14 * swelling + 0.14 * wave),
    0.5 * (summit - root - gap - 0.71),
  );
  const drape = smooth(10, 19, height) * (1 - v.minoraFlare);
  const arc =
    drape *
    (1.17 * Math.sin(1.63 * theta + side * phase) + 0.51 * Math.sin(3.84 * theta - side * phase));
  const exposed =
    margin *
    clamp(
      0.5 +
        (1.84 * spread + 0.55 * swelling + 0.92 * wave + 2.43 * skew + arc) * lobe +
        10.56 * sq(v.minoraFlare) * sweep +
        0.76 * hood,
      0.35,
      14 - (2 * radius) / margin,
    );
  // A wide free edge can flare beyond the outer cushion only after
  // clearing its summit. Leave the groove open below it.
  // Follow the root past the pole, including on a short cleft where the
  // glans occupies more rows. Return to it before the posterior bridge.
  const release = mix(
    smooth(8.6, 15.5, glansEdge),
    smooth(1.8, 18.5, glansEdge),
    smooth(0, 1.8, exposed - root),
  );
  const freedom = smooth(0.289, 0.497, s) * release * smooth(1, 0.726, u);
  const target = mix(root * 0.985, exposed, freedom);
  const inner = Math.min(target, summit - gap - Math.max(rootWidth, radius * 2) - 0.71);
  // Ruffling moves the edge, never the point where a whole lobe fans out.
  const tipX = mix(
    inner,
    target,
    smooth(depth, depth + 6.42, baseline) * smooth(depth, depth + 1.5, height),
  );
  const curl =
    margin *
    lobe *
    smooth(-6, 9.5, glansEdge) *
    (0.42 + 0.92 * wave + 0.45 * Math.sin(2 * theta + side * phase));
  const wall = (f: number) =>
    mix(root, inner, smooth(0.24 * v.minoraFlare, 1, f)) +
    (tipX - inner) * smooth(depth, Math.max(height, depth + 0.2), f * height) +
    curl * Math.sin(Math.PI * f);
  const thickness = (f: number) =>
    mix(rootWidth, radius * 2, smooth(0, 1, f)) * (1 - 0.14 * lobe * sq(Math.sin(Math.PI * f)));
  for (let i = 1; i <= FILLET; i++) {
    const a = (Math.PI * 0.5 * i) / FILLET;
    vertex(
      FLOOR + i,
      root - FILLET_RADIUS * (1 - Math.sin(a)),
      foot + lift + FILLET_RADIUS * (1 - Math.cos(a)),
    );
  }
  for (let i = 0; i <= WALL; i++) {
    const f = i / WALL;
    const x = wall(f);
    const h = foot + f * height;
    if (i > 0) vertex(ROOT + i, x, h + (lift + FILLET_RADIUS) * (1 - f));
    vertex(RETURN - i, x + thickness(f), h);
  }
  for (let i = 1; i < MARGIN; i++) {
    const angle = (Math.PI * i) / MARGIN;
    vertex(
      LIP + i,
      tipX + radius * (1 - Math.cos(angle)),
      foot + height + radius * Math.sin(angle),
    );
  }
  return {
    height: height + radius,
    outside(h: number) {
      const f = clamp(h / height, 0, 1);
      return wall(f) + thickness(f);
    },
  };
}

/** A rounded sulcus separates the two walls. Where the inner edge is
 * covered, the outer wall turns back over it before meeting the crown. */
function outerFold(row: FoldSection, inner: ReturnType<typeof innerFold>, vertex: Vertex) {
  const {
    root,
    rootWidth,
    gap,
    foot,
    depth,
    separation,
    tucked,
    summit,
    slope,
    taper,
    shoulderWidth,
  } = row;
  const start = root + rootWidth + gap;
  for (let i = 1; i < SULCUS; i++) {
    const angle = (Math.PI * i) / SULCUS;
    vertex(
      RETURN + i,
      root + rootWidth + 0.5 * gap * (1 - Math.cos(angle)),
      foot - 0.89 * Math.sin(angle),
    );
  }
  const roof = inner.height;
  const innerWall = (f: number) => {
    const h = f * depth;
    const bound = inner.outside(h) + gap;
    const free = smooth(roof - 0.09, roof + 4.13, h);
    // At the hood only the narrower centre needs clearance. Taking the
    // full width of the inner fold here would part an otherwise closed pair.
    const arch = 1.025 * root * smooth(row.headClearance + 2.8, 0.72 * row.headClearance, h);
    const reach = 0.5 * (separation + arch + Math.sqrt(sq(separation - arch) + 0.19));
    const desired = mix(start, reach, smooth(0, 0.86, f));
    const outside =
      0.5 * (desired + bound + Math.sqrt(sq(desired - bound) + 0.27 * smooth(0, 0.25, f)));
    return mix(outside, desired, free);
  };
  const shoulder = 0.571 + 0.069 * tucked - 0.069 * row.fullness;
  for (let i = 0; i <= CUSHION; i++) {
    const f = (shoulder * i) / CUSHION;
    vertex(OUTER + i, innerWall(f), foot + f * depth);
  }
  for (let i = 1; i <= DOME; i++) {
    const a = (Math.PI * 0.5 * i) / DOME;
    const f = shoulder + (1 - shoulder) * Math.sin(a);
    vertex(SHOULDER + i, mix(innerWall(f), summit, 1 - Math.cos(a)), foot + depth * f);
  }
  // Finish on the shared tangent. The extension beyond the fitted
  // edge crosses into the backing so no open border can be seen.
  const crest = foot + depth;
  for (let i = 1; i <= FLANK; i++) {
    const d = i / FLANK;
    vertex(
      CROWN + i,
      summit + d * shoulderWidth,
      crest - 0.5 * slope * shoulderWidth * taper * d * d,
    );
  }
  for (let i = 1; i <= SKIRT; i++) {
    const d = i * (2.16 / SKIRT);
    const fall = slope * taper * (0.5 * shoulderWidth + d / (1 + 0.19 * taper * d));
    vertex(JOIN + i, summit + shoulderWidth + d, crest - fall);
  }
}

export function createFemalePelvis(
  model: BodyModel,
  skin: Float32Array,
  spec: FigureSpec,
  initial: FigureState,
  material: THREE.Material,
  bed: VulvaBed,
  clay = false,
): PelvisRig {
  const {
    spine,
    templateSpine,
    spineU,
    spineT,
    templateSpineT,
    midX,
    clearance,
    bodyScale,
    phase,
    thighHalf,
  } = measureFemalePelvis(model, skin, spec);
  const mm = bodyScale * 0.001;
  const v = spec.intimate.vulva;
  const profile = LABIA[v.shape];
  const point = (t: number) => evalSpine(spine, spineU, spineT, t);
  const templatePoint = (t: number) => evalSpine(templateSpine, spineU, templateSpineT, t);
  const fullness = smooth(1.05, 1.42, v.majoraFullness);
  layout ??= pelvicLayout(ROWS + 1, SEGMENTS, HALF, FLOOR);
  const {
    position: pos,
    geometry,
    shadow,
    maps,
    finish,
  } = pelvicShell(layout, clay, VULVA_SPLIT_U);
  const opening = bed.opening.value;
  bed.chart.value.set(midX, bodyScale);
  const length = 0.875 + (v.cleftLength - 1) * 0.52;
  const middle = 0.569;
  const rim = point(middle + 0.18 * length);
  const margin = Math.min(1, thighHalf / (mm * 15));
  const tissue = new PelvicTissue(
    new THREE.Vector3(...rim),
    clearance,
    bodyScale,
    v.majoraFullness,
    v.minoraThickness,
  );
  // Preallocated per-row attribute scratch buffers (zero allocations across state switches).
  const rowCount = ROWS + 1;
  const rowY = maps ? new Float32Array(rowCount) : null;
  const rowZ = maps ? new Float32Array(rowCount) : null;
  const rowTy = maps ? new Float32Array(rowCount) : null;
  const rowTz = maps ? new Float32Array(rowCount) : null;
  const rowS = maps ? new Float32Array(rowCount) : null;
  const rowEdge = maps ? new Float32Array(rowCount) : null;
  const rowCleft = maps ? new Float32Array(rowCount) : null;
  const rowDetail = maps ? new Float32Array(rowCount) : null;
  const rowRoot = maps ? new Float32Array(rowCount) : null;
  const rowGlansPole = maps ? new Float32Array(rowCount) : null;
  const rowInnerArc = maps ? new Float32Array(rowCount) : null;
  const rowVExt = maps ? new Float32Array(rowCount) : null;
  const rowVIn = maps ? new Float32Array(rowCount) : null;
  // Rest coordinates are fixed material coordinates baked once from the canonical relaxed pose
  // so skin pores, mottling and outer-join detail never swim across physiological states.
  let restFrozen = false;

  function update(state: FigureState): void {
    const cold = state === "cold" ? 1 : 0;
    const swelling = state === "aroused" ? 1 : state === "semi" ? 0.48 : 0;
    const spread = (v.majoraSpread - 0.55) / 0.9;
    const glans = v.clitorisScale * (1 + 0.14 * swelling - 0.05 * cold);
    const width = (1.62 + 1.78 * spread + 0.65 * swelling - 0.16 * cold) * margin;
    const reach = 9.5 * length * (1 + 0.12 * swelling);
    // The projected radius sets the clearance behind the lining.
    const rx = mm * (width + 0.55);
    const rz = mm * (reach + 0.6);
    const guard = mm * 36;
    opening.set(
      1 / rx,
      0,
      0,
      -midX / rx,
      0,
      1 / guard,
      0,
      -rim[1] / guard,
      0,
      SLOPE / rz,
      1 / rz,
      -(rim[2] + SLOPE * rim[1]) / rz,
      0,
      0,
      0,
      1,
    );
    const cap = 0.284 + 0.055 * v.hoodCoverage - 0.009 * swelling;
    const tucked = clamp((1.45 - v.minoraScale) * (1 - spread) * 1.5, 0, 1);
    const [, capY, capZ] = point(middle + (cap - 0.5) * length);
    // Landmark row trackers for piecewise-monotone canonical UV alignment across all shapes & states.
    let rHoodStart = -1;
    let rHoodRim = -1;
    let rGlans = -1;
    let rFrenulum = -1;
    let rMeatus = -1;
    let rRimFront = -1;
    let rIntroitus = -1;
    let rRimBack = -1;
    let rFourchette = -1;
    for (let row = 0; row <= ROWS; row++) {
      const t = row / ROWS;
      const [, y, z] = point(t);
      const q = (z - rim[2] + SLOPE * (y - rim[1])) / mm;
      const s = 0.5 + (t - middle) / length;
      const edge = (capZ - z + SLOPE * (capY - y)) / (mm * glans);
      const emerge = smooth(-14.14, -2.78, edge);
      const depthFade = smooth(0.102, 0.355, s) * smooth(0.903, 0.756, s);
      const cleft = depthFade * mix(0.32, 1, smooth(0, 0.43, depthFade));
      const taper = 0.105 + 0.895 * smooth(0.126, 0.412, t) * smooth(1, 0.771 - 0.034 * tucked, t);
      const mons = 4.65 * v.monsFullness * bell((t + 0.034) / 0.234);
      const outer =
        8.7 *
        v.majoraFullness *
        (1 + 0.055 * swelling) *
        smooth(0.102, 0.405, t) *
        smooth(0.935, 0.579, t);
      // The cushions ease into a shared rounded perineal bridge as the
      // central groove closes. A linear fall here looks square in profile.
      const perineum = 2.26 * bell((t - 0.881) / 0.105) * smooth(1, 0.935, t);
      const crest = mons + outer + 0.6 * perineum + 0.2;
      const foot =
        -4.2 -
        (1.36 + 2.72 * glans * bell((s - cap) / 0.142)) * tucked +
        (1.42 + 0.92 * tucked) * bell((s - 0.605) / 0.069) +
        1.49 * bell((s - 0.817) / 0.057);
      const part = section(profile.parting, (s - 0.08) / 0.847);
      const hood = bell((s - (cap - 0.039)) / 0.089);
      const head = clitoralSection(edge, glans, tucked, v.hoodCoverage);
      const lift = 0.627 * head.cover;
      const split =
        smooth(0.142, 0.458 - 0.103 * part, s) *
        smooth(0.931 - 0.026 * tucked, 0.82 - 0.043 * tucked, s);
      const throat = 0.45 + 0.55 * split * (0.78 + 0.22 * part);
      const root =
        margin *
        (2.04 +
          1.66 * spread +
          0.84 * part +
          0.54 * swelling +
          hood * (1.46 * glans - 1.2 * spread) +
          0.66 * glans * bell((edge - 3.37) / 6.87) +
          (0.82 + 0.62 * spread) * bell((s - 0.738) / 0.083));
      const rootWidth = 2.04 * v.minoraThickness * margin;
      const gap = 0.93 + 0.46 * spread;
      const start = root + rootWidth + gap;
      const separation = 0.23 + (4.88 + 2.28 * spread) * part + 0.83 * swelling;
      const depth = crest - foot;
      // Full outer folds broaden through the middle third. Keep the two
      // ends tapered so the width changes without extending the cleft.
      const span =
        margin * (majoraHalfWidth(v.majoraFullness, spread, s) - 4.6 * smooth(0.32, 0.955, t));
      const w = Math.max(span, start + 3.15, separation + 3.15);
      const shoulderWidth = Math.min(
        4.6 + 1.3 * fullness,
        (w - Math.max(start, separation)) * 0.53,
      );
      const summit = w - shoulderWidth;
      const slope = 0.69 * (0.82 + 0.18 * v.majoraFullness);
      const shoulderY = crest - 0.5 * slope * shoulderWidth * taper * cleft;
      bed.rows.setXYZW(
        row,
        slope * cleft,
        y - mm * shoulderY,
        z + mm * shoulderY * SLOPE,
        w * mm * taper,
      );
      const center = row * STRIDE + HALF;
      // Bury the sheet where the two sides meet.
      const bury =
        14 * (1 - smooth(0, 0.209, t) + sq(smooth(0.882, 1, t))) +
        0.125 * (1 - smooth(0, 0.115, cleft));
      const detail = smooth(0.12, 0.78, cleft) * sq(emerge);
      // Start on the tangent of the mons. The valley deepens only once
      // the backing is rolling under the shoulders on either side.
      const groove = 0.11 * depth * smooth(0.095, 0.28, cleft) * smooth(-6.5, 3.5, edge);
      const vault =
        0.91 *
        glans *
        bell((edge + 5.14) / 6.85) *
        (1 - 0.57 * emerge) *
        smooth(0.129, 0.489, cleft);
      // Separate the two walls in depth before rolling their x coordinates
      // back over each other at the ends of the cleft.
      const unfold = smooth(0.11, 0.6, cleft) * smooth(-13.6, -5.7, edge);
      const end = mix(0.51 - 0.139 * tucked, 0.76 - 0.38 * tucked, smooth(0.68, 0.82, s));
      const put = (column: number, x: number, h: number, slide = 0) => {
        const c = Math.abs(column);
        const offset = Math.max(0, c - JOIN);
        // Both margins and the hood converge through a single rounded
        // crease. Unroll the walls together before that crease fades out.
        const round = smooth(SHOULDER, CROWN, c);
        const lateral = mix(throat, 1, round);
        let dx = x * lateral;
        if (c < CROWN && unfold < 1) {
          const u = c / CROWN;
          dx = mix(Math.sign(column) * u * summit * mix(end, 1, round), dx, unfold);
        }
        if (c < CROWN && detail < 1) {
          const hollow = Math.max(0, 1 - sq(dx / (summit * 0.56)));
          h = mix(crest - groove * hollow * hollow, h, detail);
        }
        const crown =
          vault * sq(Math.max(0, 1 - sq(dx / (summit * 0.68)))) +
          0.4 * perineum * sq(Math.max(0, 1 - sq(dx / w)));
        dx *= taper;
        // Keep the extension tangent to the body while the fold fades away.
        // A fixed drop per column would leave a sharp ridge at the narrow ends.
        const height =
          mm * (mix(crest, h, cleft) + crown + 0.004 - 0.32 * sq(sq(offset / SKIRT)) - bury);
        pos.setXYZ(
          center - column,
          midX + mm * dx,
          y - height,
          z + SLOPE * height + mm * slide * cleft,
        );
      };

      const sectionData: FoldSection = {
        v,
        s,
        phase,
        swelling,
        foot,
        root,
        lift,
        put,
        hood,
        headClearance: head.clearance,
        glansEdge: edge,
        cold,
        fullness,
        spread,
        tucked,
        margin,
        gap,
        rootWidth,
        depth,
        summit,
        separation,
        shoulderWidth,
        slope,
        taper,
      };
      vestibule(sectionData, head, q, width, reach);
      for (const side of [-1, 1]) {
        const vertex: Vertex = (column, x, h) => put(side * column, side * x, h);
        const fold = innerFold(sectionData, side, vertex);
        outerFold(sectionData, fold, vertex);
      }
      // The free margin can reach both beyond and below the outer cushion.
      // Include the roots too, where the walls roll over the hood.
      const bounds = (side: number) => {
        let radius = bed.rows.getW(row);
        let low = bed.rows.getY(row);
        for (let k = 0; k <= JOIN; k++) {
          const i = center - side * k;
          radius = Math.max(radius, side * (pos.getX(i) - midX));
          low = Math.min(low, pos.getY(i));
        }
        return [radius, low] as const;
      };
      bed.rows.setXYZW(CONTACT + row, ...bounds(1), ...bounds(-1));
      // Close behind the exposed arc. The return is broad where the lining
      // descends, and ends beneath the outer skin even on the coarser caster.
      const left = center + HALF;
      const skirtY = pos.getY(left);
      const backY = Math.max(skirtY + mm * 3, y + mm * (10 + 16 * cleft + 67 * bell(q / reach)));
      const spanX = pos.getX(center - HALF) - midX;
      for (let k = 1; k < BACK; k++) {
        const angle = (Math.PI * k) / BACK;
        const py = mix(skirtY, backY, Math.sqrt(Math.sin(angle)));
        pos.setXYZ(left + k, midX - spanX * Math.cos(angle), py, z - SLOPE * (py - y));
      }
      pos.copyAt(left + BACK, pos, center - HALF);
      if (
        maps &&
        rowY &&
        rowZ &&
        rowTy &&
        rowTz &&
        rowS &&
        rowEdge &&
        rowCleft &&
        rowDetail &&
        rowRoot &&
        rowGlansPole &&
        rowInnerArc
      ) {
        const [, ty, tz] = templatePoint(t);
        rowY[row] = y;
        rowZ[row] = z;
        rowTy[row] = ty;
        rowTz[row] = tz;
        rowS[row] = s;
        rowEdge[row] = edge;
        rowCleft[row] = cleft;
        rowDetail[row] = detail;
        rowRoot[row] = root;
        rowGlansPole[row] = head.pole;
        const prev = center - STRIDE;
        rowInnerArc[row] =
          row === 0
            ? 0
            : rowInnerArc[row - 1]! +
              Math.hypot(pos.getY(center) - pos.getY(prev), pos.getZ(center) - pos.getZ(prev)) / mm;
        const longit = (q / reach) * (1 + 0.115 * smooth(0, -0.83, q / reach));
        if (rHoodStart < 0 && edge >= -9.65) rHoodStart = row;
        if (rHoodRim < 0 && edge >= 0) rHoodRim = row;
        if (rGlans < 0 && edge >= 4.85) rGlans = row;
        if (rFrenulum < 0 && edge >= 7.84) rFrenulum = row;
        if (rMeatus < 0 && s >= 0.527) rMeatus = row;
        if (rRimFront < 0 && longit <= 1.05) rRimFront = row;
        if (rIntroitus < 0 && q <= 0) rIntroitus = row;
        if (longit >= -1.05) rRimBack = row;
        if (rFourchette < 0 && s >= 0.797) rFourchette = row;
      }
    }
    if (
      maps &&
      rowY &&
      rowZ &&
      rowTy &&
      rowTz &&
      rowS &&
      rowEdge &&
      rowCleft &&
      rowDetail &&
      rowRoot &&
      rowGlansPole &&
      rowInnerArc &&
      rowVExt &&
      rowVIn
    ) {
      const { rest, uv, anat, anat2 } = maps;
      // Resolve fallback landmark rows if an extreme cleftLength pushes any knot past the grid end.
      const kHoodStart = rHoodStart >= 0 ? rHoodStart : Math.round(0.16 * ROWS);
      const kHoodRim = rHoodRim >= 0 ? rHoodRim : Math.round(0.26 * ROWS);
      const kGlans = rGlans >= 0 ? rGlans : Math.round(0.34 * ROWS);
      const kFrenulum = rFrenulum >= 0 ? rFrenulum : Math.round(0.42 * ROWS);
      const kMeatus = rMeatus >= 0 ? rMeatus : Math.round(0.54 * ROWS);
      const kRimFront = rRimFront >= 0 ? rRimFront : Math.round(0.6 * ROWS);
      const kIntroitus = rIntroitus >= 0 ? rIntroitus : Math.round(0.69 * ROWS);
      const kRimBack = rRimBack >= 0 ? rRimBack : Math.round(0.77 * ROWS);
      const kFourchette = rFourchette >= 0 ? rFourchette : Math.round(0.84 * ROWS);

      const extRows = spaceKnots([
        0,
        kHoodStart,
        kHoodRim,
        kGlans,
        kMeatus,
        kIntroitus,
        kFourchette,
        ROWS,
      ]);
      const extVals = [0.02, 0.16, 0.255, 0.33, 0.52, 0.68, 0.85, 0.98];

      const inRows = spaceKnots([
        0,
        kHoodStart,
        kHoodRim,
        kGlans,
        kFrenulum,
        kMeatus,
        kRimFront,
        kRimBack,
        kFourchette,
        ROWS,
      ]);
      const inVals = [0.02, 0.09, 0.14, 0.195, 0.27, 0.365, 0.42, 0.86, 0.9, 0.98];
      const rimFrontRow = inRows[6]!;
      const rimBackRow = inRows[7]!;
      const arcStart = rowInnerArc[rimFrontRow]!;
      const arcSpan = Math.max(1e-4, rowInnerArc[rimBackRow]! - arcStart);
      const rowSpan = Math.max(1, rimBackRow - rimFrontRow);

      for (let row = 0; row <= ROWS; row++) {
        rowVExt[row] = evalMonotoneKnots(row, extRows, extVals) * VULVA_UV_SCALE;
        let vin: number;
        if (row > rimFrontRow && row < rimBackRow) {
          // Physical arc-length progression inside the deep blind canal prevents rugae stretching,
          // blended with a small linear floor so dv stays strictly positive on every row.
          const arcFrac = (rowInnerArc[row]! - arcStart) / arcSpan;
          const linFrac = (row - rimFrontRow) / rowSpan;
          vin = 0.42 + (0.86 - 0.42) * (0.92 * arcFrac + 0.08 * linFrac);
        } else {
          vin = evalMonotoneKnots(row, inRows, inVals);
        }
        rowVIn[row] = vin * VULVA_UV_SCALE;
      }

      const spreadWidth = 0.021 + spread * 0.006;
      const majCenterX = 0.0114 + spread * 0.0086;
      const majWidth = 0.0106 + clamp(v.majoraFullness - 0.75, 0, 0.8) * 0.0038;
      const sulcusX = majCenterX + majWidth * 1.48;
      const glansSize = glans;
      for (let row = 0; row <= ROWS; row++) {
        const y = rowY[row]!;
        const z = rowZ[row]!;
        const ty = rowTy[row]!;
        const tz = rowTz[row]!;
        const s = rowS[row]!;
        const edge = rowEdge[row]!;
        const cleft = rowCleft[row]!;
        const detail = rowDetail[row]!;
        const root = rowRoot[row]!;
        const glansPole = rowGlansPole[row]!;
        const vExt = rowVExt[row]!;
        const vIn = rowVIn[row]!;
        // Drive anterior hood coverage independently of sq(emerge) so the hood arch stays uniformly textured.
        const hoodCover =
          smooth(-11.5, -4.8, edge) * smooth(1.6, -1.0, edge) * smooth(0.08, 0.44, cleft);
        const local = smooth(0.14, 0.52, cleft);
        const zone = majoraZone(ty, tz, v.cleftLength);
        const meatusRow = bell((s - 0.527) / 0.022) * detail;
        const glansMaxR = Math.min(root - FILLET_RADIUS, 2.87 * glansSize);
        const coronaRow = bell((edge - 0.8) / 2.2) * (0.45 + 0.55 * v.hoodCoverage) * detail;
        const rowOffset = row * STRIDE;
        for (let k = 0; k <= SEGMENTS; k++) {
          const i = rowOffset + k;
          const weights = channels[k]!;
          const c = weights.c;
          const fold = weights.fold * detail;
          const lip = weights.edge * detail;
          const latWall = weights.latWall * detail;
          const px = pos.getX(i);
          const py = pos.getY(i);
          const pz = pos.getZ(i);
          const dxMm = (px - midX) / mm;
          const restX = (px - midX) / bodyScale;
          const dy = py - y;
          const dz = pz - z;
          if (!restFrozen) {
            // Fixed relaxed material coordinates: exact canonical body template `(restX, ty, tz)` at the
            // outer flank join (`weights.join -> 1`), smoothly blending in the local relaxed 3D surface
            // curvature inward so mons/majora triplanar grain stays isotropic with zero vertical streaks
            // and zero texture swimming across physiological states.
            const curveWeight = 1 - weights.join;
            const canalLimit = mm * 16;
            const dScale = dy > canalLimit ? (canalLimit + (dy - canalLimit) * 0.25) / dy : 1;
            rest.setXYZW(
              i,
              restX,
              ty + (dy * dScale * curveWeight) / bodyScale,
              tz + (dz * dScale * curveWeight) / bodyScale,
              0,
            );
          }
          uv.setXY(i, columnU[k]!, weights.lining ? vIn : vExt);

          const glansRad =
            weights.lining && glansMaxR > 1e-4 ? Math.hypot(dxMm / glansMaxR, glansPole) : 2;
          const glansMask = weights.lining ? smooth(1.22, 0.26, glansRad) * detail : 0;
          const hoodMask = weights.hood * hoodCover * (1 - glansMask);
          const coronaShadow = coronaRow * smooth(FLOOR + 4, FLOOR - 6, c) * (1 - glansMask);
          const meatusMask = weights.lining ? meatusRow * bell(dxMm / 1.4) : 0;
          const deep = Math.max(0, dy / mm - 6);

          // anat.x: non-keratinized mucosal weight (0 outer skin -> Hart's line -> 1 vestibule/glans/canal).
          const mucosalRaw = clamp(weights.mucosal * detail * (1 - hoodMask), 0, 1);

          // anat.y: outer skin & broad feathered labial hyperpigmentation (matches body labiaShade at join).
          const skinPigment = zone * bell(restX / spreadWidth);
          const minoraOuter = Math.max(latWall, lip);
          const lateralBase = 0.14 + 0.34 * v.marginDarkening;
          const marginBoost = 0.18 + 0.52 * v.marginDarkening;
          const labialPig =
            skinPigment * (1 - minoraOuter * 0.72) +
            mix(lateralBase, marginBoost, weights.edgePeak) * minoraOuter +
            0.1 * weights.sulcus * detail;
          const hoodPig = skinPigment * 0.75 + (0.12 + 0.26 * v.marginDarkening) * hoodCover;
          const marginPig = clamp(
            mix(labialPig, hoodPig, hoodMask) * (1 - mucosalRaw * 0.88),
            0,
            1,
          );

          // anat.w: smooth physical geometric AO matching body labioSulcusOcc across the outer join.
          const sulcusAo = 1 - (0.18 + 0.12 * tucked) * weights.sulcus * detail;
          const cleftAo =
            1 - (0.13 + 0.1 * tucked) * fold * (1 - weights.edgePeak) * (1 - glansMask);
          const outerSulcusOcc = bell((Math.abs(restX) - sulcusX) / 0.0072) * zone * weights.join;
          const baseOpen =
            sulcusAo *
            cleftAo *
            (1 - 0.34 * coronaShadow) *
            (1 - 0.26 * meatusMask) *
            (1 - 0.24 * outerSulcusOcc);
          const openness = Math.max(0.006, baseOpen * Math.exp(-deep * 0.072));

          // anat2.x: labia minora/hood velvety micro-crepe regime weight (0 on outer majora & glans).
          const crepeZone = clamp(
            Math.max(latWall * 0.96, lip * 0.94) * (1 - glansMask) + hoodMask * 0.62,
            0,
            1,
          );

          // anat2.y: baseline hydration (matte-satin on outer majora & outer minora; hydrated on mucosa/glans).
          const rawWet =
            mucosalRaw * 0.76 + glansMask * 0.2 + weights.sulcus * detail * 0.08 + lip * 0.05;
          const wetBase = clamp(
            rawWet * (0.84 + 0.36 * swelling - 0.12 * cold) + 0.12 * swelling * lip,
            0,
            1,
          );

          // anat2.z: physiological vasocongestion (cold vasoconstriction vs semi/aroused engorgement).
          const engorge = clamp(
            (0.14 + 0.86 * swelling) *
              (1 - 0.52 * cold) *
              Math.max(mucosalRaw, glansMask, fold * 0.78, hoodMask * 0.45),
            0,
            1,
          );

          // anat2.w: wide smooth join weight (1.0 on outer majora flanks, mons & perineal ends).
          const join = mix(1, weights.join, local);

          anat.setXYZW(i, mucosalRaw, marginPig, glansMask, openness);
          anat2.setXYZW(i, crepeZone, wetBase, engorge, join);
        }
      }
      restFrozen = true;
    }
    bed.rows.needsUpdate = true;
    finish();
  }

  // Always bake fixed material rest coordinates from the canonical relaxed state first.
  update("relaxed");
  if (initial !== "relaxed") update(initial);
  const shown = new THREE.Mesh(geometry, material);
  shown.receiveShadow = true;
  shown.frustumCulled = false;
  const caster = new THREE.Mesh(shadow, new THREE.MeshBasicNodeMaterial());
  caster.castShadow = true;
  caster.frustumCulled = false;
  return { shown, caster, tissue, opening, update };
}

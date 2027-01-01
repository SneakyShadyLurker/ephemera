import { CONTACT_EPSILON } from "../body/anatomy.ts";
import { type BodyModel, clamp, long, mix, smooth } from "../body/model.ts";
import type { EvaluatedPose } from "../body/pose.ts";
import type { ColoredCage } from "./dynamic.ts";
import { breastRootDepth, midlineAttachment } from "./material.ts";
import type { Tissue } from "./tissue.ts";

type SkinTemplate = Pick<BodyModel, "template" | "skinCount">;

/** Upper-arm radius of the 168 cm reference figure, in metres. */
export const REFERENCE_ARM_RADIUS = 0.045;

/** Maximum transverse travel as a fraction of the fitted upper-arm radius. */
export const AXILLARY_TRAVEL = 0.35;

// Keep the fold supported through the last chest contact site. Fading
// both constraints at once can turn the skin inside out on a bent torso.
const CHEST_CONTACT_TOP = 1.37;
const AXILLARY_INNER = 0.105;

/**
 * The shoulder blends two bone rotations into the same few millimetres
 * of skin. After smoothing, the front and back of the axillary fold can
 * exchange places even though the underlying cells are still upright.
 * Match the fold's transverse section relative to a moving point on each
 * side. Leave vertical motion alone and fade out over the breast root.
 */
function supportAxilla(
  model: SkinTemplate,
  rest: Float32Array,
  skin: Float32Array,
  height: Float32Array | undefined,
  statureCm: number,
  armRadius: number,
  bindings: Float32Array,
): void {
  const { template: T, skinCount } = model;
  // Find each anchor on the open-arm template before the shoulders lower.
  const centers = [1, -1].map((side) => {
    let center = 0;
    let best = Infinity;
    for (let v = 0; v < skinCount; v++) {
      const i = 3 * v;
      const d = (T[i]! - side * 0.196) ** 2 + (T[i + 1]! - 1.315) ** 2 + (T[i + 2]! - 0.031) ** 2;
      if (d < best) {
        best = d;
        center = v;
      }
    }
    return center;
  });
  // Scale the open fold with both the skeleton and the fitted arm girth.
  // The reference dimensions for this fit are 168 cm and 45 mm.
  const scale = mix(statureCm / 168, armRadius / REFERENCE_ARM_RADIUS, 0.35);
  const limit = AXILLARY_TRAVEL * armRadius;
  for (let v = 0; v < skinCount; v++) {
    const i = 3 * v;
    const x = T[i]!,
      y = T[i + 1]!,
      z = T[i + 2]!;
    if (y <= 1.2 || y >= 1.41) continue;
    const ax = Math.abs(x);
    const w =
      0.85 *
      smooth(0.15, 0.177, ax) *
      smooth(0.27, 0.216, ax) *
      smooth(1.2, 1.26, y) *
      smooth(1.41, CHEST_CONTACT_TOP, y) *
      smooth(0.116, 0.062, z) *
      smooth(-0.095, -0.024, z) *
      smooth(0.005, 0.001, height?.[v] ?? 0);
    if (!w) continue;
    const center = centers[x > 0 ? 0 : 1]!;
    const c = 3 * center;
    const p = 4 * (skinCount + v);
    // Store the opening relative to the person's own lowered, pre-sag
    // skin. At runtime both vertices follow their own bone weights. Only
    // their extra tissue displacement competes with the opening.
    const rx = rest[i]! - rest[c]!;
    const rz = rest[i + 2]! - rest[c + 2]!;
    const ux = (x - T[c]!) * scale;
    const uz = (z - T[c + 2]!) * scale;
    // Keep the fold open front to back everywhere inside the axilla, but
    // confine open-arm lateral (X) restoration to the deep posterior armpit
    // recess where the lowered arm can fold across the chest lip. On the
    // anterior chest/shoulder wall and upper deltoid, lowering the arm
    // legitimately narrows X relative to the axillary anchor, so restoring
    // open-arm X offsets there pulls skin medially and carves a vertical
    // crease along the inner mask edge.
    const deepRear = smooth(0.025, -0.02, z) * smooth(1.345, 1.295, y);
    bindings[p] = (ux - rx) * deepRear;
    bindings[p + 1] = center;
    bindings[p + 2] = (uz - rz) * smooth(0.075, 0.025, z);
    bindings[p + 3] = w;
    // The center's own correction is zero. Limit the vector as a whole
    // with a smooth transition so it cannot make a ridge in the skin.
    const dx = (rx + bindings[p]! - (skin[i]! - skin[c]!)) * w * smooth(1.26, 1.31, y);
    const dz = (rz + bindings[p + 2]! - (skin[i + 2]! - skin[c + 2]!)) * w;
    const ratio = (dx * dx + dz * dz) / (limit * limit);
    const gain = 1 / Math.sqrt(Math.sqrt(1 + ratio * ratio));
    skin[i]! += dx * gain;
    skin[i + 2]! += dz * gain;
  }
}

/** Two signed-distance planes in world space. Keep the crease in the
 * pelvis frame, but let the thigh separator follow the midpoint between
 * the knees. Otherwise a step can press a knee against empty space. */
export function medialPlanes(
  pose: EvaluatedPose,
  hips: number,
  left: number,
  leftKnee: number,
  right: number,
  rightKnee: number,
  out: Float32Array<ArrayBuffer> = new Float32Array(8),
): Float32Array<ArrayBuffer> {
  const m = pose.boneMatrices;
  const h = 16 * hips;
  const nx = m[h]!,
    ny = m[h + 1]!,
    nz = m[h + 2]!;
  const d = -(nx * m[h + 12]! + ny * m[h + 13]! + nz * m[h + 14]!);
  const p = pose.worldJoints;
  const centre = (a: number, b: number, c: number) => 0.5 * (p[3 * a + c]! + p[3 * b + c]!);
  const x = centre(left, right, 0),
    y = centre(left, right, 1),
    z = centre(left, right, 2);
  const dx = centre(leftKnee, rightKnee, 0) - x;
  const dy = centre(leftKnee, rightKnee, 1) - y;
  const dz = centre(leftKnee, rightKnee, 2) - z;
  // Project the pelvis normal perpendicular to the average femur.
  const k = (nx * dx + ny * dy + nz * dz) / Math.max(1e-8, dx * dx + dy * dy + dz * dz);
  const a = nx - dx * k,
    b = ny - dy * k,
    c = nz - dz * k;
  const r = 1 / Math.max(1e-8, long(a, b, c));
  out[0] = nx;
  out[1] = ny;
  out[2] = nz;
  out[3] = d;
  out[4] = r * a;
  out[5] = r * b;
  out[6] = r * c;
  out[7] = -r * (a * x + b * y + c * z);
  return out;
}

/**
 * Cage displacement is smoothed onto the finer skin. Keep this transfer from
 * pulling the rib-side insertion down with the free lobe or smearing opposite
 * inner thighs across one another. The first block stores one vec4 per
 * control point. Positive w attaches the lower and inner folds to the ribs. Negative
 * w separates the thighs and pelvis. The second block holds the shoulder
 * opening (positive w) and mobile centre contact (negative w).
 */
export function settleSkin(
  model: SkinTemplate,
  rest: Float32Array,
  lift: Float32Array,
  sag: Float32Array,
  height: Float32Array | undefined,
  female: boolean,
  statureCm: number,
  armRadius: number,
  foldWeight = 1,
  loadScale: readonly [number, number] = [1, 1],
  slope = 0,
  sternumZ = 0,
) {
  const { template: T, skinCount } = model;
  const left = breastRootDepth(loadScale[0]);
  const right = breastRootDepth(loadScale[1]);
  const skin = rest.slice();
  const bindings = new Float32Array(8 * skinCount);
  for (let v = 0; v < skinCount; v++) {
    const i = 3 * v;
    const p = 4 * v;
    const x = T[i]!;
    const ax = Math.abs(x);
    const y = T[i + 1]!;
    const z = T[i + 2]!;
    const root = x > 0 ? left : right;
    const lower =
      height && y > 1.05 && y < 1.22
        ? foldWeight *
          smooth(1.05, 1.1, y) *
          smooth(1.22, 1.16, y) *
          smooth(root, 0.2 * root, height[v]!) *
          smooth(0.205, 0.172, ax) *
          smooth(0.02, 0.06, z)
        : 0;
    // Skin remains continuous over the sternum. Bind only the shallow
    // insertion. A lobe moving into contact above it must still slide.
    const inner =
      height && z > 0 && ax < 0.04
        ? foldWeight * midlineAttachment(ax, y, z) * smooth(0.5 * root, 0.05 * root, height[v]!)
        : 0;
    const fold = Math.max(lower, inner);
    for (let d = 0; d < 3; d++) {
      const delta = sag[i + d]!;
      skin[i + d]! += delta - fold * (delta + lift[i + d]!);
      if (fold > 0) bindings[p + d] = lift[i + d]!;
    }
    bindings[p + 3] = fold;
    // Smoothing can carry the skin past the opposing lobe between cage
    // samples. Recover their common tangent without tying the two together.
    if (female && height && ax < AXILLARY_INNER && height[v]! > 0) {
      const medial = Math.sign(x) * CONTACT_EPSILON;
      const weight = smooth(0, 0.005, height[v]!);
      const q = 4 * skinCount + p;
      bindings[q] = medial;
      bindings[q + 3] = -weight;
      const face = slope * Math.max(0, skin[i + 2]! - sternumZ) + medial;
      if ((face - skin[i]!) * medial > 0) skin[i] = mix(skin[i]!, face, weight);
    }
    if (!female || y <= 0.48 || y >= 0.88 || ax >= 0.095 || z >= 0.03) continue;
    const hip =
      smooth(0.48, 0.62, y) *
      smooth(0.88, 0.81, y) *
      smooth(0.095, 0.055, ax) *
      smooth(0.03, -0.01, z);
    // Fade to zero on the connected midline so the crease stays continuous.
    const limit = Math.sign(x) * 0.0025 * smooth(0, 0.01, ax);
    if ((skin[i]! - limit) * limit < 0) skin[i] = mix(skin[i]!, limit, hip);
    bindings[p] = limit;
    bindings[p + 1] = smooth(0.7, 0.8, y);
    bindings[p + 3] = -hip;
  }
  supportAxilla(model, rest, skin, height, statureCm, armRadius, bindings);
  return { skin, bindings };
}

// The contact forces live on the volume cage. The skin is more finely
// sampled, especially on the arm. Recover its contact surface after the
// displacement transfer, without feeding display smoothing into momentum.
export const SKIN_CONTACT = {
  // Only subdivision clearance remains on the rendered surface.
  thickness: 0.0012,
  minRadius: 0.038,
  near2: 0.025 ** 2,
  far2: 0.055 ** 2,
  // Exclude the continuous band of skin joining the arm to the torso.
  connected: 0.02,
  separate: 0.039,
  smoothing: 0.55,
  // The rib-supported side yields less of the interpolation residual.
  chestShare: 0.4,
} as const;

/** Approximate the opposing skin between samples. If the contact lies
 * midway across a tangential gap d, the parabolic drop at either end
 * of that interval is (d/2)²/(2R). Both solvers use the fitted radius. */
export function patchCurvature(armRadius: number): number {
  return 1 / (8 * Math.max(SKIN_CONTACT.minRadius, armRadius));
}

// The open template's humerus runs from (0.176, 1.371) to (0.356, 1.187).
// Fade out across that line. A radial contact on the far side of the
// bone would pull the outer deltoid in towards the shaft.
const innerArm = (x: number, y: number) => smooth(1.56, 1.48, x + y);

/**
 * Each site is [vertex, support, |template x|, group]. The four groups are
 * left chest/arm, right chest/arm. Each group's header stores the opposing
 * range, first capsule joint and radial direction. Only opposing surfaces
 * are tested. Each vertex occurs once so a pass can write in parallel.
 */
export function armSites({ skinCount, template: T }: SkinTemplate): Float32Array<ArrayBuffer> {
  const groups: number[][] = [[], [], [], []];
  for (let v = 0; v < skinCount; v++) {
    const k = 3 * v,
      x = Math.abs(T[k]!),
      y = T[k + 1]!,
      z = T[k + 2]!;
    if (x <= 0.08 || x >= 0.4 || y <= 0.965 || y >= 1.38) continue;
    const arm = x > 0.196;
    const weight = arm
      ? innerArm(x, y) *
        smooth(0.196, 0.205, x) *
        smooth(0.4, 0.36, x) *
        smooth(0.98, 1.055, y) *
        smooth(1.38, 1.32, y) *
        smooth(-0.1, -0.068, z)
      : smooth(0.08, 0.14, x) *
        smooth(0.196, 0.183, x) *
        smooth(0.965, 1.055, y) *
        smooth(CHEST_CONTACT_TOP, 1.31, y) *
        smooth(-0.095, -0.055, z);
    if (!weight) continue;
    const group = (T[k]! > 0 ? 0 : 2) + (arm ? 1 : 0);
    groups[group]!.push(v, weight, x, group);
  }
  // Spatially order each group by vertical template height so 128-site tiles span compact axial intervals.
  for (const g of groups) {
    const n = g.length / 4;
    const order = Array.from({ length: n }, (_, i) => i);
    order.sort((a, b) => T[3 * g[4 * a]! + 1]! - T[3 * g[4 * b]! + 1]!);
    const sorted = new Array<number>(g.length);
    for (let i = 0; i < n; i++) {
      const s = 4 * order[i]!;
      sorted[4 * i] = g[s]!;
      sorted[4 * i + 1] = g[s + 1]!;
      sorted[4 * i + 2] = g[s + 2]!;
      sorted[4 * i + 3] = g[s + 3]!;
    }
    g.splice(0, g.length, ...sorted);
  }
  const table = new Float32Array(16 + groups.reduce((sum, g) => sum + g.length, 0));
  let index = 0;
  for (const [id, g] of groups.entries()) {
    const end = index + g.length / 4;
    table.set([index, end, id & 2, id & 1 ? 1 : -1], 4 * (id ^ 1));
    table.set(g, 16 + 4 * index);
    index = end;
  }
  return table;
}

/** Recover contact on the control surface and then on a one-ring estimate
 * of its subdivision limit. The second sample catches narrow folds which
 * the first set of discrete points can straddle without touching. */
export function resolveArmSkin(
  skin: Float32Array,
  arms: Float32Array,
  armRadius: number,
  { armSites: sites, adjOffset, adjIndex, adjWeight }: ColoredCage["softMap"],
): void {
  const count = sites.length / 4 - 4;
  const samples = new Float32Array(4 * count);
  const vectors = new Float32Array(3 * count);
  const { smoothing, thickness, connected, separate, chestShare } = SKIN_CONTACT;
  const curvature = patchCurvature(armRadius);
  for (const smoothSkin of [false, true]) {
    for (let i = 0; i < count; i++) {
      const s = 16 + 4 * i,
        v = sites[s]!,
        group = 4 * sites[s + 3]!,
        a = 3 * sites[group + 2]!;
      const p = 4 * i;
      for (let d = 0; d < 3; d++) {
        let value = skin[3 * v + d]!;
        if (smoothSkin) {
          let mean = 0;
          for (let k = adjOffset[v]!; k < adjOffset[v + 1]!; k++)
            mean += adjWeight[k]! * skin[3 * adjIndex[k]! + d]!;
          value = mix(value, mean, smoothing);
        }
        samples[p + d] = value;
      }
      const dx = arms[a + 3]! - arms[a]!,
        dy = arms[a + 4]! - arms[a + 1]!,
        dz = arms[a + 5]! - arms[a + 2]!;
      const x = samples[p]! - arms[a]!,
        y = samples[p + 1]! - arms[a + 1]!,
        z = samples[p + 2]! - arms[a + 2]!;
      const t = clamp(
        (x * dx + y * dy + z * dz) / Math.max(1e-8, dx * dx + dy * dy + dz * dz),
        0,
        1,
      );
      const rx = x - t * dx,
        ry = y - t * dy,
        rz = z - t * dz;
      vectors[3 * i] = rx;
      vectors[3 * i + 1] = ry;
      vectors[3 * i + 2] = rz;
      samples[p + 3] = long(rx, ry, rz);
    }
    for (let i = 0; i < count; i++) {
      const s = 16 + 4 * i,
        group = 4 * sites[s + 3]!,
        direction = sites[group + 3]!;
      const p = 4 * i,
        radius = samples[p + 3]!;
      let correction = 0;
      for (let j = sites[group]!; j < sites[group + 1]!; j++) {
        const q = 4 * j;
        const dr = direction * (radius - samples[q + 3]!);
        if (dr >= thickness) continue;
        // The squared separation minus the radial part measures distance
        // along the contact patch. Use a parabolic cap at the arm's scale.
        const dx = samples[p]! - samples[q]!,
          dy = samples[p + 1]! - samples[q + 1]!,
          dz = samples[p + 2]! - samples[q + 2]!;
        const distance2 = dx * dx + dy * dy + dz * dz;
        const tangent = distance2 - dr * dr;
        if (tangent >= SKIN_CONTACT.far2) continue;
        const depth = thickness - dr - curvature * tangent;
        if (depth <= correction) continue;
        const other = 16 + q;
        const split = smooth(connected, separate, direction * (sites[other + 2]! - sites[s + 2]!));
        const proximity = smooth(SKIN_CONTACT.far2, SKIN_CONTACT.near2, tangent);
        correction = Math.max(correction, depth * split * sites[other + 1]! * proximity);
      }
      const share = direction > 0 ? chestShare : 1 - chestShare;
      const scale =
        (direction * share * Math.min(armRadius, correction * sites[s + 1]!)) /
        Math.max(1e-8, radius);
      const k = 3 * sites[s]!;
      for (let d = 0; d < 3; d++) skin[k + d]! += scale * vectors[3 * i + d]!;
    }
  }
}

export interface HeightField {
  sternumZ: number;
  x0: number;
  y0: number;
  cell: number;
  w: number;
  h: number;
  planes: Float32Array<ArrayBuffer>;
}

// Contact pressure per metre of compression and an estimated sliding
// coefficient. Shared by body construction, CPU motion and WebGPU.
export const CONTACT_MODULUS = 1.6e6;
export const SKIN_FRICTION = 0.28;
export const EMPTY_HEIGHT = -1;
export const MAX_CONTACT_STEP = 0.012;

export const INTERFACE_STEPS = 4;

/** The medial parts of the two lobes share a moving tangent. Each row
 * contains the outer node, signed tolerance, area and inertial mass.
 * Include the same 16 cm standing search span as the opposing patches. */
export function breastSites(tissue: Tissue): Float32Array<ArrayBuffer> {
  const sites: number[] = [];
  for (let i = 0; i < tissue.overhang.length; i++) {
    const node = tissue.n - tissue.overhang.length + i;
    if (!tissue.overhang[i] || !tissue.free[node] || Math.abs(tissue.x[3 * node]!) > 0.08) continue;
    sites.push(node, tissue.medial[i]!, tissue.area[i]!, Math.max(1e-4, tissue.mass[node]!));
  }
  return Float32Array.from(sites);
}

/** Solve for the common tangent x = slope * (z - sternumZ). Pivoting
 * about the insertion lets the free poles sway together without dragging
 * the roots across the ribs. Balance the moments of just the compressed
 * points, by area at rest and by mass in motion. An open gap carries no load. */
export function contactSlope(
  sites: Float32Array,
  x: Float32Array | Float64Array,
  sternumZ: number,
  toChest?: Float32Array,
): number {
  let slope = 0;
  let left = Infinity,
    right = -Infinity;
  for (let step = 0; step <= INTERFACE_STEPS; step++) {
    let moment = 0,
      total = 0;
    for (let k = 0; k < sites.length; k += 4) {
      const i = 3 * sites[k]!;
      const side = sites[k + 1]!;
      const z = toChest
        ? toChest[2]! * x[i]! + toChest[6]! * x[i + 1]! + toChest[10]! * x[i + 2]! + toChest[14]!
        : x[i + 2]!;
      const lever = z - sternumZ;
      if (lever <= 0) continue;
      const at =
        (toChest
          ? toChest[0]! * x[i]! + toChest[4]! * x[i + 1]! + toChest[8]! * x[i + 2]! + toChest[12]!
          : x[i]!) - side;
      if (!step) {
        if (side > 0) left = Math.min(left, at / lever);
        else right = Math.max(right, at / lever);
        continue;
      }
      if ((slope * lever - at) * side < 0) continue;
      const weight = sites[k + (toChest ? 3 : 2)]! * lever;
      total += weight * lever;
      moment += weight * at;
    }
    if (left >= right) return clamp(clamp(0, right, left), -1, 1);
    slope = clamp(step ? moment / total : (left + right) * 0.5, -1, 1);
  }
  return slope;
}

/**
 * Store one tangent plane per raster point, [nx,ny,nz,height]. Missing
 * neighbours contribute no slope. One-sided differences keep planes exact
 * even at the edge of a valid patch.
 */
export function contactField(
  x0: number,
  y0: number,
  cell: number,
  w: number,
  h: number,
  z: Float32Array,
  sternumZ = 0,
): HeightField {
  const planes = new Float32Array(w * h * 4);
  const slope = (i: number, stride: number, lo: boolean, hi: boolean) => {
    const before = lo && z[i - stride]! > EMPTY_HEIGHT;
    const after = hi && z[i + stride]! > EMPTY_HEIGHT;
    if (!before && !after) return 0;
    return (
      (z[after ? i + stride : i]! - z[before ? i - stride : i]!) /
      (before && after ? 2 * cell : cell)
    );
  };
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const p = j * w + i;
      planes[4 * p + 3] = z[p]!;
      if (z[p] === EMPTY_HEIGHT) continue;
      const gx = slope(p, 1, i > 0, i + 1 < w);
      const gy = slope(p, w, j > 0, j + 1 < h);
      const scale = 1 / long(gx, gy, 1);
      planes[4 * p] = -gx * scale;
      planes[4 * p + 1] = -gy * scale;
      planes[4 * p + 2] = scale;
    }
  return { sternumZ, x0, y0, cell, w, h, planes };
}

/**
 * Blend signed distances, not normalised depths from separate bilinear
 * cells. The weights have zero derivative at the seams. Both the potential
 * and its first derivative stay continuous as the skin crosses a grid line.
 * The static energy needs the actual gradient. Motion uses its unit normal.
 */
export function trunkContact(
  field: HeightField,
  x: number,
  y: number,
  z: number,
  normal: Float64Array,
  energy = false,
): number {
  const { w, h, cell, planes: p } = field;
  const u = (x - field.x0) / cell;
  const v = (y - field.y0) / cell;
  const i = Math.floor(u),
    j = Math.floor(v);
  if (i < 0 || j < 0 || i >= w - 1 || j >= h - 1) return 0;
  const a = 4 * (j * w + i),
    b = a + 4,
    c = a + 4 * w,
    d = c + 4;
  if (Math.min(p[a + 3]!, p[b + 3]!, p[c + 3]!, p[d + 3]!) <= EMPTY_HEIGHT) return 0;
  const s = u - i,
    t = v - j;
  const sx = s * s * (3 - 2 * s),
    sy = t * t * (3 - 2 * t);
  const dx = cell * s,
    dy = cell * t;
  const gap = (at: number, rx: number, ry: number) =>
    (p[at + 3]! - z) * p[at + 2]! - rx * p[at]! - ry * p[at + 1]!;
  const ga = gap(a, dx, dy),
    gb = gap(b, dx - cell, dy),
    gc = gap(c, dx, dy - cell),
    gd = gap(d, dx - cell, dy - cell);
  const depth = mix(mix(ga, gb, sx), mix(gc, gd, sx), sy);
  if (depth <= 0) return 0;
  const blend = (k: number) =>
    mix(mix(p[a + k]!, p[b + k]!, sx), mix(p[c + k]!, p[d + k]!, sx), sy);
  const nx = blend(0) + (6 * s * (1 - s) * mix(ga - gb, gc - gd, sy)) / cell;
  const ny = blend(1) + (6 * t * (1 - t) * mix(ga - gc, gb - gd, sx)) / cell;
  const nz = blend(2);
  const inv = energy ? 1 : 1 / long(nx, ny, nz);
  normal[0] = nx * inv;
  normal[1] = ny * inv;
  normal[2] = nz * inv;
  return depth * inv;
}

// The separation kernel integrates to πr²/3 on a flat patch.
export const ARM_PATCH = 0.026;
const ARM_ENVELOPE = 0.005;
// Two deformable pads share the load at the ribs. Use one clearance
// for every pair, even when sliding brings new neighbours into contact.
export const FLANK_GAP = Math.fround(SKIN_CONTACT.thickness);
// Estimated pressure per metre. The first spring supports the relaxed
// fold. Further compression recruits the tissue under it (100 kPa/m).
const FLANK_MODULUS = 2_500;
export const FLANK_STIFFENING = 100_000 / FLANK_MODULUS;
const ARM_AREA = (Math.PI * ARM_PATCH ** 2) / 3;
const BREAST = 1,
  GLUTE = 2,
  THIGH = 3,
  ARM = 4,
  FLANK = 5;

// Build both solvers' candidate pairs from the same material regions.
// A nonzero limb identifies an oriented arm contact (negative at the arm).
function opposingColumns(
  model: BodyModel,
  tissue: Tissue,
  female: boolean,
  armsOnly: boolean,
  emit: (
    i: number,
    j: number,
    gap: number,
    stiffness: number,
    weight: number,
    limb: number,
  ) => void,
): void {
  const {
    cage: { nodes },
    template: T,
  } = model;
  const n = nodes.length;
  const skin = tissue.n - n;
  const { x, area, overhang, medial, fibres } = tissue;
  const region = new Uint8Array(n);
  const coverage = new Float64Array(n).fill(1);
  const candidates: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!tissue.free[skin + i]) continue;
    const k = 3 * nodes[i]!;
    const ax = Math.abs(T[k]!),
      y = T[k + 1]!,
      z = T[k + 2]!;
    if (overhang[i]) region[i] = BREAST;
    else if (female && !armsOnly && ax < 0.18 && z < -0.035 && y < 0.97 && y > 0.6) {
      region[i] = y > 0.755 ? GLUTE : THIGH;
    } else if (ax > 0.225 && ax < 0.39 && y > 1.02 && y < 1.355 && z > -0.07) {
      region[i] = ARM;
      coverage[i] = innerArm(ax, y) * smooth(0.225, 0.225 + 2 * ARM_ENVELOPE, ax);
    } else if (ax > 0.1 && ax < 0.185 && y > 1.04 && y < 1.334 && z > -0.075) {
      // Continue around the lateral ribs behind the chest insertion.
      region[i] = FLANK;
      // The flank joins the same continuous fold as the arm. Release
      // contact over two skin clearances on both sides of that join.
      const side = smooth(1.3, 1.24, y) * smooth(-0.075, -0.045, z);
      coverage[i] = smooth(0.185, 0.175, ax) * Math.max(side, smooth(0.042, 0.052, z));
    }
    if (region[i] && coverage[i]) candidates.push(i);
  }
  const adjacent = new Set<number>();
  for (let e = 0; e < fibres.length; e += 2) {
    const a = fibres[e]!,
      b = fibres[e + 1]!;
    if (region[a] && region[b]) adjacent.add(a * n + b);
  }
  for (let k = 0; k < candidates.length; k++) {
    const i = candidates[k]!;
    const a = 3 * (skin + i),
      ti = 3 * nodes[i]!;
    for (let l = k + 1; l < candidates.length; l++) {
      const j = candidates[l]!;
      const b = 3 * (skin + j),
        tj = 3 * nodes[j]!;
      const ri = region[i]!,
        rj = region[j]!;
      const sameSide = T[ti]! * T[tj]! > 0;
      const opposite = medial[i]! * medial[j]! < 0 && overhang[i] === overhang[j];
      const fold =
        sameSide &&
        ((ri === GLUTE && rj === THIGH) || (ri === THIGH && rj === GLUTE)) &&
        Math.abs(T[ti + 1]! - T[tj + 1]!) > 0.055;
      const arm =
        sameSide &&
        ((ri === ARM && (rj === BREAST || rj === FLANK)) ||
          (rj === ARM && (ri === BREAST || ri === FLANK)));
      if ((!arm && (armsOnly || (!opposite && !fold))) || adjacent.has(i * n + j)) continue;
      const d = long(x[a]! - x[b]!, x[a + 1]! - x[b + 1]!, x[a + 2]! - x[b + 2]!);
      // Conservative standing search distance includes travel during gait.
      if (d > (arm ? 0.175 : overhang[i] ? 0.16 : 0.115)) continue;
      // Both the spring area and the integration weight use the
      // geometric mean of the two participating footprints. Applying
      // coverage only after solving makes a partial patch too stiff.
      // Neighbouring footprints in the continuous armpit share skin.
      // Only disjoint patches in the open scan can oppose one another.
      const span = Math.abs(T[ti]! - T[tj]!);
      const split = arm ? smooth(2 * ARM_PATCH, 3 * ARM_PATCH, span) : 1;
      if (!split) continue;
      const patch = split * Math.sqrt(area[i]! * coverage[i]! * area[j]! * coverage[j]!);
      const width = Math.sqrt(patch);
      // For oriented contact, separation means a physical skin clearance
      // along the radius. A staggered pair's 3D distance includes a tangent
      // component and cannot establish either its gap or its preload.
      const flank = arm && (ri === FLANK || rj === FLANK);
      const gap = arm
        ? flank
          ? FLANK_GAP
          : ARM_ENVELOPE
        : Math.min(d * 0.96, clamp(0.8 * width, 0.005, 0.022));
      // Each pair integrates A_i A_j / kernel area, so sampling either
      // surface more densely preserves the load on its neighbour.
      const weight = arm ? Math.min(1, patch / ARM_AREA) : 1;
      const limb = arm ? (ri === ARM ? -1 : 1) * (T[ti]! > 0 ? 1 : 2) : 0;
      const modulus = flank ? FLANK_MODULUS : CONTACT_MODULUS;
      emit(i, j, gap, modulus * Math.max(patch, 1e-6), weight, limb);
    }
  }
}

export function standingArms(model: BodyModel, tissue: Tissue, axes: Float32Array) {
  const offset = tissue.n - model.cage.nodes.length;
  const pairs: number[] = [];
  opposingColumns(model, tissue, true, true, (i, j, gap, stiffness, weight, limb) => {
    // One entry per pair, chest first. Keep both degrees of freedom.
    const a = 3 * (offset + (limb > 0 ? i : j));
    const b = 3 * (offset + (limb > 0 ? j : i));
    pairs.push(a, b, Math.abs(limb), gap, stiffness * weight);
  });
  return { axes, pairs: Float64Array.from(pairs) };
}

/** The bone supplies orientation only. Both surfaces supply displacement. */
export function armNormal(
  surface: Float32Array | Float64Array,
  chest: number,
  arms: Float32Array,
  limb: number,
  normal: Float64Array,
): number {
  const o = 6 * (Math.abs(limb) - 1);
  const ux = arms[o + 3]! - arms[o]!,
    uy = arms[o + 4]! - arms[o + 1]!,
    uz = arms[o + 5]! - arms[o + 2]!;
  const rx = surface[chest]! - arms[o]!,
    ry = surface[chest + 1]! - arms[o + 1]!,
    rz = surface[chest + 2]! - arms[o + 2]!;
  const t = clamp(
    (rx * ux + ry * uy + rz * uz) / Math.max(1e-8, ux * ux + uy * uy + uz * uz),
    0,
    1,
  );
  const ax = rx - t * ux,
    ay = ry - t * uy,
    az = rz - t * uz;
  const distance = long(ax, ay, az);
  const inv = Math.sign(limb) / Math.max(1e-8, distance);
  normal[0] = ax * inv;
  normal[1] = ay * inv;
  normal[2] = az * inv;
  return distance;
}

/**
 * Symmetric standing broad phase. Test actual positions every substep.
 * A vec4 header per skin column stores [begin, end, armBegin, limb].
 * Limb is 1 (left) or 2 (right), negated at the arm end. Before armBegin
 * are swept contacts, then contacts with the surface around the humerus.
 * Each entry stores the other column, separation, weighted inverse mass
 * share and compliance divided by the combined inverse mass. After each
 * row, pack one resting depth per arm pair, four depths per vec4.
 */
export function contactPatches(
  model: BodyModel,
  tissue: Tissue,
  inverseMass: Float32Array,
  female: boolean,
  axes: Float32Array,
): Float32Array<ArrayBuffer> {
  const n = model.cage.nodes.length;
  const skin = inverseMass.length - n;
  const limbs = new Int8Array(n);
  const rows: number[][] = Array.from({ length: n }, () => []);
  const arms: number[][] = Array.from({ length: n }, () => []);
  const depths: number[][] = Array.from({ length: n }, () => []);
  const normal = new Float64Array(3);
  let total = n;
  opposingColumns(model, tissue, female, false, (i, j, gap, stiffness, weight, limb) => {
    const wi = inverseMass[skin + i]!,
      wj = inverseMass[skin + j]!;
    const compliance = 1 / (stiffness * (wi + wj));
    if (limb) {
      limbs[i] = limb;
      limbs[j] = -limb;
      let depth = 0;
      if (gap === FLANK_GAP) {
        const { x } = tissue;
        const a = 3 * (skin + i),
          b = 3 * (skin + j);
        armNormal(x, limb > 0 ? a : b, axes, limb, normal);
        const dx = x[a]! - x[b]!,
          dy = x[a + 1]! - x[b + 1]!,
          dz = x[a + 2]! - x[b + 2]!;
        const signed = dx * normal[0]! + dy * normal[1]! + dz * normal[2]!;
        // The fitted fold is already compressed. Extend that depth
        // smoothly beyond the standing footprint so sliding onto the
        // next neighbour doesn't switch the spring on abruptly.
        const tangent2 = dx * dx + dy * dy + dz * dz - signed * signed;
        depth = Math.max(0, gap - signed) * smooth(4 * ARM_PATCH ** 2, ARM_PATCH ** 2, tangent2);
      }
      depths[i]!.push(depth);
      depths[j]!.push(depth);
    }
    const list = limb ? arms : rows;
    list[i]!.push(j, gap, (weight * wi) / (wi + wj), compliance);
    list[j]!.push(i, gap, (weight * wj) / (wi + wj), compliance);
    total += 2;
  });
  for (const row of depths) total += Math.ceil(row.length / 4);
  const table = new Float32Array(4 * total);
  let at = n;
  for (let i = 0; i < n; i++) {
    if (!rows[i]!.length && !arms[i]!.length) continue;
    table[4 * i] = at;
    table.set(rows[i]!, 4 * at);
    at += rows[i]!.length / 4;
    table[4 * i + 2] = at;
    if (arms[i]!.length) {
      table[4 * i + 3] = limbs[i]!;
      table.set(arms[i]!, 4 * at);
      at += arms[i]!.length / 4;
    }
    table[4 * i + 1] = at;
    table.set(depths[i]!, 4 * at);
    at += Math.ceil(depths[i]!.length / 4);
  }
  return table;
}

/** Jacobi contact. Both ends read one frozen surface and receive opposite
 * impulses, with tangential motion limited by the normal reaction. */
export function resolvePatches(
  table: Float32Array,
  x: Float32Array,
  previous: Float32Array,
  surface: Float32Array,
  invDt2: number,
  arms: Float32Array,
): void {
  const start = x.length - surface.length;
  surface.set(x.subarray(start));
  const normal = new Float64Array(3);
  for (let a = 0; a < surface.length; a += 3) {
    const row = 4 * (a / 3);
    const end = 4 * table[row + 1]!;
    const armStart = 4 * table[row + 2]!;
    const limb = table[row + 3]!;
    const ia = start + a;
    for (let k = 4 * table[row]!; k < end; k += 4) {
      const b = 3 * table[k]!,
        ib = start + b;
      const dx = surface[a]! - surface[b]!,
        dy = surface[a + 1]! - surface[b + 1]!,
        dz = surface[a + 2]! - surface[b + 2]!;
      const gap = table[k + 1]!;
      const d2 = dx * dx + dy * dy + dz * dz;
      const ox = previous[ia]! - previous[ib]!,
        oy = previous[ia + 1]! - previous[ib + 1]!,
        oz = previous[ia + 2]! - previous[ib + 2]!;
      const gap2 = gap * gap;
      const vx = dx - ox,
        vy = dy - oy,
        vz = dz - oz;
      const compliance = table[k + 3]! * invDt2;
      let nx: number, ny: number, nz: number, pressure: number;
      if (limb && k >= armStart) {
        if (d2 > 0.12 ** 2) continue;
        // The bone supplies orientation only. Use the actual skin of
        // both bodies for depth and velocity. After a seek, a centre-to-
        // centre normal alone could push an embedded patch further in.
        armNormal(surface, limb > 0 ? a : b, arms, limb, normal);
        nx = normal[0]!;
        ny = normal[1]!;
        nz = normal[2]!;
        const signed = dx * nx + dy * ny + dz * nz;
        const support = 1 - (d2 - signed * signed) / (ARM_PATCH * ARM_PATCH);
        if (signed >= gap || support <= 0) continue;
        const depth = gap - signed;
        pressure = Math.min(depth, MAX_CONTACT_STEP) / (1 + compliance);
        if (gap === FLANK_GAP) {
          // Both springs keep carrying load during a hold or slow slide.
          // The tissue itself supplies damping. Neither spring can pull.
          const rest = table[end + (k - armStart) / 4]!;
          pressure +=
            clamp(depth - rest, 0, MAX_CONTACT_STEP) / (1 + compliance / FLANK_STIFFENING);
        }
        pressure *= support * support;
      } else {
        const align = dx * ox + dy * oy + dz * oz;
        if (d2 >= gap2 && align >= gap2) continue;
        const old2 = ox * ox + oy * oy + oz * oz;
        const from = old2 - gap2;
        let ax = dx,
          ay = dy,
          az = dz;
        if (from >= 0) {
          // First root of |old + t*travel|² = gap². An endpoint-only
          // overlap test misses a complete crossing in one substep.
          const approach = -(ox * vx + oy * vy + oz * vz);
          const disc = approach * approach - (vx * vx + vy * vy + vz * vz) * from;
          if (approach <= 0 || disc <= 0) continue;
          const t = from / (approach + Math.sqrt(disc));
          if (t >= 1) continue;
          ax = ox + t * vx;
          ay = oy + t * vy;
          az = oz + t * vz;
        } else if (align <= 0 && old2 > 1e-16) {
          ax = ox;
          ay = oy;
          az = oz;
        } else if (d2 >= gap2) continue;
        const inv = 1 / Math.max(1e-8, long(ax, ay, az));
        nx = ax * inv;
        ny = ay * inv;
        nz = az * inv;
        const signed = dx * nx + dy * ny + dz * nz;
        // Undo any exchange of sides first. Only the remaining indentation
        // is compliant. Both contributions use the same inverse mass share.
        const depth = Math.min(MAX_CONTACT_STEP, Math.max(0, gap - Math.max(0, signed)));
        pressure = Math.max(0, -signed) + depth / (1 + compliance);
      }
      const along = vx * nx + vy * ny + vz * nz;
      const tx = along * nx - vx,
        ty = along * ny - vy,
        tz = along * nz - vz;
      const stick = Math.min(1, (SKIN_FRICTION * pressure) / Math.max(1e-8, long(tx, ty, tz)));
      const share = table[k + 2]!;
      x[ia]! += (pressure * nx + stick * tx) * share;
      x[ia + 1]! += (pressure * ny + stick * ty) * share;
      x[ia + 2]! += (pressure * nz + stick * tz) * share;
    }
  }
}

import type { FigureSpec, FigureState } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { random } from "../body/face.ts";
import { type BodyModel, clamp, long, mix, smooth } from "../body/model.ts";
import type { PelvicTissue } from "../sim/pelvic.ts";
import { computeMeshTangents, limitVertex, type TangentScratch, type Vec } from "./nipples.ts";

/*
 * High-poly sculpted external pelvic anatomy for both male and female bodies,
 * anchored to each individual's exact Catmull-Clark posed pelvic landmarks and
 * inner-thigh clearance. Both rigs update their GPU geometry buffers in place
 * when switching live physiological states (relaxed,
 * cold, semi, aroused).
 */

const TWO_PI = Math.PI * 2;

const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Vec): Vec => {
  const l = long(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** Wraps an angle difference `a - b` (within `[-3pi, 3pi]`) into `[-pi, pi]` without trig. */
const wrapAng = (a: number, b: number): number => {
  let d = a - b;
  if (d > Math.PI) d -= TWO_PI;
  else if (d < -Math.PI) d += TWO_PI;
  return d;
};

interface RingTable {
  readonly cos: Float64Array;
  readonly sin: Float64Array;
  readonly phi: Float64Array;
  readonly uFrac: Float64Array;
}

function ringTable(segs: number): RingTable {
  const cos = new Float64Array(segs + 1);
  const sin = new Float64Array(segs + 1);
  const phi = new Float64Array(segs + 1);
  const uFrac = new Float64Array(segs + 1);
  for (let k = 0; k <= segs; k++) {
    const a = (TWO_PI * (k % segs)) / segs;
    cos[k] = Math.cos(a);
    sin[k] = Math.sin(a);
    phi[k] = a;
    uFrac[k] = k / segs;
  }
  return { cos, sin, phi, uFrac };
}

/** Total vertex count for a closed tube with duplicated UV seam and separate planar-UV cap rims. */
const tubeVertCount = (rings: number, segs: number): number => rings * (segs + 1) + 2 * segs + 2;

/** Stitches smoothed vertex normals across duplicated UV-seam and cap-rim groups so no crease forms. */
function stitchNormalGroups(normals: Float32Array, groups: readonly (readonly number[])[]): void {
  for (let gi = 0; gi < groups.length; gi++) {
    const group = groups[gi]!;
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (let j = 0; j < group.length; j++) {
      const v3 = 3 * group[j]!;
      nx += normals[v3]!;
      ny += normals[v3 + 1]!;
      nz += normals[v3 + 2]!;
    }
    const l = long(nx, ny, nz) || 1;
    const inv = 1 / l;
    const ux = nx * inv;
    const uy = ny * inv;
    const uz = nz * inv;
    for (let j = 0; j < group.length; j++) {
      const v3 = 3 * group[j]!;
      normals[v3] = ux;
      normals[v3 + 1] = uy;
      normals[v3 + 2] = uz;
    }
  }
}

interface TubeLayout {
  base: number;
  rings: number;
  segs: number;
  stride: number;
  backRim: number;
  backPole: number;
  tipRim: number;
  tipPole: number;
}

/** Appends a watertight closed tube with duplicated cylindrical UV seam and separate planar-UV end caps. */
function pushSeamedTube(
  idx: number[],
  bodySeams: [number, number][],
  normalGroups: number[][],
  base: number,
  rings: number,
  segs: number,
): TubeLayout {
  const stride = segs + 1;
  const backRim = base + rings * stride;
  const backPole = backRim + segs;
  const tipRim = backPole + 1;
  const tipPole = tipRim + segs;

  // Body cylinder quads (continuous forward UV along every strip).
  for (let r = 0; r < rings - 1; r++) {
    const a = base + r * stride;
    const d = base + (r + 1) * stride;
    for (let k = 0; k < segs; k++) {
      const kn = k + 1;
      idx.push(a + k, a + kn, d + kn, a + k, d + kn, d + k);
    }
  }
  // Back and tip caps use dedicated rim rings with continuous 360° planar disk UVs (no closure UV seam).
  for (let k = 0; k < segs; k++) {
    const kn = (k + 1) % segs;
    idx.push(backPole, backRim + kn, backRim + k);
    idx.push(tipPole, tipRim + k, tipRim + kn);
  }
  for (let r = 0; r < rings; r++) {
    bodySeams.push([base + r * stride, base + r * stride + segs]);
  }
  const last = base + (rings - 1) * stride;
  // Normal groups stitch body longitudinal seams and cap rims seamlessly.
  for (let r = 1; r < rings - 1; r++) {
    normalGroups.push([base + r * stride, base + r * stride + segs]);
  }
  normalGroups.push([base, base + segs, backRim]);
  normalGroups.push([last, last + segs, tipRim]);
  for (let k = 1; k < segs; k++) {
    normalGroups.push([base + k, backRim + k]);
    normalGroups.push([last + k, tipRim + k]);
  }
  return { base, rings, segs, stride, backRim, backPole, tipRim, tipPole };
}

/** Appends stride-2 shadow indices for a closed seamed tube (even `segs`), 4x fewer triangles sharing live positions. */
function pushSeamedTubeShadow(
  shadowIdx: number[],
  base: number,
  rings: number,
  segs: number,
): void {
  const stride = segs + 1;
  const backRim = base + rings * stride;
  const backPole = backRim + segs;
  const tipRim = backPole + 1;
  const tipPole = tipRim + segs;
  const ringList: number[] = [];
  for (let r = 0; r < rings - 1; r += 2) ringList.push(r);
  if (ringList[ringList.length - 1] !== rings - 1) ringList.push(rings - 1);
  for (let ri = 0; ri < ringList.length - 1; ri++) {
    const a = base + ringList[ri]! * stride;
    const d = base + ringList[ri + 1]! * stride;
    for (let k = 0; k < segs; k += 2) {
      const kn = k + 2;
      shadowIdx.push(a + k, a + kn, d + kn, a + k, d + kn, d + k);
    }
  }
  for (let k = 0; k < segs; k += 2) {
    const kn = (k + 2) % segs;
    shadowIdx.push(backPole, backRim + kn, backRim + k);
    shadowIdx.push(tipPole, tipRim + k, tipRim + kn);
  }
}

/** Copies geometric/shading attributes from a tube's terminal ring onto its planar-UV cap rim. */
function writeCapRim(
  pos: Float32Array,
  rest: Float32Array,
  uv: Float32Array,
  anat: Float32Array,
  anat2: Float32Array,
  bodyRingStart: number,
  capRimStart: number,
  segs: number,
  ring: RingTable,
  vSign: 1 | -1,
): void {
  const radius = 0.12;
  const { cos, sin } = ring;
  for (let k = 0; k < segs; k++) {
    const src = bodyRingStart + k;
    const dst = capRimStart + k;
    const s3 = 3 * src;
    const d3 = 3 * dst;
    pos[d3] = pos[s3]!;
    pos[d3 + 1] = pos[s3 + 1]!;
    pos[d3 + 2] = pos[s3 + 2]!;
    const s4 = 4 * src;
    const d4 = 4 * dst;
    rest[d4] = rest[s4]!;
    rest[d4 + 1] = rest[s4 + 1]!;
    rest[d4 + 2] = rest[s4 + 2]!;
    rest[d4 + 3] = rest[s4 + 3]!;
    anat[d4] = anat[s4]!;
    anat[d4 + 1] = anat[s4 + 1]!;
    anat[d4 + 2] = anat[s4 + 2]!;
    anat[d4 + 3] = anat[s4 + 3]!;
    anat2[d4] = anat2[s4]!;
    anat2[d4 + 1] = anat2[s4 + 1]!;
    anat2[d4 + 2] = anat2[s4 + 2]!;
    anat2[d4 + 3] = anat2[s4 + 3]!;
    uv[2 * dst] = 0.5 + radius * cos[k]!;
    uv[2 * dst + 1] = 0.5 + vSign * radius * sin[k]!;
  }
}

export interface PelvisRig {
  tissue?: PelvicTissue;
  /** Standing attachment coordinates to the unit ellipse at the canal entrance. */
  opening?: THREE.Matrix4;
  shown: THREE.Mesh;
  caster: THREE.Mesh;
  update(state: FigureState): void;
}

/** Finds the Catmull-Clark limit position of the closest skin vertex to a canonical point. */
function nearestLimit(
  model: BodyModel,
  skin: Float32Array,
  tx: number,
  ty: number,
  tz: number,
): Vec {
  const { template: T, skinCount } = model;
  let bestD2 = Infinity;
  let bestV = 0;
  for (let v = 0; v < skinCount; v++) {
    const v3 = 3 * v;
    const dx = T[v3]! - tx;
    const dy = T[v3 + 1]! - ty;
    const dz = T[v3 + 2]! - tz;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestV = v;
    }
  }
  return limitVertex(model, skin, bestV);
}

/** Measures exact posed inner-thigh clearance in the anterior pelvic zone so heavy builds never clip. */
function measureThighHalf(
  model: BodyModel,
  skin: Float32Array,
  midX: number,
  yHigh: number,
  yLow: number,
  zBack: number,
  zFront: number,
  side?: 1 | -1,
): number {
  const { template: T, skinCount } = model;
  const sign = side ?? 1;
  const leg =
    side === undefined ? -1 : model.jointNames.indexOf(side > 0 ? "left_leg" : "right_leg");
  let thighHalf = 0.044;
  for (let v = 0; v < skinCount; v++) {
    const tx = T[3 * v]!;
    const ty = T[3 * v + 1]!;
    const tz = T[3 * v + 2]!;
    if (sign * tx <= 0.015 || ty < 0.68 || ty > 0.79 || tz < 0.02 || tz > 0.13) continue;
    if (leg >= 0 && model.boneIndex[4 * v] !== leg) continue;
    const px = sign * (skin[4 * v]! - midX);
    const py = skin[4 * v + 1]!;
    const pz = skin[4 * v + 2]!;
    if (py < yLow || py > yHigh) continue;
    if (pz < zBack || pz > zFront) continue;
    if (px > 0 && px < thighHalf) thighHalf = px;
  }
  return clamp(thighHalf, 0.012, 0.048);
}

/* ============================================================================
 * MALE EXTERNAL PELVIC ANATOMY (SHAFT + FORESKIN/GLANS + VEINS + SCROTUM)
 * ============================================================================ */

interface MaleAnchor {
  pubicRoot: Vec;
  scrotalFront: Vec;
  perineum: Vec;
  bellyZ: number;
  thighHalf: number;
  bodyScale: number;
  veinPhase: number;
}

function measureMalePelvis(model: BodyModel, skin: Float32Array, spec: FigureSpec): MaleAnchor {
  const pubicRoot = nearestLimit(model, skin, 0, 0.806, 0.118);
  const scrotalFront = nearestLimit(model, skin, 0, 0.786, 0.095);
  const perineum = nearestLimit(model, skin, 0, 0.768, 0.055);
  const lowerBelly = nearestLimit(model, skin, 0, 0.88, 0.144);
  const midX = 0.5 * (pubicRoot[0] + scrotalFront[0]);
  pubicRoot[0] = midX;
  scrotalFront[0] = midX;
  perineum[0] = midX;

  const thighHalf = measureThighHalf(
    model,
    skin,
    midX,
    pubicRoot[1] - 0.014,
    pubicRoot[1] - 0.098,
    perineum[2] + 0.01,
    pubicRoot[2] + 0.02,
  );
  const next = random(spec.seed ^ 0x4a7c159d);
  return {
    pubicRoot,
    scrotalFront,
    perineum,
    bellyZ: lowerBelly[2],
    thighHalf,
    bodyScale: clamp(spec.height / 180, 0.88, 1.14),
    veinPhase: next() * Math.PI * 2,
  };
}

export const SHAFT_RINGS = 144;
export const SHAFT_SEGS = 96;
export const SCROT_RINGS = 104;
export const SCROT_SEGS = 96;
const SHAFT_RING = ringTable(SHAFT_SEGS);
const SCROT_RING = ringTable(SCROT_SEGS);

/**
 * Builds watertight high-poly adult male external pelvic anatomy with full
 * physiological morphing across relaxed, cold, semi-erect, and erect states,
 * intact/partial/circumcised foreskin mechanics, size/curve/angle variation,
 * branching superficial veins, and dartos/cremasteric scrotal response.
 */
export function createMalePelvis(
  model: BodyModel,
  skin: Float32Array,
  spec: FigureSpec,
  initialState: FigureState,
  material: THREE.Material,
): PelvisRig {
  const anchor = measureMalePelvis(model, skin, spec);
  const pSpec = spec.intimate.penis;

  const shaftStride = SHAFT_SEGS + 1;
  const scrotStride = SCROT_SEGS + 1;
  const shaftVerts = tubeVertCount(SHAFT_RINGS, SHAFT_SEGS);
  const scrotVerts = tubeVertCount(SCROT_RINGS, SCROT_SEGS);
  const totalVerts = shaftVerts + scrotVerts;

  const pos = new Float32Array(totalVerts * 3);
  const rest = new Float32Array(totalVerts * 4);
  const uv = new Float32Array(totalVerts * 2);
  const anat = new Float32Array(totalVerts * 4);
  const anat2 = new Float32Array(totalVerts * 4);
  const tangent = new Float32Array(totalVerts * 4);
  const tangentScratch: TangentScratch = {
    tanU: new Float32Array(totalVerts * 3),
    tanV: new Float32Array(totalVerts * 3),
  };
  const sampleBuf = new Float32Array(SHAFT_RINGS * 4);
  const idx: number[] = [];
  const shadowIdx: number[] = [];
  const bodySeams: [number, number][] = [];
  const normalGroups: number[][] = [];

  // Fixed watertight index buffer with duplicated UV closure seam & planar-UV end caps.
  const shaftTube = pushSeamedTube(idx, bodySeams, normalGroups, 0, SHAFT_RINGS, SHAFT_SEGS);
  const scrotTube = pushSeamedTube(
    idx,
    bodySeams,
    normalGroups,
    shaftVerts,
    SCROT_RINGS,
    SCROT_SEGS,
  );
  pushSeamedTubeShadow(shadowIdx, 0, SHAFT_RINGS, SHAFT_SEGS);
  pushSeamedTubeShadow(shadowIdx, shaftVerts, SCROT_RINGS, SCROT_SEGS);

  const geometry = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(pos, 3);
  const restAttr = new THREE.BufferAttribute(rest, 4);
  const uvAttr = new THREE.BufferAttribute(uv, 2);
  const anatAttr = new THREE.BufferAttribute(anat, 4);
  const anat2Attr = new THREE.BufferAttribute(anat2, 4);
  const tangentAttr = new THREE.BufferAttribute(tangent, 4);
  geometry.setAttribute("position", posAttr);
  geometry.setAttribute("rest", restAttr);
  geometry.setAttribute("uv", uvAttr);
  geometry.setAttribute("anat", anatAttr);
  geometry.setAttribute("anat2", anat2Attr);
  geometry.setAttribute("tangent", tangentAttr);
  geometry.setIndex(idx);

  const casterGeo = new THREE.BufferGeometry();
  casterGeo.setAttribute("position", posAttr);
  casterGeo.setIndex(shadowIdx);

  const invScale = 1 / anchor.bodyScale;
  const rootX = anchor.pubicRoot[0];
  const rootY = anchor.pubicRoot[1];
  const rootZ = anchor.pubicRoot[2];
  const writeVert = (
    vi: number,
    px: number,
    py: number,
    pz: number,
    uCoord: number,
    vCoord: number,
    a0: number,
    a1: number,
    a2: number,
    a3: number,
    b0: number,
    b1: number,
    b2: number,
    b3: number,
  ) => {
    const v3 = 3 * vi;
    pos[v3] = px;
    pos[v3 + 1] = py;
    pos[v3 + 2] = pz;
    const v4 = 4 * vi;
    rest[v4] = (px - rootX) * invScale;
    rest[v4 + 1] = 0.806 + (py - rootY) * invScale;
    rest[v4 + 2] = 0.118 + (pz - rootZ) * invScale;
    rest[v4 + 3] = 0;
    const v2 = 2 * vi;
    uv[v2] = uCoord;
    uv[v2 + 1] = vCoord;
    anat[v4] = a0;
    anat[v4 + 1] = a1;
    anat[v4 + 2] = a2;
    anat[v4 + 3] = a3;
    anat2[v4] = b0;
    anat2[v4 + 1] = b1;
    anat2[v4 + 2] = b2;
    anat2[v4 + 3] = b3;
  };

  const update = (state: FigureState): void => {
    const cold = state === "cold" ? 1 : 0;
    const engorge = state === "aroused" ? 1 : state === "semi" ? 0.56 : 0;
    const dartos = state === "cold" ? 1 : state === "aroused" ? 0.68 : state === "semi" ? 0.34 : 0;

    // Effective shaft length (m) and mean shaft radius (m) from girth (C = 2*pi*r).
    const flaccidLenM = (pSpec.flaccidLength / 100) * (1 - 0.25 * cold);
    const erectLenM = pSpec.erectLength / 100;
    const totalLen = mix(flaccidLenM, erectLenM, engorge ** 0.92);

    const flaccidR = (pSpec.flaccidGirth / 100 / (2 * Math.PI)) * (1 - 0.1 * cold);
    const erectR = pSpec.erectGirth / 100 / (2 * Math.PI);
    const baseR = mix(flaccidR, erectR, engorge ** 0.88);

    // Foreskin coverage (1 = full hooded overhang over glans, 0 = fully retracted behind corona).
    const coverage =
      pSpec.foreskin === "intact"
        ? state === "cold"
          ? 1.0
          : state === "relaxed"
            ? 0.86 + 0.14 * pSpec.prepuceDetail
            : state === "semi"
              ? 0.44 * pSpec.prepuceDetail
              : 0
        : pSpec.foreskin === "partial"
          ? state === "cold"
            ? 0.72
            : state === "relaxed"
              ? 0.44
              : state === "semi"
                ? 0.08
                : 0
          : 0;
    const hasRetractedFolds =
      (pSpec.foreskin === "intact" || pSpec.foreskin === "partial") && coverage < 0.25;
    const isCircumcised = pSpec.foreskin === "circumcised";
    const scarS = mix(0.42, 0.65, pSpec.prepuceDetail);

    // Compute smooth anatomical centerline from embedded pubic root.
    const { pubicRoot, scrotalFront, perineum, bellyZ, thighHalf, bodyScale, veinPhase } = anchor;
    const forwardPush = smooth(0.026, 0.012, thighHalf) * 0.008;

    // Erect angle in radians; keep safely clear of protruding bellies on high-BMI figures.
    const bellyProtrude = Math.max(0, bellyZ - pubicRoot[2]);
    const maxSafeDeg = clamp(38 - bellyProtrude * 520, 4, 38);
    const erectDeg = Math.min(pSpec.erectAngle, maxSafeDeg);
    const erectRad = (erectDeg * Math.PI) / 180;
    // Semi-erect pitches gently downward/horizontal (-20 deg to +6 deg).
    const semiRad = ((erectDeg * 0.45 - 24) * Math.PI) / 180;
    const activePitch = state === "aroused" ? erectRad : semiRad;

    const centers: Vec[] = [];
    for (let r = 0; r < SHAFT_RINGS; r++) {
      const s = r / (SHAFT_RINGS - 1);
      // Flaccid/cold gravity drape path.
      const flaccidOut =
        -0.014 +
        (0.032 + forwardPush - 0.006 * cold) * (1 - Math.exp(-3.8 * s)) +
        0.005 * s -
        0.006 * smooth(0.48, 1, s);
      const flaccidDrop = 0.002 - totalLen * (0.15 * s + 0.85 * s ** 1.42);
      const flaccidLat = pSpec.curveSide * 0.012 * Math.sin(s * Math.PI * 0.85);

      // Erect/semi ballistic arc path with natural dorsal/ventral and lateral curvature.
      const arcLen = totalLen * s;
      // Starts 14 mm embedded inside pubic symphysis, emerges smoothly horizontally then follows pitch + bow.
      const emerge = smooth(0, 0.16, s);
      const bowUp = pSpec.curveUp * 0.024 * s * s * engorge;
      const bowSide = pSpec.curveSide * 0.022 * s * s * (0.4 + 0.6 * engorge);
      const semiSag = state === "semi" ? -0.022 * s * s : 0;
      const erectZ = -0.014 + arcLen * Math.cos(activePitch) + 0.005 * emerge;
      const erectY =
        0.004 + arcLen * Math.sin(activePitch) + bowUp + semiSag - 0.003 * (1 - emerge);

      const x = pubicRoot[0] + mix(flaccidLat, bowSide, engorge);
      const y = pubicRoot[1] + mix(flaccidDrop, erectY, engorge);
      const z = pubicRoot[2] + mix(flaccidOut, erectZ, engorge);
      centers.push([x, y, z]);
    }

    // Parallel-transport (Bishop) frames along centerline: U x V = T, V = dorsal, U = lateral (+x).
    const frames: { T: Vec; U: Vec; V: Vec }[] = [];
    let prevV: Vec = unit([0, mix(0.35, 0.94, engorge), mix(0.94, -0.32, engorge)]);
    for (let r = 0; r < SHAFT_RINGS; r++) {
      const a = centers[Math.max(0, r - 1)]!;
      const c = centers[Math.min(SHAFT_RINGS - 1, r + 1)]!;
      const T = unit([c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
      const proj = dot(prevV, T);
      const V = unit([prevV[0] - proj * T[0], prevV[1] - proj * T[1], prevV[2] - proj * T[2]]);
      const U = unit(cross(V, T));
      prevV = V;
      frames.push({ T, U, V });
    }

    const glansStartS = mix(0.75, 0.78, engorge);
    const veinStrength = (0.14 + 0.42 * (state === "semi" ? 1 : 0) + 0.88 * engorge) * baseR;
    const veinToneGain = 0.25 + 0.75 * engorge;
    const isHooded = coverage > 0.65;
    const taperStart = mix(0.79, 0.75, pSpec.prepuceDetail);
    const coronaCenter = glansStartS + 0.045;
    const hasCuff = !isHooded && coverage > 0.15;
    const cuffPos = hasCuff
      ? mix(glansStartS + 0.02, glansStartS + 0.14, (coverage - 0.15) / 0.5)
      : 0;
    const vScale = totalLen / 0.055;
    const { cos: sCos, sin: sSin, phi: sPhi, uFrac: sUFrac } = SHAFT_RING;
    let sampleMinY = Infinity;
    let sampleMaxY = -Infinity;

    for (let r = 0; r < SHAFT_RINGS; r++) {
      const s = r / (SHAFT_RINGS - 1);
      const c = centers[r]!;
      const { T, U, V } = frames[r]!;
      let maxR = 0;

      const obliqueGain = 0.032 * smooth(0.52, 0.78, s);
      const rootFillet = 1 + (0.24 - 0.06 * engorge) * (1 - smooth(0, 0.28, s));
      const spongiosumEnv =
        baseR *
        (0.095 + 0.085 * engorge) *
        smooth(0.14, 0.3, s) *
        (1 - smooth(glansStartS - 0.04, glansStartS + 0.03, s));
      const coldEnv = baseR * 0.042 * cold * smooth(0.14, 0.3, s) * (1 - smooth(0.72, 0.86, s));
      // Main tortuous dorsal vein bifurcating near mid-shaft plus asymmetric left & right lateral superficial veins.
      const dorsalVeinPhi = Math.PI * 0.5 + 0.17 * Math.sin(s * 8.4 + veinPhase);
      const dorsalBranchSplit = smooth(0.42, 0.66, s);
      const dorsalBranchPhi =
        dorsalVeinPhi + (0.24 * dorsalBranchSplit + 0.04 * Math.cos(s * 14 - veinPhase));
      const leftVeinPhi = Math.PI * 0.16 + 0.2 * Math.sin(s * 10.5 - veinPhase * 0.7);
      const rightVeinPhi = Math.PI * 0.84 + 0.19 * Math.cos(s * 9.8 + veinPhase * 1.1);
      const vBranchEnv =
        0.62 * smooth(0.4, 0.56, s) * (1 - smooth(glansStartS - 0.05, glansStartS, s));
      const v2Env = 0.76 * smooth(0.18, 0.38, s) * (1 - smooth(0.62, 0.74, s));
      const v3Env = 0.72 * smooth(0.22, 0.44, s) * (1 - smooth(0.58, 0.72, s));
      const veinEnv = smooth(0.14, 0.28, s) * (1 - smooth(glansStartS - 0.06, glansStartS, s));
      const rugaeBase = (0.16 + 0.24 * cold) * (1 - 0.78 * engorge) * smooth(0.1, 0.22, s);
      const pigBase = smooth(0.04, 0.18, s);
      const rootAo = 1 - 0.72 * (1 - smooth(0.05, 0.2, s));
      const ventralEnv = (0.55 - 0.25 * engorge) * (1 - smooth(0.68, 0.86, s));
      const vCoord = s * vScale;
      const taperT = isHooded ? clamp((s - taperStart) / (0.985 - taperStart), 0, 1) : 0;
      const domeCurve =
        !isHooded || taperT <= 0 ? 1 : Math.sqrt(Math.max(0.015, 1 - 0.985 * taperT ** 1.95));
      const spout = mix(1, 0.14, 1 - domeCurve);
      const pleatEnv = isHooded
        ? smooth(taperStart + 0.04, 0.96, s) * (1 - smooth(0.978, 1, s))
        : 0;
      const invT = isHooded ? smooth(0.975, 1, s) : 0;
      const orificeR = mix(spout, 0.048, invT);
      const meatusEnv = !isHooded ? smooth(0.88, 0.96, s) * 0.00105 * bodyScale : 0;
      const meatusLipEnv = !isHooded ? smooth(0.86, 0.94, s) * 0.00045 * bodyScale : 0;
      const meatusWetEnv = !isHooded ? smooth(0.9, 0.98, s) * (0.28 + 0.48 * engorge) : 0;
      const rowBase = r * shaftStride;

      for (let k = 0; k <= SHAFT_SEGS; k++) {
        const phi = sPhi[k]!;
        const cp = sCos[k]!;
        const sp = sSin[k]!; // +1 dorsal (top/front), -1 ventral (underside)

        // Oblique coronal coordinate: corona sits higher dorsally and slopes distally toward ventral frenulum.
        const sEff = s - obliqueGain * sp;

        // Distinct paired corpora cavernosa with subtle dorsal median groove + fuller ventral corpus spongiosum.
        const dorsalGroove =
          sp > 0.2
            ? 0.022 *
              Math.exp(-((cp / 0.24) ** 2)) *
              smooth(0.2, 0.88, sp) *
              (0.35 + 0.65 * engorge)
            : 0;
        const cavernosa = 1 + 0.048 * (cp * cp - 0.35) * (0.45 + 0.55 * engorge) - dorsalGroove;
        const sp1 = (sp + 1) / 0.4;
        const spongiosum = spongiosumEnv > 0 ? spongiosumEnv * Math.exp(-(sp1 * sp1)) : 0;
        // Raised ventral median penile raphe seam running along the underside to the frenulum.
        const rapheW = cp / 0.075;
        const rapheSp = (sp + 1) / 0.16;
        const shaftRaphe =
          Math.exp(-(rapheW * rapheW + rapheSp * rapheSp)) *
          smooth(0.12, 0.28, s) *
          (1 - smooth(glansStartS - 0.03, glansStartS + 0.02, s));
        const rapheBump = baseR * 0.022 * shaftRaphe;

        // Cold/retracted transverse shaft compression folds (smooth out completely when erect).
        const coldRipple =
          coldEnv > 0
            ? coldEnv *
              (Math.sin(s * 38 + 0.9 * cp) * 0.58 +
                Math.sin(s * 66 - 0.7 * sp) * 0.28 +
                Math.cos(s * 96 + 1.2 * cp) * 0.14)
            : 0;

        // Crisp branching superficial dorsal & lateral veins (prominent when erect, subtle when flaccid).
        let veinMask = 0;
        if (veinEnv > 0) {
          const w1 = wrapAng(phi, dorsalVeinPhi) / 0.078;
          let sum = Math.exp(-(w1 * w1));
          if (vBranchEnv > 0) {
            const wb = wrapAng(phi, dorsalBranchPhi) / 0.068;
            sum += vBranchEnv * Math.exp(-(wb * wb));
          }
          if (v2Env > 0) {
            const w2 = wrapAng(phi, leftVeinPhi) / 0.075;
            sum += v2Env * Math.exp(-(w2 * w2));
          }
          if (v3Env > 0) {
            const w3 = wrapAng(phi, rightVeinPhi) / 0.075;
            sum += v3Env * Math.exp(-(w3 * w3));
          }
          veinMask = clamp(sum, 0, 1) * veinEnv;
        }
        const veinHeight = veinStrength * 0.12 * veinMask;

        let rad: number;
        let axialShift: number;
        let glansMask: number;
        let mucosaMask: number;
        let rugaeMask = rugaeBase;
        let sulcusAo = 1;
        let scarLine = 0;

        if (isHooded) {
          // INTACT HOODED FORESKIN (flaccid / cold): softly rounded sheath wrapping the glans
          // into a blunt, delicately pleated preputial opening (never a pointy cone).
          const hc = (sEff - 0.74) / 0.075;
          const hiddenCorona = Math.exp(-(hc * hc)) * 0.08 * pSpec.glansFlare;
          const pleats =
            pleatEnv > 0
              ? (0.048 * Math.sin(phi * 7 + veinPhase) +
                  0.032 * Math.cos(phi * 11 - veinPhase * 0.6) +
                  0.018 * Math.sin(phi * 17 + veinPhase * 1.1)) *
                pleatEnv
              : 0;
          axialShift = -invT * 0.0024 * bodyScale;
          rad =
            baseR * rootFillet * cavernosa * (1 + hiddenCorona) * orificeR * (1 + pleats) +
            (spongiosum + rapheBump + coldRipple + veinHeight) * (1 - taperT);
          glansMask = 0;
          mucosaMask = invT * 0.65;
          rugaeMask = clamp(rugaeMask + pleatEnv * 0.55, 0, 1);
          sulcusAo = 1 - 0.74 * invT;
        } else {
          // EXPOSED OR PARTIALLY COVERED GLANS (erect intact, semi intact, partial, or circumcised).
          const preSulcus =
            1 -
            0.078 *
              smooth(0.48, glansStartS - 0.02, sEff) *
              (1 - smooth(glansStartS, glansStartS + 0.06, sEff));
          const sul = (sEff - glansStartS) / 0.022;
          const sulcus = Math.exp(-(sul * sul));
          const sulcusDip = 1 - (0.128 + 0.042 * engorge) * sulcus * (0.72 + 0.28 * sp);
          const fn = (sp + 1) / 0.34;
          const frenulumNotch = Math.exp(-(fn * fn)) * (1 - Math.abs(cp) * 0.45);
          // Asymmetric overhanging corona ridge: steeper proximal cliff behind the crown, sleeker taper distally.
          const corW = sEff < coronaCenter ? 0.024 : 0.038;
          const cor = (sEff - coronaCenter) / corW;
          const corona = Math.exp(-(cor * cor)) * (0.98 + 0.28 * sp) * (1 - 0.65 * frenulumNotch);
          const coronaFlare = 1 + (0.105 + 0.075 * engorge) * pSpec.glansFlare * corona;
          // Distinct ventral frenulum cord flanked by twin shallow para-frenular fossae.
          const fc = (sEff - (glansStartS + 0.024)) / 0.044;
          const frenCordCenter =
            Math.exp(-((cp / 0.14) ** 2)) * Math.exp(-(((sp + 1) / 0.28) ** 2));
          const frenFossae =
            Math.exp(-(((Math.abs(cp) - 0.26) / 0.12) ** 2)) *
            Math.exp(-(((sp + 1) / 0.32) ** 2)) *
            Math.exp(-(((sEff - (glansStartS + 0.014)) / 0.028) ** 2));
          const frenulumCord =
            baseR *
            ((isCircumcised ? 0.048 : 0.095) * frenCordCenter * Math.exp(-(fc * fc)) -
              0.032 * frenFossae);

          // Smooth glans dome profile closing cleanly at sEff = 1 with well-conditioned distal cap ring.
          const glansT = clamp((sEff - (coronaCenter - 0.01)) / (1 - (coronaCenter - 0.01)), 0, 1);
          const glansDome = glansT <= 0 ? 1 : Math.sqrt(Math.max(0.0025, 1 - glansT ** 2.25));

          // Partial foreskin rolled cuff covering lower portion of glans (intact semi or partial relaxed).
          let cuffBump = 0;
          let cuffMask = 0;
          if (hasCuff) {
            const cd = (sEff - cuffPos) / 0.034;
            const cuff = Math.exp(-(cd * cd));
            cuffBump =
              baseR *
              0.145 *
              cuff *
              (0.84 + 0.12 * Math.sin(phi * 5 + veinPhase) + 0.06 * Math.cos(phi * 9 - veinPhase));
            cuffMask = smooth(cuffPos + 0.028, cuffPos - 0.02, sEff);
            const ca = (sEff - (cuffPos + 0.028)) / 0.016;
            sulcusAo = Math.min(sulcusAo, 1 - 0.44 * Math.exp(-(ca * ca)));
          }

          // Retracted intact foreskin bunched in 3-4 soft elastic collar folds behind the sulcus (erect intact).
          let foldBump = 0;
          if (hasRetractedFolds) {
            const foldZone =
              smooth(glansStartS - 0.23, glansStartS - 0.12, sEff) *
              (1 - smooth(glansStartS - 0.028, glansStartS + 0.004, sEff));
            if (foldZone > 0) {
              const ventralExtra = 1 + 0.38 * smooth(-0.2, -0.95, sp);
              const wavePhase =
                (sEff - glansStartS) * 128 +
                0.65 * Math.sin(phi * 3 + veinPhase) +
                0.3 * Math.cos(phi * 5 - veinPhase);
              const waves = 0.52 + 0.36 * Math.sin(wavePhase) + 0.12 * Math.cos(wavePhase * 1.9);
              foldBump =
                baseR * (0.082 + 0.052 * pSpec.prepuceDetail) * foldZone * ventralExtra * waves;
              rugaeMask = clamp(rugaeMask + foldZone * 0.68, 0, 1);
              sulcusAo = Math.min(sulcusAo, 1 - 0.24 * foldZone * (1 - waves));
            }
          }

          // Circumcision scar ring + subtle two-tone inner mucosal cuff (circumcised builds).
          if (isCircumcised) {
            const scarWobble = 0.005 * Math.sin(phi * 3 + veinPhase) + 0.003 * Math.cos(phi * 5);
            const sd = (sEff - (scarS + scarWobble)) / 0.011;
            const scar = Math.exp(-(sd * sd));
            scarLine = scar;
            foldBump -= baseR * 0.014 * scar;
          }

          rad =
            baseR * rootFillet * preSulcus * sulcusDip * coronaFlare * glansDome * cavernosa +
            (spongiosum +
              rapheBump +
              coldRipple +
              veinHeight +
              frenulumCord +
              cuffBump +
              foldBump) *
              (glansT < 0.1 ? 1 : glansDome);

          // Sculpted vertical elliptical urethral meatus slit framed by paired subtly raised meatal lips,
          // evaluated directly in normalized distal-tip coordinates (uTip, vTip) across the sampled tip rings.
          if (meatusEnv > 0 || meatusLipEnv > 0) {
            const uTip = glansDome * cp;
            const vTip = glansDome * sp;
            const mc = uTip / 0.095;
            const ms = (vTip + 0.06) / 0.24;
            const slitMask = Math.exp(-(mc * mc + ms * ms));
            const slit = meatusEnv * slitMask;
            const mlip = (Math.abs(uTip) - 0.145) / 0.075;
            const lips = meatusLipEnv * Math.exp(-(mlip * mlip + ms * ms));
            axialShift = lips - slit;
            sulcusAo = Math.min(sulcusAo, 1 - 0.36 * smooth(0.88, 0.97, s) * slitMask);
          } else {
            axialShift = 0;
          }

          glansMask = smooth(glansStartS + 0.004, glansStartS + 0.05, sEff) * (1 - cuffMask);
          const innerRemnant = isCircumcised
            ? smooth(scarS - 0.01, scarS + 0.04, sEff) * (1 - glansMask) * 0.28
            : 0;
          const mw = cp / 0.32;
          const meatusWet = meatusWetEnv > 0 ? meatusWetEnv * Math.exp(-(mw * mw)) : 0;
          mucosaMask = clamp(
            glansMask * (isCircumcised ? 0.24 + 0.14 * engorge : 0.42 + 0.18 * engorge) +
              innerRemnant +
              meatusWet,
            0,
            1,
          );
          rugaeMask *= 1 - glansMask;
          sulcusAo = Math.min(
            sulcusAo,
            1 - (0.38 + 0.14 * engorge) * sulcus * (1 - cuffMask) - 0.18 * frenFossae,
          );
        }

        if (rad > maxR) maxR = rad;

        const px = c[0] + rad * (cp * U[0] + sp * V[0]) + axialShift * T[0];
        const py = c[1] + rad * (cp * U[1] + sp * V[1]) + axialShift * T[1];
        const pz = c[2] + rad * (cp * U[2] + sp * V[2]) + axialShift * T[2];

        // Pigment mask: outer shaft carries phenotype intimate hyperpigmentation;
        // circumcised inner cuff & glans transition smoothly to rosier/plum vascular mucosa.
        const innerLighten = isCircumcised ? smooth(scarS, scarS + 0.05, sEff) * 0.32 : 0;
        const rs0 = (sp + 1) / 0.14;
        const rc0 = cp / 0.16;
        const rapheLine = Math.exp(-(rs0 * rs0 + rc0 * rc0)) * (1 - glansMask) * 0.26;
        const pigment = clamp(
          mix(0.68 - innerLighten, 0.24, glansMask) * pigBase + rapheLine + (1 - sulcusAo) * 0.2,
          0,
          1,
        );

        const ventralAo = 1 - ventralEnv * smooth(-0.15, -0.85, sp);
        const openness = clamp(Math.min(rootAo, ventralAo) * sulcusAo, 0.14, 1);

        // Seamless UV for intimate.avif: whole repeat count (2) around closed ring with duplicated closure seam.
        writeVert(
          rowBase + k,
          px,
          py,
          pz,
          sUFrac[k]! * 2,
          vCoord,
          glansMask,
          pigment,
          rugaeMask,
          openness,
          veinMask * veinToneGain,
          mucosaMask,
          engorge,
          scarLine,
        );
      }
      const s4 = r * 4;
      const minClear = maxR + 0.0014;
      sampleBuf[s4] = c[0];
      sampleBuf[s4 + 1] = c[1];
      sampleBuf[s4 + 2] = c[2];
      sampleBuf[s4 + 3] = minClear;
      if (c[1] - minClear < sampleMinY) sampleMinY = c[1] - minClear;
      if (c[1] + minClear > sampleMaxY) sampleMaxY = c[1] + minClear;
    }

    // Shaft embedded root cap & distal tip cap (planar polar UVs centered at 0.5, 0.5).
    writeCapRim(pos, rest, uv, anat, anat2, 0, shaftTube.backRim, SHAFT_SEGS, SHAFT_RING, -1);
    writeCapRim(
      pos,
      rest,
      uv,
      anat,
      anat2,
      (SHAFT_RINGS - 1) * shaftStride,
      shaftTube.tipRim,
      SHAFT_SEGS,
      SHAFT_RING,
      1,
    );
    const c0 = centers[0]!;
    const T0 = frames[0]!.T;
    writeVert(
      shaftTube.backPole,
      c0[0] - 0.004 * T0[0],
      c0[1] - 0.004 * T0[1],
      c0[2] - 0.004 * T0[2],
      0.5,
      0.5,
      0,
      0.2,
      0,
      0.18,
      0,
      0,
      engorge,
      0,
    );
    const cEnd = centers[SHAFT_RINGS - 1]!;
    const TEnd = frames[SHAFT_RINGS - 1]!.T;
    const tipInset = isHooded ? 0.006 * bodyScale : 0.0014 * bodyScale;
    writeVert(
      shaftTube.tipPole,
      cEnd[0] - tipInset * TEnd[0],
      cEnd[1] - tipInset * TEnd[1],
      cEnd[2] - tipInset * TEnd[2],
      0.5,
      0.5,
      isHooded ? 0 : 1,
      isHooded ? 0.55 : 0.34,
      0,
      isHooded ? 0.18 : 0.78,
      0,
      isHooded ? 0.8 : 0.9,
      engorge,
      0,
    );

    // ---- SCROTUM (DARTOS & CREMASTERIC STATE KINEMATICS) ----
    const forwardShift = smooth(0.028, 0.012, thighHalf) * 0.012;
    const topZ = mix(perineum[2], scrotalFront[2], 0.62) + forwardShift + 0.002 * engorge;
    // Tuck upper penoscrotal attachment cleanly inside the pubic/shaft underside with a steep continuous neck
    // (zero upward-facing flat roof shelf and zero pale unpigmented upper band catching overhead light).
    const topY = mix(scrotalFront[1] + 0.016, pubicRoot[1] + 0.014, engorge * 0.85) + 0.003 * cold;
    const drop = 0.06 * bodyScale * pSpec.scrotumHang * (1 - 0.28 * cold - 0.12 * engorge);
    const halfX = Math.min(
      0.0285 * bodyScale * (0.88 + 0.22 * pSpec.scrotumHang) * (1 - 0.1 * cold),
      thighHalf * 0.98 + 0.008,
    );
    const halfZ = 0.0245 * bodyScale * (0.88 + 0.22 * pSpec.scrotumHang) * (1 - 0.06 * cold);
    // Unsigned drop magnitude; pSpec.leftLower (+1 left / -1 right) selects solely which side hangs lower.
    const asymDrop = 0.0045 * bodyScale * (1 - 0.45 * dartos);
    const rugaeAmp = (0.00038 + 0.00055 * cold + 0.00018 * engorge) * bodyScale;
    const { cos: scCos, sin: scSin, phi: scPhi, uFrac: scUFrac } = SCROT_RING;
    const cradleBaseGain = 1 - smooth(0.55, 0.92, engorge);
    const thighAoGain = 0.35 * smooth(0.035, 0.014, thighHalf);
    const scrotVScale = 1.45 + 0.55 * cold;
    const scrotArousal = engorge * 0.22;

    for (let r = 0; r < SCROT_RINGS; r++) {
      const v = r / (SCROT_RINGS - 1);
      // Steep vertical scrotal neck rising cleanly into the underside of the shaft/pelvis (no horizontal shelf).
      const neckInward = mix(0.72, 1.0, smooth(0, 0.48, v));
      const cap = v < 0.68 ? 1 : Math.sqrt(Math.max(0.0025, 1 - ((v - 0.68) / 0.32) ** 2.1));
      const fullness = (0.76 + 0.28 * smooth(0.22, 0.68, v)) * neckInward * cap;
      const baseY = topY - drop * v ** 1.05;
      const centerZ = mix(
        topZ - 0.009 * (1 - smooth(0, 0.34, v)),
        Math.max(perineum[2] + 0.02, topZ + 0.009 + 0.004 * engorge),
        smooth(0.18, 0.85, v),
      );
      const lobeGain = (0.125 + 0.035 * engorge) * smooth(0.24, 0.76, v);
      const cordEnv = smooth(0.14, 0.32, v) * (1 - smooth(0.45, 0.68, v));
      const rugaeEnv = rugaeAmp * 1.18 * smooth(0.15, 0.34, v) * (1 - smooth(0.88, 1, v));
      const rapheEnv = smooth(0.18, 0.42, v);
      const asymEnv = -asymDrop * smooth(0.32, 0.88, v) * (1 - 0.65 * smooth(0.88, 1, v));
      const cradleWeight = cradleBaseGain * (1 - smooth(0.58, 0.8, v));
      const pigEnv = mix(0.62, 1.0, smooth(0, 0.26, v));
      const rugae = clamp((0.68 + 0.5 * cold + 0.12 * engorge) * smooth(0.1, 0.26, v), 0, 1.2);
      const foldAo = 1 - 0.84 * (1 - smooth(0.06, 0.34, v));
      const cradleSpEnv = (1 - smooth(0.22, 0.58, v)) * (0.48 - 0.26 * engorge);
      const vCoord = v * scrotVScale;
      const baseRx = halfX * fullness;
      const baseRz = halfZ * fullness;
      const vFreq1 = v * (44 + 20 * cold);
      const vFreq2 = v * (82 + 28 * cold);
      const vFreq3 = v * (132 + 34 * cold);
      const vPhase3 = v * 9;
      const rowBase = shaftVerts + r * scrotStride;

      for (let k = 0; k <= SCROT_SEGS; k++) {
        const phi = scPhi[k]!;
        const cp = scCos[k]!; // +1 left (+x), -1 right (-x)
        const sp = scSin[k]!; // +1 anterior (+z), -1 posterior (-z)

        // Distinct dual ovoid testes lobes separated by a central median septum valley + upper spermatic cord fullness.
        const septumFurrow = Math.exp(-((cp / 0.2) ** 2)) * 0.085 * smooth(0.32, 0.76, v);
        const cordFull = cordEnv * 0.055 * smooth(0.25, 0.85, Math.abs(cp)) * smooth(0.3, -0.7, sp);
        const lobe = 1 + lobeGain * (cp * cp - 0.42) + cordFull;
        // Multi-scale domain-warped organic dartos rugae (fine crisp crinkles on 104x96 mesh, never lathe bands).
        let rugaeWave = 0;
        if (rugaeEnv > 0) {
          const phaseWarp =
            2.8 * Math.sin(phi * 2 + veinPhase) +
            2.1 * Math.cos(phi * 3 - veinPhase * 0.7) +
            1.45 * Math.sin(phi * 5 + vPhase3) +
            0.85 * Math.cos(phi * 8 - vPhase3 * 0.7);
          rugaeWave =
            (Math.sin(vFreq1 + phaseWarp) * 0.48 +
              Math.sin(vFreq2 - phaseWarp * 1.45) * 0.34 +
              Math.cos(vFreq3 + phaseWarp * 1.9 + phi * 4) * 0.18) *
            rugaeEnv;
        }
        // Distinct midline median raphe ridge sitting neatly inside the central septum furrow.
        const cp12 = cp * 12;
        const raphe = rapheEnv > 0 ? Math.exp(-(cp12 * cp12)) * rapheEnv : 0;
        const rapheBump = raphe * 0.00062 * bodyScale;

        const rx = baseRx * lobe + rugaeWave;
        const rz = baseRz * (sp < 0 ? 0.94 : 1.03) * (1 - septumFurrow) + rugaeWave + rapheBump;
        const asymY = asymEnv * smooth(-0.25, 0.55, cp * pSpec.leftLower);

        const px = pubicRoot[0] + cp * rx;
        const py = baseY + asymY;
        let pz = centerZ + sp * rz;

        // Only cradle behind the hanging flaccid/semi shaft (when erect the shaft lifts cleanly above the scrotum).
        // Push solely along -z and fade cleanly above the bottom cap so vertical ring ordering never folds or crosses.
        let shaftContact = 0;
        if (sp > 0.05 && cradleWeight > 0.01 && py >= sampleMinY && py <= sampleMaxY) {
          let maxPush = 0;
          for (let sr = 0; sr < SHAFT_RINGS; sr++) {
            const s4 = sr * 4;
            const minClear = sampleBuf[s4 + 3]!;
            const dy = py - sampleBuf[s4 + 1]!;
            if (dy >= minClear || dy <= -minClear) continue;
            const dx = px - sampleBuf[s4]!;
            if (dx >= minClear || dx <= -minClear) continue;
            const dz = pz - sampleBuf[s4 + 2]!;
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 < minClear * minClear && d2 > 1e-10) {
              const push = (minClear - Math.sqrt(d2)) * cradleWeight;
              if (push > maxPush) maxPush = push;
            }
          }
          const safePush = Math.min(maxPush, Math.max(0, sp * rz * 0.65));
          pz -= safePush;
          shaftContact = clamp(safePush / 0.005, 0, 1);
        }

        const pigment = (0.8 + 0.2 * raphe) * pigEnv;
        const cradleAo = 1 - 0.55 * Math.max(shaftContact, smooth(0.35, 0.95, sp) * cradleSpEnv);
        const thighAo = 1 - thighAoGain * (cp * cp);
        const openness = clamp(Math.min(foldAo, cradleAo) * thighAo, 0.14, 0.96);

        writeVert(
          rowBase + k,
          px,
          py,
          pz,
          scUFrac[k]! * 2,
          vCoord,
          0,
          pigment,
          rugae,
          openness,
          0,
          0,
          scrotArousal,
          0,
        );
      }
    }

    // Scrotum top & bottom watertight pole caps (planar polar UVs).
    writeCapRim(
      pos,
      rest,
      uv,
      anat,
      anat2,
      shaftVerts,
      scrotTube.backRim,
      SCROT_SEGS,
      SCROT_RING,
      -1,
    );
    writeCapRim(
      pos,
      rest,
      uv,
      anat,
      anat2,
      shaftVerts + (SCROT_RINGS - 1) * scrotStride,
      scrotTube.tipRim,
      SCROT_SEGS,
      SCROT_RING,
      1,
    );
    writeVert(
      scrotTube.backPole,
      pubicRoot[0],
      topY + 0.003,
      topZ,
      0.5,
      0.5,
      0,
      0.28,
      0,
      0.16,
      0,
      0,
      0,
      0,
    );
    writeVert(
      scrotTube.tipPole,
      pubicRoot[0] + 0.0015 * bodyScale * pSpec.leftLower,
      topY - drop - 0.4 * asymDrop - 0.0025 * bodyScale,
      topZ + 0.005,
      0.5,
      0.5,
      0,
      0.88,
      0.85,
      0.72,
      0,
      0,
      0,
      0,
    );

    posAttr.needsUpdate = true;
    restAttr.needsUpdate = true;
    uvAttr.needsUpdate = true;
    anatAttr.needsUpdate = true;
    anat2Attr.needsUpdate = true;
    geometry.computeVertexNormals();
    const normArr = geometry.getAttribute("normal").array as Float32Array;
    stitchNormalGroups(normArr, normalGroups);
    geometry.getAttribute("normal").needsUpdate = true;
    computeMeshTangents(pos, uv, 2, 0, normArr, idx, tangent, bodySeams, tangentScratch);
    tangentAttr.needsUpdate = true;
  };

  update(initialState);

  const shown = new THREE.Mesh(geometry, material);
  shown.receiveShadow = true;
  shown.frustumCulled = false;

  const dark = new THREE.MeshBasicNodeMaterial();
  const caster = new THREE.Mesh(casterGeo, dark);
  caster.castShadow = true;
  caster.frustumCulled = false;
  return { shown, caster, update };
}

/** Landmarks shared by the fitted outer skin and all the folds. */
interface FemaleAnchor {
  /** Distinct limit points from the anterior commissure (or lower mons) to the perineum. */
  spine: readonly Vec[];
  /** Matching canonical template spine waypoints for seamless rest-space alignment at the body join. */
  templateSpine: readonly Vec[];
  /** Normalized cumulative arc-length parameter for each spine vertex in [0, 1]. */
  spineU: readonly number[];
  /** Smooth unit tangents at each spine landmark for C1 Hermite evaluation. */
  spineT: readonly Vec[];
  /** Smooth unit tangents along the canonical template spine. */
  templateSpineT: readonly Vec[];
  midX: number;
  thighHalf: number;
  clearance: readonly [number, number];
  bodyScale: number;
  phase: number;
}

/** Evaluate the cubic Hermite pelvic midline at t in [0, 1]. */
export function evalSpine(
  spine: readonly Vec[],
  spineU: readonly number[],
  spineT: readonly Vec[],
  t: number,
): Vec {
  const n = spine.length - 1;
  const tc = clamp(t, 0, 1);
  let i = 0;
  while (i < n - 1 && spineU[i + 1]! < tc) i++;
  const u0 = spineU[i]!;
  const u1 = spineU[i + 1]!;
  const u = u1 > u0 ? clamp((tc - u0) / (u1 - u0), 0, 1) : 0;
  const a = spine[i]!;
  const b = spine[i + 1]!;
  const ta = spineT[i]!;
  const tb = spineT[i + 1]!;
  const segLen = long(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const u2 = u * u;
  const u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;
  return [
    h00 * a[0] + h10 * segLen * ta[0] + h01 * b[0] + h11 * segLen * tb[0],
    h00 * a[1] + h10 * segLen * ta[1] + h01 * b[1] + h11 * segLen * tb[1],
    h00 * a[2] + h10 * segLen * ta[2] + h01 * b[2] + h11 * segLen * tb[2],
  ];
}

export function measureFemalePelvis(
  model: BodyModel,
  skin: Float32Array,
  spec: FigureSpec,
): FemaleAnchor {
  const waypoints: [number, number, number][] = [
    [0, 0.815, 0.126],
    [0, 0.797, 0.114],
    [0, 0.792, 0.109],
    [0, 0.785, 0.101],
    [0, 0.779, 0.091],
    [0, 0.774, 0.079],
    [0, 0.77, 0.065],
    [0, 0.768, 0.05],
    [0, 0.77, 0.036],
  ];
  const raw = waypoints.map(([x, y, z]) => nearestLimit(model, skin, x, y, z));
  const midX = raw.reduce((s, p) => s + p[0], 0) / raw.length;
  // Deduplicate consecutive identical control vertices so no spine segment ever collapses to zero length.
  const spine: Vec[] = [];
  const templateSpine: Vec[] = [];
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i]!;
    const pt: Vec = [midX, p[1], p[2]];
    const prev = spine[spine.length - 1];
    if (!prev || Math.hypot(pt[1] - prev[1], pt[2] - prev[2]) > 1e-4) {
      spine.push(pt);
      const wp = waypoints[i]!;
      templateSpine.push([0, wp[1], wp[2]]);
    }
  }
  const cum: number[] = [0];
  for (let i = 1; i < spine.length; i++) {
    const a = spine[i - 1]!;
    const b = spine[i]!;
    cum.push(cum[i - 1]! + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
  }
  const totalLen = cum[cum.length - 1] || 1;
  const spineU = cum.map((d) => d / totalLen);
  const spineT: Vec[] = spine.map((_, k) => {
    const a = spine[Math.max(0, k - 1)]!;
    const b = spine[Math.min(spine.length - 1, k + 1)]!;
    return unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
  });
  const templateSpineT: Vec[] = templateSpine.map((_, k) => {
    const a = templateSpine[Math.max(0, k - 1)]!;
    const b = templateSpine[Math.min(templateSpine.length - 1, k + 1)]!;
    return unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
  });

  const topY = spine[0]![1];
  const lowY = Math.min(...spine.map((p) => p[1]));
  const backZ = spine[spine.length - 1]![2];
  const clearanceAt = (side: 1 | -1) =>
    measureThighHalf(model, skin, midX, topY, lowY - 0.04, backZ, spine[0]![2] + 0.008, side);
  const clearance = [clearanceAt(1), clearanceAt(-1)] as const;
  const next = random(spec.seed ^ 0x91e4c2a1);
  return {
    spine,
    templateSpine,
    spineU,
    spineT,
    templateSpineT,
    midX,
    thighHalf: Math.min(...clearance),
    clearance,
    bodyScale: clamp(spec.height / 168, 0.86, 1.16),
    phase: next() * Math.PI * 2,
  };
}

/** All silhouettes use the same connectivity. Only the UV seams and the
 * planar caps need separate vertex records. No fitted data lives here. */
export function pelvicLayout(rings: number, segments: number, center: number, floor: number) {
  const seams: [number, number][] = [];
  const groups: number[][] = [];
  const indices: number[] = [];
  const tube = pushSeamedTube(indices, seams, groups, 0, rings, segments);
  // Split UVs at the two roots. The folded lining can span many times
  // the length of the adjacent cell on the exterior. Only the outside
  // quads use the copies. Positions and normals remain continuous.
  const firstCopy = tubeVertCount(rings, segments);
  const splits: [number, number, number][] = [];
  for (const side of [-1, 1]) {
    const column = center + side * floor;
    const quad = side < 0 ? column - 1 : column;
    for (let r = 0; r < rings; r++) {
      const source = r * tube.stride + column;
      const copy = firstCopy + splits.length;
      splits.push([source, copy, source + side]);
      if (r === 0 || r === rings - 1) groups.find((g) => g[0] === source)!.push(copy);
      else groups.push([source, copy]);
      if (r === rings - 1) break;
      const offset = (r * segments + quad) * 6;
      for (let i = offset; i < offset + 6; i++) {
        if (indices[i] === source) indices[i] = copy;
        if (indices[i] === source + tube.stride) indices[i] = copy + 1;
      }
    }
  }
  const coarse: number[] = [];
  pushSeamedTubeShadow(coarse, 0, rings, segments);
  return {
    tube,
    count: firstCopy + splits.length,
    splits,
    groups,
    seams,
    ring: ringTable(segments),
    faces: Uint32Array.from(indices),
    shadowFaces: Uint32Array.from(coarse),
  };
}

/** Separate GPU resources per figure, sharing live positions with its caster. */
export function pelvicShell(
  layout: ReturnType<typeof pelvicLayout>,
  clay: boolean,
  splitU?: readonly [left: number, right: number],
) {
  const { tube, groups, seams, ring, faces, shadowFaces, splits, count } = layout;
  const { rings, segs: segments } = tube;
  const points = new Float32Array(count * 3);
  const position = new THREE.BufferAttribute(points, 3);
  const geometry = new THREE.BufferGeometry();
  const shadow = new THREE.BufferGeometry();
  geometry.setIndex(new THREE.BufferAttribute(faces, 1));
  geometry.setAttribute("position", position);
  shadow.setIndex(new THREE.BufferAttribute(shadowFaces, 1));
  shadow.setAttribute("position", position);

  const attribute = (name: string, size: number) => {
    const attr = new THREE.BufferAttribute(new Float32Array(count * size), size);
    geometry.setAttribute(name, attr);
    return attr;
  };
  const maps = clay
    ? undefined
    : {
        rest: attribute("rest", 4),
        uv: attribute("uv", 2),
        anat: attribute("anat", 4),
        anat2: attribute("anat2", 4),
        tangent: attribute("tangent", 4),
      };
  const scratch = maps && {
    tanU: new Float32Array(count * 3),
    tanV: new Float32Array(count * 3),
  };
  const cap = (row: number, rim: number, pole: number, side: 1 | -1) => {
    const start = row * tube.stride;
    let x = 0,
      y = 0,
      z = 0;
    for (let k = 0; k < segments; k++) {
      const i = start + k;
      x += position.getX(i);
      y += position.getY(i);
      z += position.getZ(i);
      if (!maps) position.copyAt(rim + k, position, i);
    }
    position.setXYZ(pole, x / segments, y / segments, z / segments);
    if (!maps) return;
    writeCapRim(
      points,
      maps.rest.array as Float32Array,
      maps.uv.array as Float32Array,
      maps.anat.array as Float32Array,
      maps.anat2.array as Float32Array,
      start,
      rim,
      segments,
      ring,
      side,
    );
    maps.uv.setXY(pole, 0.5, 0.5);
    for (const attr of [maps.rest, maps.anat, maps.anat2]) attr.copyAt(pole, attr, start);
  };
  function finish() {
    cap(0, tube.backRim, tube.backPole, -1);
    cap(rings - 1, tube.tipRim, tube.tipPole, 1);
    for (const [source, copy, exterior] of splits) {
      position.copyAt(copy, position, source);
      if (maps) {
        maps.rest.copyAt(copy, maps.rest, source);
        maps.anat.copyAt(copy, maps.anat, source);
        maps.anat2.copyAt(copy, maps.anat2, source);
        const copyU = splitU ? (exterior < source ? splitU[0] : splitU[1]) : maps.uv.getX(source);
        maps.uv.setXY(copy, copyU, maps.uv.getY(exterior));
      }
    }
    position.needsUpdate = true;
    geometry.computeVertexNormals();
    const normals = geometry.getAttribute("normal").array as Float32Array;
    stitchNormalGroups(normals, groups);
    if (!maps) return;
    computeMeshTangents(
      points,
      maps.uv.array as Float32Array,
      2,
      0,
      normals,
      faces,
      maps.tangent.array as Float32Array,
      seams,
      scratch,
    );
    for (const attr of Object.values(maps)) attr.needsUpdate = true;
  }
  return { geometry, shadow, position, maps, finish };
}

import type { FigureSpec, FigureState } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { random } from "../body/face.ts";
import { type BodyModel, clamp, long, mix, smooth } from "../body/model.ts";
import { PelvicTissue } from "../sim/pelvic.ts";
import { computeMeshTangents, limitVertex, type TangentScratch, type Vec } from "./nipples.ts";

/*
 * High-poly sculpted external pelvic anatomy for both male and female bodies,
 * anchored to each individual's exact Catmull-Clark posed pelvic landmarks and
 * inner-thigh clearance. Both rigs update their GPU geometry buffers in place
 * in a few milliseconds when switching live physiological states (relaxed,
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

/* ============================================================================
 * FEMALE INTERNAL-CLEFT PELVIC ANATOMY (MINORA PETALS + CLITORAL HOOD/GLANS + VESTIBULE)
 * Outer mons pubis & labia majora are sculpted seamlessly into the main body mesh
 * (surface.ts); this high-poly rig nestles strictly inside the recessed vertical
 * pudendal cleft (y <= 0.793, z = 0.104..0.028) so there is zero outer skin seam.
 * ============================================================================ */

interface FemaleAnchor {
  /** Strictly distinct Catmull-Clark midline landmarks from anterior commissure (t=0) to fourchette (t=1). */
  spine: readonly Vec[];
  /** Normalized cumulative arc-length parameter for each spine vertex in [0, 1]. */
  spineU: readonly number[];
  /** Smooth unit tangents at each spine landmark for C1 Hermite evaluation. */
  spineT: readonly Vec[];
  midX: number;
  thighHalf: number;
  clearance: readonly [number, number];
  bodyScale: number;
  phase: number;
}

/** Evaluates a C1-continuous cubic Hermite pelvic midline position and unit tangent at t in [0, 1]. */
function evalSpine(
  spine: readonly Vec[],
  spineU: readonly number[],
  spineT: readonly Vec[],
  t: number,
): { p: Vec; T: Vec } {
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
  const p: Vec = [
    h00 * a[0] + h10 * segLen * ta[0] + h01 * b[0] + h11 * segLen * tb[0],
    h00 * a[1] + h10 * segLen * ta[1] + h01 * b[1] + h11 * segLen * tb[1],
    h00 * a[2] + h10 * segLen * ta[2] + h01 * b[2] + h11 * segLen * tb[2],
  ];
  const dh00 = 6 * u2 - 6 * u;
  const dh10 = 3 * u2 - 4 * u + 1;
  const dh01 = -6 * u2 + 6 * u;
  const dh11 = 3 * u2 - 2 * u;
  const T = unit([
    dh00 * a[0] + dh10 * segLen * ta[0] + dh01 * b[0] + dh11 * segLen * tb[0],
    dh00 * a[1] + dh10 * segLen * ta[1] + dh01 * b[1] + dh11 * segLen * tb[1],
    dh00 * a[2] + dh10 * segLen * ta[2] + dh01 * b[2] + dh11 * segLen * tb[2],
  ]);
  return { p, T };
}

function measureFemalePelvis(model: BodyModel, skin: Float32Array, spec: FigureSpec): FemaleAnchor {
  // True inferior pelvic cleft midline (starts below mons at anterior commissure, curving underneath to perineum).
  const waypoints: readonly [number, number, number][] = [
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
  for (const p of raw) {
    const pt: Vec = [midX, p[1], p[2]];
    const prev = spine[spine.length - 1];
    if (!prev || Math.hypot(pt[1] - prev[1], pt[2] - prev[2]) > 1e-4) {
      spine.push(pt);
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

  const topY = spine[0]![1];
  const lowY = Math.min(...spine.map((p) => p[1]));
  const backZ = spine[spine.length - 1]![2];
  const clearanceAt = (side: 1 | -1) =>
    measureThighHalf(model, skin, midX, topY, lowY - 0.04, backZ, spine[0]![2] + 0.008, side);
  const clearance = [clearanceAt(1), clearanceAt(-1)] as const;
  const next = random(spec.seed ^ 0x91e4c2a1);
  return {
    spine,
    spineU,
    spineT,
    midX,
    thighHalf: Math.min(...clearance),
    clearance,
    bodyScale: clamp(spec.height / 168, 0.86, 1.16),
    phase: next() * Math.PI * 2,
  };
}

export const MIN_RINGS = 145;
export const MIN_SEGS = 80;
export const HOOD_RINGS = 72;
export const HOOD_SEGS = 48;
export const CLIT_RINGS = 48;
export const CLIT_SEGS = 40;
export const VEST_RINGS = 193;
export const VEST_SEGS = 144;
const MIN_RING = ringTable(MIN_SEGS);
const HOOD_RING = ringTable(HOOD_SEGS);
const CLIT_RING = ringTable(CLIT_SEGS);
// Concentrate samples on the steep inner and outer walls while preserving
// exact seam duplication and the cap's circular UV chart.
const VEST_RING = ringTable(VEST_SEGS);
const VEST_ANGLES = VEST_RING.phi.map((phi) => phi + 0.3 * Math.sin(2 * phi));
const VEST_COS = VEST_ANGLES.map(Math.cos);
const VEST_SIN = VEST_ANGLES.map(Math.sin);

/** Precomputed beta-like envelope peaking at `peak` (in `[0.22, 0.75]`). */
function makeSkewEnv(peak: number): (s: number) => number {
  const p = clamp(peak, 0.22, 0.75);
  const total = 2.6;
  const a = p * total;
  const b = (1 - p) * total;
  const invPeak = 1 / Math.max(p ** a * (1 - p) ** b, 1e-6);
  return (s: number): number => {
    const sc = clamp(s, 0, 1);
    if (sc <= 0 || sc >= 1) return 0;
    return sc ** a * (1 - sc) ** b * invPeak;
  };
}

/**
 * Builds watertight high-poly sculpted female internal-cleft anatomy across all 8 distinct
 * vulva/labia archetypes (closed, tulip, horseshoe, curtain, butterfly, asymmetric, puffy, open)
 * with continuous variations in petal length, peak locus, lateral wing flare, margin scalloping,
 * thickness, bilateral asymmetry, hood coverage, margin melanin gradient, and vestibule width.
 */
export function createFemalePelvis(
  model: BodyModel,
  skin: Float32Array,
  spec: FigureSpec,
  initialState: FigureState,
  material: THREE.Material,
): PelvisRig {
  const anchor = measureFemalePelvis(model, skin, spec);
  const opening = new THREE.Matrix4();
  const vSpec = spec.intimate.vulva;

  const minStride = MIN_SEGS + 1;
  const hoodStride = HOOD_SEGS + 1;
  const clitStride = CLIT_SEGS + 1;
  const vestStride = VEST_SEGS + 1;

  const minVerts = tubeVertCount(MIN_RINGS, MIN_SEGS);
  const hoodVerts = tubeVertCount(HOOD_RINGS, HOOD_SEGS);
  const clitVerts = tubeVertCount(CLIT_RINGS, CLIT_SEGS);
  const vestVerts = tubeVertCount(VEST_RINGS, VEST_SEGS);

  const offMinL = 0;
  const offMinR = offMinL + minVerts;
  const offHood = offMinR + minVerts;
  const offClit = offHood + hoodVerts;
  const offVest = offClit + clitVerts;
  const totalVerts = offVest + vestVerts;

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
  const idx: number[] = [];
  const shadowIdx: number[] = [];
  const bodySeams: [number, number][] = [];
  const normalGroups: number[][] = [];

  const minLTube = pushSeamedTube(idx, bodySeams, normalGroups, offMinL, MIN_RINGS, MIN_SEGS);
  const minRTube = pushSeamedTube(idx, bodySeams, normalGroups, offMinR, MIN_RINGS, MIN_SEGS);
  const hoodTube = pushSeamedTube(idx, bodySeams, normalGroups, offHood, HOOD_RINGS, HOOD_SEGS);
  const clitTube = pushSeamedTube(idx, bodySeams, normalGroups, offClit, CLIT_RINGS, CLIT_SEGS);
  const vestTube = pushSeamedTube(idx, bodySeams, normalGroups, offVest, VEST_RINGS, VEST_SEGS);
  pushSeamedTubeShadow(shadowIdx, offMinL, MIN_RINGS, MIN_SEGS);
  pushSeamedTubeShadow(shadowIdx, offMinR, MIN_RINGS, MIN_SEGS);
  pushSeamedTubeShadow(shadowIdx, offHood, HOOD_RINGS, HOOD_SEGS);
  pushSeamedTubeShadow(shadowIdx, offClit, CLIT_RINGS, CLIT_SEGS);
  pushSeamedTubeShadow(shadowIdx, offVest, VEST_RINGS, VEST_SEGS);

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

  const refOrigin = anchor.spine[0]!;
  const invScale = 1 / anchor.bodyScale;
  const midXRef = anchor.midX;
  const refY = refOrigin[1];
  const refZ = refOrigin[2];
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
    rest[v4] = (px - midXRef) * invScale;
    rest[v4 + 1] = 0.792 + (py - refY) * invScale;
    rest[v4 + 2] = 0.109 + (pz - refZ) * invScale;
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

  const skewEnv = makeSkewEnv(vSpec.minoraPeak);

  /** Outward pelvic normal along the spine (anteriorly +z/-y, inferiorly -y). */
  const outwardAt = (T: Vec): Vec => {
    // T points from anterior commissure toward posterior perineum (Tz < 0), so T x (+x) points outward (-y/+z).
    return unit(cross(T, [1, 0, 0]));
  };

  const update = (state: FigureState): void => {
    const cold = state === "cold" ? 1 : 0;
    const arousal = state === "aroused" ? 1 : state === "semi" ? 0.48 : 0;
    const { spine, spineU, spineT, midX, thighHalf, bodyScale, phase } = anchor;

    const spread01 = clamp((vSpec.majoraSpread - 0.55) / 0.9, 0, 1);
    const cleftLenShift = (vSpec.cleftLength - 1) * 0.06;
    const isTightSlit = vSpec.shape === "closed" || vSpec.shape === "puffy";
    const maxLat = Math.min((0.0155 + 0.0038 * spread01) * bodyScale, thighHalf * 0.58);
    const partBase = 0.0015 * arousal - 0.0003 * cold + 0.002 * spread01;

    // 1. PAIRED LABIA MINORA PETALS (Left = +1, Right = -1)
    // Tucked barbie/puffy shapes nestle deeper inside the tight outer cushions; prominent
    // butterfly/curtain/asymmetric petals emerge unmistakably past the sculpted cleft.
    const rootDepth = (isTightSlit ? -0.0094 : -0.0074 - 0.0006 * spread01) * bodyScale;
    const edgeRound = mix(0.46, 0.76, clamp((vSpec.minoraThickness - 0.65) / 0.8, 0, 1));
    const minArousal = clamp(0.22 + 0.78 * arousal, 0, 1);
    const { cos: mCos, sin: mSin, uFrac: mUFrac } = MIN_RING;

    for (const [side, tube] of [
      [1, minLTube],
      [-1, minRTube],
    ] as const) {
      const baseOff = tube.base;
      const asymSide = clamp(1 + side * vSpec.asymmetry * 1.25, 0.34, 1.72);
      // Nonlinear scale lift keeps tucked petals neatly hidden while giving prominent curtains,
      // butterflies, and asymmetric wings true anatomical presence and sculptural depth.
      const scaleCurve =
        vSpec.minoraScale < 0.75
          ? 0.0068 * vSpec.minoraScale
          : 0.0051 + 0.0165 * (vSpec.minoraScale - 0.75) ** 0.92;
      const petalHeight = scaleCurve * asymSide * (1 + 0.26 * arousal - 0.06 * cold) * bodyScale;
      const petalThick =
        (0.0011 + 0.00045 * arousal + 0.00024 * vSpec.minoraScale) *
        vSpec.minoraThickness *
        bodyScale;
      const ruffleGain = vSpec.minoraRuffle * clamp(asymSide, 0.4, 1.45);
      const rugaeBaseGain = 0.34 + 0.32 * vSpec.minoraRuffle;

      const minCenters: Vec[] = [];
      const minFrames: { T: Vec; U: Vec; V: Vec }[] = [];
      const tStart = clamp(0.11 - cleftLenShift * 0.4, 0.07, 0.15);
      const tEnd = clamp(0.89 + cleftLenShift * 0.6, 0.83, 0.95);
      for (let r = 0; r < MIN_RINGS; r++) {
        const s = r / (MIN_RINGS - 1);
        const tSpine = mix(tStart, tEnd, s);
        const { p, T } = evalSpine(spine, spineU, spineT, tSpine);
        const out = outwardAt(T);
        const arch = skewEnv(s) ** 0.72;
        const upperSpread = smooth(0.52, 0.08, s) * Math.max(0, vSpec.majoraSpread - 0.98) * 0.003;
        const latBase =
          side *
          Math.min(
            maxLat,
            (0.0012 +
              (0.0022 + 0.0018 * vSpec.minoraFlare + upperSpread) * arch +
              partBase * Math.sin(s * Math.PI)) *
              bodyScale,
          );
        const rootOff = rootDepth + (isTightSlit ? 0.0008 : 0.0016) * arch * bodyScale;
        minCenters.push([p[0] + latBase, p[1] + out[1] * rootOff, p[2] + out[2] * rootOff]);
      }
      for (let r = 0; r < MIN_RINGS; r++) {
        const a = minCenters[Math.max(0, r - 1)]!;
        const c = minCenters[Math.min(MIN_RINGS - 1, r + 1)]!;
        const T = unit([c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
        const out = outwardAt(T);
        const proj = dot(out, T);
        const V = unit([out[0] - proj * T[0], out[1] - proj * T[1], out[2] - proj * T[2]]);
        const U = unit(cross(V, T));
        minFrames.push({ T, U, V });
      }

      for (let r = 0; r < MIN_RINGS; r++) {
        const s = r / (MIN_RINGS - 1);
        const c = minCenters[r]!;
        const { U, V } = minFrames[r]!;
        const env = skewEnv(s);
        const endTaper = Math.sin(s * Math.PI);
        // Small positive floor at embedded endpoints guarantees strictly nonzero cap triangle areas.
        // Multi-octave organic margin scalloping & delicate transverse mucosal crenulations.
        const scallop =
          1 +
          (0.18 * Math.sin(s * 13 + phase + side * 1.4) +
            0.105 * Math.cos(s * 23 - phase * 0.8 + side * 0.7) +
            0.055 * Math.sin(s * 37 + phase * 1.3) +
            0.028 * Math.cos(s * 57 - phase * 1.1 + side * 0.4)) *
            ruffleGain *
            endTaper;
        // Anterior bifurcation ridge curving smoothly into the clitoral frenulum & lateral prepuce.
        const antFrenulum = Math.exp(-(((s - 0.14) / 0.085) ** 2)) * 0.14;
        const profile = Math.hypot(0.08, env ** 0.78 + antFrenulum) * scallop;
        const hPetal = petalHeight * profile;
        const edgeWave =
          (0.00125 * Math.sin(s * 13 + phase * side) +
            0.00058 * Math.cos(s * 23 - phase) +
            0.00028 * Math.sin(s * 37 + phase * 0.6) +
            0.00014 * Math.cos(s * 55 - phase * 0.9)) *
          ruffleGain *
          endTaper *
          bodyScale;
        // Lateral outward wing sweep (+U on left, -U on right) for butterfly/flared wings vs sleek downward curtains.
        const flareOut =
          side * vSpec.minoraFlare * clamp(asymSide, 0.35, 1.45) * 0.0074 * env * bodyScale;
        const maxWingRoom = Math.max(0.001, thighHalf * 0.72 - Math.abs(c[0] - midX));
        const clampedFlare = clamp(flareOut, -maxWingRoom, maxWingRoom);
        const thickBase = petalThick * (0.32 + 0.68 * endTaper);
        const marginEnv = smooth(0.08, 0.82, env);
        const marginGain = (0.28 + 0.58 * vSpec.marginDarkening) * marginEnv;
        const embedScale = 0.003 * bodyScale;
        const vCoord = s * 3.0;
        const rowBase = baseOff + r * minStride;

        for (let k = 0; k <= MIN_SEGS; k++) {
          const cp = mCos[k]!;
          const sp = mSin[k]!; // +1 free scalloped margin, -1 embedded base inside cleft
          const tipFactor = smooth(-0.15, 0.95, sp);
          // Delicate transverse mucosal micro-folds along the outer petal flank.
          const isOuter = smooth(-0.15, 0.65, cp * side);
          const transFold =
            isOuter *
            smooth(0.15, 0.85, tipFactor) *
            endTaper *
            0.00012 *
            (0.45 + 0.55 * vSpec.minoraRuffle) *
            Math.sin(s * 92 + sp * 4.5 + phase) *
            bodyScale;
          // Fuller rounded velvet rim on tulip/puffy petals, finer supple wafer taper on curtains/butterflies.
          const thick = thickBase * (0.4 + 0.6 * (1 - tipFactor * (1 - edgeRound)));
          const ox =
            cp * thick + transFold * side + edgeWave * tipFactor + clampedFlare * tipFactor ** 1.3;
          // A common tangent at the root, even for long, thin folds. Interpolate
          // the derivative from the smaller radius to avoid a local reversal.
          const radius = sp > 0 ? hPetal : embedScale;
          const rootSlope = Math.min(hPetal, embedScale);
          const oy = sp * mix(rootSlope, radius, smooth(0, 0.28, Math.abs(sp)));

          const px = c[0] + ox * U[0] + oy * V[0];
          const py = c[1] + ox * U[1] + oy * V[1];
          const pz = c[2] + ox * U[2] + oy * V[2];

          const isInner = smooth(-0.2, 0.65, -cp * side);
          const marginDark = tipFactor * marginEnv;
          const pigment = clamp(0.18 + tipFactor * marginGain * (1 - 0.35 * isInner), 0, 1);
          const glansLike = clamp(0.32 + 0.52 * isInner + 0.14 * arousal, 0, 1);
          const mucosa = clamp(0.34 + 0.52 * isInner + 0.25 * arousal - 0.22 * marginDark, 0.12, 1);
          const rugae = rugaeBaseGain * (1 - 0.5 * isInner) * (0.65 + 0.35 * tipFactor);
          const baseAo = 1 - 0.66 * (1 - smooth(-0.25, 0.48, sp));
          const openness = clamp(baseAo * (0.72 + 0.28 * tipFactor), 0.14, 0.96);

          writeVert(
            rowBase + k,
            px,
            py,
            pz,
            mUFrac[k]!,
            vCoord,
            glansLike,
            pigment,
            rugae,
            openness,
            0,
            mucosa,
            minArousal,
            0,
          );
        }
      }
      writeCapRim(pos, rest, uv, anat, anat2, baseOff, tube.backRim, MIN_SEGS, MIN_RING, -1);
      writeCapRim(
        pos,
        rest,
        uv,
        anat,
        anat2,
        baseOff + (MIN_RINGS - 1) * minStride,
        tube.tipRim,
        MIN_SEGS,
        MIN_RING,
        1,
      );
      const m0 = minCenters[0]!;
      const mT0 = minFrames[0]!.T;
      const mEnd = minCenters[MIN_RINGS - 1]!;
      const mTEnd = minFrames[MIN_RINGS - 1]!.T;
      writeVert(
        tube.backPole,
        m0[0] - 0.0008 * mT0[0],
        m0[1] - 0.0008 * mT0[1],
        m0[2] - 0.0008 * mT0[2],
        0.5,
        0.5,
        0.4,
        0.35,
        0.2,
        0.22,
        0,
        0.55,
        arousal,
        0,
      );
      writeVert(
        tube.tipPole,
        mEnd[0] + 0.0008 * mTEnd[0],
        mEnd[1] + 0.0008 * mTEnd[1],
        mEnd[2] + 0.0008 * mTEnd[2],
        0.5,
        0.5,
        0.4,
        0.35,
        0.2,
        0.22,
        0,
        0.55,
        arousal,
        0,
      );
    }

    // 2. CLITORAL PREPUCE (HOOD) — smoothly nested cowled fold inside the upper commissure
    // with matte outer labial skin shading (zero detached pale rim) and exact Menger curvature capping.
    const { p: clitBase, T: clitT } = evalSpine(spine, spineU, spineT, 0.2);
    const clitOut = outwardAt(clitT);
    const hoodRetract = 0.016 * arousal + 0.024 * (1 - vSpec.hoodCoverage);
    const hoodArchDepth = (0.06 + 0.025 * vSpec.hoodCoverage) * vSpec.clitorisScale;
    const hoodLatSpan = (0.0054 + 0.0014 * spread01) * vSpec.clitorisScale * bodyScale;
    const hoodBaseDepth = isTightSlit ? -0.011 : -0.0098;
    const hoodCenters: Vec[] = [];
    const hoodFrames: { T: Vec; U: Vec; V: Vec }[] = [];
    for (let r = 0; r < HOOD_RINGS; r++) {
      const s = r / (HOOD_RINGS - 1);
      const u = s * 2 - 1;
      const tArch = clamp(
        0.13 + 0.025 * vSpec.hoodCoverage + hoodArchDepth * u * u - hoodRetract * (1 - u * u),
        0.05,
        0.42,
      );
      const { p, T } = evalSpine(spine, spineU, spineT, tArch);
      const out = outwardAt(T);
      const asymTilt = vSpec.asymmetry * 0.0006 * (1 - u * u) * bodyScale;
      const lat = u * hoodLatSpan + asymTilt;
      const lift =
        (hoodBaseDepth +
          (0.0011 + 0.0009 * vSpec.hoodCoverage) * (1 - u * u) * vSpec.clitorisScale) *
        bodyScale;
      hoodCenters.push([p[0] + lat, p[1] + out[1] * lift, p[2] + out[2] * lift]);
    }
    for (let r = 0; r < HOOD_RINGS; r++) {
      const a = hoodCenters[Math.max(0, r - 1)]!;
      const c = hoodCenters[Math.min(HOOD_RINGS - 1, r + 1)]!;
      const T = unit([c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
      const proj = dot(clitOut, T);
      const V = unit([
        clitOut[0] - proj * T[0],
        clitOut[1] - proj * T[1],
        clitOut[2] - proj * T[2],
      ]);
      const U = unit(cross(V, T));
      hoodFrames.push({ T, U, V });
    }
    const hoodPig = clamp(0.46 + 0.42 * vSpec.marginDarkening, 0.36, 0.92);
    // Outer clitoral hood is matte external labial skin (NOT wet glossy mucosa -> eliminates bright white Fresnel rim).
    const hoodMucosa = 0.05 + 0.07 * arousal;
    const hoodArousal = 0.12 + 0.45 * arousal;
    const { cos: hCos, sin: hSin, uFrac: hUFrac } = HOOD_RING;
    for (let r = 0; r < HOOD_RINGS; r++) {
      const s = r / (HOOD_RINGS - 1);
      const env = Math.sin(s * Math.PI) ** 0.78;
      const c = hoodCenters[r]!;
      const { U, V } = hoodFrames[r]!;
      const desiredR =
        (0.00095 + (0.00095 + 0.00035 * vSpec.hoodCoverage) * env) *
        vSpec.clitorisScale *
        bodyScale;
      let maxSafeR = Infinity;
      if (r > 0 && r < HOOD_RINGS - 1) {
        const a = hoodCenters[r - 1]!;
        const b = hoodCenters[r]!;
        const cPt = hoodCenters[r + 1]!;
        const d1x = b[0] - a[0];
        const d1y = b[1] - a[1];
        const d1z = b[2] - a[2];
        const d2x = cPt[0] - b[0];
        const d2y = cPt[1] - b[1];
        const d2z = cPt[2] - b[2];
        const l1 = long(d1x, d1y, d1z);
        const l2 = long(d2x, d2y, d2z);
        const l3 = long(cPt[0] - a[0], cPt[1] - a[1], cPt[2] - a[2]);
        const cx = d1y * d2z - d1z * d2y;
        const cy = d1z * d2x - d1x * d2z;
        const cz = d1x * d2y - d1y * d2x;
        const twiceArea = long(cx, cy, cz);
        if (twiceArea > 1e-12) {
          const bendRadius = (l1 * l2 * l3) / (2 * twiceArea);
          maxSafeR = 0.32 * bendRadius;
        }
      }
      const rr = Math.max(0.00035 * bodyScale, Math.min(desiredR, maxSafeR));
      const openEnv = 0.52 + 0.48 * env;
      const vCoord = s * 1.4;
      const rowBase = offHood + r * hoodStride;
      for (let k = 0; k <= HOOD_SEGS; k++) {
        const cp = hCos[k]!;
        const sp = hSin[k]!;
        const px = c[0] + rr * (cp * 0.95 * U[0] + sp * 0.74 * V[0]);
        const py = c[1] + rr * (cp * 0.95 * U[1] + sp * 0.74 * V[1]);
        const pz = c[2] + rr * (cp * 0.95 * U[2] + sp * 0.74 * V[2]);
        const openness = clamp((0.1 + 0.18 * smooth(-0.35, 0.85, sp)) * openEnv, 0.06, 0.3);
        writeVert(
          rowBase + k,
          px,
          py,
          pz,
          hUFrac[k]!,
          vCoord,
          0.18,
          hoodPig,
          0.28,
          openness,
          0,
          hoodMucosa,
          hoodArousal,
          0,
        );
      }
    }
    writeCapRim(pos, rest, uv, anat, anat2, offHood, hoodTube.backRim, HOOD_SEGS, HOOD_RING, -1);
    writeCapRim(
      pos,
      rest,
      uv,
      anat,
      anat2,
      offHood + (HOOD_RINGS - 1) * hoodStride,
      hoodTube.tipRim,
      HOOD_SEGS,
      HOOD_RING,
      1,
    );
    const h0 = hoodCenters[0]!;
    const hT0 = hoodFrames[0]!.T;
    const hEnd = hoodCenters[HOOD_RINGS - 1]!;
    const hTEnd = hoodFrames[HOOD_RINGS - 1]!.T;
    writeVert(
      hoodTube.backPole,
      h0[0] - 0.0006 * hT0[0],
      h0[1] - 0.0006 * hT0[1],
      h0[2] - 0.0006 * hT0[2],
      0.5,
      0.5,
      0.18,
      0.4,
      0.25,
      0.14,
      0,
      0.22,
      arousal,
      0,
    );
    writeVert(
      hoodTube.tipPole,
      hEnd[0] + 0.0006 * hTEnd[0],
      hEnd[1] + 0.0006 * hTEnd[1],
      hEnd[2] + 0.0006 * hTEnd[2],
      0.5,
      0.5,
      0.18,
      0.4,
      0.25,
      0.14,
      0,
      0.22,
      arousal,
      0,
    );

    // 3. GLANS CLITORIDIS — smooth teardrop bud tucked beneath the hood, emerging with low hoodCoverage & arousal.
    const clitR = 0.0019 * vSpec.clitorisScale * (1 + 0.34 * arousal - 0.08 * cold) * bodyScale;
    const clitLen = 0.0036 * vSpec.clitorisScale * (1 + 0.36 * arousal - 0.1 * cold) * bodyScale;
    const clitTDir = unit([
      0,
      clitOut[1] * 0.55 + clitT[1] * 0.83,
      clitOut[2] * 0.55 + clitT[2] * 0.83,
    ]);
    const clitV = unit([
      clitOut[0] - dot(clitOut, clitTDir) * clitTDir[0],
      clitOut[1] - dot(clitOut, clitTDir) * clitTDir[1],
      clitOut[2] - dot(clitOut, clitTDir) * clitTDir[2],
    ]);
    const clitU = unit(cross(clitV, clitTDir));
    const exposeLift = (isTightSlit ? -0.0016 : 0) + 0.0018 * (1 - vSpec.hoodCoverage);
    const clitRoot: Vec = [
      midX,
      clitBase[1] + clitOut[1] * (-0.0086 + exposeLift + 0.0018 * arousal) * bodyScale,
      clitBase[2] + clitOut[2] * (-0.0086 + exposeLift + 0.0018 * arousal) * bodyScale,
    ];
    const clitMucosa = 0.78 + 0.22 * arousal;
    const clitArousal = 0.35 + 0.65 * arousal;
    const { cos: cCos, sin: cSin, uFrac: cUFrac } = CLIT_RING;
    for (let r = 0; r < CLIT_RINGS; r++) {
      const s = r / (CLIT_RINGS - 1);
      const dome = Math.sin(s * Math.PI * 0.88 + 0.15) ** 0.75;
      const rad = clitR * dome;
      const cx = clitRoot[0] + clitTDir[0] * clitLen * s;
      const cy = clitRoot[1] + clitTDir[1] * clitLen * s;
      const cz = clitRoot[2] + clitTDir[2] * clitLen * s;
      const open = clamp(
        0.32 + 0.52 * smooth(0.1, 0.7, s) + 0.1 * (1 - vSpec.hoodCoverage),
        0.18,
        0.96,
      );
      const rowBase = offClit + r * clitStride;
      for (let k = 0; k <= CLIT_SEGS; k++) {
        const cp = cCos[k]!;
        const sp = cSin[k]!;
        const px = cx + rad * (cp * clitU[0] + sp * 1.1 * clitV[0]);
        const py = cy + rad * (cp * clitU[1] + sp * 1.1 * clitV[1]);
        const pz = cz + rad * (cp * clitU[2] + sp * 1.1 * clitV[2]);
        writeVert(
          rowBase + k,
          px,
          py,
          pz,
          cUFrac[k]!,
          s,
          1.0,
          0.14,
          0,
          open,
          0,
          clitMucosa,
          clitArousal,
          0,
        );
      }
    }
    writeCapRim(pos, rest, uv, anat, anat2, offClit, clitTube.backRim, CLIT_SEGS, CLIT_RING, -1);
    writeCapRim(
      pos,
      rest,
      uv,
      anat,
      anat2,
      offClit + (CLIT_RINGS - 1) * clitStride,
      clitTube.tipRim,
      CLIT_SEGS,
      CLIT_RING,
      1,
    );
    writeVert(
      clitTube.backPole,
      clitRoot[0] - 0.0005 * clitTDir[0],
      clitRoot[1] - 0.0005 * clitTDir[1],
      clitRoot[2] - 0.0005 * clitTDir[2],
      0.5,
      0.5,
      1,
      0.15,
      0,
      0.22,
      0,
      0.82,
      arousal,
      0,
    );
    writeVert(
      clitTube.tipPole,
      clitRoot[0] + clitTDir[0] * (clitLen + 0.0005),
      clitRoot[1] + clitTDir[1] * (clitLen + 0.0005),
      clitRoot[2] + clitTDir[2] * (clitLen + 0.0005),
      0.5,
      0.5,
      1,
      0.14,
      0,
      0.92,
      0,
      0.92,
      0.4 + 0.6 * arousal,
      0,
    );

    // 4. RECESSED VULVAR VESTIBULE FLOOR — tapered almond mucosal channel + posterior fourchette.
    const vestCenters: Vec[] = [];
    const vestFrames: { T: Vec; U: Vec; V: Vec }[] = [];
    const vestStart = clamp(0.15 - cleftLenShift * 0.35, 0.11, 0.19);
    const vestEnd = clamp(0.88 + cleftLenShift * 0.5, 0.83, 0.94);
    for (let r = 0; r < VEST_RINGS; r++) {
      const s = r / (VEST_RINGS - 1);
      const tSpine = mix(vestStart, vestEnd, s);
      const { p, T } = evalSpine(spine, spineU, spineT, tSpine);
      const out = outwardAt(T);
      const recess = (isTightSlit ? -0.0116 : -0.0102 + 0.0012 * spread01) * bodyScale;
      vestCenters.push([midX, p[1] + out[1] * recess, p[2] + out[2] * recess]);
    }
    for (let r = 0; r < VEST_RINGS; r++) {
      const a = vestCenters[Math.max(0, r - 1)]!;
      const c = vestCenters[Math.min(VEST_RINGS - 1, r + 1)]!;
      const T = unit([c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
      const out = outwardAt(T);
      const proj = dot(out, T);
      const V = unit([out[0] - proj * T[0], out[1] - proj * T[1], out[2] - proj * T[2]]);
      const U = unit(cross(V, T));
      vestFrames.push({ T, U, V });
    }
    const vestMucosa = 0.88 + 0.12 * arousal;
    const vestOpenBase = 0.36 + 0.35 * arousal + 0.12 * spread01;
    const { uFrac: vUFrac } = VEST_RING;
    // Invaginate both sheets of the same closed surface. The broader outer
    // envelope leaves material around the lumen, including at the blind end.
    // These are scaled model dimensions, not individual measurements.
    const length = (0.068 + 0.008 * arousal) * bodyScale;
    const aperture = (isTightSlit ? 0.39 : 0.46) + 0.08 * spread01 + 0.04 * arousal;
    // Project along the canal axis onto the measured rim, leaving a collar
    // of vestibular tissue outside the opening to back the body cutout.
    const slope = 0.26;
    const center = 0.63;
    const reach = 0.145;
    const ringAt = (s: number) => vestCenters[Math.round(s * (VEST_RINGS - 1))]!;
    const projectedZ = (v: Vec) => v[2] + slope * v[1];
    const rim = ringAt(center);
    const z0 = projectedZ(rim);
    const rz =
      Math.max(
        0.001,
        Math.abs(projectedZ(ringAt(center - reach)) - z0),
        Math.abs(projectedZ(ringAt(center + reach)) - z0),
      ) * 1.06;
    const halfWidth = (env: number) =>
      (0.001 + ((isTightSlit ? 0.0036 : 0.0052) + 0.003 * spread01 + partBase * 0.55) * env) *
      bodyScale;
    const rx = halfWidth(Math.sin(center * Math.PI) ** 1.12) * aperture * 1.12;
    const guard = 0.03 * bodyScale;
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
      slope / rz,
      1 / rz,
      -z0 / rz,
      0,
      0,
      0,
      1,
    );
    for (let r = 0; r < VEST_RINGS; r++) {
      const s = r / (VEST_RINGS - 1);
      const env = Math.sin(s * Math.PI) ** 1.12;
      const c = vestCenters[r]!;
      const { U, V } = vestFrames[r]!;
      const halfW = halfWidth(env);
      const depth = (0.0012 + 0.0029 * env) * bodyScale;
      const introitus = Math.exp(-(((s - 0.63) / 0.17) ** 2));
      const introitusRim =
        Math.exp(-(((s - 0.63) / 0.24) ** 2)) * (1 - 0.75 * Math.exp(-(((s - 0.63) / 0.12) ** 2)));
      const urethral = Math.exp(-(((s - 0.34) / 0.075) ** 2));
      const urethralRim =
        Math.exp(-(((s - 0.34) / 0.11) ** 2)) * (1 - 0.7 * Math.exp(-(((s - 0.34) / 0.055) ** 2)));
      const fossaNav = Math.exp(-(((s - 0.82) / 0.085) ** 2));
      const fourchette = Math.exp(-(((s - 0.9) / 0.048) ** 2));
      const hollowAmp =
        (0.0014 + 0.0028 * introitus + 0.00068 * urethral + 0.00075 * fossaNav) * env * bodyScale;
      const shadeAmp = 0.42 + 0.62 * introitus + 0.22 * urethral + 0.24 * fossaNav;
      const rowBase = offVest + r * vestStride;
      const chart = smooth(0.29, 0.225, Math.abs(s - 0.63));

      for (let k = 0; k <= VEST_SEGS; k++) {
        const cp = VEST_COS[k]!;
        const sp = VEST_SIN[k]!;
        // Scale hollows & caruncles with `env` so end rings remain strictly convex around the end caps.
        let centerHollow = 0;
        let rimCaruncle = 0;
        if (sp > 0) {
          const ch = cp / 0.42;
          centerHollow = Math.exp(-(ch * ch)) * hollowAmp;
          // Lobulated hymenal caruncles framing the vaginal introitus + subtle periurethral papilla + posterior fourchette ridge.
          const rimLat = Math.exp(-(((Math.abs(cp) - 0.46) / 0.2) ** 2));
          const caruncleWave =
            0.55 +
            0.3 * Math.sin(s * 68 + phase + cp * 5.2) +
            0.15 * Math.cos(s * 104 - phase * 0.7);
          const ureLat = Math.exp(-(((Math.abs(cp) - 0.24) / 0.16) ** 2));
          rimCaruncle =
            (introitusRim * rimLat * caruncleWave * 0.00052 +
              urethralRim * ureLat * 0.00028 +
              fourchette * Math.exp(-((cp / 0.55) ** 2)) * 0.00045) *
            env *
            bodyScale;
        }
        // Use the same vertical chart on both sides of the entrance. Offsetting
        // each ring along its changing normal would make the deep walls cross.
        const inside = sp > 0;
        const radial = Math.hypot(
          cp / (inside ? aperture : 0.87),
          (s - center) / (inside ? reach : 0.22),
        );
        const axial = smooth(1, 0, radial);
        const recess = axial * (length + (inside ? 0 : 0.003 * bodyScale));
        // Modulate radius, not axial sampling. Taper relief at both ends
        // and keep it well inside the thicker enclosing sheet.
        const folds = inside
          ? 0.065 * Math.sin(12 * Math.PI * axial + phase) * Math.sin(Math.PI * axial) ** 2
          : 0;
        const ox = cp * halfW * (1 + folds);
        const oy = sp * depth + (rimCaruncle - centerHollow) * smooth(0, 0.48, sp);
        const px = c[0] + ox * U[0];
        const py = c[1] + oy * mix(V[1], -1, chart) + recess;
        const pz =
          c[2] +
          oy * V[2] * (1 - chart) -
          slope * (py - c[1]) * chart +
          folds * (projectedZ(c) - z0);

        const cs = cp / 0.46;
        const centerShade = Math.exp(-(cs * cs)) * shadeAmp;
        const openness =
          clamp((1 - 0.76 * centerShade) * vestOpenBase, 0.05, 0.78) * Math.exp(-4 * axial);
        writeVert(
          rowBase + k,
          px,
          py,
          pz,
          vUFrac[k]!,
          0, // V is shared by the row below.
          0.95,
          0.12,
          0.05,
          openness,
          0,
          vestMucosa,
          clitArousal,
          0,
        );
      }
      // Accumulate centreline arc length once per row. Integrating each
      // column separately leaves a permanent shear after the recess.
      if (r > 0) {
        const mid = rowBase + VEST_SEGS / 4;
        const here = 3 * mid;
        const prev = here - 3 * vestStride;
        const step = long(
          pos[here]! - pos[prev]!,
          pos[here + 1]! - pos[prev + 1]!,
          pos[here + 2]! - pos[prev + 2]!,
        );
        const v = uv[2 * (mid - vestStride) + 1]! + step / (0.034 * bodyScale);
        for (let k = 0; k <= VEST_SEGS; k++) uv[2 * (rowBase + k) + 1] = v;
      }
    }
    writeCapRim(pos, rest, uv, anat, anat2, offVest, vestTube.backRim, VEST_SEGS, VEST_RING, -1);
    writeCapRim(
      pos,
      rest,
      uv,
      anat,
      anat2,
      offVest + (VEST_RINGS - 1) * vestStride,
      vestTube.tipRim,
      VEST_SEGS,
      VEST_RING,
      1,
    );
    const v0 = vestCenters[0]!;
    const vT0 = vestFrames[0]!.T;
    const vEnd = vestCenters[VEST_RINGS - 1]!;
    const vTEnd = vestFrames[VEST_RINGS - 1]!.T;
    writeVert(
      vestTube.backPole,
      v0[0] - 0.0007 * vT0[0],
      v0[1] - 0.0007 * vT0[1],
      v0[2] - 0.0007 * vT0[2],
      0.5,
      0.5,
      0.9,
      0.15,
      0,
      0.14,
      0,
      0.85,
      arousal,
      0,
    );
    writeVert(
      vestTube.tipPole,
      vEnd[0] + 0.0007 * vTEnd[0],
      vEnd[1] + 0.0007 * vTEnd[1],
      vEnd[2] + 0.0007 * vTEnd[2],
      0.5,
      0.5,
      0.9,
      0.15,
      0,
      0.14,
      0,
      0.85,
      arousal,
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
  const { spine, spineU, spineT, clearance, bodyScale } = anchor;
  const { p } = evalSpine(spine, spineU, spineT, 0.6);
  const tissue = new PelvicTissue(
    new THREE.Vector3(...p),
    clearance,
    bodyScale,
    vSpec.majoraFullness,
    vSpec.minoraThickness,
  );
  return { shown, caster, update, tissue, opening };
}

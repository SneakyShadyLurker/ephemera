import type { FigureSpec, FigureState } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { random } from "../body/face.ts";
import { type BodyModel, clamp, mix, smooth } from "../body/model.ts";
import { computeMeshTangents, limitVertex, type Vec } from "./nipples.ts";

/*
 * High-poly sculpted external pelvic anatomy for both male and female bodies,
 * anchored to each individual's exact Catmull-Clark posed pelvic landmarks and
 * inner-thigh clearance. Both rigs update their GPU geometry buffers in place
 * in a few milliseconds when switching live physiological states (relaxed,
 * cold, semi, aroused).
 */

const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Vec): Vec => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** Total vertex count for a closed tube with duplicated UV seam and separate planar-UV cap rims. */
const tubeVertCount = (rings: number, segs: number): number => rings * (segs + 1) + 2 * segs + 2;

/** Stitches smoothed vertex normals across duplicated UV-seam and cap-rim groups so no crease forms. */
function stitchNormalGroups(normals: Float32Array, groups: readonly (readonly number[])[]): void {
  for (const group of groups) {
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (const vi of group) {
      nx += normals[3 * vi]!;
      ny += normals[3 * vi + 1]!;
      nz += normals[3 * vi + 2]!;
    }
    const l = Math.hypot(nx, ny, nz) || 1;
    const ux = nx / l;
    const uy = ny / l;
    const uz = nz / l;
    for (const vi of group) {
      normals[3 * vi] = ux;
      normals[3 * vi + 1] = uy;
      normals[3 * vi + 2] = uz;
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
  vSign: 1 | -1,
): void {
  const radius = 0.12;
  for (let k = 0; k < segs; k++) {
    const src = bodyRingStart + k;
    const dst = capRimStart + k;
    pos[3 * dst] = pos[3 * src]!;
    pos[3 * dst + 1] = pos[3 * src + 1]!;
    pos[3 * dst + 2] = pos[3 * src + 2]!;
    for (let j = 0; j < 4; j++) {
      rest[4 * dst + j] = rest[4 * src + j]!;
      anat[4 * dst + j] = anat[4 * src + j]!;
      anat2[4 * dst + j] = anat2[4 * src + j]!;
    }
    const phi = (2 * Math.PI * k) / segs;
    uv[2 * dst] = 0.5 + radius * Math.cos(phi);
    uv[2 * dst + 1] = 0.5 + vSign * radius * Math.sin(phi);
  }
}

export interface PelvisRig {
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
  let bestD = Infinity;
  let bestV = 0;
  for (let v = 0; v < skinCount; v++) {
    const d = Math.hypot(T[3 * v]! - tx, T[3 * v + 1]! - ty, T[3 * v + 2]! - tz);
    if (d < bestD) {
      bestD = d;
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
): number {
  const { template: T, skinCount } = model;
  let thighHalf = 0.044;
  for (let v = 0; v < skinCount; v++) {
    const tx = T[3 * v]!;
    const ty = T[3 * v + 1]!;
    const tz = T[3 * v + 2]!;
    if (tx <= 0.015 || ty < 0.68 || ty > 0.79 || tz < 0.02 || tz > 0.13) continue;
    const px = skin[4 * v]! - midX;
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

const SHAFT_RINGS = 68;
const SHAFT_SEGS = 56;
const SCROT_RINGS = 42;
const SCROT_SEGS = 52;

interface ShaftSample {
  center: Vec;
  radius: number;
}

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
  const idx: number[] = [];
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

  const writeVert = (
    vi: number,
    p: Vec,
    uCoord: number,
    vCoord: number,
    a1: readonly [number, number, number, number],
    a2: readonly [number, number, number, number],
  ) => {
    pos[3 * vi] = p[0];
    pos[3 * vi + 1] = p[1];
    pos[3 * vi + 2] = p[2];
    const inv = 1 / anchor.bodyScale;
    rest[4 * vi] = (p[0] - anchor.pubicRoot[0]) * inv;
    rest[4 * vi + 1] = 0.806 + (p[1] - anchor.pubicRoot[1]) * inv;
    rest[4 * vi + 2] = 0.118 + (p[2] - anchor.pubicRoot[2]) * inv;
    rest[4 * vi + 3] = 0;
    uv[2 * vi] = uCoord;
    uv[2 * vi + 1] = vCoord;
    anat[4 * vi] = a1[0];
    anat[4 * vi + 1] = a1[1];
    anat[4 * vi + 2] = a1[2];
    anat[4 * vi + 3] = a1[3];
    anat2[4 * vi] = a2[0];
    anat2[4 * vi + 1] = a2[1];
    anat2[4 * vi + 2] = a2[2];
    anat2[4 * vi + 3] = a2[3];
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

    const samples: ShaftSample[] = [];
    const glansStartS = mix(0.75, 0.78, engorge);

    for (let r = 0; r < SHAFT_RINGS; r++) {
      const s = r / (SHAFT_RINGS - 1);
      const c = centers[r]!;
      const { T, U, V } = frames[r]!;
      let maxR = 0;

      for (let k = 0; k <= SHAFT_SEGS; k++) {
        const phi = (2 * Math.PI * (k % SHAFT_SEGS)) / SHAFT_SEGS;
        const cp = Math.cos(phi);
        const sp = Math.sin(phi); // +1 dorsal (top/front), -1 ventral (underside)

        // Oblique coronal coordinate: corona sits higher dorsally and slopes distally toward ventral frenulum.
        const sEff = s - 0.028 * sp * smooth(0.54, 0.78, s);
        const rootFillet = 1 + (0.24 - 0.06 * engorge) * (1 - smooth(0, 0.28, s));

        // Subtle anatomical cross-section: paired corpora cavernosa dorsolaterally + ventral corpus spongiosum.
        const cavernosa = 1 + 0.042 * (cp * cp - 0.35) * (0.45 + 0.55 * engorge);
        const spongiosum =
          baseR *
          (0.085 + 0.075 * engorge) *
          Math.exp(-(((sp + 1) / 0.42) ** 2)) *
          smooth(0.14, 0.3, s) *
          (1 - smooth(glansStartS - 0.04, glansStartS + 0.03, s));

        // Cold/retracted transverse shaft compression folds (smooth out completely when erect).
        const coldRipple =
          baseR *
          0.038 *
          cold *
          (Math.sin(s * 36 + 0.9 * cp) * 0.65 + Math.sin(s * 62 - 0.7 * sp) * 0.35) *
          smooth(0.14, 0.3, s) *
          (1 - smooth(0.72, 0.86, s));

        // Branching superficial dorsal & lateral veins (prominent when erect, subtle when flaccid).
        const veinStrength = (0.14 + 0.42 * (state === "semi" ? 1 : 0) + 0.88 * engorge) * baseR;
        const dorsalVeinPhi = Math.PI * 0.5 + 0.18 * Math.sin(s * 8.2 + veinPhase);
        const leftVeinPhi = Math.PI * 0.16 + 0.2 * Math.sin(s * 10.5 - veinPhase * 0.7);
        const rightVeinPhi = Math.PI * 0.84 + 0.19 * Math.cos(s * 9.8 + veinPhase * 1.1);
        const wrapAng = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
        const v1 = Math.exp(-((wrapAng(phi, dorsalVeinPhi) / 0.11) ** 2));
        const v2 =
          0.72 *
          Math.exp(-((wrapAng(phi, leftVeinPhi) / 0.1) ** 2)) *
          smooth(0.18, 0.38, s) *
          (1 - smooth(0.62, 0.74, s));
        const v3 =
          0.68 *
          Math.exp(-((wrapAng(phi, rightVeinPhi) / 0.1) ** 2)) *
          smooth(0.22, 0.44, s) *
          (1 - smooth(0.58, 0.72, s));
        const veinMask =
          clamp(v1 + v2 + v3, 0, 1) *
          smooth(0.14, 0.28, s) *
          (1 - smooth(glansStartS - 0.06, glansStartS, s));
        const veinHeight = veinStrength * 0.11 * veinMask;

        let rad: number;
        let axialShift: number;
        let glansMask: number;
        let mucosaMask: number;
        let rugaeMask = (0.16 + 0.24 * cold) * (1 - 0.78 * engorge) * smooth(0.1, 0.22, s);
        let sulcusAo = 1;
        let scarLine = 0;

        if (coverage > 0.65) {
          // INTACT HOODED FORESKIN (flaccid / cold): softly rounded sheath wrapping the glans
          // into a blunt, delicately puckered preputial opening (never a pointy cone).
          const hiddenCorona = Math.exp(-(((sEff - 0.74) / 0.075) ** 2)) * 0.075 * pSpec.glansFlare;
          const taperStart = mix(0.79, 0.75, pSpec.prepuceDetail);
          const taperT = clamp((s - taperStart) / (0.955 - taperStart), 0, 1);
          // Smoothly rounded anatomical dome tapering gently down to ~0.42 radius at the puckered rim.
          const domeCurve = taperT <= 0 ? 1 : Math.sqrt(Math.max(0.08, 1 - 0.82 * taperT ** 2.15));
          const spout = mix(1, 0.42, 1 - domeCurve);
          const pleatEnv = smooth(taperStart + 0.04, 0.945, s) * (1 - smooth(0.96, 1, s));
          const pleats =
            (0.048 * Math.sin(phi * 7 + veinPhase) + 0.03 * Math.cos(phi * 11 - veinPhase * 0.6)) *
            pleatEnv;
          const invT = smooth(0.955, 1, s);
          const orificeR = mix(spout, 0.05, invT);
          axialShift = -invT * 0.0042 * bodyScale;
          rad =
            baseR * rootFillet * cavernosa * (1 + hiddenCorona) * orificeR * (1 + pleats) +
            (spongiosum + coldRipple + veinHeight) * (1 - taperT);
          glansMask = 0;
          mucosaMask = invT * 0.65;
          rugaeMask = clamp(rugaeMask + pleatEnv * 0.5, 0, 1);
          sulcusAo = 1 - 0.74 * invT;
        } else {
          // EXPOSED OR PARTIALLY COVERED GLANS (erect intact, semi intact, partial, or circumcised).
          const preSulcus =
            1 -
            0.075 *
              smooth(0.48, glansStartS - 0.02, sEff) *
              (1 - smooth(glansStartS, glansStartS + 0.06, sEff));
          const sulcus = Math.exp(-(((sEff - glansStartS) / 0.026) ** 2));
          const sulcusDip = 1 - (0.115 + 0.035 * engorge) * sulcus * (0.72 + 0.28 * sp);
          const frenulumNotch = Math.exp(-(((sp + 1) / 0.34) ** 2)) * (1 - Math.abs(cp) * 0.45);
          const coronaCenter = glansStartS + 0.045;
          const corona =
            Math.exp(-(((sEff - coronaCenter) / 0.034) ** 2)) *
            (0.95 + 0.25 * sp) *
            (1 - 0.65 * frenulumNotch);
          const coronaFlare = 1 + (0.09 + 0.065 * engorge) * pSpec.glansFlare * corona;
          // Distinct ventral frenulum cord bridging inner prepuce/shaft to ventral glans.
          const frenulumCord =
            baseR *
            (isCircumcised ? 0.04 : 0.085) *
            frenulumNotch *
            Math.exp(-(((sEff - (glansStartS + 0.02)) / 0.045) ** 2));

          // Smooth glans dome profile closing cleanly at sEff = 1 with well-conditioned distal cap ring.
          const glansT = clamp((sEff - (coronaCenter - 0.01)) / (1 - (coronaCenter - 0.01)), 0, 1);
          const glansDome = glansT <= 0 ? 1 : Math.sqrt(Math.max(0.0025, 1 - glansT ** 2.25));

          // Partial foreskin rolled cuff covering lower portion of glans (intact semi or partial relaxed).
          let cuffBump = 0;
          let cuffMask = 0;
          if (coverage > 0.15) {
            const cuffPos = mix(glansStartS + 0.02, glansStartS + 0.14, (coverage - 0.15) / 0.5);
            const cuff = Math.exp(-(((sEff - cuffPos) / 0.038) ** 2));
            cuffBump = baseR * 0.14 * cuff * (0.85 + 0.15 * Math.sin(phi * 5 + veinPhase));
            cuffMask = smooth(cuffPos + 0.03, cuffPos - 0.02, sEff);
            sulcusAo = Math.min(
              sulcusAo,
              1 - 0.42 * Math.exp(-(((sEff - (cuffPos + 0.03)) / 0.018) ** 2)),
            );
          }

          // Retracted intact foreskin bunched in 2-3 soft elastic collar folds behind the sulcus (erect intact).
          let foldBump = 0;
          if (hasRetractedFolds) {
            const foldZone =
              smooth(glansStartS - 0.22, glansStartS - 0.12, sEff) *
              (1 - smooth(glansStartS - 0.03, glansStartS + 0.005, sEff));
            const ventralExtra = 1 + 0.35 * smooth(-0.2, -0.95, sp);
            const waves =
              0.55 +
              0.45 * Math.sin((sEff - glansStartS) * 115 + 0.6 * Math.sin(phi * 3 + veinPhase));
            foldBump =
              baseR * (0.08 + 0.05 * pSpec.prepuceDetail) * foldZone * ventralExtra * waves;
            rugaeMask = clamp(rugaeMask + foldZone * 0.65, 0, 1);
            sulcusAo = Math.min(sulcusAo, 1 - 0.22 * foldZone * (1 - waves));
          }

          // Circumcision scar ring + subtle two-tone inner mucosal cuff (circumcised builds).
          if (isCircumcised) {
            const scar = Math.exp(-(((sEff - scarS) / 0.014) ** 2));
            scarLine = scar;
            foldBump -= baseR * 0.012 * scar;
          }

          rad =
            baseR * rootFillet * preSulcus * sulcusDip * coronaFlare * glansDome * cavernosa +
            (spongiosum + coldRipple + veinHeight + frenulumCord + cuffBump + foldBump) *
              (glansT < 0.1 ? 1 : glansDome);

          // Subtle vertical urethral meatus slit strictly centered at the ventral-distal tip.
          const meatus =
            smooth(0.968, 0.996, s) *
            Math.exp(-((cp / 0.24) ** 2)) *
            Math.exp(-(((sp + 0.12) / 0.34) ** 2)) *
            0.00085 *
            bodyScale;
          axialShift = -meatus;

          glansMask = smooth(glansStartS + 0.005, glansStartS + 0.055, sEff) * (1 - cuffMask);
          // Male glans stays natural satin (moderately smoother when intact, drier keratinized when cut);
          // only the tiny meatus tip carries mild hydration gloss (no wet-plastic shell over the whole glans).
          const innerRemnant = isCircumcised
            ? smooth(scarS - 0.01, scarS + 0.04, sEff) * (1 - glansMask) * 0.28
            : 0;
          const meatusWet =
            smooth(0.95, 0.995, s) * Math.exp(-((cp / 0.35) ** 2)) * (0.25 + 0.45 * engorge);
          mucosaMask = clamp(
            glansMask * (isCircumcised ? 0.24 + 0.14 * engorge : 0.42 + 0.18 * engorge) +
              innerRemnant +
              meatusWet,
            0,
            1,
          );
          rugaeMask *= 1 - glansMask;
          sulcusAo = Math.min(sulcusAo, 1 - (0.34 + 0.12 * engorge) * sulcus * (1 - cuffMask));
        }

        if (rad > maxR) maxR = rad;

        const px = c[0] + rad * (cp * U[0] + sp * V[0]) + axialShift * T[0];
        const py = c[1] + rad * (cp * U[1] + sp * V[1]) + axialShift * T[1];
        const pz = c[2] + rad * (cp * U[2] + sp * V[2]) + axialShift * T[2];

        // Pigment mask: outer shaft carries phenotype intimate hyperpigmentation;
        // circumcised inner cuff & glans transition smoothly to rosier/plum vascular mucosa.
        const innerLighten = isCircumcised ? smooth(scarS, scarS + 0.05, sEff) * 0.32 : 0;
        const rapheLine =
          Math.exp(-(((sp + 1) / 0.14) ** 2)) *
          Math.exp(-((cp / 0.16) ** 2)) *
          (1 - glansMask) *
          0.26;
        const pigment = clamp(
          mix(0.68 - innerLighten, 0.24, glansMask) * smooth(0.04, 0.18, s) +
            rapheLine +
            (1 - sulcusAo) * 0.2,
          0,
          1,
        );

        const rootAo = 1 - 0.72 * (1 - smooth(0.05, 0.2, s));
        const ventralAo =
          1 - (0.55 - 0.25 * engorge) * smooth(-0.15, -0.85, sp) * (1 - smooth(0.68, 0.86, s));
        const openness = clamp(Math.min(rootAo, ventralAo) * sulcusAo, 0.14, 1);

        // Seamless UV for intimate.avif: whole repeat count (2) around closed ring with duplicated closure seam.
        writeVert(
          r * shaftStride + k,
          [px, py, pz],
          (k / SHAFT_SEGS) * 2,
          s * (totalLen / 0.055),
          [glansMask, pigment, rugaeMask, openness],
          [veinMask * (0.25 + 0.75 * engorge), mucosaMask, engorge, scarLine],
        );
      }
      samples.push({ center: c, radius: maxR });
    }

    // Shaft embedded root cap & distal tip cap (planar polar UVs centered at 0.5, 0.5).
    writeCapRim(pos, rest, uv, anat, anat2, 0, shaftTube.backRim, SHAFT_SEGS, -1);
    writeCapRim(
      pos,
      rest,
      uv,
      anat,
      anat2,
      (SHAFT_RINGS - 1) * shaftStride,
      shaftTube.tipRim,
      SHAFT_SEGS,
      1,
    );
    const c0 = centers[0]!;
    const T0 = frames[0]!.T;
    writeVert(
      shaftTube.backPole,
      [c0[0] - 0.004 * T0[0], c0[1] - 0.004 * T0[1], c0[2] - 0.004 * T0[2]],
      0.5,
      0.5,
      [0, 0.2, 0, 0.18],
      [0, 0, engorge, 0],
    );
    const cEnd = centers[SHAFT_RINGS - 1]!;
    const TEnd = frames[SHAFT_RINGS - 1]!.T;
    const tipInset = coverage > 0.65 ? 0.006 * bodyScale : 0.0014 * bodyScale;
    writeVert(
      shaftTube.tipPole,
      [cEnd[0] - tipInset * TEnd[0], cEnd[1] - tipInset * TEnd[1], cEnd[2] - tipInset * TEnd[2]],
      0.5,
      0.5,
      [coverage > 0.65 ? 0 : 1, coverage > 0.65 ? 0.55 : 0.34, 0, coverage > 0.65 ? 0.18 : 0.78],
      [0, coverage > 0.65 ? 0.8 : 0.9, engorge, 0],
    );

    // ---- SCROTUM (DARTOS & CREMASTERIC STATE KINEMATICS) ----
    const forwardShift = smooth(0.028, 0.012, thighHalf) * 0.012;
    const topZ = mix(perineum[2], scrotalFront[2], 0.68) + forwardShift + 0.005 * engorge;
    // Anchor upper penoscrotal web smoothly into the underside of the pubic/shaft root so erect views show no pinch seam.
    const topY = mix(scrotalFront[1] + 0.004, pubicRoot[1] - 0.004, engorge * 0.72) + 0.003 * cold;
    const drop = 0.052 * bodyScale * pSpec.scrotumHang * (1 - 0.32 * cold - 0.18 * engorge);
    const halfX = Math.min(
      0.0285 * bodyScale * (0.88 + 0.22 * pSpec.scrotumHang) * (1 - 0.1 * cold),
      thighHalf * 0.98 + 0.008,
    );
    const halfZ = 0.0245 * bodyScale * (0.88 + 0.22 * pSpec.scrotumHang) * (1 - 0.06 * cold);
    // Unsigned drop magnitude; pSpec.leftLower (+1 left / -1 right) selects solely which side hangs lower.
    const asymDrop = 0.0045 * bodyScale * (1 - 0.45 * dartos);
    const rugaeAmp = (0.00038 + 0.00055 * cold + 0.00018 * engorge) * bodyScale;

    for (let r = 0; r < SCROT_RINGS; r++) {
      const v = r / (SCROT_RINGS - 1);
      // Smooth continuous attachment neck (fuller when erect to form a natural penoscrotal web).
      const neck = 1 - (0.08 - 0.06 * engorge) * Math.exp(-(((v - 0.2) / 0.18) ** 2));
      const cap = v < 0.68 ? 1 : Math.sqrt(Math.max(0.0025, 1 - ((v - 0.68) / 0.32) ** 2.1));
      const rootSpread = 1 + (0.26 + 0.18 * engorge) * (1 - smooth(0, 0.32, v));
      const fullness = (0.76 + 0.28 * smooth(0.18, 0.66, v)) * neck * cap * rootSpread;
      const baseY = topY - drop * v ** 1.06;
      const centerZ = mix(
        topZ,
        Math.max(perineum[2] + 0.02, topZ + 0.008 + 0.004 * engorge),
        smooth(0.15, 0.85, v),
      );

      for (let k = 0; k <= SCROT_SEGS; k++) {
        const phi = (2 * Math.PI * (k % SCROT_SEGS)) / SCROT_SEGS;
        const cp = Math.cos(phi); // +1 left (+x), -1 right (-x)
        const sp = Math.sin(phi); // +1 anterior (+z), -1 posterior (-z)

        // Dual oval testes contour with subtle central septum valley.
        const lobe = 1 + (0.095 + 0.03 * engorge) * (cp * cp - 0.45) * smooth(0.24, 0.76, v);
        // Organically broken dartos rugae (phase-modulated across phi so they never read as horizontal lathe rings).
        const phaseWarp =
          2.6 * Math.sin(phi * 2 + veinPhase) +
          1.9 * Math.cos(phi * 3 - veinPhase * 0.7) +
          1.3 * Math.sin(phi * 5 + v * 9);
        const rugaeWave =
          (Math.sin(v * (42 + 18 * cold) + phaseWarp) * 0.55 +
            Math.sin(v * (76 + 26 * cold) - phaseWarp * 1.4) * 0.35) *
          rugaeAmp *
          smooth(0.16, 0.36, v) *
          (1 - smooth(0.88, 1, v));
        // Distinct midline median raphe ridge.
        const raphe = Math.exp(-((cp / 0.1) ** 2)) * smooth(0.2, 0.45, v);
        const rapheBump = raphe * 0.00055 * bodyScale;

        const rx = halfX * fullness * lobe + rugaeWave;
        const rz = halfZ * fullness * (sp < 0 ? 0.94 : 1.03) + rugaeWave + rapheBump;
        const asymY =
          -asymDrop *
          smooth(-0.25, 0.55, cp * pSpec.leftLower) *
          smooth(0.32, 0.88, v) *
          (1 - 0.65 * smooth(0.88, 1, v));

        const px = pubicRoot[0] + cp * rx;
        const py = baseY + asymY;
        let pz = centerZ + sp * rz;

        // Only cradle behind the hanging flaccid/semi shaft (when erect the shaft lifts cleanly above the scrotum).
        // Push solely along -z and fade cleanly above the bottom cap so vertical ring ordering never folds or crosses.
        let shaftContact = 0;
        const cradleWeight = (1 - smooth(0.55, 0.92, engorge)) * (1 - smooth(0.58, 0.8, v));
        if (sp > 0.05 && cradleWeight > 0.01) {
          let maxPush = 0;
          for (const sample of samples) {
            const dx = px - sample.center[0];
            const dy = py - sample.center[1];
            const dz = pz - sample.center[2];
            const d = Math.hypot(dx, dy, dz);
            const minClear = sample.radius + 0.0014;
            if (d < minClear && d > 1e-5) {
              maxPush = Math.max(maxPush, (minClear - d) * cradleWeight);
            }
          }
          const safePush = Math.min(maxPush, Math.max(0, sp * rz * 0.65));
          pz -= safePush;
          shaftContact = clamp(safePush / 0.005, 0, 1);
        }

        const pigment = (0.8 + 0.2 * raphe) * smooth(0.03, 0.2, v);
        const rugae = clamp((0.62 + 0.48 * cold + 0.12 * engorge) * smooth(0.1, 0.26, v), 0, 1.15);
        const foldAo = 1 - 0.74 * (1 - smooth(0.04, 0.24, v));
        const cradleAo =
          1 -
          0.55 *
            Math.max(
              shaftContact,
              smooth(0.35, 0.95, sp) * (1 - smooth(0.22, 0.58, v)) * (0.48 - 0.26 * engorge),
            );
        const thighAo = 1 - 0.35 * (cp * cp) * smooth(0.035, 0.014, thighHalf);
        const openness = clamp(Math.min(foldAo, cradleAo) * thighAo, 0.14, 0.96);

        writeVert(
          shaftVerts + r * scrotStride + k,
          [px, py, pz],
          (k / SCROT_SEGS) * 2,
          v * (1.45 + 0.55 * cold),
          [0, pigment, rugae, openness],
          [0, 0, engorge * 0.22, 0],
        );
      }
    }

    // Scrotum top & bottom watertight pole caps (planar polar UVs).
    writeCapRim(pos, rest, uv, anat, anat2, shaftVerts, scrotTube.backRim, SCROT_SEGS, -1);
    writeCapRim(
      pos,
      rest,
      uv,
      anat,
      anat2,
      shaftVerts + (SCROT_RINGS - 1) * scrotStride,
      scrotTube.tipRim,
      SCROT_SEGS,
      1,
    );
    writeVert(
      scrotTube.backPole,
      [pubicRoot[0], topY + 0.003, topZ],
      0.5,
      0.5,
      [0, 0.28, 0, 0.16],
      [0, 0, 0, 0],
    );
    writeVert(
      scrotTube.tipPole,
      [
        pubicRoot[0] + 0.0015 * bodyScale * pSpec.leftLower,
        topY - drop - 0.4 * asymDrop - 0.0025 * bodyScale,
        topZ + 0.005,
      ],
      0.5,
      0.5,
      [0, 0.88, 0.85, 0.72],
      [0, 0, 0, 0],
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
    computeMeshTangents(pos, uv, 2, 0, normArr, idx, tangent, bodySeams);
    tangentAttr.needsUpdate = true;
  };

  update(initialState);

  const shown = new THREE.Mesh(geometry, material);
  shown.receiveShadow = true;
  shown.frustumCulled = false;

  const dark = new THREE.MeshBasicNodeMaterial();
  const caster = new THREE.Mesh(geometry, dark);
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
  const segLen = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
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
  const thighHalf = measureThighHalf(
    model,
    skin,
    midX,
    topY,
    lowY - 0.04,
    backZ,
    spine[0]![2] + 0.008,
  );
  const next = random(spec.seed ^ 0x91e4c2a1);
  return {
    spine,
    spineU,
    spineT,
    midX,
    thighHalf,
    bodyScale: clamp(spec.height / 168, 0.86, 1.16),
    phase: next() * Math.PI * 2,
  };
}

const MIN_RINGS = 48;
const MIN_SEGS = 26;
const HOOD_RINGS = 28;
const HOOD_SEGS = 24;
const CLIT_RINGS = 18;
const CLIT_SEGS = 22;
const VEST_RINGS = 28;
const VEST_SEGS = 22;

/** Smooth beta-like envelope in [0, 1] peaking cleanly at `s = peak` (in [0.22, 0.75]). */
function skewEnv(s: number, peak: number): number {
  const sc = clamp(s, 0, 1);
  if (sc <= 0 || sc >= 1) return 0;
  const p = clamp(peak, 0.22, 0.75);
  const total = 2.6;
  const a = p * total;
  const b = (1 - p) * total;
  const peakVal = p ** a * (1 - p) ** b;
  return (sc ** a * (1 - sc) ** b) / Math.max(peakVal, 1e-6);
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
  const idx: number[] = [];
  const bodySeams: [number, number][] = [];
  const normalGroups: number[][] = [];

  const minLTube = pushSeamedTube(idx, bodySeams, normalGroups, offMinL, MIN_RINGS, MIN_SEGS);
  const minRTube = pushSeamedTube(idx, bodySeams, normalGroups, offMinR, MIN_RINGS, MIN_SEGS);
  const hoodTube = pushSeamedTube(idx, bodySeams, normalGroups, offHood, HOOD_RINGS, HOOD_SEGS);
  const clitTube = pushSeamedTube(idx, bodySeams, normalGroups, offClit, CLIT_RINGS, CLIT_SEGS);
  const vestTube = pushSeamedTube(idx, bodySeams, normalGroups, offVest, VEST_RINGS, VEST_SEGS);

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

  const refOrigin = anchor.spine[0]!;
  const writeVert = (
    vi: number,
    p: Vec,
    uCoord: number,
    vCoord: number,
    a1: readonly [number, number, number, number],
    a2: readonly [number, number, number, number],
  ) => {
    pos[3 * vi] = p[0];
    pos[3 * vi + 1] = p[1];
    pos[3 * vi + 2] = p[2];
    const inv = 1 / anchor.bodyScale;
    rest[4 * vi] = (p[0] - anchor.midX) * inv;
    rest[4 * vi + 1] = 0.792 + (p[1] - refOrigin[1]) * inv;
    rest[4 * vi + 2] = 0.109 + (p[2] - refOrigin[2]) * inv;
    rest[4 * vi + 3] = 0;
    uv[2 * vi] = uCoord;
    uv[2 * vi + 1] = vCoord;
    anat[4 * vi] = a1[0];
    anat[4 * vi + 1] = a1[1];
    anat[4 * vi + 2] = a1[2];
    anat[4 * vi + 3] = a1[3];
    anat2[4 * vi] = a2[0];
    anat2[4 * vi + 1] = a2[1];
    anat2[4 * vi + 2] = a2[2];
    anat2[4 * vi + 3] = a2[3];
  };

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

      const minCenters: Vec[] = [];
      const minFrames: { T: Vec; U: Vec; V: Vec }[] = [];
      const tStart = clamp(0.11 - cleftLenShift * 0.4, 0.07, 0.15);
      const tEnd = clamp(0.89 + cleftLenShift * 0.6, 0.83, 0.95);
      for (let r = 0; r < MIN_RINGS; r++) {
        const s = r / (MIN_RINGS - 1);
        const tSpine = mix(tStart, tEnd, s);
        const { p, T } = evalSpine(spine, spineU, spineT, tSpine);
        const out = outwardAt(T);
        const arch = skewEnv(s, vSpec.minoraPeak) ** 0.72;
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
        const env = skewEnv(s, vSpec.minoraPeak);
        const endTaper = Math.sin(s * Math.PI);
        // Small positive floor at embedded endpoints guarantees strictly nonzero cap triangle areas.
        const scallop =
          1 +
          (0.18 * Math.sin(s * 13 + phase + side * 1.4) +
            0.1 * Math.cos(s * 23 - phase * 0.8 + side * 0.7) +
            0.05 * Math.sin(s * 35 + phase * 1.3)) *
            ruffleGain *
            endTaper;
        const profile = Math.max(0.08, env ** 0.78) * scallop;
        const hPetal = petalHeight * profile;
        const edgeWave =
          (0.00125 * Math.sin(s * 13 + phase * side) +
            0.00055 * Math.cos(s * 23 - phase) +
            0.00025 * Math.sin(s * 33 + phase * 0.6)) *
          ruffleGain *
          endTaper *
          bodyScale;
        // Lateral outward wing sweep (+U on left, -U on right) for butterfly/flared wings vs sleek downward curtains.
        const flareOut =
          side * vSpec.minoraFlare * clamp(asymSide, 0.35, 1.45) * 0.0072 * env * bodyScale;
        const maxWingRoom = Math.max(0.001, thighHalf * 0.72 - Math.abs(c[0] - midX));
        const clampedFlare = clamp(flareOut, -maxWingRoom, maxWingRoom);

        for (let k = 0; k <= MIN_SEGS; k++) {
          const phi = (2 * Math.PI * (k % MIN_SEGS)) / MIN_SEGS;
          const cp = Math.cos(phi);
          const sp = Math.sin(phi); // +1 free scalloped margin, -1 embedded base inside cleft
          const tipFactor = smooth(-0.15, 0.95, sp);
          // Fuller rounded velvet rim on tulip/puffy petals, finer supple wafer taper on curtains/butterflies.
          const edgeRound = mix(0.46, 0.76, clamp((vSpec.minoraThickness - 0.65) / 0.8, 0, 1));
          const thick =
            petalThick * (0.4 + 0.6 * (1 - tipFactor * (1 - edgeRound))) * (0.32 + 0.68 * endTaper);
          const ox = cp * thick + edgeWave * tipFactor + clampedFlare * tipFactor ** 1.3;
          const oy = sp > 0 ? sp * hPetal : sp * 0.003 * bodyScale;

          const px = c[0] + ox * U[0] + oy * V[0];
          const py = c[1] + ox * U[1] + oy * V[1];
          const pz = c[2] + ox * U[2] + oy * V[2];

          const isInner = smooth(-0.2, 0.65, -cp * side);
          const marginDark = tipFactor * smooth(0.08, 0.82, env);
          const pigment = clamp(
            0.18 + (0.28 + 0.58 * vSpec.marginDarkening) * marginDark * (1 - 0.35 * isInner),
            0,
            1,
          );
          const glansLike = clamp(0.32 + 0.52 * isInner + 0.14 * arousal, 0, 1);
          const mucosa = clamp(0.34 + 0.52 * isInner + 0.25 * arousal - 0.22 * marginDark, 0.12, 1);
          const rugae =
            (0.34 + 0.32 * vSpec.minoraRuffle) * (1 - 0.5 * isInner) * (0.65 + 0.35 * tipFactor);
          const baseAo = 1 - 0.66 * (1 - smooth(-0.25, 0.48, sp));
          const openness = clamp(baseAo * (0.72 + 0.28 * tipFactor), 0.14, 0.96);

          writeVert(
            baseOff + r * minStride + k,
            [px, py, pz],
            k / MIN_SEGS,
            s * 3.0,
            [glansLike, pigment, rugae, openness],
            [0, mucosa, clamp(0.22 + 0.78 * arousal, 0, 1), 0],
          );
        }
      }
      writeCapRim(pos, rest, uv, anat, anat2, baseOff, tube.backRim, MIN_SEGS, -1);
      writeCapRim(
        pos,
        rest,
        uv,
        anat,
        anat2,
        baseOff + (MIN_RINGS - 1) * minStride,
        tube.tipRim,
        MIN_SEGS,
        1,
      );
      const m0 = minCenters[0]!;
      const mT0 = minFrames[0]!.T;
      const mEnd = minCenters[MIN_RINGS - 1]!;
      const mTEnd = minFrames[MIN_RINGS - 1]!.T;
      writeVert(
        tube.backPole,
        [m0[0] - 0.0008 * mT0[0], m0[1] - 0.0008 * mT0[1], m0[2] - 0.0008 * mT0[2]],
        0.5,
        0.5,
        [0.4, 0.35, 0.2, 0.22],
        [0, 0.55, arousal, 0],
      );
      writeVert(
        tube.tipPole,
        [mEnd[0] + 0.0008 * mTEnd[0], mEnd[1] + 0.0008 * mTEnd[1], mEnd[2] + 0.0008 * mTEnd[2]],
        0.5,
        0.5,
        [0.4, 0.35, 0.2, 0.22],
        [0, 0.55, arousal, 0],
      );
    }

    // 2. CLITORAL PREPUCE (HOOD) — smoothly nested cowled fold inside the upper commissure
    // with matte outer labial skin shading (zero detached pale rim) and exact Menger curvature capping.
    const { p: clitBase, T: clitT } = evalSpine(spine, spineU, spineT, 0.2);
    const clitOut = outwardAt(clitT);
    const hoodRetract = 0.016 * arousal + 0.024 * (1 - vSpec.hoodCoverage);
    const hoodArchDepth = (0.06 + 0.025 * vSpec.hoodCoverage) * vSpec.clitorisScale;
    const hoodLatSpan = (0.0054 + 0.0014 * spread01) * vSpec.clitorisScale * bodyScale;
    const hoodBaseDepth = isTightSlit ? -0.0104 : -0.0091;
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
    for (let r = 0; r < HOOD_RINGS; r++) {
      const s = r / (HOOD_RINGS - 1);
      const env = Math.sin(s * Math.PI) ** 0.78;
      const c = hoodCenters[r]!;
      const { U, V } = hoodFrames[r]!;
      const desiredR =
        (0.00065 + (0.00065 + 0.00028 * vSpec.hoodCoverage) * env) *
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
        const l1 = Math.hypot(d1x, d1y, d1z);
        const l2 = Math.hypot(d2x, d2y, d2z);
        const l3 = Math.hypot(cPt[0] - a[0], cPt[1] - a[1], cPt[2] - a[2]);
        const cx = d1y * d2z - d1z * d2y;
        const cy = d1z * d2x - d1x * d2z;
        const cz = d1x * d2y - d1y * d2x;
        const twiceArea = Math.hypot(cx, cy, cz);
        if (twiceArea > 1e-12) {
          const bendRadius = (l1 * l2 * l3) / (2 * twiceArea);
          maxSafeR = 0.32 * bendRadius;
        }
      }
      const rr = Math.max(0.00035 * bodyScale, Math.min(desiredR, maxSafeR));
      for (let k = 0; k <= HOOD_SEGS; k++) {
        const phi = (2 * Math.PI * (k % HOOD_SEGS)) / HOOD_SEGS;
        const cp = Math.cos(phi);
        const sp = Math.sin(phi);
        const px = c[0] + rr * (cp * 0.82 * U[0] + sp * 1.02 * V[0]);
        const py = c[1] + rr * (cp * 0.82 * U[1] + sp * 1.02 * V[1]);
        const pz = c[2] + rr * (cp * 0.82 * U[2] + sp * 1.02 * V[2]);
        const openness = clamp(
          (0.16 + 0.3 * smooth(-0.4, 0.8, sp)) * (0.52 + 0.48 * env),
          0.1,
          0.54,
        );
        const hoodPig = clamp(0.32 + 0.4 * vSpec.marginDarkening, 0.22, 0.88);
        writeVert(
          offHood + r * hoodStride + k,
          [px, py, pz],
          k / HOOD_SEGS,
          s * 1.4,
          [0.18, hoodPig, 0.28, openness],
          [0, 0.22 + 0.22 * arousal, 0.18 + 0.62 * arousal, 0],
        );
      }
    }
    writeCapRim(pos, rest, uv, anat, anat2, offHood, hoodTube.backRim, HOOD_SEGS, -1);
    writeCapRim(
      pos,
      rest,
      uv,
      anat,
      anat2,
      offHood + (HOOD_RINGS - 1) * hoodStride,
      hoodTube.tipRim,
      HOOD_SEGS,
      1,
    );
    const h0 = hoodCenters[0]!;
    const hT0 = hoodFrames[0]!.T;
    const hEnd = hoodCenters[HOOD_RINGS - 1]!;
    const hTEnd = hoodFrames[HOOD_RINGS - 1]!.T;
    writeVert(
      hoodTube.backPole,
      [h0[0] - 0.0006 * hT0[0], h0[1] - 0.0006 * hT0[1], h0[2] - 0.0006 * hT0[2]],
      0.5,
      0.5,
      [0.18, 0.4, 0.25, 0.14],
      [0, 0.22, arousal, 0],
    );
    writeVert(
      hoodTube.tipPole,
      [hEnd[0] + 0.0006 * hTEnd[0], hEnd[1] + 0.0006 * hTEnd[1], hEnd[2] + 0.0006 * hTEnd[2]],
      0.5,
      0.5,
      [0.18, 0.4, 0.25, 0.14],
      [0, 0.22, arousal, 0],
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
    for (let r = 0; r < CLIT_RINGS; r++) {
      const s = r / (CLIT_RINGS - 1);
      const dome = Math.sin(s * Math.PI * 0.88 + 0.15) ** 0.75;
      const rad = clitR * dome;
      const cx = clitRoot[0] + clitTDir[0] * clitLen * s;
      const cy = clitRoot[1] + clitTDir[1] * clitLen * s;
      const cz = clitRoot[2] + clitTDir[2] * clitLen * s;
      for (let k = 0; k <= CLIT_SEGS; k++) {
        const phi = (2 * Math.PI * (k % CLIT_SEGS)) / CLIT_SEGS;
        const cp = Math.cos(phi);
        const sp = Math.sin(phi);
        const px = cx + rad * (cp * clitU[0] + sp * 1.1 * clitV[0]);
        const py = cy + rad * (cp * clitU[1] + sp * 1.1 * clitV[1]);
        const pz = cz + rad * (cp * clitU[2] + sp * 1.1 * clitV[2]);
        const open = clamp(
          0.32 + 0.52 * smooth(0.1, 0.7, s) + 0.1 * (1 - vSpec.hoodCoverage),
          0.18,
          0.96,
        );
        writeVert(
          offClit + r * clitStride + k,
          [px, py, pz],
          k / CLIT_SEGS,
          s,
          [1.0, 0.14, 0, open],
          [0, 0.78 + 0.22 * arousal, 0.35 + 0.65 * arousal, 0],
        );
      }
    }
    writeCapRim(pos, rest, uv, anat, anat2, offClit, clitTube.backRim, CLIT_SEGS, -1);
    writeCapRim(
      pos,
      rest,
      uv,
      anat,
      anat2,
      offClit + (CLIT_RINGS - 1) * clitStride,
      clitTube.tipRim,
      CLIT_SEGS,
      1,
    );
    writeVert(
      clitTube.backPole,
      [
        clitRoot[0] - 0.0005 * clitTDir[0],
        clitRoot[1] - 0.0005 * clitTDir[1],
        clitRoot[2] - 0.0005 * clitTDir[2],
      ],
      0.5,
      0.5,
      [1, 0.15, 0, 0.22],
      [0, 0.82, arousal, 0],
    );
    writeVert(
      clitTube.tipPole,
      [
        clitRoot[0] + clitTDir[0] * (clitLen + 0.0005),
        clitRoot[1] + clitTDir[1] * (clitLen + 0.0005),
        clitRoot[2] + clitTDir[2] * (clitLen + 0.0005),
      ],
      0.5,
      0.5,
      [1, 0.14, 0, 0.92],
      [0, 0.92, 0.4 + 0.6 * arousal, 0],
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
    for (let r = 0; r < VEST_RINGS; r++) {
      const s = r / (VEST_RINGS - 1);
      const env = Math.sin(s * Math.PI) ** 1.12;
      const c = vestCenters[r]!;
      const { U, V } = vestFrames[r]!;
      const halfW =
        (0.001 +
          ((isTightSlit ? 0.0036 : 0.0052) + 0.003 * spread01) * env +
          partBase * 0.55 * env) *
        bodyScale;
      const depth = (0.0012 + 0.0028 * env) * bodyScale;
      const introitus = Math.exp(-(((s - 0.62) / 0.2) ** 2));
      const urethral = Math.exp(-(((s - 0.34) / 0.1) ** 2));

      for (let k = 0; k <= VEST_SEGS; k++) {
        const phi = (2 * Math.PI * (k % VEST_SEGS)) / VEST_SEGS;
        const cp = Math.cos(phi);
        const sp = Math.sin(phi);
        // Scale hollows with `env` so end rings remain strictly convex around the end caps.
        const centerHollow =
          sp > 0
            ? Math.exp(-((cp / 0.42) ** 2)) *
              (0.0014 + 0.0024 * introitus + 0.00055 * urethral) *
              env *
              bodyScale
            : 0;
        const ox = cp * halfW;
        const oy = sp * depth - centerHollow;
        const px = c[0] + ox * U[0] + oy * V[0];
        const py = c[1] + ox * U[1] + oy * V[1];
        const pz = c[2] + ox * U[2] + oy * V[2];

        const centerShade =
          Math.exp(-((cp / 0.46) ** 2)) * (0.42 + 0.58 * introitus + 0.16 * urethral);
        const openness = clamp(
          (1 - 0.74 * centerShade) * (0.36 + 0.35 * arousal + 0.12 * spread01),
          0.06,
          0.78,
        );
        writeVert(
          offVest + r * vestStride + k,
          [px, py, pz],
          k / VEST_SEGS,
          s * 1.6,
          [0.95, 0.12, 0.05, openness],
          [0, 0.88 + 0.12 * arousal, 0.35 + 0.65 * arousal, 0],
        );
      }
    }
    writeCapRim(pos, rest, uv, anat, anat2, offVest, vestTube.backRim, VEST_SEGS, -1);
    writeCapRim(
      pos,
      rest,
      uv,
      anat,
      anat2,
      offVest + (VEST_RINGS - 1) * vestStride,
      vestTube.tipRim,
      VEST_SEGS,
      1,
    );
    const v0 = vestCenters[0]!;
    const vT0 = vestFrames[0]!.T;
    const vEnd = vestCenters[VEST_RINGS - 1]!;
    const vTEnd = vestFrames[VEST_RINGS - 1]!.T;
    writeVert(
      vestTube.backPole,
      [v0[0] - 0.0007 * vT0[0], v0[1] - 0.0007 * vT0[1], v0[2] - 0.0007 * vT0[2]],
      0.5,
      0.5,
      [0.9, 0.15, 0, 0.14],
      [0, 0.85, arousal, 0],
    );
    writeVert(
      vestTube.tipPole,
      [vEnd[0] + 0.0007 * vTEnd[0], vEnd[1] + 0.0007 * vTEnd[1], vEnd[2] + 0.0007 * vTEnd[2]],
      0.5,
      0.5,
      [0.9, 0.15, 0, 0.14],
      [0, 0.85, arousal, 0],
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
    computeMeshTangents(pos, uv, 2, 0, normArr, idx, tangent, bodySeams);
    tangentAttr.needsUpdate = true;
  };

  update(initialState);

  const shown = new THREE.Mesh(geometry, material);
  shown.receiveShadow = true;
  shown.frustumCulled = false;

  const dark = new THREE.MeshBasicNodeMaterial();
  const caster = new THREE.Mesh(geometry, dark);
  caster.castShadow = true;
  caster.frustumCulled = false;
  return { shown, caster, update };
}

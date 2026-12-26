import { type BodyModel, clamp, mix, smooth } from "./model.ts";

/*
 * Pure-math sculpted bare five-toe forefoot geometry and coarse toe-mitten
 * retraction shared between `render/feet.ts`, `render/surface.ts`, and
 * `sim/dynamic.ts` (exact sole grounding hull with zero Three.js dependency).
 */

type Vec = readonly [number, number, number];

const unit2 = (x: number, z: number): readonly [number, number] => {
  const l = Math.sqrt(x * x + z * z) || 1;
  return [x / l, z / l];
};

interface FootFrame {
  side: 1 | -1;
  origin: Vec;
  eLat: Vec;
  eFwd: Vec;
  latMin: number;
  width: number;
  floorY: number;
  toeReach: number;
  dorsumAt: (u: number) => number;
}

/** Measures one posed foot's exact metatarsal frame, width, reach and dorsal arch in a single pass. */
function measureFoot(model: BodyModel, skin: Float32Array, side: 1 | -1): FootFrame {
  const { template: T, skinCount } = model;
  let heelX = 0;
  let heelZ = 0;
  let heelN = 0;
  let ballX = 0;
  let ballZ = 0;
  let ballN = 0;
  let floorY = Infinity;
  const ballVerts: number[] = [];
  const tipVerts: number[] = [];
  const dorsumVerts: number[] = [];

  for (let v = 0; v < skinCount; v++) {
    const t3 = 3 * v;
    const ax = T[t3]! * side;
    const ty = T[t3 + 1]!;
    if (ax <= 0.1 || ty > 0.085) continue;
    const tz = T[t3 + 2]!;
    const s4 = 4 * v;
    const px = skin[s4]!;
    const py = skin[s4 + 1]!;
    const pz = skin[s4 + 2]!;
    if (py < floorY) floorY = py;
    if (tz < -0.075 && ty < 0.055) {
      heelX += px;
      heelZ += pz;
      heelN++;
    }
    if (tz > 0.068 && tz < 0.088 && ty < 0.055) {
      ballX += px;
      ballZ += pz;
      ballN++;
      ballVerts.push(v);
    }
    if (tz > 0.135 && ty < 0.045) tipVerts.push(v);
    if (ty <= 0.065) {
      const uT = clamp((ax - 0.148) / 0.092, 0, 1);
      const zWebT = 0.094 + (0.074 - 0.094) * uT;
      if (Math.abs(tz - (zWebT - 0.008)) <= 0.012) dorsumVerts.push(v);
    }
  }
  const hx = heelN > 0 ? heelX / heelN : side * 0.17;
  const hz = heelN > 0 ? heelZ / heelN : -0.085;
  const bx = ballN > 0 ? ballX / ballN : side * 0.185;
  const bz = ballN > 0 ? ballZ / ballN : 0.078;
  const [fx, fz] = unit2(bx - hx, bz - hz);
  const eFwd: Vec = [fx, 0, fz];
  // Points strictly from medial (big toe) toward lateral (little toe) on both left and right feet.
  const eLat: Vec = [side * fz, 0, -side * fx];
  const safeFloor = Number.isFinite(floorY) ? Math.max(0.0004, floorY + 0.0012) : 0.001;
  const origin: Vec = [bx, safeFloor, bz];

  let latMin = Infinity;
  let latMax = -Infinity;
  for (let i = 0; i < ballVerts.length; i++) {
    const s4 = 4 * ballVerts[i]!;
    const dx = skin[s4]! - origin[0];
    const dz = skin[s4 + 2]! - origin[2];
    const lat = dx * eLat[0] + dz * eLat[2];
    if (lat < latMin) latMin = lat;
    if (lat > latMax) latMax = lat;
  }
  if (!Number.isFinite(latMin) || latMax - latMin < 0.04) {
    latMin = -0.044;
    latMax = 0.044;
  }
  const width = latMax - latMin;

  let toeReach = 0.065;
  for (let i = 0; i < tipVerts.length; i++) {
    const s4 = 4 * tipVerts[i]!;
    const dx = skin[s4]! - origin[0];
    const dz = skin[s4 + 2]! - origin[2];
    const fwd = dx * eFwd[0] + dz * eFwd[2];
    if (fwd > toeReach) toeReach = fwd;
  }

  // Fit 6-bin dorsal height profile right along the diagonal metatarsal-toe junction
  // (matching the sloped dorsum in `retractBareFeet` so toe roots emerge tangentially with zero cuff).
  const bins = 6;
  const maxY = new Float32Array(bins);
  const invWidth = 1 / width;
  for (let i = 0; i < dorsumVerts.length; i++) {
    const s4 = 4 * dorsumVerts[i]!;
    const dx = skin[s4]! - origin[0];
    const dy = skin[s4 + 1]! - safeFloor;
    const dz = skin[s4 + 2]! - origin[2];
    const u = clamp((dx * eLat[0] + dz * eLat[2] - latMin) * invWidth, 0, 0.999);
    const b = Math.floor(u * bins);
    if (dy > maxY[b]!) maxY[b] = dy;
  }
  const defaults = [0.026, 0.026, 0.024, 0.021, 0.018, 0.015];
  for (let b = 0; b < bins; b++) {
    if (maxY[b]! < 0.012) maxY[b] = defaults[b]!;
  }
  const dorsumAt = (u: number): number => {
    const f = clamp(u, 0, 1) * (bins - 1);
    const i = Math.min(bins - 2, Math.floor(f));
    return mix(maxY[i]!, maxY[i + 1]!, f - i);
  };

  return { side, origin, eLat, eFwd, latMin, width, floorY: safeFloor, toeReach, dorsumAt };
}

interface ToeSpec {
  u: number;
  halfW: number;
  web: number;
  tip: number;
  heightShare: number;
  curve: number;
  roll: number;
  nailStart: number;
  nailEnd: number;
  nailCosHalf: number;
}

const TOES: readonly ToeSpec[] = [
  {
    u: 0.132,
    halfW: 0.122,
    web: 0.22,
    tip: 1.0,
    heightShare: 0.56,
    curve: -0.0005,
    roll: -0.05,
    nailStart: 0.65,
    nailEnd: 0.945,
    nailCosHalf: 0.72,
  },
  {
    u: 0.368,
    halfW: 0.078,
    web: 0.16,
    tip: 0.985,
    heightShare: 0.46,
    curve: 0,
    roll: 0.02,
    nailStart: 0.69,
    nailEnd: 0.94,
    nailCosHalf: 0.65,
  },
  {
    u: 0.545,
    halfW: 0.074,
    web: 0.07,
    tip: 0.86,
    heightShare: 0.44,
    curve: -0.0005,
    roll: 0.06,
    nailStart: 0.7,
    nailEnd: 0.935,
    nailCosHalf: 0.63,
  },
  {
    u: 0.712,
    halfW: 0.07,
    web: -0.03,
    tip: 0.71,
    heightShare: 0.44,
    curve: -0.001,
    roll: 0.11,
    nailStart: 0.71,
    nailEnd: 0.93,
    nailCosHalf: 0.6,
  },
  {
    u: 0.874,
    halfW: 0.072,
    web: -0.15,
    tip: 0.535,
    heightShare: 0.45,
    curve: -0.0018,
    roll: 0.19,
    nailStart: 0.73,
    nailEnd: 0.925,
    nailCosHalf: 0.55,
  },
];

const TOE_RINGS = 28;
const TOE_SEGS = 28;
const WEB_U = 8;
const WEB_V = 12;
const TOE_COS = Float64Array.from({ length: TOE_SEGS }, (_, k) =>
  Math.cos((2 * Math.PI * k) / TOE_SEGS),
);
const TOE_SIN = Float64Array.from({ length: TOE_SEGS }, (_, k) =>
  Math.sin((2 * Math.PI * k) / TOE_SEGS),
);
const TOE_S = Float64Array.from({ length: TOE_RINGS }, (_, r) => {
  const tLin = r / (TOE_RINGS - 1);
  return tLin < 0.7 ? tLin : 0.7 + 0.3 * Math.sin(((tLin - 0.7) / 0.3) * (Math.PI / 2));
});

/** Pure CPU vertex/index buffers for one or both sculpted bare 5-toe forefeet. */
export interface BareFootData {
  readonly pos: Float32Array<ArrayBuffer>;
  readonly rest: Float32Array<ArrayBuffer>;
  readonly anat: Float32Array<ArrayBuffer>;
  readonly idx: Uint32Array<ArrayBuffer>;
  readonly shadowIdx: Uint32Array<ArrayBuffer>;
  readonly sCount: number;
}

interface Builder {
  pos: Float32Array<ArrayBuffer>;
  rest: Float32Array<ArrayBuffer>;
  anat: Float32Array<ArrayBuffer>;
  idx: Uint32Array<ArrayBuffer>;
  shadowIdx: Uint32Array<ArrayBuffer>;
  vCount: number;
  iCount: number;
  sCount: number;
}

function addPoint(
  b: Builder,
  frame: FootFrame,
  lat: number,
  y: number,
  fwd: number,
  a0: number,
  a1: number,
  a2: number,
  a3: number,
): number {
  const index = b.vCount++;
  const p3 = 3 * index;
  const p4 = 4 * index;
  b.pos[p3] = frame.origin[0] + lat * frame.eLat[0] + fwd * frame.eFwd[0];
  b.pos[p3 + 1] = frame.floorY + y;
  b.pos[p3 + 2] = frame.origin[2] + lat * frame.eLat[2] + fwd * frame.eFwd[2];
  const u = (lat - frame.latMin) / frame.width;
  b.rest[p4] = frame.side * (0.148 + u * 0.092);
  b.rest[p4 + 1] = Math.max(0.001, y);
  b.rest[p4 + 2] = 0.078 + (fwd / Math.max(frame.toeReach, 0.04)) * 0.072;
  b.rest[p4 + 3] = 0;
  b.anat[p4] = a0;
  b.anat[p4 + 1] = a1;
  b.anat[p4 + 2] = a2;
  b.anat[p4 + 3] = a3;
  return index;
}

function pushTri(arr: Uint32Array, at: number, a: number, c: number, d: number): number {
  arr[at] = a;
  arr[at + 1] = c;
  arr[at + 2] = d;
  return at + 3;
}

function pushQuad(
  arr: Uint32Array,
  at: number,
  side: 1 | -1,
  a: number,
  c: number,
  d: number,
  e: number,
): number {
  if (side > 0) {
    arr[at] = a;
    arr[at + 1] = c;
    arr[at + 2] = d;
    arr[at + 3] = a;
    arr[at + 4] = d;
    arr[at + 5] = e;
  } else {
    arr[at] = a;
    arr[at + 1] = d;
    arr[at + 2] = c;
    arr[at + 3] = a;
    arr[at + 4] = e;
    arr[at + 5] = d;
  }
  return at + 6;
}

function buildToe(b: Builder, frame: FootFrame, toe: ToeSpec, toeIdx: number): void {
  const rings = TOE_RINGS;
  const segs = TOE_SEGS;
  const baseLat = frame.latMin + toe.u * frame.width;
  const startFwd = toe.web * frame.toeReach - 0.022;
  const endFwd = toe.tip * frame.toeReach;
  const length = Math.max(0.028, endFwd - startFwd);
  const halfW0 = toe.halfW * frame.width;
  const dorsumH = frame.dorsumAt(toe.u);
  const targetAtWeb = 0.023 - 0.007 * toe.u;
  const webDorsum = dorsumH > targetAtWeb ? dorsumH + (targetAtWeb - dorsumH) * 0.55 : dorsumH;
  const toeH = clamp(webDorsum * (toeIdx === 0 ? 0.86 : 0.74), 0.011, 0.0215);
  const cr = Math.cos(toe.roll);
  const sr = Math.sin(toe.roll);
  const nailMid = 0.5 * (toe.nailStart + toe.nailEnd);
  const nailInvHalf = 1 / (0.5 * (toe.nailEnd - toe.nailStart));
  const invNailCos = 1 / toe.nailCosHalf;

  const base = b.vCount;
  for (let r = 0; r < rings; r++) {
    const s = TOE_S[r]!;
    const fwd = mix(startFwd, endFwd, s);
    const latCenter = baseLat + toe.curve * smooth(0.22, 0.96, s);

    const tipCap = s < 0.84 ? 1 : Math.sqrt(Math.max(1e-5, 1 - ((s - 0.84) / 0.16) ** 2.15));
    const rootFlare = 1 + 0.18 * (1 - smooth(0.0, 0.28, s));
    const neckDip = 1 - 0.08 * Math.exp(-(((s - 0.52) / 0.15) ** 2));
    const pulpSwell = 1 + 0.045 * Math.exp(-(((s - 0.8) / 0.12) ** 2));
    const rx = halfW0 * rootFlare * neckDip * pulpSwell * tipCap;

    const rootTop = webDorsum * 1.03;
    const knuckle = 0.0011 * Math.exp(-(((s - 0.58) / 0.11) ** 2));
    const nailFlat = -0.0007 * smooth(0.68, 0.82, s) * (1 - smooth(0.89, 0.96, s));
    const backEmbed = -0.0028 * (1 - smooth(0.0, 0.26, s));
    const rawTop =
      mix(rootTop, toeH * (0.94 + 0.06 * (1 - s)), smooth(0.18, 0.48, s)) +
      knuckle +
      nailFlat +
      backEmbed;
    const archLift = (toeIdx === 0 ? 0.0012 : 0.0024) * Math.exp(-(((s - 0.42) / 0.15) ** 2));
    const rawBot = 0.0004 + archLift * (1 - smooth(0.55, 0.72, s));
    const midY = 0.5 * (rawTop + rawBot);
    const halfH = Math.max(0.0015, 0.5 * (rawTop - rawBot)) * tipCap;
    const tipCenterY = mix(midY, 0.0004 + toeH * 0.42, smooth(0.75, 1.0, s));
    const padFlatBase = smooth(0.52, 0.75, s);
    const trimFade = 1 - smooth(0.0, 0.36, s);
    const nailV = (s - nailMid) * nailInvHalf;
    const nailVSign = Math.sign(nailV);
    const isTopS =
      smooth(toe.nailStart - 0.1, toe.nailStart - 0.02, s) *
      smooth(toe.nailEnd + 0.06, toe.nailEnd + 0.01, s);
    const interdigitalS = 1 - smooth(0.08, 0.65, s);

    for (let k = 0; k < segs; k++) {
      const c = TOE_COS[k]!;
      const e = TOE_SIN[k]!;
      const padFlat = e < 0 ? padFlatBase : 0;
      const pwr = mix(2.05, 2.75, padFlat);
      const scaleSuper = (Math.abs(c) ** pwr + Math.abs(e) ** pwr) ** (-1 / pwr);
      const edgeTrim = (toeIdx === 0 && c < 0) || (toeIdx === 4 && c > 0) ? 1 - 0.14 * trimFade : 1;
      const lx = c * scaleSuper * rx * edgeTrim;
      let ly = e * scaleSuper * halfH;

      const nailU = c * invNailCos;
      const isTop = smooth(0.24, 0.48, e) * isTopS;
      if (isTop > 0.01) {
        const edge = Math.max(Math.abs(nailU), Math.abs(nailV + nailU * nailU * nailVSign * 0.24));
        const plateLift = (1 - smooth(0.95, 1.04, edge)) * 0.00042 * isTop;
        const cuticleDip = Math.exp(-(((edge - 1.07) / 0.09) ** 2)) * 0.00028 * isTop;
        ly += plateLift - cuticleDip;
      }

      const rxRot = lx * cr - ly * sr;
      const ryRot = lx * sr + ly * cr;
      const y = Math.max(0.0003, tipCenterY + ryRot);

      const interdigital =
        (1 - Math.abs(e)) *
        interdigitalS *
        ((toeIdx === 0 && c < 0) || (toeIdx === 4 && c > 0) ? 0.15 : 0.78);
      const under = e < -0.25 ? (-e - 0.25) * 0.72 : 0;
      const openness = clamp(1 - Math.max(interdigital, under * 0.85), 0.18, 1);

      addPoint(b, frame, latCenter + rxRot, y, fwd, nailU, nailV, isTop, openness);
    }
  }

  const backNailV = (0 - nailMid) * nailInvHalf;
  const tipNailV = (1 - nailMid) * nailInvHalf;
  const backCap = addPoint(
    b,
    frame,
    baseLat,
    dorsumH * 0.42,
    startFwd - 0.002,
    0,
    backNailV,
    0,
    0.3,
  );
  const tipCap = addPoint(
    b,
    frame,
    baseLat + toe.curve,
    0.0004 + toeH * 0.42,
    endFwd + length * 0.012,
    0,
    tipNailV,
    0,
    0.92,
  );

  const firstRow = base;
  const lastRow = base + (rings - 1) * segs;
  for (let k = 0; k < segs; k++) {
    const kn = (k + 1) % segs;
    if (frame.side > 0) {
      b.iCount = pushTri(b.idx, b.iCount, backCap, firstRow + kn, firstRow + k);
      b.iCount = pushTri(b.idx, b.iCount, tipCap, lastRow + k, lastRow + kn);
    } else {
      b.iCount = pushTri(b.idx, b.iCount, backCap, firstRow + k, firstRow + kn);
      b.iCount = pushTri(b.idx, b.iCount, tipCap, lastRow + kn, lastRow + k);
    }
  }
  for (let r = 0; r < rings - 1; r++) {
    const rowA = base + r * segs;
    const rowC = base + (r + 1) * segs;
    for (let k = 0; k < segs; k++) {
      const kn = (k + 1) % segs;
      b.iCount = pushQuad(b.idx, b.iCount, frame.side, rowA + k, rowA + kn, rowC + kn, rowC + k);
    }
  }

  for (let k = 0; k < segs; k += 2) {
    const kn = (k + 2) % segs;
    if (frame.side > 0) {
      b.sCount = pushTri(b.shadowIdx, b.sCount, backCap, firstRow + kn, firstRow + k);
      b.sCount = pushTri(b.shadowIdx, b.sCount, tipCap, lastRow + k, lastRow + kn);
    } else {
      b.sCount = pushTri(b.shadowIdx, b.sCount, backCap, firstRow + k, firstRow + kn);
      b.sCount = pushTri(b.shadowIdx, b.sCount, tipCap, lastRow + kn, lastRow + k);
    }
  }
  const sRings: number[] = [];
  for (let r = 0; r < rings - 1; r += 2) sRings.push(r);
  if (sRings[sRings.length - 1] !== rings - 1) sRings.push(rings - 1);
  for (let ri = 0; ri < sRings.length - 1; ri++) {
    const rowA = base + sRings[ri]! * segs;
    const rowC = base + sRings[ri + 1]! * segs;
    for (let k = 0; k < segs; k += 2) {
      const kn = (k + 2) % segs;
      b.sCount = pushQuad(
        b.shadowIdx,
        b.sCount,
        frame.side,
        rowA + k,
        rowA + kn,
        rowC + kn,
        rowC + k,
      );
    }
  }
}

function buildWeb(b: Builder, frame: FootFrame, left: ToeSpec, right: ToeSpec): void {
  const u0 = left.u + left.halfW * 0.35;
  const u1 = right.u - right.halfW * 0.35;
  const webFwd = 0.5 * (left.web + right.web) * frame.toeReach;
  const startFwd = webFwd - 0.022;
  const endFwd = webFwd + 0.008;
  const stepsU = WEB_U;
  const stepsV = WEB_V;
  const rowStride = stepsU + 1;
  const base = b.vCount;

  for (let iv = 0; iv <= stepsV; iv++) {
    const t = iv / stepsV;
    const angle = t * Math.PI;
    const sinA = Math.sin(angle);
    const cosA = Math.cos(angle);
    const fwd = mix(startFwd, endFwd, sinA);
    const backTuck = -0.0022 * (1 - sinA) * (angle < Math.PI * 0.5 ? 1 : 0);
    const yBlend = 0.5 - 0.5 * cosA;
    const openness = clamp(0.24 + 0.72 * Math.abs(cosA), 0.2, 0.96);
    for (let iu = 0; iu <= stepsU; iu++) {
      const f = iu / stepsU;
      const sinF = Math.sin(f * Math.PI);
      const u = mix(u0, u1, f);
      const lat = frame.latMin + u * frame.width;
      const dorsum = frame.dorsumAt(u);
      const targetAtWeb = 0.023 - 0.007 * u;
      const webDorsum = dorsum > targetAtWeb ? dorsum + (targetAtWeb - dorsum) * 0.55 : dorsum;
      const scoop = 1 - 0.22 * sinF * sinA;
      const topY = Math.max(0.009, webDorsum * 0.92 * scoop + backTuck);
      const y = mix(topY, 0.0012, yBlend);
      const fwdScoop = fwd - 0.0038 * sinF * sinA;
      addPoint(b, frame, lat, y, fwdScoop, 0, -5, 0, openness);
    }
  }
  for (let iv = 0; iv < stepsV; iv++) {
    const rowA = base + iv * rowStride;
    const rowB = base + (iv + 1) * rowStride;
    for (let iu = 0; iu < stepsU; iu++) {
      b.iCount = pushQuad(
        b.idx,
        b.iCount,
        frame.side,
        rowA + iu,
        rowB + iu,
        rowB + iu + 1,
        rowA + iu + 1,
      );
    }
  }
  for (let iv = 0; iv < stepsV; iv += 2) {
    const rowA = base + iv * rowStride;
    const rowB = base + Math.min(stepsV, iv + 2) * rowStride;
    for (let iu = 0; iu < stepsU; iu += 2) {
      const iu2 = Math.min(stepsU, iu + 2);
      b.sCount = pushQuad(
        b.shadowIdx,
        b.sCount,
        frame.side,
        rowA + iu,
        rowB + iu,
        rowB + iu2,
        rowA + iu2,
      );
    }
  }
}

/** Builds pure CPU buffers for one or both sculpted bare 5-toe forefeet (`sides = [1]` or `[-1]` or `[1, -1]`). */
export function buildBareFootData(
  model: BodyModel,
  skin4: Float32Array,
  sides: readonly (1 | -1)[],
): BareFootData {
  const vertsPerToe = TOE_RINGS * TOE_SEGS + 2;
  const vertsPerWeb = (WEB_U + 1) * (WEB_V + 1);
  const totalVerts = sides.length * (TOES.length * vertsPerToe + (TOES.length - 1) * vertsPerWeb);
  const trisPerToe = (TOE_RINGS - 1) * TOE_SEGS * 2 + TOE_SEGS * 2;
  const trisPerWeb = WEB_U * WEB_V * 2;
  const totalIdx = sides.length * (TOES.length * trisPerToe + (TOES.length - 1) * trisPerWeb) * 3;
  const shadowCap = Math.ceil(totalIdx / 2);

  const b: Builder = {
    pos: new Float32Array(totalVerts * 3),
    rest: new Float32Array(totalVerts * 4),
    anat: new Float32Array(totalVerts * 4),
    idx: new Uint32Array(totalIdx),
    shadowIdx: new Uint32Array(shadowCap),
    vCount: 0,
    iCount: 0,
    sCount: 0,
  };
  for (const side of sides) {
    const frame = measureFoot(model, skin4, side);
    for (let i = 0; i < TOES.length; i++) buildToe(b, frame, TOES[i]!, i);
    for (let i = 0; i < TOES.length - 1; i++) buildWeb(b, frame, TOES[i]!, TOES[i + 1]!);
  }
  return {
    pos: b.pos,
    rest: b.rest,
    anat: b.anat,
    idx: b.idx,
    shadowIdx: b.shadowIdx,
    sCount: b.sCount,
  };
}

/**
 * Smoothly tapers GNM's coarse toe-mitten into the metatarsal-toe web line in
 * bare mode using a strictly monotone C1 exponential compression beyond `zLimit`
 * so forward edges never reverse or fold backward on control or subdivided meshes.
 */
export function retractBareFeet(model: BodyModel, bareSkin: Float32Array): void {
  const { template: T, skinCount } = model;
  const footVerts: [number[], number[]] = [[], []];
  const webSum = [0, 0];
  const webN = [0, 0];
  const ballMidX = [0, 0];
  const ballN = [0, 0];

  for (let v = 0; v < skinCount; v++) {
    const t3 = 3 * v;
    const ty = T[t3 + 1]!;
    if (ty > 0.072) continue;
    const tx = T[t3]!;
    const ax = Math.abs(tx);
    if (ax < 0.1) continue;
    const si = tx >= 0 ? 0 : 1;
    footVerts[si]!.push(v);
    if (ty <= 0.065) {
      const tz = T[t3 + 2]!;
      if (tz > 0.078 && tz < 0.094) {
        webSum[si]! += bareSkin[4 * v + 2]!;
        webN[si]!++;
      }
      if (tz > 0.07 && tz < 0.09) {
        ballMidX[si]! += bareSkin[4 * v]!;
        ballN[si]!++;
      }
    }
  }

  for (let si = 0; si < 2; si++) {
    const side = si === 0 ? 1 : -1;
    const ballZ = webN[si]! > 0 ? webSum[si]! / webN[si]! : 0.085;
    const midX = ballN[si]! > 0 ? ballMidX[si]! / ballN[si]! : side * 0.175;
    const zLimit = ballZ - 0.012;
    const span = 0.015;
    const verts = footVerts[si]!;
    for (let i = 0; i < verts.length; i++) {
      const v = verts[i]!;
      const t3 = 3 * v;
      const s4 = 4 * v;
      const ax = T[t3]! * side;
      const tz = T[t3 + 2]!;
      const uFoot = Math.min(1, Math.max(0, (ax - 0.148) / 0.092));
      const zWebT = 0.094 + (0.074 - 0.094) * uFoot;
      const slopeRaw = (tz - (zWebT - 0.032)) / 0.036;
      if (slopeRaw > 0) {
        const st = Math.min(1, slopeRaw);
        const sBlend = st * st * (3 - 2 * st);
        const targetTop = 0.023 - 0.007 * uFoot;
        const py = bareSkin[s4 + 1]!;
        if (py > targetTop) {
          bareSkin[s4 + 1] = py + (targetTop - py) * 0.55 * sBlend;
        }
      }
      const pz = bareSkin[s4 + 2]!;
      if (pz > zLimit) {
        bareSkin[s4 + 2] = zLimit + span * (1 - Math.exp(-(pz - zLimit) / span));
      }
      const raw = (tz - (zWebT - 0.002)) / 0.024;
      if (raw <= 0) continue;
      const t = Math.min(1, raw);
      const retract = t * t * (3 - 2 * t);
      const py = bareSkin[s4 + 1]!;
      const targetCoreY = 0.01 + 0.003 * (1 - uFoot);
      bareSkin[s4 + 1] = py + (targetCoreY - py) * 0.82 * retract;
      const px = bareSkin[s4]!;
      bareSkin[s4] = px + (midX - px) * 0.22 * retract;
    }
  }
}

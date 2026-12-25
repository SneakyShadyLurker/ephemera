import type { FigureSpec } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { random } from "../body/face.ts";
import { type BodyModel, clamp, mix, smooth } from "../body/model.ts";

/*
 * High-poly sculpted adult male external pelvic anatomy, anchored directly to
 * each individual's posed pubic symphysis, pelvic arch and inner-thigh
 * clearance on `shape.skin`. Shares the main skin material's physical melanin/
 * blood optics and screen-space subsurface scattering so junctions vanish.
 */

type Vec = [number, number, number];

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

interface PelvisAnchor {
  pubicRoot: Vec;
  scrotalFront: Vec;
  perineum: Vec;
  thighHalf: number;
  scale: number;
  sideCurve: number;
}

/** Finds the closest skin vertex to a canonical template point. */
function nearestPosed(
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
  return [skin[4 * bestV]!, skin[4 * bestV + 1]!, skin[4 * bestV + 2]!];
}

function measurePelvis(model: BodyModel, skin: Float32Array, spec: FigureSpec): PelvisAnchor {
  const pubicRoot = nearestPosed(model, skin, 0, 0.806, 0.118);
  const scrotalFront = nearestPosed(model, skin, 0, 0.786, 0.095);
  const perineum = nearestPosed(model, skin, 0, 0.768, 0.055);
  // Keep x centered cleanly on the anatomical midline.
  const midX = 0.5 * (pubicRoot[0] + scrotalFront[0]);
  pubicRoot[0] = midX;
  scrotalFront[0] = midX;
  perineum[0] = midX;

  // Measure actual posed inner-thigh clearance in the anterior scrotal hang zone so heavier builds never clip.
  const { template: T, skinCount } = model;
  let thighHalf = 0.042;
  for (let v = 0; v < skinCount; v++) {
    const tx = T[3 * v]!;
    const ty = T[3 * v + 1]!;
    const tz = T[3 * v + 2]!;
    if (tx <= 0.015 || ty < 0.68 || ty > 0.785 || tz < 0.03 || tz > 0.13) continue;
    const px = skin[4 * v]! - midX;
    const py = skin[4 * v + 1]!;
    const pz = skin[4 * v + 2]!;
    if (py < pubicRoot[1] - 0.095 || py > pubicRoot[1] - 0.014) continue;
    if (pz < perineum[2] + 0.012 || pz > pubicRoot[2] + 0.018) continue;
    if (px > 0 && px < thighHalf) thighHalf = px;
  }

  const next = random(spec.seed ^ 0x4a7c159d);
  const bodyScale = clamp(spec.height / 180, 0.88, 1.14);
  const seedScale = 0.94 + 0.12 * next();
  const sideCurve = (next() - 0.5) * 0.007;
  return {
    pubicRoot,
    scrotalFront,
    perineum,
    thighHalf: clamp(thighHalf, 0.012, 0.048),
    scale: bodyScale * seedScale,
    sideCurve,
  };
}

interface ShaftSample {
  center: Vec;
  radius: number;
}

interface Builder {
  pos: number[];
  rest: number[];
  anat: number[];
  idx: number[];
}

function addVert(
  b: Builder,
  anchor: PelvisAnchor,
  p: Vec,
  anat: readonly [number, number, number, number],
): number {
  const i = b.pos.length / 3;
  b.pos.push(p[0], p[1], p[2]);
  // Map local displacement relative to pubicRoot onto canonical template scale for triplanar pore/mottle continuity.
  const inv = 1 / anchor.scale;
  b.rest.push(
    (p[0] - anchor.pubicRoot[0]) * inv,
    0.806 + (p[1] - anchor.pubicRoot[1]) * inv,
    0.118 + (p[2] - anchor.pubicRoot[2]) * inv,
    0,
  );
  b.anat.push(anat[0], anat[1], anat[2], anat[3]);
  return i;
}

/** Builds the flaccid penile shaft, sloped coronal sulcus, glans and urethral meatus. */
function buildShaft(b: Builder, anchor: PelvisAnchor): ShaftSample[] {
  const rings = 52;
  const segs = 44;
  const { pubicRoot, scale, sideCurve, thighHalf } = anchor;
  // Slightly more forward drape on very thick-thighed builds so the shaft rests naturally clear.
  const forwardPush = smooth(0.026, 0.012, thighHalf) * 0.008;
  const totalLen = 0.098 * scale;
  const baseR = 0.0146 * scale;

  // Smooth anatomical centerline from embedded pubic root curving gently downward over the scrotum.
  const centers: Vec[] = [];
  for (let r = 0; r < rings; r++) {
    const s = r / (rings - 1);
    const x = pubicRoot[0] + sideCurve * Math.sin(s * Math.PI * 0.85);
    // Start 12 mm inside pubic tissue, emerge smoothly forward then hang naturally down under gravity.
    const zOut =
      -0.012 +
      (0.034 + forwardPush) * (1 - Math.exp(-3.6 * s)) +
      0.006 * s -
      0.006 * smooth(0.48, 1, s);
    const yDrop = 0.002 - totalLen * (0.16 * s + 0.84 * s ** 1.42);
    centers.push([x, pubicRoot[1] + yDrop, pubicRoot[2] + zOut]);
  }

  // Parallel-transport (Bishop) frames along centerline: T = along shaft, V = dorsal/front, U = lateral right.
  const frames: { T: Vec; U: Vec; V: Vec }[] = [];
  let prevV: Vec = [0, 0.35, 0.94];
  for (let r = 0; r < rings; r++) {
    const a = centers[Math.max(0, r - 1)]!;
    const c = centers[Math.min(rings - 1, r + 1)]!;
    const T = unit([c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
    const proj = dot(prevV, T);
    const V = unit([prevV[0] - proj * T[0], prevV[1] - proj * T[1], prevV[2] - proj * T[2]]);
    // Right-handed frame: U = V x T so U x V = T.
    const U = unit(cross(V, T));
    prevV = V;
    frames.push({ T, U, V });
  }

  const samples: ShaftSample[] = [];
  const grid: number[][] = [];
  for (let r = 0; r < rings; r++) {
    const s = r / (rings - 1);
    const c = centers[r]!;
    const { T, U, V } = frames[r]!;
    let maxR = 0;
    const ring: number[] = [];
    for (let k = 0; k < segs; k++) {
      const phi = (2 * Math.PI * k) / segs;
      const cp = Math.cos(phi);
      const sp = Math.sin(phi); // +1 = dorsal (front), -1 = ventral (underside)

      // Oblique coronal coordinate: corona sits slightly higher dorsally and slopes distally toward the ventral frenulum.
      const sEff = s - 0.028 * sp * smooth(0.55, 0.78, s);
      // Smooth root fillet embedded softly into the pubic mound.
      const rootFillet = 1 + 0.22 * (1 - smooth(0.0, 0.32, s));
      // Mild anatomical taper just proximal to the coronal sulcus.
      const preSulcus = 1 - 0.08 * smooth(0.45, 0.72, sEff) * (1 - smooth(0.75, 0.82, sEff));
      // Coronal sulcus indentation.
      const sulcus = Math.exp(-(((sEff - 0.745) / 0.028) ** 2));
      const sulcusDip = 1 - 0.115 * sulcus * (0.72 + 0.28 * sp);
      // Flared corona glandis ridge (prominent dorsally/laterally, softly notched ventrally at frenulum).
      const frenulumNotch = Math.exp(-(((sp + 1) / 0.38) ** 2)) * (1 - Math.abs(cp) * 0.5);
      const corona =
        Math.exp(-(((sEff - 0.8) / 0.034) ** 2)) * (0.95 + 0.22 * sp) * (1 - 0.65 * frenulumNotch);
      const coronaFlare = 1 + 0.095 * corona;
      // Smooth dome profile of the glans tapering cleanly to the tip.
      const glansT = clamp((sEff - 0.79) / 0.21, 0, 1);
      const glansDome = glansT <= 0 ? 1 : Math.sqrt(Math.max(1e-5, 1 - glansT ** 2.25));
      // Slight dorsoventral oval cross-section and subtle ventral corpus spongiosum ridge.
      const oval = 1 + 0.045 * sp * sp;
      const spongiosum =
        0.0011 *
        scale *
        Math.exp(-(((sp + 1) / 0.45) ** 2)) *
        smooth(0.18, 0.34, s) *
        (1 - smooth(0.7, 0.78, s));
      // Subtle natural superficial dorsal vein relief on shaft.
      const veinPhi = Math.PI * 0.5 + 0.22 * Math.sin(s * 8.5 + 0.7);
      const dVein = Math.atan2(Math.sin(phi - veinPhi), Math.cos(phi - veinPhi));
      const vein =
        0.00042 *
        scale *
        Math.exp(-((dVein / 0.14) ** 2)) *
        smooth(0.16, 0.32, s) *
        (1 - smooth(0.66, 0.74, s));

      const rad =
        baseR * rootFillet * preSulcus * sulcusDip * coronaFlare * glansDome * oval +
        (spongiosum + vein) * glansDome;
      if (rad > maxR) maxR = rad;

      // Subtle urethral meatus slit indentation right at the vertical apex.
      const meatus =
        smooth(0.955, 0.995, s) *
        Math.exp(-((cp / 0.28) ** 2)) *
        smooth(-0.3, 0.2, sp) *
        0.0014 *
        scale;

      const px = c[0] + rad * (cp * U[0] + sp * V[0]) - meatus * T[0];
      const py = c[1] + rad * (cp * U[1] + sp * V[1]) - meatus * T[1];
      const pz = c[2] + rad * (cp * U[2] + sp * V[2]) - meatus * T[2];

      const glans = smooth(0.75, 0.81, sEff);
      const pigment = mix(0.62, 0.28, glans) * smooth(0.05, 0.18, s) + sulcus * 0.22;
      const rugae = 0.12 * (1 - glans) * smooth(0.1, 0.22, s);
      // Grounded AO at the pubic emergence fold, ventral scrotum contact, and coronal sulcus.
      const rootAo = 1 - 0.72 * (1 - smooth(0.06, 0.22, s));
      const ventralAo = 1 - 0.55 * smooth(-0.15, -0.85, sp) * (1 - smooth(0.68, 0.86, s));
      const sulcusAo = 1 - 0.32 * sulcus;
      const openness = clamp(Math.min(rootAo, ventralAo) * sulcusAo, 0.16, 1);

      ring.push(addVert(b, anchor, [px, py, pz], [glans, pigment, rugae, openness]));
    }
    grid.push(ring);
    samples.push({ center: c, radius: maxR });
  }

  // Watertight embedded back cap and distal apex cap.
  const c0 = centers[0]!;
  const T0 = frames[0]!.T;
  const backCap = addVert(
    b,
    anchor,
    [c0[0] - 0.004 * T0[0], c0[1] - 0.004 * T0[1], c0[2] - 0.004 * T0[2]],
    [0, 0.2, 0, 0.2],
  );
  const cEnd = centers[rings - 1]!;
  const TEnd = frames[rings - 1]!.T;
  const tipCap = addVert(
    b,
    anchor,
    [cEnd[0] - 0.0008 * TEnd[0], cEnd[1] - 0.0008 * TEnd[1], cEnd[2] - 0.0008 * TEnd[2]],
    [1, 0.35, 0, 0.82],
  );

  for (let k = 0; k < segs; k++) {
    const kn = (k + 1) % segs;
    const first = grid[0]!;
    const last = grid[rings - 1]!;
    b.idx.push(backCap, first[kn]!, first[k]!);
    b.idx.push(tipCap, last[k]!, last[kn]!);
  }
  for (let r = 0; r < rings - 1; r++) {
    const a = grid[r]!;
    const d = grid[r + 1]!;
    for (let k = 0; k < segs; k++) {
      const kn = (k + 1) % segs;
      b.idx.push(a[k]!, a[kn]!, d[kn]!, a[k]!, d[kn]!, d[k]!);
    }
  }
  return samples;
}

/** Builds the asymmetric dual-lobed anatomical scrotum with subtle median raphe and rugae. */
function buildScrotum(b: Builder, anchor: PelvisAnchor, shaft: readonly ShaftSample[]): void {
  const rings = 36;
  const segs = 44;
  const { pubicRoot, scrotalFront, perineum, thighHalf, scale } = anchor;

  // Position scrotal attachment strictly posterior/inferior to the penile shaft root
  // so the upper scrotum never intersects the anterior/dorsal face of the shaft.
  const forwardShift = smooth(0.028, 0.012, thighHalf) * 0.012;
  const topZ = mix(perineum[2], scrotalFront[2], 0.68) + forwardShift;
  const topY = scrotalFront[1] + 0.003;
  const drop = 0.05 * scale;
  // Soft bilateral sac width clamped safely to measured thigh clearance so heavier builds never clip.
  const halfX = Math.min(0.0275 * scale, thighHalf * 0.98 + 0.008);
  const halfZ = 0.0235 * scale;
  const leftDropExtra = 0.004 * scale; // natural anatomical asymmetry: left testis hangs slightly lower

  const grid: number[][] = [];
  for (let r = 0; r < rings; r++) {
    const v = r / (rings - 1); // 0 = pelvic attachment, 1 = inferior pole
    // Gentle anatomical neck, fuller soft bilateral sac around v = 0.68, smooth rounded bottom.
    const neck = 1 - 0.08 * Math.exp(-(((v - 0.22) / 0.16) ** 2));
    const cap = v < 0.7 ? 1 : Math.sqrt(Math.max(1e-4, 1 - ((v - 0.7) / 0.3) ** 2.1));
    const rootSpread = 1 + 0.22 * (1 - smooth(0, 0.26, v));
    const fullness = (0.78 + 0.26 * smooth(0.18, 0.66, v)) * neck * cap * rootSpread;
    const baseY = topY - drop * v ** 1.08;
    const centerZ = mix(topZ, Math.max(perineum[2] + 0.02, topZ + 0.007), smooth(0.15, 0.85, v));

    const ring: number[] = [];
    for (let k = 0; k < segs; k++) {
      const phi = (2 * Math.PI * k) / segs;
      const cp = Math.cos(phi); // +1 = left (+x), -1 = right (-x)
      const sp = Math.sin(phi); // +1 = anterior (+z), -1 = posterior (-z)

      // Bilateral dual-lobe contour: subtle central septum valley along x = 0, fuller oval testes laterally.
      const lobe = 1 + 0.08 * (cp * cp - 0.45) * smooth(0.28, 0.75, v);
      // Fine transverse organic scrotal rugae ripples.
      const rugaeWave =
        (Math.sin(v * 68 + 1.4 * Math.cos(phi * 2)) * 0.55 +
          Math.sin(v * 114 - 2.1 * Math.sin(phi * 3)) * 0.35) *
        0.00055 *
        scale *
        smooth(0.16, 0.36, v) *
        (1 - smooth(0.9, 1, v));
      // Subtle midline median raphe ridge along x = 0.
      const raphe = Math.exp(-((cp / 0.11) ** 2)) * smooth(0.22, 0.45, v);
      const rapheBump = raphe * 0.0005 * scale;

      const rx = halfX * fullness * lobe + rugaeWave;
      const rz = halfZ * fullness * (sp < 0 ? 0.94 : 1.02) + rugaeWave + rapheBump;

      // Left lobe (+x) hangs slightly lower than right lobe (-x).
      const asymY = -leftDropExtra * smooth(-0.25, 0.55, cp) * smooth(0.32, 0.92, v);

      const px = pubicRoot[0] + cp * rx;
      let py = baseY + asymY;
      let pz = centerZ + sp * rz;

      // Gently cradle the anterior scrotum cleanly behind the resting shaft so the two never intersect.
      let shaftContact = 0;
      if (sp > -0.1) {
        for (const sample of shaft) {
          const dx = px - sample.center[0];
          const dy = py - sample.center[1];
          const dz = pz - sample.center[2];
          const d = Math.hypot(dx, dy, dz);
          const minClear = sample.radius + 0.0012;
          if (d < minClear && d > 1e-5) {
            const push = minClear - d;
            pz -= push * 0.95;
            py -= push * 0.16;
            shaftContact = Math.max(shaftContact, clamp(push / 0.005, 0, 1));
          }
        }
      }

      const pigment = (0.78 + 0.22 * raphe) * smooth(0.03, 0.2, v);
      const rugae = 0.9 * smooth(0.08, 0.25, v);
      const foldAo = 1 - 0.78 * (1 - smooth(0.04, 0.24, v));
      const cradleAo =
        1 -
        0.62 * Math.max(shaftContact, smooth(0.35, 0.95, sp) * (1 - smooth(0.25, 0.62, v)) * 0.55);
      const thighAo = 1 - 0.35 * (cp * cp) * smooth(0.035, 0.014, thighHalf);
      const openness = clamp(Math.min(foldAo, cradleAo) * thighAo, 0.15, 0.96);

      ring.push(addVert(b, anchor, [px, py, pz], [0, pigment, rugae, openness]));
    }
    grid.push(ring);
  }

  // Watertight top pelvic cap and bottom pole cap.
  const topCap = addVert(b, anchor, [pubicRoot[0], topY + 0.003, topZ], [0, 0.25, 0, 0.16]);
  const botCap = addVert(
    b,
    anchor,
    [pubicRoot[0] + 0.0015 * scale, topY - drop - 0.002 * scale, topZ + 0.005],
    [0, 0.85, 0.8, 0.72],
  );
  for (let k = 0; k < segs; k++) {
    const kn = (k + 1) % segs;
    const first = grid[0]!;
    const last = grid[rings - 1]!;
    // Outward normal: on ring v increasing downward, around phi CCW in XZ from +x toward +z is clockwise when viewed from +y,
    // wait: let's verify! At phi=0 (+x), tangent d/dphi = (0,0,+1). Tangent d/dv = (0,-1,0).
    // (d/dphi) x (d/dv) = (0,0,1) x (0,-1,0) = (+1,0,0) = OUTWARD!
    // So (a[k], a[kn], d[kn]) has outward normal!
    b.idx.push(topCap, first[kn]!, first[k]!);
    b.idx.push(botCap, last[k]!, last[kn]!);
  }
  for (let r = 0; r < rings - 1; r++) {
    const a = grid[r]!;
    const d = grid[r + 1]!;
    for (let k = 0; k < segs; k++) {
      const kn = (k + 1) % segs;
      b.idx.push(a[k]!, a[kn]!, d[kn]!, a[k]!, d[kn]!, d[k]!);
    }
  }
}

/** Builds sculpted male external pelvic anatomy and its matching shadow-caster mesh. */
export function malePelvisMeshes(
  model: BodyModel,
  skin: Float32Array,
  spec: FigureSpec,
  material: THREE.Material,
): { shown: THREE.Mesh; caster: THREE.Mesh } {
  const anchor = measurePelvis(model, skin, spec);
  const b: Builder = { pos: [], rest: [], anat: [], idx: [] };
  const shaft = buildShaft(b, anchor);
  buildScrotum(b, anchor, shaft);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(b.pos, 3));
  geometry.setAttribute("rest", new THREE.Float32BufferAttribute(b.rest, 4));
  geometry.setAttribute("anat", new THREE.Float32BufferAttribute(b.anat, 4));
  geometry.setIndex(b.idx);
  geometry.computeVertexNormals();

  const shown = new THREE.Mesh(geometry, material);
  shown.receiveShadow = true;
  shown.frustumCulled = false;

  const dark = new THREE.MeshBasicNodeMaterial();
  const caster = new THREE.Mesh(geometry, dark);
  caster.castShadow = true;
  caster.frustumCulled = false;
  return { shown, caster };
}

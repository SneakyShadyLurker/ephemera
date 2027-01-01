import * as THREE from "three/webgpu";
import { type N, tsl } from "./nodes.ts";

const { cos, exp, float, If, Loop, max, mix, sin, smoothstep, sqrt, uint, uniformArray } = tsl;

const sq = (v: N): N => v.mul(v);

/**
 * Each level-five patch spans the pole, the inner return to the sternum
 * and the lower fold. Use this same boundary for attachment stencils so
 * higher or more widely placed collars sit on the displayed surface.
 */
export function isBreastAreolaL5(x: number, y: number, z: number): boolean {
  if (z <= 0.068) return false;
  const ax = Math.abs(x);
  const dx = (ax - 0.101) / 0.069;
  const dy = (y - 1.214) / (y > 1.214 ? 0.08 : 0.072);
  return dx * dx + dy * dy < 1;
}

/** One more level where the fitted collars cross the free pole. A
 * vertical oval covers variation in pitch without subdividing the trunk. */
export function isBreastAreolaL6(x: number, y: number, z: number): boolean {
  return z > 0.08 && ((Math.abs(x) - 0.101) / 0.01) ** 2 + ((y - 1.222) / 0.027) ** 2 < 1;
}

/**
 * Deterministic parameters for 16 organic, well-separated Montgomery's sebaceous
 * tubercles per side. Radii and widths stay in realistic 1.2–2.2 mm papule scale
 * (normalized to effAreolaR) with natural size variation and zero figure-8 clustering.
 */
const TUBERCLES: readonly (readonly [
  angle: number,
  radius: number,
  width: number,
  amp: number,
  gate: number,
  elong: number,
])[] = [
  // Inner scatter (5 delicate papules)
  [0.42, 0.44, 0.044, 0.84, 0.14, 0.14],
  [1.68, 0.5, 0.04, 0.76, 0.3, -0.12],
  [2.94, 0.46, 0.048, 0.92, 0.18, 0.16],
  [4.18, 0.53, 0.042, 0.78, 0.42, -0.15],
  [5.46, 0.47, 0.045, 0.86, 0.54, 0.12],
  // Mid ring (6 varied papules)
  [0.98, 0.67, 0.052, 0.96, 0.1, -0.14],
  [2.05, 0.63, 0.044, 0.82, 0.46, 0.15],
  [3.42, 0.69, 0.054, 1.0, 0.24, -0.16],
  [4.65, 0.64, 0.046, 0.84, 0.36, 0.13],
  [5.95, 0.7, 0.05, 0.94, 0.2, -0.12],
  [2.56, 0.74, 0.042, 0.74, 0.62, 0.11],
  // Outer peri-areolar scatter (5 subtle glands)
  [0.28, 0.82, 0.048, 0.9, 0.28, 0.16],
  [1.46, 0.84, 0.055, 1.04, 0.06, -0.14],
  [3.92, 0.83, 0.052, 0.98, 0.16, 0.14],
  [5.12, 0.8, 0.045, 0.82, 0.5, -0.13],
  [2.78, 0.87, 0.044, 0.78, 0.68, 0.12],
];

const TUBERCLE_A = uniformArray(
  TUBERCLES.map(([ang, rad, w, amp]) => new THREE.Vector4(ang, rad, w, amp)),
  "vec4",
);
const TUBERCLE_B = uniformArray(
  TUBERCLES.map(([, , , , gate, elong]) => new THREE.Vector2(gate, elong)),
  "vec2",
);

interface MontgomerySample {
  /** Physical 3D elevation in metres (soft organic sebaceous papule). */
  height: N;
  /** Exact dimensionless tangent-plane slope dH/du and dH/dv along areola plane axes. */
  gradU: N;
  gradV: N;
  /** 0..1 sebaceous dome crown mask for very subtle apex tonal softening. */
  crown: N;
  /** 0..1 delicate peri-tubercle sulcus occlusion ring. */
  moat: N;
}

/**
 * Evaluates 16 deterministic per-person seeded 3D Montgomery's tubercles on the fitted
 * areola plane `(u, v)` (in metres). Shared by `surface.ts` (fine skin displacement,
 * visible in Clay) and `skin.ts` (light sub-vertex slope reinforcement and subtle tonal
 * response) for 1:1 silhouette-to-shading alignment without blister exaggeration.
 */
export function montgomeryField(
  u: N,
  v: N,
  effAreolaR: N,
  seed: N,
  montgomery: N,
  cold: N,
  arousal: N,
  isLeft: N,
): MontgomerySample {
  const invR = float(1)
    .div(max(effAreolaR, float(0.008)))
    .toVar();
  const pu = u.mul(invR).toVar();
  const pv = v.mul(invR).toVar();
  const rNorm = sqrt(sq(pu).add(sq(pv))).toVar();

  // Strictly zero at the central papilla zone and outside the areolar margin; evaluate both
  // smoothstep values and exact radial derivatives so analytic slopes obey the product rule.
  const tIn = rNorm.sub(0.28).div(0.14).clamp(0, 1).toVar();
  const fadeIn = tIn
    .mul(tIn)
    .mul(float(3).sub(tIn.mul(2)))
    .toVar();
  const dFadeIn = tIn.mul(float(1).sub(tIn)).mul(6 / 0.14);
  const tOut = float(1.03).sub(rNorm).div(0.15).clamp(0, 1).toVar();
  const fadeOut = tOut
    .mul(tOut)
    .mul(float(3).sub(tOut.mul(2)))
    .toVar();
  const dFadeOut = tOut.mul(float(1).sub(tOut)).mul(-6 / 0.15);
  const centerFade = fadeIn.mul(fadeOut).toVar();
  const dFadeDr = dFadeIn.mul(fadeOut).add(fadeIn.mul(dFadeOut)).toVar();

  const sidePhase = isLeft.select(float(0), float(2.17)).toVar();
  const baseRot = seed.x.mul(1.73).add(seed.y.mul(1.19)).add(sidePhase).toVar();

  // Nonlinear height curve: barely perceptible (~0.07 mm) on petite/smooth, subtle (~0.18 mm)
  // on classic/broad, and clearly sculpted (~0.48–0.56 mm) on bumpy phenotypes.
  const stateLift = float(1).add(cold.mul(0.2)).add(arousal.mul(0.09));
  const ampBase = montgomery.max(0.05).pow(1.45).mul(0.00046).add(0.00004).mul(stateLift).toVar();

  const hSum = float(0).toVar();
  const guSum = float(0).toVar();
  const gvSum = float(0).toVar();
  const crownSum = float(0).toVar();
  const moatSum = float(0).toVar();

  If(centerFade.greaterThan(0), () => {
    Loop(
      { start: uint(0), end: uint(TUBERCLES.length), type: "uint", condition: "<" },
      ({ i }: { i: N }) => {
        const ta = TUBERCLE_A.element(i).toVar();
        const tb = TUBERCLE_B.element(i).toVar();
        const ang0 = ta.x;
        const rad0 = ta.y;
        const w0 = ta.z;
        const amp0 = ta.w;
        const gate0 = tb.x;
        const elong0 = tb.y;
        const gate = smoothstep(gate0, gate0.add(0.32), montgomery);
        const fk = i.toFloat().add(1).toVar();
        // Bounded deterministic per-person & per-side scatter (organic distribution, no overlapping clusters).
        const jAng = sin(seed.x.mul(fk.mul(3.17)).add(sidePhase.mul(1.3)).add(fk)).mul(0.14);
        const jRad = cos(seed.y.mul(fk.mul(2.71)).add(sidePhase.mul(0.9)).add(fk.mul(1.7))).mul(
          0.042,
        );
        const jWid = sin(seed.z.mul(fk.mul(2.13)).add(fk.mul(2.3)))
          .mul(0.14)
          .add(1);
        const ang = baseRot.add(ang0).add(jAng).toVar();
        const rad = rad0.add(jRad).clamp(0.38, 0.91).toVar();
        const w = w0.mul(jWid).toVar();
        const ca = cos(ang).toVar();
        const sa = sin(ang).toVar();

        const du = pu.sub(ca.mul(rad)).toVar();
        const dv = pv.sub(sa.mul(rad)).toVar();
        // Gentle organic radial/tangential ovality so glands look biological rather than spherical beads.
        const dr = du.mul(ca).add(dv.mul(sa)).toVar();
        const dt = dv.mul(ca).sub(du.mul(sa)).toVar();
        const wr = w.mul(float(1).add(elong0)).toVar();
        const wt = w.mul(float(1).sub(elong0)).toVar();
        const invWr2 = float(1).div(sq(wr)).toVar();
        const invWt2 = float(1).div(sq(wt)).toVar();
        const q = sq(dr).mul(invWr2).add(sq(dt).mul(invWt2)).toVar();

        // Beyond q >= 14 both dome (< 1e-6) and moat (< 1e-5) vanish; skip 2x exp + sqrt + div.
        If(q.lessThan(14), () => {
          const dome = exp(q.negate()).toVar();
          const rq = sqrt(q.add(1e-5)).toVar();
          const moatArg = rq.sub(1.62).div(0.62).toVar();
          const moatEnv = exp(sq(moatArg).negate()).toVar();

          const wAmp = gate.mul(amp0).toVar();
          hSum.addAssign(wAmp.mul(dome.sub(moatEnv.mul(0.06))));
          crownSum.addAssign(wAmp.mul(dome));
          moatSum.addAssign(wAmp.mul(moatEnv));

          // Exact analytic derivatives along (dr, dt), rotated back to (u, v).
          const dDome = dome.mul(-2);
          const dMoat = moatEnv.mul(moatArg.mul(-2 / 0.62)).div(rq.max(float(1e-4)));
          const dScale = wAmp.mul(dDome.sub(dMoat.mul(0.06))).toVar();
          const gr = dScale.mul(dr).mul(invWr2);
          const gt = dScale.mul(dt).mul(invWt2);
          guSum.addAssign(gr.mul(ca).sub(gt.mul(sa)));
          gvSum.addAssign(gr.mul(sa).add(gt.mul(ca)));
        });
      },
    );
  });

  const height = hSum.mul(ampBase).mul(centerFade);
  // Exact product-rule physical slope dH/du_m = (dH/dpu) * (1 / effAreolaR), including both radial fades.
  const invRNorm = float(1).div(max(rNorm, float(1e-4)));
  const fadeSlope = hSum.mul(dFadeDr).mul(invRNorm).toVar();
  const baseSlopeScale = ampBase.mul(invR).toVar();
  return {
    height,
    gradU: centerFade.mul(guSum).add(fadeSlope.mul(pu)).mul(baseSlopeScale),
    gradV: centerFade.mul(gvSum).add(fadeSlope.mul(pv)).mul(baseSlopeScale),
    crown: crownSum.mul(centerFade).clamp(0, 1),
    moat: moatSum.mul(centerFade).clamp(0, 1),
  };
}

/**
 * Subtle 3D smooth-muscle puckering on the refined areola mesh during Cold
 * and Aroused states (visible in Clay mode). Strongly angularly broken up so it reads
 * as natural crinkled smooth-muscle skin rather than concentric target rings.
 */
export function areolaPucker3D(
  u: N,
  v: N,
  effAreolaR: N,
  seed: N,
  cold: N,
  arousal: N,
  textureAmt: N,
  isLeft: N,
): N {
  const invR = float(1).div(max(effAreolaR, float(0.008)));
  const pu = u.mul(invR).toVar();
  const pv = v.mul(invR).toVar();
  const rNorm = sqrt(sq(pu).add(sq(pv))).toVar();
  const band = smoothstep(0.28, 0.45, rNorm).mul(smoothstep(0.96, 0.74, rNorm));
  const drive = cold
    .mul(0.84)
    .add(0.11)
    .add(arousal.mul(0.36))
    .mul(mix(float(0.55), float(1.25), textureAmt));
  const sideShift = isLeft.select(float(0), float(1.9));
  const phase = seed.x.mul(2.3).add(sideShift).toVar();
  // Cross-hatched organic crepe crinkles (zero concentric circle pattern).
  const w1 = sin(pu.mul(13.5).add(pv.mul(7.2)).add(phase));
  const w2 = cos(pu.mul(6.8).sub(pv.mul(14.3)).add(phase.mul(1.3)));
  const fine1 = sin(pu.mul(27.0).sub(pv.mul(16.0)).add(w1.mul(1.7)).add(phase));
  const fine2 = cos(pu.mul(18.0).add(pv.mul(25.0)).add(w2.mul(1.6)).sub(phase.mul(0.8)));
  const crinkle = w1.mul(w2).mul(0.45).add(fine1.mul(fine2).mul(0.55));
  return crinkle.mul(band).mul(drive).mul(0.00011);
}

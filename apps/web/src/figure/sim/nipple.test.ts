import { emptyCastAnchor, NIPPLE_SHAPES, readFigure } from "@ephemera/core";
import { describe, expect, it } from "vitest";
import { nippleSideDimensions } from "../render/nipples.ts";
import { specOf } from "../testing.ts";
import {
  createNippleState,
  evalNippleDeform,
  NIPPLE_MAX_BEND_RATIO,
  NIPPLE_MAX_BULGE,
  NIPPLE_MAX_COMPRESS,
  nipplePhysicsParams,
  stepNippleTissue,
} from "./nipple.ts";
import { GRAVITY } from "./tissue.ts";

const U: readonly [number, number, number] = [1, 0, 0];
const V: readonly [number, number, number] = [0, 1, 0];
const N: readonly [number, number, number] = [0, 0, 1];
const STAND_G: readonly [number, number, number] = [0, -GRAVITY, 0];

/** Builds a 64-float palm buffer `[prevL, prevR, currL, currR]` placing the left palm at `prev`/`curr`. */
function makePalmBuf(
  prevCenter: readonly [number, number, number],
  currCenter: readonly [number, number, number],
  opts?: {
    prevN?: readonly [number, number, number];
    currN?: readonly [number, number, number];
    prevU?: readonly [number, number, number];
    currU?: readonly [number, number, number];
    prevV?: readonly [number, number, number];
    currV?: readonly [number, number, number];
    hw?: number;
    hl?: number;
    thick?: number;
  },
): Float32Array {
  const buf = new Float32Array(64);
  const far = (off: number) => {
    buf.set([10, 10, 10, 0.04, 1, 0, 0, 0.05, 0, 0, -1, 0.015, 0, 1, 0, 0], off);
  };
  far(16);
  far(48);
  const hw = opts?.hw ?? 0.045;
  const hl = opts?.hl ?? 0.055;
  const thick = opts?.thick ?? 0.014;
  const pU = opts?.prevU ?? [1, 0, 0];
  const cU = opts?.currU ?? pU;
  const pN = opts?.prevN ?? [0, 0, -1];
  const cN = opts?.currN ?? pN;
  const pV = opts?.prevV ?? [0, 1, 0];
  const cV = opts?.currV ?? pV;
  buf.set([...prevCenter, hw, ...pU, hl, ...pN, thick, ...pV, 0], 0);
  buf.set([...currCenter, hw, ...cU, hl, ...cN, thick, ...cV, 0], 32);
  return buf;
}

/** Column-major rigid translation matrix. */
function translateMat4(tx: number, ty: number, tz: number): Float32Array {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, tx, ty, tz, 1]);
}

/** Column-major rigid rotation about an X-axis line passing through `pivot`. */
function rotateXAboutMat4(angle: number, pivot: readonly [number, number, number]): Float32Array {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const [, py, pz] = pivot;
  const ty = py - (c * py - s * pz);
  const tz = pz - (s * py + c * pz);
  return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, ty, tz, 1]);
}

describe("nipple-areola viscoelastic physics", () => {
  it("calibrates stiffness, damping, dimensions and cushion across all 10 shapes and 4 states", () => {
    const base = specOf({ height: "168cm", weight: "60kg", breasts: "EU 75D" });
    for (const shape of NIPPLE_SHAPES) {
      const spec = {
        ...base,
        intimate: {
          ...base.intimate,
          nipples: {
            ...base.intimate.nipples,
            shape,
            firmness: shape === "puffy" ? 0.28 : 0.54,
            puffiness: shape === "puffy" ? 0.92 : 0.22,
            inversion: shape === "inverted" ? 0.72 : 0,
          },
        },
      };
      const relaxed = nipplePhysicsParams(spec, 0.85, "relaxed");
      const semi = nipplePhysicsParams(spec, 0.85, "semi");
      const aroused = nipplePhysicsParams(spec, 0.85, "aroused");
      const cold = nipplePhysicsParams(spec, 0.85, "cold");
      expect(Number.isFinite(relaxed.omegaFlex)).toBe(true);
      expect(cold.omegaFlex).toBeGreaterThan(relaxed.omegaFlex);
      expect(aroused.omegaFlex).toBeGreaterThan(relaxed.omegaFlex);
      expect(cold.omegaAxial).toBeGreaterThan(relaxed.omegaAxial);
      expect(semi.effectiveFirmness).toBeGreaterThan(relaxed.effectiveFirmness);
      if (shape === "puffy") {
        expect(relaxed.cushionGain).toBeGreaterThan(0.5);
        expect(cold.cushionGain).toBeLessThan(relaxed.cushionGain * 0.4);
      }
      if (shape === "inverted") {
        expect(relaxed.inertiaGain).toBe(0);
        expect(aroused.inertiaGain).toBeGreaterThan(0.2);
      }
    }

    // Explicit firmness strongly modulates flexural and axial resistance.
    const soft = nipplePhysicsParams(
      {
        ...base,
        intimate: {
          ...base.intimate,
          nipples: { ...base.intimate.nipples, shape: "prominent", firmness: 0.15 },
        },
      },
      0.85,
      "relaxed",
    );
    const firm = nipplePhysicsParams(
      {
        ...base,
        intimate: {
          ...base.intimate,
          nipples: { ...base.intimate.nipples, shape: "prominent", firmness: 0.95 },
        },
      },
      0.85,
      "relaxed",
    );
    expect(firm.omegaFlex).toBeGreaterThan(soft.omegaFlex * 1.35);
    expect(firm.omegaAxial).toBeGreaterThan(soft.omegaAxial * 1.35);
  });

  it("shares pressure with the areola and lets broad, puffy tissue yield and return more slowly", () => {
    const base = specOf({ breasts: "EU 75D" });
    const root = [0.1, 1.2, 0.2] as const;
    const press = (shape: "petite" | "puffy", areolaScale: number) => {
      // Same material input and tip excursion. Only profile and patch size change.
      const nipples = {
        ...base.intimate.nipples,
        shape,
        firmness: 0.5,
        puffiness: 0.19,
        areolaScale,
      };
      const spec = { ...base, intimate: { ...base.intimate, nipples } };
      const p = nipplePhysicsParams(spec, 1, "relaxed", 1, 0.02);
      const s = createNippleState();
      const step = (indent = 0) =>
        stepNippleTissue(
          s,
          p,
          root,
          U,
          V,
          N,
          STAND_G,
          1,
          1 / 60,
          !s.valid,
          indent > 0
            ? {
                probe: {
                  center: [root[0], root[1], root[2] + p.height + 0.025 - indent],
                  velocity: [0, 0, 0],
                  radius: 0.025,
                },
              }
            : undefined,
        );
      step();
      for (let i = 0; i < 20; i++) step(0.0009);
      const at = (z: number) =>
        evalNippleDeform(0, 0, z, p.height, s.bendU, s.bendV, s.compressN, s.bulgeR, s.cushionN).n;
      expect(p.height - at(p.height)).toBeCloseTo(0.0009, 5);
      expect(at(0)).toBeCloseTo(s.cushionN, 8);
      const sink = -at(0);
      for (let i = 0; i < 4; i++) step();
      const residual = -at(0) / sink;
      for (let i = 0; i < 28; i++) step();
      expect(Math.abs(at(0))).toBeLessThan(0.00001);
      // A deep press can carry the tip behind its original base. The
      // pad must keep yielding as the projecting part shortens.
      if (shape === "puffy") {
        let last = sink;
        for (const depth of [0.0014, 0.0025, 0.0035]) {
          for (let i = 0; i < 20; i++) step(depth);
          expect(-at(0)).toBeGreaterThan(last);
          expect(p.height - at(p.height)).toBeCloseTo(depth, 5);
          last = -at(0);
        }
      }
      // At a half and a full normal gravity load the base should reach
      // distinct equilibria. A patch stuck against its stop cannot do so.
      const lean = (angle: number) => {
        const c = Math.cos(angle),
          sin = Math.sin(angle);
        for (let i = 0; i < 80; i++) {
          stepNippleTissue(s, p, root, U, [0, c, sin], [0, -sin, c], STAND_G, 1, 1 / 60, i === 0);
        }
        return at(0);
      };
      const half = lean(Math.PI / 6);
      expect(half).toBeGreaterThan(0);
      expect(lean(Math.PI / 2)).toBeGreaterThan(1.5 * half);
      return { sink, residual };
    };
    const petite = press("petite", 1);
    const puffy = press("puffy", 1);
    const broad = press("puffy", 1.5);
    expect(puffy.sink).toBeGreaterThan(2 * petite.sink);
    expect(puffy.residual).toBeGreaterThan(petite.residual);
    expect(broad.sink).toBeGreaterThan(puffy.sink);
    expect(broad.residual).toBeGreaterThan(puffy.residual);
  });

  it("bends inertially under breast acceleration with firmness-dependent resistance and settles cleanly", () => {
    const base = specOf({ height: "168cm", weight: "60kg", breasts: "EU 75D" });
    const makeParams = (firmness: number, state: "relaxed" | "cold") =>
      nipplePhysicsParams(
        {
          ...base,
          intimate: {
            ...base.intimate,
            nipples: { ...base.intimate.nipples, shape: "prominent", firmness },
          },
        },
        0.85,
        state,
      );

    const runImpulse = (firmness: number, state: "relaxed" | "cold") => {
      const params = makeParams(firmness, state);
      const st = createNippleState();
      const dt = 1 / 60;
      stepNippleTissue(st, params, [0.1, 1.2, 0.2], U, V, N, STAND_G, 1, dt, true);
      let peakBend = 0;
      // Vertical walk-bounce oscillation of the breast apex (~3 Hz, 18 mm amplitude).
      for (let f = 1; f <= 30; f++) {
        const y = 1.2 + 0.018 * Math.sin(f * dt * 20);
        stepNippleTissue(st, params, [0.1, y, 0.2], U, V, N, STAND_G, 1, dt, false);
        peakBend = Math.max(peakBend, Math.abs(st.bendV));
        expect(Number.isFinite(st.bendV)).toBe(true);
        expect(Math.hypot(st.bendU, st.bendV)).toBeLessThanOrEqual(
          params.height * NIPPLE_MAX_BEND_RATIO + 1e-6,
        );
      }
      // Hold still for 1.5s and verify elastic damping settles near zero.
      for (let f = 0; f < 90; f++) {
        stepNippleTissue(st, params, [0.1, 1.2, 0.2], U, V, N, STAND_G, 1, dt, false);
      }
      return { peakBend, settledBend: Math.hypot(st.bendU, st.bendV) };
    };

    const softRelaxed = runImpulse(0.15, "relaxed");
    const firmRelaxed = runImpulse(0.92, "relaxed");
    const firmCold = runImpulse(0.92, "cold");
    expect(softRelaxed.peakBend).toBeGreaterThan(0.0004);
    expect(softRelaxed.peakBend).toBeGreaterThan(firmRelaxed.peakBend * 1.4);
    expect(firmRelaxed.peakBend).toBeGreaterThan(firmCold.peakBend * 1.4);
    expect(softRelaxed.settledBend).toBeLessThan(0.00015);
    expect(firmCold.settledBend).toBeLessThan(0.00005);
  });

  it("compresses axially with volume-preserving Poisson bulge and responds to Coulomb sliding friction", () => {
    const base = specOf({ height: "168cm", weight: "60kg", breasts: "EU 75D" });
    const softParams = nipplePhysicsParams(
      {
        ...base,
        intimate: {
          ...base.intimate,
          nipples: { ...base.intimate.nipples, shape: "prominent", firmness: 0.2 },
        },
      },
      0.85,
      "relaxed",
    );
    const coldParams = nipplePhysicsParams(
      {
        ...base,
        intimate: {
          ...base.intimate,
          nipples: { ...base.intimate.nipples, shape: "prominent", firmness: 0.85 },
        },
      },
      0.85,
      "cold",
    );
    const dt = 1 / 60;
    const root: readonly [number, number, number] = [0.1, 1.2, 0.2];

    const pressAndSlide = (params: ReturnType<typeof nipplePhysicsParams>) => {
      const st = createNippleState();
      stepNippleTissue(st, params, root, U, V, N, STAND_G, 1, dt, true);
      // Rigid tactile probe pressing axially (-Z) into the papilla tip while sliding along +X (+U).
      const probeRadius = 0.025;
      const tipZ = root[2] + params.height;
      const contactZ = tipZ + probeRadius - 0.004;
      let peakCompress = 0;
      let peakCushion = 0;
      let peakBulge = 1;
      let peakDragU = 0;
      let peakFriction = 0;
      for (let f = 0; f < 18; f++) {
        stepNippleTissue(st, params, root, U, V, N, STAND_G, 1, dt, false, {
          probe: {
            center: [root[0], root[1], contactZ],
            velocity: [0.35, 0, 0],
            radius: probeRadius,
          },
        });
        peakCompress = Math.max(peakCompress, st.compressN);
        peakCushion = Math.max(peakCushion, -st.cushionN);
        peakBulge = Math.max(peakBulge, st.bulgeR);
        peakDragU = Math.max(peakDragU, st.bendU);
        peakFriction = Math.max(peakFriction, st.frictionSlide);
        expect(st.compressN).toBeLessThanOrEqual(NIPPLE_MAX_COMPRESS + 1e-6);
        expect(st.bulgeR).toBeLessThanOrEqual(NIPPLE_MAX_BULGE + 1e-6);
      }
      // Verify exact volume-preserving Poisson relation: bulgeR == clamp(1 / sqrt(1 - compressN), 1, MAX).
      const expectedBulge = Math.min(
        NIPPLE_MAX_BULGE,
        1 / Math.sqrt(Math.max(0.42, 1 - st.compressN)),
      );
      expect(st.bulgeR).toBeCloseTo(expectedBulge, 4);

      // Release pressure and verify elastic rebound back to rest.
      for (let f = 0; f < 60; f++) {
        stepNippleTissue(st, params, root, U, V, N, STAND_G, 1, dt, false);
      }
      return {
        peakCompress,
        peakCushion,
        peakBulge,
        peakDragU,
        peakFriction,
        reboundCompress: st.compressN,
        reboundBend: Math.hypot(st.bendU, st.bendV),
      };
    };

    const soft = pressAndSlide(softParams);
    const cold = pressAndSlide(coldParams);
    expect(soft.peakCompress).toBeGreaterThan(0.25);
    expect(soft.peakBulge).toBeGreaterThan(1.15);
    expect(soft.peakDragU).toBeGreaterThan(0.0005);
    expect(soft.peakFriction).toBeGreaterThan(0);
    // Soft relaxed tissue yields further in strain, subareolar cushion sink, and tangential drag
    // than firmer contracted cold tissue, while cold tissue rebounds cleanly on release.
    expect(soft.peakCompress).toBeGreaterThan(cold.peakCompress * 1.15);
    expect(soft.peakCushion).toBeGreaterThan(cold.peakCushion * 1.8);
    expect(soft.peakDragU).toBeGreaterThan(cold.peakDragU * 1.3);
    expect(soft.reboundCompress).toBeLessThan(0.01);
    expect(cold.reboundCompress).toBeLessThan(0.005);
    expect(soft.reboundBend).toBeLessThan(0.0002);

    // Sustained axial palm press (3 mm inside rest tip for 120 steps at 60 Hz) must resolve
    // feasible penetration to near-zero for prominent (relaxed & cold) and short classic
    // (where axial shaft compression saturates and remaining penetration spills into cushion travel).
    const palmBase = specOf({ height: "168cm", weight: "60kg", breasts: "EU 75C" });
    const classicSeed11 = readFigure(
      {
        anchor: {
          ...emptyCastAnchor("Classic", "female"),
          age: "28",
          height: "168cm",
          weight: "60kg",
          breasts: "EU 75C, classic nipples",
        },
      },
      11,
    );
    const sustainedCases: readonly [string, ReturnType<typeof nipplePhysicsParams>][] = [
      [
        "prominent-relaxed",
        nipplePhysicsParams(
          {
            ...palmBase,
            intimate: {
              ...palmBase.intimate,
              nipples: { ...palmBase.intimate.nipples, shape: "prominent" },
            },
          },
          1,
          "relaxed",
          1,
          0.019,
        ),
      ],
      [
        "prominent-cold",
        nipplePhysicsParams(
          {
            ...palmBase,
            intimate: {
              ...palmBase.intimate,
              nipples: { ...palmBase.intimate.nipples, shape: "prominent" },
            },
          },
          1,
          "cold",
          1,
          0.019,
        ),
      ],
      ["classic-relaxed-seed11", nipplePhysicsParams(classicSeed11, 1, "relaxed", 1, 0.019)],
    ];
    for (const [label, p] of sustainedCases) {
      const st = createNippleState();
      stepNippleTissue(st, p, root, U, V, N, STAND_G, 1, dt, true);
      const thick = 0.014;
      const palmSurfaceZ = root[2] + p.height - 0.003;
      const palmCenter: readonly [number, number, number] = [
        root[0],
        root[1],
        palmSurfaceZ + thick,
      ];
      const palms = makePalmBuf(palmCenter, palmCenter, { thick });
      for (let f = 0; f < 120; f++) {
        stepNippleTissue(st, p, root, U, V, N, STAND_G, 1, dt, false, { palms });
      }
      const deformedTip = evalNippleDeform(
        0,
        0,
        p.height,
        p.height,
        st.bendU,
        st.bendV,
        st.compressN,
        st.bulgeR,
        st.cushionN,
      );
      const remainingPen = root[2] + deformedTip.n - palmSurfaceZ;
      expect(remainingPen, label).toBeLessThan(0.00015);
    }
  });

  it("isolates palm, arm capsule, medial cleavage and floor contacts with zero air-gap or co-moving artifacts", () => {
    const base = specOf({ height: "168cm", weight: "60kg", breasts: "EU 75D" });
    const params = nipplePhysicsParams(base, 0.85, "relaxed", 1, 0.021);
    const dt = 1 / 60;
    const highRoot: readonly [number, number, number] = [0.1, 1.25, 0.2];
    const thick = 0.014;

    // 1. Palm press: 2 mm air gap yields strictly 0 penetration; actual press compresses & drags;
    // co-moving torso + palm by 10 mm at 2 mm clearance produces 0 fictitious penetration.
    {
      const st = createNippleState();
      stepNippleTissue(st, params, highRoot, U, V, N, STAND_G, 1, dt, true);
      const tipZ = highRoot[2] + params.height;
      // Air gap: palm surface at tipZ + 0.002 (center at tipZ + thick + 0.002, normal -Z).
      const gapCenter: readonly [number, number, number] = [
        highRoot[0],
        highRoot[1],
        tipZ + thick + 0.002,
      ];
      stepNippleTissue(st, params, highRoot, U, V, N, STAND_G, 1, dt, false, {
        palms: makePalmBuf(gapCenter, gapCenter, { thick }),
      });
      expect(st.contactDepth).toBe(0);
      expect(st.compressN).toBe(0);

      // Co-moving root + palm by +10 mm in Z keeping exact 2 mm clearance -> 0 fictitious penetration.
      const movedRoot: readonly [number, number, number] = [
        highRoot[0],
        highRoot[1],
        highRoot[2] + 0.01,
      ];
      const movedGapCenter: readonly [number, number, number] = [
        highRoot[0],
        highRoot[1],
        tipZ + 0.01 + thick + 0.002,
      ];
      stepNippleTissue(st, params, movedRoot, U, V, N, STAND_G, 1, dt, false, {
        palms: makePalmBuf(gapCenter, movedGapCenter, { thick }),
      });
      expect(st.contactDepth).toBe(0);
      expect(st.compressN).toBe(0);

      // Real rotating + sliding palm pressing 3 mm into the apex compresses axially and drags tangentially.
      const stPress = createNippleState();
      stepNippleTissue(stPress, params, highRoot, U, V, N, STAND_G, 1, dt, true);
      const pressPrev: readonly [number, number, number] = [
        highRoot[0] - 0.004,
        highRoot[1],
        tipZ + thick - 0.003,
      ];
      const pressCurr: readonly [number, number, number] = [
        highRoot[0] + 0.004,
        highRoot[1],
        tipZ + thick - 0.003,
      ];
      const ang = 0.25;
      stepNippleTissue(stPress, params, highRoot, U, V, N, STAND_G, 1, dt, false, {
        palms: makePalmBuf(pressPrev, pressCurr, {
          thick,
          prevN: [0, 0, -1],
          currN: [Math.sin(ang), 0, -Math.cos(ang)],
          prevU: [1, 0, 0],
          currU: [Math.cos(ang), 0, Math.sin(ang)],
        }),
      });
      expect(stPress.contactDepth).toBeGreaterThan(0.0015);
      expect(stPress.compressN).toBeGreaterThan(0.05);
      expect(stPress.frictionSlide).toBeGreaterThan(0);
      expect(stPress.bendU).toBeGreaterThan(0);
    }

    // 2. Isolated arm capsule well above the floor (y = 1.25): pushes tip away laterally + drags.
    {
      const st = createNippleState();
      stepNippleTissue(st, params, highRoot, U, V, N, STAND_G, 1, dt, true);
      const armR = 0.044;
      const tipZ = highRoot[2] + params.height;
      const prevCap = new Float32Array(30);
      const currCap = new Float32Array(30);
      // Place left arm segment slightly medial (+X) of the tip so normal points -X, sliding upward (+Y).
      prevCap.set([
        highRoot[0] + armR,
        highRoot[1] - 0.12,
        tipZ,
        highRoot[0] + armR,
        highRoot[1] + 0.1,
        tipZ,
      ]);
      currCap.set([
        highRoot[0] + armR,
        highRoot[1] - 0.11,
        tipZ,
        highRoot[0] + armR,
        highRoot[1] + 0.11,
        tipZ,
      ]);
      stepNippleTissue(st, params, highRoot, U, V, N, STAND_G, 1, dt, false, {
        capsules: currCap,
        prevCapsules: prevCap,
        armRadius: armR,
      });
      expect(st.contactDepth).toBeGreaterThan(0);
      expect(st.bendU).toBeLessThan(0); // Pushed away (-X) from medial arm capsule.
      expect(st.frictionSlide).toBeGreaterThan(0);
      expect(st.bendV).toBeGreaterThan(0); // Dragged upward (+Y) by rising arm.
    }

    // 3. Isolated sloped medial cleavage plane: respects sternumZ lever gate, compresses along sloped normal,
    // yields zero sliding friction for rigid common torso motion, and positive friction for differential slide.
    {
      const sternumZ = 0.08;
      const id = translateMat4(0, 0, 0);
      // Behind sternum (z = 0.05 < 0.08): gated off even when x = 0.
      const behind = createNippleState();
      stepNippleTissue(behind, params, [0.0, 1.25, 0.05], U, V, N, STAND_G, 1, dt, true);
      stepNippleTissue(behind, params, [0.0, 1.25, 0.05], U, V, N, STAND_G, 1, dt, false, {
        spine3ToStand: id,
        standToSpine3: id,
        prevStandToSpine3: id,
        cleavageSlope: 0.25,
        sternumZ,
      });
      expect(behind.contactDepth).toBe(0);

      // Common torso + root translation along plane normal (+X) by +10 mm keeping 2 mm clearance -> 0 penetration!
      {
        const clearX = params.radius * 0.65 + 0.002;
        const startRoot: readonly [number, number, number] = [clearX, 1.25, 0.18];
        const dx = 0.01;
        const clearSt = createNippleState();
        const freeSt = createNippleState();
        stepNippleTissue(clearSt, params, startRoot, U, V, N, STAND_G, 1, dt, true);
        stepNippleTissue(freeSt, params, startRoot, U, V, N, STAND_G, 1, dt, true);
        stepNippleTissue(
          clearSt,
          params,
          [startRoot[0] + dx, startRoot[1], startRoot[2]],
          U,
          V,
          N,
          STAND_G,
          1,
          dt,
          false,
          {
            spine3ToStand: translateMat4(-dx, 0, 0),
            prevSpine3ToStand: id,
            standToSpine3: translateMat4(dx, 0, 0),
            prevStandToSpine3: id,
            cleavageSlope: 0,
            sternumZ,
          },
        );
        stepNippleTissue(
          freeSt,
          params,
          [startRoot[0] + dx, startRoot[1], startRoot[2]],
          U,
          V,
          N,
          STAND_G,
          1,
          dt,
          false,
        );
        expect(clearSt.contactDepth).toBe(0);
        expect(clearSt.bendU).toBeCloseTo(freeSt.bendU, 10);
      }

      // Changing cleavage slope (0 -> 0.08) with constant ~2 mm clearance across 100 mm sternum lever -> 0 penetration!
      {
        const x0 = params.radius * 0.65 + 0.002;
        const x1 = x0 + 0.008; // 0.08 * 0.10 m = 8 mm plane shift matching lateral root travel.
        const slopeSt = createNippleState();
        stepNippleTissue(slopeSt, params, [x0, 1.25, 0.18], U, V, N, STAND_G, 1, dt, true, {
          spine3ToStand: id,
          prevSpine3ToStand: id,
          standToSpine3: id,
          prevStandToSpine3: id,
          cleavageSlope: 0,
          sternumZ,
        });
        stepNippleTissue(slopeSt, params, [x1, 1.25, 0.18], U, V, N, STAND_G, 1, dt, false, {
          spine3ToStand: id,
          prevSpine3ToStand: id,
          standToSpine3: id,
          prevStandToSpine3: id,
          cleavageSlope: 0.08,
          sternumZ,
        });
        expect(slopeSt.contactDepth).toBe(0);
      }

      // Common rigid torso + root rotation about an X pivot 180 mm behind the root -> zero medial slip!
      {
        const offPivot: readonly [number, number, number] = [0, 1.25, 0.0];
        const r0: readonly [number, number, number] = [0.001, 1.25, 0.18];
        const theta = 0.12;
        const c = Math.cos(theta);
        const s = Math.sin(theta);
        // Rotated root & basis about offPivot (z = 0.18 -> y' = 1.25 - 0.18*sin, z' = 0.18*cos).
        const r1: readonly [number, number, number] = [0.001, 1.25 - 0.18 * s, 0.18 * c];
        const offSt = createNippleState();
        const flatParams = nipplePhysicsParams(
          {
            ...base,
            intimate: {
              ...base.intimate,
              nipples: { ...base.intimate.nipples, shape: "flat", firmness: 0.7 },
            },
          },
          0.85,
          "relaxed",
          1,
          0.021,
        );
        stepNippleTissue(offSt, flatParams, r0, U, V, N, STAND_G, 1, dt, true);
        // Match previous root velocity to the rigid chord velocity so inertial acceleration is zero.
        offSt.prevVelRoot = [(r1[0] - r0[0]) / dt, (r1[1] - r0[1]) / dt, (r1[2] - r0[2]) / dt];
        const zeroG: readonly [number, number, number] = [0, -GRAVITY * c, -GRAVITY * s];
        stepNippleTissue(offSt, flatParams, r1, U, [0, c, s], [0, -s, c], zeroG, 1, dt, false, {
          spine3ToStand: rotateXAboutMat4(-theta, offPivot),
          prevSpine3ToStand: id,
          standToSpine3: rotateXAboutMat4(theta, offPivot),
          prevStandToSpine3: id,
          cleavageSlope: 0,
          sternumZ,
        });
        expect(offSt.contactDepth).toBeGreaterThan(0);
        expect(offSt.frictionSlide).toBeLessThan(1e-5);
        expect(Math.abs(offSt.bendV)).toBeLessThan(1e-5);
      }

      // Live lateral skin stretch (sx = 1.25, sy = 0.8, sz = 1) expands U support and contracts V support.
      {
        const rLatNom = params.radius * 0.65;
        const probeGap = rLatNom * 1.12; // Between 1.0x unstrained and 1.25x stretched U extent.
        const stretchSt = createNippleState();
        stepNippleTissue(stretchSt, params, [probeGap, 1.25, 0.18], U, V, N, STAND_G, 1, dt, true, {
          spine3ToStand: id,
          prevSpine3ToStand: id,
          standToSpine3: id,
          prevStandToSpine3: id,
          cleavageSlope: 0,
          sternumZ,
          strainU: 1.25,
          strainV: 0.8,
          axialStretch: 1,
        });
        expect(stretchSt.contactDepth).toBeGreaterThan(rLatNom * 0.08);
        // Same distance along contracted V (floor at y = probeGap) stays clear!
        const compFloorSt = createNippleState();
        stepNippleTissue(compFloorSt, params, [0.1, probeGap, 0.2], U, V, N, STAND_G, 1, dt, true, {
          strainU: 1.25,
          strainV: 0.8,
          axialStretch: 1,
        });
        expect(compFloorSt.contactDepth).toBe(0);

        // Live changing stretch (sx: 0.8 -> 1.25, sy: 1.25 -> 0.8, sz = 1) with a U-facing palm tracking
        // the expanding surface at constant 0.4 mm clearance -> strictly 0 penetration at both substeps!
        const liveStretchSt = createNippleState();
        const clearGap = 0.0004;
        const palmPrevX = highRoot[0] + thick + rLatNom * 0.8 + clearGap;
        const palmCurrX = highRoot[0] + thick + rLatNom * 1.25 + clearGap;
        const palmCenterZ =
          highRoot[2] + Math.max(0, params.height - Math.min(rLatNom, params.height));
        const palmTracking = makePalmBuf(
          [palmPrevX, highRoot[1], palmCenterZ],
          [palmCurrX, highRoot[1], palmCenterZ],
          {
            thick,
            prevN: [-1, 0, 0],
            currN: [-1, 0, 0],
            prevU: [0, 0, 1],
            currU: [0, 0, 1],
          },
        );
        stepNippleTissue(liveStretchSt, params, highRoot, U, V, N, STAND_G, 1, dt, true, {
          strainU: 0.8,
          strainV: 1.25,
          axialStretch: 1,
        });
        stepNippleTissue(liveStretchSt, params, highRoot, U, V, N, STAND_G, 1, dt, false, {
          palms: palmTracking,
          strainU: 1.25,
          strainV: 0.8,
          axialStretch: 1,
        });
        expect(liveStretchSt.contactDepth).toBe(0);

        // Axial arm capsule contact on a projecting shape with BOTH transverse axes compressed (sx = sy = 0.8):
        // capsule broadphase must use max(rAx, rLatMax) so axial contact is never rejected!
        const axCapSt = createNippleState();
        const armR = 0.044;
        const probeCenterZ =
          highRoot[2] + Math.max(0, params.height - Math.min(rLatNom, params.height));
        const capZ = probeCenterZ + armR + rLatNom * 0.9; // 0.9 * rLat (< rAx, > 0.8 * rLatMax).
        const axCap = new Float32Array(30);
        axCap.set([highRoot[0] - 0.1, highRoot[1], capZ, highRoot[0] + 0.1, highRoot[1], capZ]);
        stepNippleTissue(axCapSt, params, highRoot, U, V, N, STAND_G, 1, dt, true, {
          capsules: axCap,
          prevCapsules: axCap,
          armRadius: armR,
          strainU: 0.8,
          strainV: 0.8,
          axialStretch: 1,
        });
        expect(axCapSt.contactDepth).toBeGreaterThan(0.0002);
        expect(axCapSt.compressN).toBeGreaterThan(0);

        // Midpoint-only capsule sweep under reversed axial strain trajectories (1.5625 <-> 0.64) must yield
        // identical compression because compression & cushion bounds use interpolated substep height `subL`.
        const promParams = nipplePhysicsParams(
          {
            ...base,
            intimate: {
              ...base.intimate,
              nipples: { ...base.intimate.nipples, shape: "prominent", firmness: 0.4 },
            },
          },
          0.85,
          "relaxed",
          1,
          0.021,
        );
        const runMidSweep = (sz0: number, sz1: number) => {
          const st = createNippleState();
          const lat0 = 1 / Math.sqrt(sz0);
          const lat1 = 1 / Math.sqrt(sz1);
          const midSz = 0.5 * (sz0 + sz1);
          const midApexZ = highRoot[2] + promParams.height * midSz;
          const capSweepZ = midApexZ + armR - 0.0015;
          const prevCap = new Float32Array(30);
          const currCap = new Float32Array(30);
          prevCap.set([
            highRoot[0] - 0.033,
            highRoot[1] - 0.1,
            capSweepZ,
            highRoot[0] - 0.033,
            highRoot[1] + 0.1,
            capSweepZ,
          ]);
          currCap.set([
            highRoot[0] + 0.033,
            highRoot[1] - 0.1,
            capSweepZ,
            highRoot[0] + 0.033,
            highRoot[1] + 0.1,
            capSweepZ,
          ]);
          stepNippleTissue(st, promParams, highRoot, U, V, N, STAND_G, 1, 1 / 30, true, {
            strainU: lat0,
            strainV: lat0,
            axialStretch: sz0,
          });
          stepNippleTissue(st, promParams, highRoot, U, V, N, STAND_G, 1, 1 / 30, false, {
            capsules: currCap,
            prevCapsules: prevCap,
            armRadius: armR,
            strainU: lat1,
            strainV: lat1,
            axialStretch: sz1,
          });
          return st.compressN;
        };
        const compFwd = runMidSweep(1.5625, 0.64);
        const compRev = runMidSweep(0.64, 1.5625);
        expect(compFwd).toBeGreaterThan(0.02);
        expect(compFwd).toBeCloseTo(compRev, 5);
      }

      // Common rigid torso + projecting papilla rotation about X through the root -> zero medial sliding slip!
      {
        const promParams = nipplePhysicsParams(
          {
            ...base,
            intimate: {
              ...base.intimate,
              nipples: { ...base.intimate.nipples, shape: "prominent", firmness: 0.7 },
            },
          },
          0.85,
          "relaxed",
          1,
          0.021,
        );
        const rotRoot: readonly [number, number, number] = [0.001, 1.25, 0.18];
        const rotSt = createNippleState();
        const theta = 0.06;
        const c = Math.cos(theta);
        const s = Math.sin(theta);
        // Zero standing-gravity delta so only rigid rotation contact velocity is isolated.
        const zeroG: readonly [number, number, number] = [0, -GRAVITY * c, -GRAVITY * s];
        stepNippleTissue(rotSt, promParams, rotRoot, U, V, N, STAND_G, 1, dt, true);
        stepNippleTissue(
          rotSt,
          promParams,
          rotRoot,
          U,
          [0, c, s],
          [0, -s, c],
          zeroG,
          1,
          dt,
          false,
          {
            spine3ToStand: rotateXAboutMat4(-theta, rotRoot),
            prevSpine3ToStand: id,
            standToSpine3: rotateXAboutMat4(theta, rotRoot),
            prevStandToSpine3: id,
            cleavageSlope: 0,
            sternumZ,
          },
        );
        expect(rotSt.contactDepth).toBeGreaterThan(0);
        expect(rotSt.frictionSlide).toBeLessThan(1e-5);
        expect(Math.abs(rotSt.bendV)).toBeLessThan(1e-5);
      }

      // In front of sternum (z = 0.18 > 0.08) with sloped cleavage plane: compresses & bends.
      const rootMed: readonly [number, number, number] = [0.02, 1.25, 0.18];
      const rigid = createNippleState();
      const dy = 0.005;
      stepNippleTissue(rigid, params, rootMed, U, V, N, STAND_G, 1, dt, true);
      // Translate BOTH torso (spine3) and root upward at steady velocity (aRoot = 0 after frame 1):
      // steady-state tangential relative velocity is strictly zero -> zero cleavage sliding friction!
      for (let f = 1; f <= 30; f++) {
        const prevY = (f - 1) * dy;
        const currY = f * dy;
        stepNippleTissue(
          rigid,
          params,
          [rootMed[0], rootMed[1] + currY, rootMed[2]],
          U,
          V,
          N,
          STAND_G,
          1,
          dt,
          false,
          {
            spine3ToStand: translateMat4(0, -currY, 0),
            prevSpine3ToStand: translateMat4(0, -prevY, 0),
            standToSpine3: translateMat4(0, currY, 0),
            prevStandToSpine3: translateMat4(0, prevY, 0),
            cleavageSlope: 0.25,
            sternumZ,
          },
        );
      }
      expect(rigid.contactDepth).toBeGreaterThan(0);
      expect(rigid.compressN).toBeGreaterThan(0); // Nonzero slope creates axial normal component!
      expect(Math.abs(rigid.bendV)).toBeLessThan(1e-6); // Zero drag along motion axis for steady rigid common motion!
      expect(rigid.frictionSlide).toBeLessThan(1e-6); // Zero tangential slip once inward contact velocity is clamped!

      // Stationary torso while breast root slides upward at the same steady speed -> nonzero opposing cleavage friction!
      const slide = createNippleState();
      stepNippleTissue(slide, params, rootMed, U, V, N, STAND_G, 1, dt, true);
      for (let f = 1; f <= 6; f++) {
        stepNippleTissue(
          slide,
          params,
          [rootMed[0], rootMed[1] + f * dy, rootMed[2]],
          U,
          V,
          N,
          STAND_G,
          1,
          dt,
          false,
          {
            spine3ToStand: id,
            standToSpine3: id,
            prevStandToSpine3: id,
            cleavageSlope: 0.25,
            sternumZ,
          },
        );
      }
      expect(slide.contactDepth).toBeGreaterThan(0);
      expect(slide.frictionSlide).toBeGreaterThan(0.0001);
      expect(slide.bendV).toBeLessThan(0); // Opposes +Y slide against stationary plane.
    }

    // 4. Isolated floor contact (`y = 0`): resolves upward bend & resets cleanly on rebase.
    {
      const st = createNippleState();
      const lowRoot: readonly [number, number, number] = [0.1, 0.002, 0.2];
      // Even on rebase, immediate static contact at the pose is resolved cleanly without residual velocity.
      stepNippleTissue(st, params, lowRoot, U, V, N, STAND_G, 1, dt, true);
      expect(st.contactDepth).toBeGreaterThan(0);
      expect(st.bendV).toBeGreaterThan(0);
      expect(st.velBendV).toBe(0);

      // Short wide relaxed flat profile (height ~0.72 mm, radius ~4.75 mm) retains full transverse support on floor.
      const flatParams = nipplePhysicsParams(
        {
          ...base,
          intimate: {
            ...base.intimate,
            nipples: {
              ...base.intimate.nipples,
              shape: "flat",
              papillaScale: 0.76,
              papillaWidth: 1,
              asymmetry: 0,
            },
          },
        },
        0.85,
        "relaxed",
        1,
        0.021,
      );
      const flatSt = createNippleState();
      stepNippleTissue(flatSt, flatParams, lowRoot, U, V, N, STAND_G, 1, dt, true);
      expect(flatParams.height).toBeLessThan(0.001);
      expect(flatSt.contactDepth).toBeGreaterThan(0.0005);
      expect(flatSt.bendV).toBeGreaterThan(0);

      // Rebase to a clear high standing pose zeroes all deformation and velocity.
      stepNippleTissue(st, params, highRoot, U, V, N, STAND_G, 1, dt, true);
      expect(st.bendU).toBe(0);
      expect(st.bendV).toBe(0);
      expect(st.compressN).toBe(0);
      expect(st.bulgeR).toBe(1);
    }
  });

  it("reaches refresh-rate-invariant static equilibrium with zero steady velocity under constant load", () => {
    const base = specOf({ height: "168cm", weight: "60kg", breasts: "EU 75D" });
    const params = nipplePhysicsParams(
      {
        ...base,
        intimate: {
          ...base.intimate,
          nipples: { ...base.intimate.nipples, shape: "prominent", firmness: 0.2 },
        },
      },
      0.85,
      "relaxed",
    );
    const settleAt = (hz: number) => {
      const st = createNippleState();
      const dt = 1 / hz;
      // Rotated torso so tangential gravity along U is -9.81 m/s^2 relative to standing rest (0).
      const uRot: readonly [number, number, number] = [0, 1, 0];
      const vRot: readonly [number, number, number] = [-1, 0, 0];
      const standG: readonly [number, number, number] = [0, 0, 0];
      stepNippleTissue(st, params, [0.1, 1.2, 0.2], uRot, vRot, N, standG, 1, dt, true);
      for (let f = 0; f < Math.round(hz * 1.5); f++) {
        stepNippleTissue(st, params, [0.1, 1.2, 0.2], uRot, vRot, N, standG, 1, dt, false);
      }
      return { bendU: st.bendU, velU: st.velBendU };
    };
    const r60 = settleAt(60);
    const r240 = settleAt(240);
    expect(Math.abs(r60.bendU)).toBeGreaterThan(0.0005);
    expect(Math.abs(r60.bendU - r240.bendU) / Math.abs(r60.bendU)).toBeLessThan(0.015);
    expect(Math.abs(r60.velU)).toBeLessThan(1e-4);
    expect(Math.abs(r240.velU)).toBeLessThan(1e-4);
  });

  it("keeps axial mapping strictly monotone under heavy puffy press and matches exact Jacobian finite differences", () => {
    const base = specOf({ height: "168cm", weight: "60kg", breasts: "EU 75D" });
    const puffySpec = {
      ...base,
      intimate: {
        ...base.intimate,
        nipples: {
          ...base.intimate.nipples,
          shape: "puffy" as const,
          puffiness: 0.96,
          firmness: 0.2,
        },
      },
    };
    const params = nipplePhysicsParams(puffySpec, 0.85, "relaxed", 1, 0.021);
    const st = createNippleState();
    const dt = 1 / 60;
    const root: readonly [number, number, number] = [0.1, 1.2, 0.2];
    stepNippleTissue(st, params, root, U, V, N, STAND_G, 1, dt, true);
    const tipZ = root[2] + params.height;
    const probeR = 0.025;
    for (let f = 0; f < 30; f++) {
      stepNippleTissue(st, params, root, U, V, N, STAND_G, 1, dt, false, {
        probe: {
          center: [root[0], root[1], tipZ + probeR - 0.004],
          velocity: [0.2, 0, 0],
          radius: probeR,
        },
      });
    }
    // Check strict axial monotonicity from root (0) to apex (height) under peak puffy press.
    let prevN = -Infinity;
    for (let i = 0; i <= 40; i++) {
      const dn = (i / 40) * params.height;
      const d = evalNippleDeform(
        0.002,
        -0.001,
        dn,
        params.height,
        st.bendU,
        st.bendV,
        st.compressN,
        st.bulgeR,
        st.cushionN,
      );
      expect(d.jn).toBeGreaterThan(0.2);
      expect(d.n).toBeGreaterThan(prevN);
      prevN = d.n;
    }

    // Verify exact Jacobian derivatives (rScale, ju, jv, jn) match central finite differences across the shaft.
    const eps = 1e-6;
    const H = 0.008;
    const bendU = 0.0028;
    const bendV = -0.0016;
    const compressN = 0.34;
    const bulgeR = 1 / Math.sqrt(1 - compressN);
    const cushionN = -0.0011;
    const du = 0.003;
    const dv = -0.002;
    for (const frac of [0.08, 0.22, 0.55, 0.85]) {
      const dn = frac * H;
      const c = evalNippleDeform(du, dv, dn, H, bendU, bendV, compressN, bulgeR, cushionN);
      const pN = evalNippleDeform(du, dv, dn + eps, H, bendU, bendV, compressN, bulgeR, cushionN);
      const mN = evalNippleDeform(du, dv, dn - eps, H, bendU, bendV, compressN, bulgeR, cushionN);
      const pU = evalNippleDeform(du + eps, dv, dn, H, bendU, bendV, compressN, bulgeR, cushionN);
      const mU = evalNippleDeform(du - eps, dv, dn, H, bendU, bendV, compressN, bulgeR, cushionN);
      expect(c.rScale).toBeCloseTo((pU.u - mU.u) / (2 * eps), 5);
      expect(c.ju).toBeCloseTo((pN.u - mN.u) / (2 * eps), 5);
      expect(c.jv).toBeCloseTo((pN.v - mN.v) / (2 * eps), 5);
      expect(c.jn).toBeCloseTo((pN.n - mN.n) / (2 * eps), 5);
    }

    // Disabled deformation path (height <= 0.5 mm, e.g. retracted inverted) preserves exact identity pos & Jacobian.
    const disabled = evalNippleDeform(
      0.002,
      -0.001,
      0.0002,
      0.0003,
      0.002,
      -0.001,
      0.4,
      1.3,
      -0.0002,
    );
    expect(disabled.u).toBe(0.002);
    expect(disabled.v).toBe(-0.001);
    expect(disabled.n).toBe(0.0002);
    expect(disabled.rScale).toBe(1);
    expect(disabled.ju).toBeCloseTo(0, 12);
    expect(disabled.jv).toBeCloseTo(0, 12);
    expect(disabled.jn).toBe(1);

    // Verify physics dimensions match fitted nippleSideDimensions (including areola cap & asymmetry).
    const smallArWidePap = specOf({
      height: "168cm",
      weight: "60kg",
      breasts: "EU 75C, tiny areolas, broad wide nipples, uneven asymmetric nipples",
    });
    for (const side of [1, -1] as const) {
      const dims = nippleSideDimensions(smallArWidePap, 0.85, 0.015, "relaxed", side);
      const phys = nipplePhysicsParams(smallArWidePap, 0.85, "relaxed", side, 0.015);
      expect(phys.height).toBeCloseTo(dims.height, 7);
      expect(phys.radius).toBeCloseTo(Math.max(0.0022, dims.radius), 7);
    }
  });
});

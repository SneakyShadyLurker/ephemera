import * as THREE from "three/webgpu";
import { beforeAll, describe, expect, it } from "vitest";
import { growBeard } from "../body/beard.ts";
import { fitBlink, type Lashes, lashes } from "../body/brows.ts";
import type { BodyModel } from "../body/model.ts";
import { atOnce } from "../body/work.ts";
import { Engine } from "../sim/engine.ts";
import { shippedModel, specOf } from "../testing.ts";
import { eyeMesh, mouthMesh, tearMesh } from "./face.ts";
import { facialLevel } from "./facial.ts";
import { tsl } from "./nodes.ts";

let model: BodyModel;
let skin: Float32Array;
let paths: Lashes;
const expression = tsl.uniform(new THREE.Vector3());
beforeAll(() => {
  model = shippedModel();
  paths = lashes(model);
  skin = atOnce(
    new Engine(model).build(specOf({ face: "square face, broken nose, short beard" }, "male")),
  ).skin;
});

describe("facial attachments", () => {
  it("uses the highest subdivision only around fine features", () => {
    for (const sign of [-1, 1]) {
      expect(facialLevel(sign * 0.031, 1.6124, 0.13)).toBe(5);
      expect(facialLevel(sign * 0.031, 1.5973, 0.13)).toBe(4);
      expect(facialLevel(sign * 0.08, 1.58, 0.018)).toBe(4);
      // The lowest forehead groove can bend down by 1.15 mm before its 1.2 mm shoulder.
      expect(facialLevel(sign * 0.03, 1.6329, 0.125)).toBe(3);
      expect(facialLevel(sign * 0.03, 1.6391, 0.125)).toBe(2);
      expect(facialLevel(sign * 0.05, 1.42, 0.09)).toBe(2);
      expect(facialLevel(sign * 0.03, 1.608, -0.045)).toBe(2);
    }
  });

  it("seats each eye under its own lid and closes both tear rims with the skin", () => {
    const colour = tsl.uniform(new THREE.Vector3(0.2, 0.3, 0.2));
    const rims = tearMesh(model, paths.lids, tsl.uniform(0.13), expression, tsl.uniform(0.45));
    const closure = fitBlink(model, skin, paths);
    rims.wear(skin, closure);
    const geometry = rims.mesh.geometry;
    for (const attr of Object.values(geometry.attributes))
      expect(attr.array.every(Number.isFinite)).toBe(true);
    const rest = geometry.getAttribute("position");
    const delta = geometry.getAttribute("closedDelta");
    const row = rest.count / 4;
    for (const [index, side] of (["left", "right"] as const).entries()) {
      const lid = paths.lids[index]!;
      expect(lid.upper[0]).toBe(lid.lower[0]);
      expect(lid.upper.at(-1)).toBe(lid.lower.at(-1));
      const eye = eyeMesh(
        model,
        { inner: colour, outer: colour, seed: tsl.uniform(new THREE.Vector3()) },
        new THREE.Texture(),
        side,
        lid,
        {
          eyeToHead: tsl.uniform(new THREE.Matrix4()),
          blink: tsl.uniform(0.13),
          expression,
        },
      );
      eye.wear(skin, closure);
      const fitted = eye.mesh.geometry;
      const v = fitted.index!.getX(0);
      const original = 4 * (model.skinCount + v);
      const positions = fitted.getAttribute("position");
      expect(positions.getX(v)).toBe(skin[original]);
      const recessed = skin[original + 2]! - positions.getZ(v);
      expect(recessed).toBeGreaterThan(0);
      expect(recessed).toBeLessThanOrEqual(0.002501);
      const upper = 2 * index * row + Math.floor(row / 2);
      const lower = upper + row;
      const height = rest.getY(upper) - rest.getY(lower);
      expect(height).toBeGreaterThan(0.003);
      expect(Math.abs(height + 0.87 * (delta.getY(upper) - delta.getY(lower)))).toBeLessThan(
        0.0004,
      );
    }
  });

  it("articulates the lower teeth and tongue while the upper teeth stay fixed", () => {
    const mouth = mouthMesh(model, expression);
    mouth.wear(skin, fitBlink(model, skin, paths));
    const geometry = mouth.mesh.geometry;
    const gap = geometry.getAttribute("aperture");
    const move = geometry.getAttribute("mandible");
    const tissue = geometry.getAttribute("tissue");
    let teeth = 0,
      tongue = 0,
      opening = 0,
      upper = 0;
    for (let i = 0; i < move.count; i++) {
      if (tissue.getY(i)) {
        if (tissue.getX(i) && move.getY(i) < -0.002) teeth++;
        if (tissue.getZ(i) && move.getY(i) < -0.001) tongue++;
      } else if (tissue.getX(i) && move.getY(i) === 0) upper++;
      opening = Math.max(opening, gap.getW(i));
    }
    expect(upper).toBeGreaterThan(100);
    expect(teeth).toBeGreaterThan(100);
    expect(tongue).toBeGreaterThan(100);
    expect(opening).toBeGreaterThan(0.002);
    for (const attr of Object.values(geometry.attributes))
      expect(attr.array.every(Number.isFinite)).toBe(true);
  });

  it("carries the beard with the jaw without dragging the moustache down", () => {
    const {
      facialMotion: motion,
      count,
      points,
      at,
    } = atOnce(growBeard(model, skin, "short", 14))!;
    expect(motion).toHaveLength(12 * count);
    expect(motion!.every(Number.isFinite)).toBe(true);
    let falling = 0;
    for (let i = 0; i < count; i++)
      if (motion![12 * i + 9]! < -0.0015 && at[4 * i * points + 2]! > 0) falling++;
    expect(falling).toBeGreaterThan(1000);
    const moustache = atOnce(growBeard(model, skin, "moustache", 14))!;
    const shifts = moustache.facialMotion!.filter((_, i) => i % 12 === 9);
    expect(shifts.length).toBeGreaterThan(500);
    expect(shifts.filter((y) => y < -0.0015).length).toBeLessThan(shifts.length * 0.02);
  });
});

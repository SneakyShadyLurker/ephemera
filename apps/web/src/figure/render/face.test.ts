import * as THREE from "three/webgpu";
import { beforeAll, describe, expect, it } from "vitest";
import { growBeard } from "../body/beard.ts";
import { fitBlink, type Lashes, lashes } from "../body/brows.ts";
import { type BodyModel, FACIAL_STRIDE } from "../body/model.ts";
import { atOnce } from "../body/work.ts";
import { Engine } from "../sim/engine.ts";
import { MAN, shippedModel, specOf } from "../testing.ts";
import { eyeMesh, mouthMesh, tearMesh } from "./face.ts";
import { tsl } from "./nodes.ts";

let model: BodyModel;
let skin: Float32Array;
let paths: Lashes;
const expression = tsl.uniform(new THREE.Vector3());
const sides = tsl.uniform(new THREE.Vector2());
beforeAll(() => {
  model = shippedModel();
  paths = lashes(model, specOf({}));
  ({ skin } = atOnce(new Engine(model).build(MAN)));
});

describe("a moving face", () => {
  it("seats each eye under its lid, whose rims meet in a blink", () => {
    const closure = fitBlink(model, skin, paths);
    const blink = tsl.uniform(0.13);
    const rims = tearMesh(model, paths.lids, blink, expression, tsl.uniform(0.45), sides);
    rims.wear(skin, closure);
    const rest = rims.mesh.geometry.getAttribute("position");
    const closed = rims.mesh.geometry.getAttribute("closedDelta");
    const row = rest.count / 4;
    const colour = tsl.uniform(new THREE.Vector3(0.2, 0.3, 0.2));
    for (const [index, side] of (["left", "right"] as const).entries()) {
      const eye = eyeMesh(
        model,
        {
          inner: colour,
          outer: colour,
          seed: tsl.uniform(new THREE.Vector3()),
          scale: tsl.uniform(new THREE.Vector2(1, 1)),
        },
        new THREE.Texture(),
        side,
        paths.lids[index]!,
        { eyeToHead: tsl.uniform(new THREE.Matrix4()), blink, expression, sides },
      );
      eye.wear(skin, closure);
      const { geometry } = eye.mesh;
      const v = geometry.index!.getX(0);
      const recessed =
        skin[4 * (model.skinCount + v) + 2]! - geometry.getAttribute("position").getZ(v);
      expect(recessed).toBeGreaterThan(0);
      expect(recessed).toBeLessThan(0.0026);
      const upper = 2 * index * row + Math.floor(row / 2);
      const lower = upper + row;
      const height = rest.getY(upper) - rest.getY(lower);
      expect(height).toBeGreaterThan(0.003);
      const travel = 0.87 * (closed.getY(upper) - closed.getY(lower));
      expect(Math.abs(height + travel)).toBeLessThan(0.0004);
    }
  });

  it("moves the lower teeth and the tongue with the jaw, and leaves the upper teeth", () => {
    const mouth = mouthMesh(model, expression, specOf({}));
    mouth.wear(skin, fitBlink(model, skin, paths));
    const { geometry } = mouth.mesh;
    const drop = geometry.getAttribute("mandible");
    const tissue = geometry.getAttribute("tissue");
    const count = { upper: 0, lower: 0, tongue: 0 };
    for (let i = 0; i < drop.count; i++) {
      const [tooth, jaw, tongue] = [tissue.getX(i), tissue.getY(i), tissue.getZ(i)];
      if (!jaw && tooth && drop.getY(i) === 0) count.upper++;
      if (jaw && tooth && drop.getY(i) < -0.002) count.lower++;
      if (jaw && tongue && drop.getY(i) < -0.001) count.tongue++;
    }
    for (const [part, points] of Object.entries(count)) expect(points, part).toBeGreaterThan(100);
  });

  it("carries a beard with the jaw and a moustache with the upper lip", () => {
    const falling = (style: "short" | "moustache") => {
      const { facialMotion } = atOnce(growBeard(model, skin, style, 14))!;
      const falls = facialMotion!.filter((_, i) => i % FACIAL_STRIDE === 9);
      expect(falls.length).toBeGreaterThan(500);
      return falls.filter((y) => y < -0.0015).length / falls.length;
    };
    expect(falling("short")).toBeGreaterThan(0.1);
    expect(falling("moustache")).toBeLessThan(0.02);
  });
});

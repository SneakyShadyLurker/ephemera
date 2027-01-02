import * as THREE from "three/webgpu";
import { beforeAll, describe, expect, it } from "vitest";
import { growBeard } from "../body/beard.ts";
import { type Lashes, lashes } from "../body/brows.ts";
import { type EyeFit, fitEyes } from "../body/eyes.ts";
import { type BodyModel, FACIAL_STRIDE } from "../body/model.ts";
import { atOnce } from "../body/work.ts";
import { Engine } from "../sim/engine.ts";
import { MAN, shippedModel, specOf } from "../testing.ts";
import { Eyes } from "./eyes.ts";
import { eyeMesh, mouthMesh, tearMesh } from "./face.ts";
import { fitFacialForm } from "./facial.ts";
import { tsl } from "./nodes.ts";

let model: BodyModel;
let skin: Float32Array;
let paths: Lashes;
let fit: EyeFit;
const expression = tsl.uniform(new THREE.Vector3());
const sides = tsl.uniform(new THREE.Vector2());
beforeAll(() => {
  model = shippedModel();
  paths = lashes(model, specOf({}));
  const figure = atOnce(new Engine(model).build(MAN));
  skin = figure.skin;
  fit = fitEyes(model, skin, paths, figure.rig.joints);
});

describe("a moving face", () => {
  it("uses the portrait and its signed shifts for relief, including when detail sampling is off", () => {
    const relief = (edits: Partial<typeof MAN>) => {
      const vector = () => tsl.uniform(new THREE.Vector4());
      const form = {
        eyes: new Eyes(),
        eyelids: vector(),
        cheeks: vector(),
        mouth: vector(),
        maturity: vector(),
      };
      fitFacialForm(form, model, skin, { ...MAN, age: 75, ...edits }, true);
      return {
        lids: form.eyelids.value.toArray(),
        mouth: form.mouth.value.toArray(),
        cheeks: form.cheeks.value.toArray(),
        hood: form.maturity.value.w,
      };
    };
    const neutral = relief({});
    expect(neutral.hood).toBe(0);
    expect(relief({ face: { hooding: 2, lidCrease: 1, cupidsBow: -2, cheekFullness: 1 } })).toEqual(
      neutral,
    );
    const sample = { portraitLidCrease: 0.8 };
    expect(relief(sample)).not.toEqual(neutral);
    expect(relief({ ...sample, faceLocks: { lidCrease: 0 } })).toEqual(relief(sample));
    expect(relief({ faceLocks: { lidCrease: 0.8 } })).toEqual(relief(sample));
    const aged = relief({ portraitAge: 30 });
    expect(aged.hood).toBeGreaterThan(0);
    for (const hooding of [-0.1, 0.1]) {
      const shifted = relief({ portraitAge: 30, faceLocks: { hooding } });
      expect(shifted.hood).toBe(aged.hood);
      expect(shifted.lids).not.toEqual(aged.lids);
    }
  });

  it("seats each eye under its lid, whose rims meet in a blink", () => {
    const eyes = new Eyes();
    eyes.fit(fit);
    const rims = tearMesh(model, paths.lids, eyes, expression, tsl.uniform(0.45), sides);
    rims.wear(skin, fit);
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
        { eyeToHead: tsl.uniform(new THREE.Matrix4()), eyes, expression, sides },
      );
      eye.wear(skin, fit);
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

  it("tracks gaze independently, winks to full contact and dries a gravity-led spill", () => {
    const eyes = new Eyes();
    eyes.fit(fit);
    const head = new THREE.Matrix4().makeRotationZ(0.21);
    const run = (frames: number) => {
      for (let i = 0; i < frames; i++) eyes.advance(0.13, 0.12, head, 1 / 60);
    };
    eyes.wink("left");
    run(10);
    expect(eyes.left.pose.value.x).toBe(1);
    expect(Math.hypot(eyes.left.pose.value.y, eyes.left.pose.value.z)).toBe(0);
    const other = eyes.right.pose.value;
    expect(other.y).toBeLessThan(other.z);
    expect(other.z).toBeLessThan(0);
    run(60);
    expect(eyes.left.pose.value.x).toBeCloseTo(0.13);
    eyes.expression = "watery";
    run(270);
    expect(eyes.left.pool.value.x).toBeGreaterThan(0.7);
    expect(eyes.left.trail.value.w).toBe(0);
    eyes.expression = "cry";
    run(110);
    expect(eyes.left.trail.value.z).toBeGreaterThan(20);
    expect(eyes.left.drift.value.w).toBeLessThan(0);
    expect(eyes.right.drift.value.w).toBeGreaterThan(0);
    eyes.expression = "natural";
    run(420);
    expect(eyes.left.trail.value.w).toBe(0);
    expect(eyes.right.trail.value.w).toBe(0);
  });

  it("moves the lower teeth and the tongue with the jaw, and leaves the upper teeth", () => {
    const mouth = mouthMesh(model, expression, specOf({}));
    mouth.wear(skin, fit);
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

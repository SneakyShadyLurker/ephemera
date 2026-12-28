import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";
import { Engine, type Shape } from "../sim/engine.ts";
import { shippedModel, specOf } from "../testing.ts";
import { type DensePortrait, readHeadBasis, synthesizeHead } from "./dense.ts";
import { Faces } from "./face.ts";
import { readFile } from "./packing.ts";
import { projectPortrait68 } from "./portrait.ts";
import { fitHead, readHead } from "./prediction/solve.ts";
import { atOnce } from "./work.ts";

const spec = specOf({});
const different = specOf({
  name: "Alma River",
  face: "broad jaw, high cheekbones, thin lips, wide mouth",
});
let engine: Engine;
let standing: Shape;
let target: Float32Array;
let indices: Uint16Array;
let headFit: ReturnType<typeof readHead>;
let headBasis: ReturnType<typeof readHeadBasis> extends Generator<unknown, infer T> ? T : never;
beforeAll(() => {
  const zipped = readFileSync(new URL("../assets/prediction.gnm", import.meta.url));
  const headZipped = readFileSync(new URL("../assets/head.gnm", import.meta.url));
  const map = readFile(Uint8Array.from(gunzipSync(zipped)).buffer);
  const headMap = readFile(Uint8Array.from(gunzipSync(headZipped)).buffer);
  headBasis = atOnce(readHeadBasis(headMap));
  headFit = readHead(map, headMap);
  indices = headFit.local;
  const model = shippedModel();
  engine = new Engine(model);
  standing = atOnce(engine.build(spec));
  // Known second identity on the same body, with no change of height or pose.
  const faces = new Faces(model),
    one = faces.shape(spec),
    two = faces.shape(different);
  target = standing.skin.slice();
  for (let i = 0; i < model.n; i++)
    for (let d = 0; d < 3; d++) target[4 * i + d]! += two[3 * i + d]! - one[3 * i + d]!;
});

/** Synthetic GLR observations in a camera with yaw, roll, perspective,
 * a smile and an unreliable landmark. No points from the withheld 68-point
 * contour are read by the solver. */
function observe(skin: Float32Array, scale = 2.2) {
  const {
    vertices,
    actions: [smile, , jaw],
  } = engine.model.facial;
  const centre = [0, 1, 2].map(
    (k) => indices.reduce((s, j) => s + skin[4 * vertices[j]! + k]!, 0) / indices.length,
  );
  const points = new Float32Array(indices.length * 3);
  const angle = 0.25,
    roll = -0.13;
  indices.forEach((j, i) => {
    const v = vertices[j]!;
    const coord = (d: number) =>
      1000 * (skin[4 * v + d]! - centre[d]! + 0.55 * smile[3 * v + d]! + 0.28 * jaw[3 * v + d]!);
    const x = coord(0),
      y = coord(1),
      z = coord(2);
    const a = x * Math.cos(angle) + z * Math.sin(angle);
    const b = z * Math.cos(angle) - x * Math.sin(angle);
    const zoom = scale / (1 - b / 830);
    points[3 * i] = 650 + zoom * (a * Math.cos(roll) - y * Math.sin(roll));
    points[3 * i + 1] = 280 - zoom * (a * Math.sin(roll) + y * Math.cos(roll));
    points[3 * i + 2] = 0.22 * scale;
  });
  points[30]! += 100;
  points[31]! -= 80;
  points[32] = 120;
  return points;
}
function observations(skin: Float32Array, scale = 2.2) {
  return fitHead(headFit, observe(skin, scale), 1800).portrait;
}

function deviation(a: Float32Array, b: Float32Array) {
  const one = projectPortrait68(engine.model, a),
    two = projectPortrait68(engine.model, b);
  return Math.sqrt(
    one.reduce((s, [x, y], i) => s + (x - two[i]![0]) ** 2 + (y - two[i]![1]) ** 2, 0) / one.length,
  );
}

describe("GNM Head Prediction geometry", () => {
  it("recovers another resting identity despite pose, expression and an outlier, without reshaping the body", () => {
    const marks = observations(target);
    const work = engine.build(spec, marks);
    marks.offsets.fill(0); // caller may reuse the buffer while work yields
    const fit = atOnce(work);
    const before = deviation(standing.skin, target);
    expect(deviation(fit.skin, target)).toBeLessThan(before * 0.55);
    const { facial, jointNames, boneIndex } = engine.model;
    const head = new Set(facial.vertices);
    const unmapped = new Set(facial.vertices.filter((_, i) => !headFit.seam[i]));
    expect(unmapped.size).toBeGreaterThan(3000);
    expect(headFit.seam.filter((w) => w > 0 && w < 255).length).toBeGreaterThan(500);
    let peak = 0;
    for (let i = 0; i < engine.model.n; i++) {
      const delta = Math.hypot(
        ...[0, 1, 2].map((j) => fit.skin[4 * i + j]! - standing.skin[4 * i + j]!),
      );
      if (!head.has(i) && delta !== 0) throw new Error(`Moved body vertex ${i}`);
      if (unmapped.has(i) && delta !== 0) throw new Error(`Moved join vertex ${i}`);
      if (head.has(i))
        for (let j = 0; j < 3; j++)
          if (fit.skin[4 * i + j] !== fit.clothedSkin[4 * i + j])
            throw new Error("Clothing displaced face");
      peak = Math.max(peak, delta);
    }
    expect(peak).toBeGreaterThan(0.001);
    expect(peak).toBeLessThanOrEqual(0.008001);
    const eyes = facial.vertices.subarray(facial.lining.length);
    expect(headFit.seam.subarray(facial.lining.length).every((w) => w === 255)).toBe(true);
    for (const name of ["left_eye", "right_eye"]) {
      const joint = jointNames.indexOf(name);
      const globe = eyes.filter((v) => boneIndex[4 * v] === joint);
      expect(globe.length).toBeGreaterThan(0);
      for (let d = 0; d < 3; d++) {
        const shift =
          globe.reduce((sum, v) => sum + fit.skin[4 * v + d]! - standing.skin[4 * v + d]!, 0) /
          globe.length;
        const j = 3 * joint + d;
        const fromTemplate =
          globe.reduce(
            (sum, v) => sum + standing.skin[4 * v + d]! - engine.model.template[3 * v + d]!,
            0,
          ) / globe.length;
        expect(standing.rig.joints[j]! - engine.model.joints[j]!).toBeCloseTo(
          fromTemplate + (d === 1 ? standing.rig.floorY : 0),
          6,
        );
        expect(fit.rig.joints[j]! - standing.rig.joints[j]!).toBeCloseTo(shift, 6);
      }
    }
    expect(fit.rig.joints).not.toEqual(standing.rig.joints);
    expect(atOnce(engine.build(spec)).skin).toEqual(standing.skin);
  }, 15000);

  it("keeps the identity stable across crops and unrelated procedural face seeds", () => {
    const large = atOnce(engine.build(spec, observations(target)));
    const small = atOnce(engine.build({ ...spec, seed: 123456 }, observations(target, 0.8)));
    const same = deviation(large.skin, small.skin);
    expect(same).toBeLessThan(0.35);
    const other = atOnce(engine.build(spec, observations(standing.skin)));
    expect(deviation(large.skin, other.skin)).toBeGreaterThan(3 * same);
  }, 15000);

  it("reproduces the exact head surface from its 100 persisted coefficients and rejects bad inputs", () => {
    const fitted = fitHead(headFit, observe(target), 1800);
    expect(fitted.coefficients).toHaveLength(100);
    expect(fitted.coefficients.every((x) => Number.isFinite(x) && Math.abs(x) <= 2.5)).toBe(true);
    const rebuilt = synthesizeHead(headBasis, fitted.coefficients);
    expect(rebuilt.offsets).toEqual(fitted.portrait.offsets);
    expect(rebuilt.local).toBe(headBasis.local);
    expect(rebuilt.seam).toBe(headBasis.seam);
    expect(() => synthesizeHead(headBasis, fitted.coefficients.slice(1))).toThrow(RangeError);
    expect(() =>
      synthesizeHead(
        headBasis,
        fitted.coefficients.map((v, i) => (i === 0 ? 3 : v)),
      ),
    ).toThrow(RangeError);
  });

  it("rejects malformed or mirrored surface observations before scheduling work", () => {
    const measured = observations(target);
    const bad = (values: Partial<DensePortrait>) => () =>
      engine.build(spec, { ...measured, ...values });
    expect(() => engine.build(spec, measured)).not.toThrow();
    expect(bad({ local: indices.slice(1) })).toThrow(RangeError);
    expect(bad({ local: indices.slice().fill(42) })).toThrow(RangeError);
    expect(bad({ offsets: measured.offsets.slice().fill(NaN, 2, 3) })).toThrow(RangeError);
    expect(bad({ offsets: measured.offsets.slice(1) })).toThrow(RangeError);
    expect(bad({ seam: measured.seam.slice(1) })).toThrow(RangeError);
    const points = observe(target);
    expect(() => fitHead(headFit, points.slice().fill(NaN, 2, 3), 1800)).toThrow(RangeError);
    expect(() => fitHead(headFit, points.slice().fill(0, 2, 3), 1800)).toThrow(RangeError);
    expect(() => fitHead(headFit, points, Infinity)).toThrow(RangeError);
    expect(() =>
      fitHead(
        headFit,
        points.map((v, i) => (i % 3 === 0 ? -v : v)),
        1800,
      ),
    ).toThrow(RangeError);
  });
});

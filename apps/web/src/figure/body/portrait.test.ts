import { FACE_TRAITS, type FaceTrait, faceValues, isFaceShape } from "@ephemera/core";
import { Vector3 } from "three/webgpu";
import { beforeAll, describe, expect, it } from "vitest";
import { Engine, positions, type Shape } from "../sim/engine.ts";
import { MAN, shippedFile, shippedModel, specOf } from "../testing.ts";
import { type HeadBasis, readHeadBasis, synthesizeHead } from "./dense.ts";
import { Faces } from "./face.ts";
import { type BodyModel, nearestSkin } from "./model.ts";
import { fitPortrait } from "./portrait.ts";
import { fitViews, readHead } from "./prediction/solve.ts";
import { atOnce } from "./work.ts";

let model: BodyModel;
let engine: Engine;
let faces: Faces;
let headFile: ReturnType<typeof shippedFile>;
let basis: HeadBasis;
let standing: Shape;
beforeAll(() => {
  model = shippedModel();
  engine = new Engine(model);
  faces = new Faces(model);
  headFile = shippedFile("head");
  basis = atOnce(readHeadBasis(headFile));
  standing = atOnce(engine.build(MAN));
});

/** The 68 face landmarks of a standing skin seen from the front, in millimetres, y down. */
function landmarksOf({ facial }: BodyModel, skin: Float32Array) {
  const { vertices, landmarkIndices, landmarkWeights } = facial;
  const at = (mark: number, axis: number) =>
    [0, 1, 2].reduce((sum, k) => {
      const i = 3 * mark + k;
      return sum + landmarkWeights[i]! * skin[4 * vertices[landmarkIndices[i]!]! + axis]!;
    }, 0);
  return Array.from({ length: 68 }, (_, i) => [1000 * at(i, 0), -1000 * at(i, 1)] as const);
}

type Landmarks = ReturnType<typeof landmarksOf>;
const noseWidth = (marks: Landmarks) => marks[35]![0] - marks[31]![0];
const distance = (a: Landmarks, b: Landmarks) =>
  Math.sqrt(a.reduce((sum, [x, y], i) => sum + (x - b[i]![0]) ** 2 + (y - b[i]![1]) ** 2, 0) / 68);
/** The landmarks of a neutral face, before it is fitted onto a body. */
const drawn = (spec: Parameters<Faces["shape"]>[0]) => {
  const shape = faces.shape(spec);
  const skin = new Float32Array(4 * model.n);
  for (let v = 0; v < model.n; v++)
    for (let k = 0; k < 3; k++) skin[4 * v + k] = model.template[3 * v + k]! + shape[3 * v + k]!;
  return landmarksOf(model, skin);
};
/** Somebody else's head, as saved with a portrait. */
const someone = (gain = 0.8) =>
  synthesizeHead(
    basis,
    Array.from({ length: basis.identity }, (_, k) => gain * Math.sin(2 + 1.7 * k)),
  );

describe("a face from the card", () => {
  it("has the features the card names, and its own where it names none", () => {
    const nose = (words: string) => noseWidth(drawn(specOf({ face: words })));
    expect(nose("broad nose")).toBeGreaterThan(nose("narrow nose") + 1);
    expect(drawn(specOf({}))).toEqual(drawn(specOf({})));
    expect(drawn(specOf({}))).not.toEqual(drawn(specOf({ name: "Ilse Brandt" })));
    const legacy = specOf({});
    delete legacy.faceModel;
    expect(distance(drawn(legacy), drawn(specOf({})))).toBeGreaterThan(0.1);
    // Sharpening must leave the tip and base of the measured nose in place.
    for (const mark of [30, 33])
      for (const i of model.facial.landmarkIndices.subarray(mark * 3, mark * 3 + 3))
        expect(standing.facialRelief[i]).toBe(0);
  });

  it("starts from the survey of the person's origin and ends at the card's words", () => {
    const of = (ethnicity: string, face = "") => ({ ...specOf({ ethnicity, face }), seed: 987 });
    const east = distance(drawn(of("European")), drawn(of("Eastern European")));
    expect(east).toBeGreaterThan(1);
    expect(east).toBeLessThan(5);
    const [low, mixed, high] = ["Swedish", "Swedish and Japanese", "Japanese"].map((origin) =>
      // The survey alone, on one and the same head.
      noseWidth(
        drawn({ ...specOf({}), faceReference: specOf({ ethnicity: origin }).faceReference! }),
      ),
    ) as [number, number, number];
    expect(mixed).toBeGreaterThan(low);
    expect(high).toBeGreaterThan(mixed);
    const length = (words: string) => {
      const marks = drawn(of("Japanese", words));
      return marks[8]![1] - marks[27]![1];
    };
    expect(length("long face") - length("short face")).toBeGreaterThan(4);
  });

  it("moves a feature from where it stands, and stays a face at every extreme", () => {
    const spec = { ...specOf({ ethnicity: "Japanese" }), seed: 987 };
    const { eyeWidth } = faceValues(spec);
    expect(faces.shape({ ...spec, faceLocks: { eyeWidth } })).toEqual(faces.shape(spec));
    const start = noseWidth(drawn(spec));
    for (const step of [-0.5, 0.5]) {
      const width = noseWidth(drawn({ ...spec, faceLocks: { noseWidth: step } }));
      expect(Math.sign(width - start)).toBe(Math.sign(step));
    }
    const extremes = Object.fromEntries(
      FACE_TRAITS.filter(isFaceShape).map((trait, i) => [trait, i % 2 ? -2.5 : 2.5]),
    ) as Partial<Record<FaceTrait, number>>;
    const [before, after] = [faces.shape(spec), faces.shape({ ...spec, faceLocks: extremes })];
    const moved = Array.from(model.facial.vertices, (v) =>
      Math.hypot(...[0, 1, 2].map((k) => after[3 * v + k]! - before[3 * v + k]!)),
    );
    expect(Math.max(...moved)).toBeLessThan(0.008);
    expect(Math.max(...moved)).toBeGreaterThan(0.001);
  });
});

describe("a face from a portrait", () => {
  it("replaces the head and leaves the body as it was", () => {
    const portrait = someone();
    const work = engine.build(MAN, portrait);
    portrait.offsets.fill(0); // the caller may use its buffer again meanwhile
    const { skin, rig } = atOnce(work);
    const head = new Set(model.facial.vertices);
    let changed = 0,
      furthest = 0;
    for (let v = 0; v < model.n; v++) {
      const moved = Math.hypot(
        ...[0, 1, 2].map((k) => skin[4 * v + k]! - standing.skin[4 * v + k]!),
      );
      if (!head.has(v) && moved > 0) changed++;
      furthest = Math.max(furthest, moved);
    }
    expect(changed).toBe(0);
    expect(furthest).toBeGreaterThan(0.001);
    expect(rig.joints).not.toEqual(standing.rig.joints); // the eyes turn about their new places
    // Another random face underneath makes no difference to a matched one.
    const other = atOnce(
      engine.build({ ...MAN, faceVariation: { masks: [7], weight: 1 } }, someone()),
    );
    expect(distance(landmarksOf(model, other.skin), landmarksOf(model, skin))).toBeLessThan(0.01);
    // Vary the actual latent draw too. The same saved match on the same
    // skull must include the same jaw, ears and forehead.
    const base = faces.shape(MAN, true);
    expect(faces.shape({ ...MAN, seed: MAN.seed ^ 72 }, true)).toEqual(base);
    expect(() => engine.build(MAN, { ...someone(), offsets: new Float32Array(3) })).toThrow(
      RangeError,
    );
  });

  it("ages the same head without changing its neutral match or a zero shift", () => {
    const adult = { ...MAN, age: 30, portraitAge: 30 };
    expect(faces.portraitEdits(adult)).toBeUndefined();
    const elder = { ...adult, age: 75 };
    const shifts = { cheekbones: 0, lips: 0 };
    const change = faces.portraitEdits(elder);
    expect(change?.some((v) => Math.abs(v) > 0.001)).toBe(true);
    expect(faces.portraitEdits({ ...elder, faceLocks: shifts })).toEqual(change);
    expect(faces.shape({ ...elder, faceLocks: shifts })).toEqual(faces.shape(elder));
    expect(distance(drawn(adult), drawn(elder))).toBeGreaterThan(0.1);
  });

  it("holds the features the user set", () => {
    const skin = positions(standing.skin);
    const width = (step: number) => {
      const delta = fitPortrait(model, skin, someone(), faces.edits({ noseWidth: step }));
      const moved = standing.skin.slice();
      model.facial.vertices.forEach((v, i) => {
        for (let k = 0; k < 3; k++) moved[4 * v + k]! += delta[3 * i + k]!;
      });
      return noseWidth(landmarksOf(model, moved));
    };
    expect(width(2) - width(-2)).toBeGreaterThan(3);
  });

  it("keeps a single chin in profile when the portrait pulls the jaw down", () => {
    const skin = positions(standing.skin);
    const delta = fitPortrait(model, skin, someone(-1.4));
    // Sample the underside from the throat to the chin, in millimetres.
    for (const x of [-12, 0, 12]) {
      const profile = (z: number) => {
        const v = nearestSkin(model, x / 1000, 1.48 + (z - 99) / 4000, z / 1000);
        const i = 3 * model.facial.local[v]!;
        return new Vector3().fromArray(skin, 3 * v).add(new Vector3().fromArray(delta, i));
      };
      const neck = profile(99);
      const chin = profile(130);
      for (const z of [104, 109, 114, 119, 125]) {
        const point = profile(z);
        const t = (point.z - neck.z) / (chin.z - neck.z);
        // A second lobe hangs below the line joining the two endpoints.
        expect(point.y).toBeGreaterThan(neck.y + t * (chin.y - neck.y) - 0.0005);
      }
    }
  });

  it("folds no triangle of an extreme head", () => {
    const { template, skinQuads, facial } = model;
    const fitted = template.slice();
    const delta = fitPortrait(model, template, someone(1.4));
    facial.vertices.forEach((v, i) => {
      for (let k = 0; k < 3; k++) fitted[3 * v + k]! += delta[3 * i + k]!;
    });
    const normal = (from: Float32Array, [a, b, c]: readonly [number, number, number]) => {
      const at = (v: number) => new Vector3().fromArray(from, 3 * v);
      return at(b)
        .sub(at(a))
        .cross(at(c).sub(at(a)));
    };
    let folded = 0;
    for (let j = 0; j < skinQuads.length; j += 4) {
      const [a, b, c, d] = Array.from(skinQuads.subarray(j, j + 4)) as [
        number,
        number,
        number,
        number,
      ];
      if ([a, b, c, d].some((v) => facial.local[v]! < 0)) continue;
      for (const face of [[a, b, c] as const, [a, c, d] as const])
        if (normal(template, face).dot(normal(fitted, face)) <= 0) folded++;
    }
    expect(folded).toBe(0);
  });

  it("reads one head from two views, whichever comes first, and saves it exactly", () => {
    const head = readHead(shippedFile("prediction"), headFile);
    const { basis: directions, xyz, modes, identity } = head;
    const truth = Array.from({ length: identity }, (_, k) => 0.8 * Math.sin(1.7 * k + 0.6));
    const smile = identity + 24;
    /** The head in a camera turned by `angle`, smiling by `amount`. */
    const view = (angle: number, scale: number, focal: number, amount: number) => {
      const points = new Float32Array(xyz.length);
      for (let i = 0; i < points.length; i += 3) {
        const [x, y, z] = [0, 1570, 118].map((origin, d) => {
          const row = (i + d) * modes;
          const shape = truth.reduce((sum, v, k) => sum + v * directions[row + k]!, 0);
          return xyz[i + d]! - origin + shape + amount * directions[row + smile]!;
        }) as [number, number, number];
        const depth = z * Math.cos(angle) - x * Math.sin(angle);
        const zoom = scale / (1 - (scale / focal) * depth);
        points[i] = 311 + (x * Math.cos(angle) + z * Math.sin(angle)) * zoom;
        points[i + 1] = 278 - y * zoom;
        points[i + 2] = 0.34 * scale;
      }
      return { points, focal };
    };
    const [front, turned] = [view(0, 2, 1700, 1.3), view(-0.65, 1.3, 2100, -0.7)];
    const expected = synthesizeHead(basis, truth);
    const miss = ({ offsets }: { offsets: Float32Array }) =>
      Math.sqrt(offsets.reduce((sum, v, i) => sum + (v - expected.offsets[i]!) ** 2, 0));
    const one = fitViews(head, [front]);
    const both = fitViews(head, [front, turned]);
    expect(miss(both.portrait)).toBeLessThan(0.88 * miss(one.portrait));
    expect(fitViews(head, [turned, front]).coefficients).toEqual(both.coefficients);
    const opposite = view(0.61, 2.2, 2200, 0.1);
    const three = fitViews(head, [turned, front, opposite]);
    expect(miss(three.portrait)).toBeLessThan(miss(both.portrait));
    expect(fitViews(head, [turned, front, opposite, turned, front]).coefficients).toEqual(
      three.coefficients,
    );
    expect(fitViews(head, [front, front]).coefficients).toEqual(one.coefficients);
    expect(synthesizeHead(basis, both.coefficients).offsets).toEqual(both.portrait.offsets);
    const bad = front.points.slice().fill(Number.NaN, 2, 3);
    expect(() => fitViews(head, [{ ...front, points: bad }])).toThrow(RangeError);
  });
});

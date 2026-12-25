import type { FigureSpec } from "@ephemera/core";
import { beforeAll, describe, expect, it } from "vitest";
import { volume } from "../body/model.ts";
import { atOnce } from "../body/work.ts";
import { shippedModel, specOf } from "../testing.ts";
import { Engine, type Shape } from "./engine.ts";

let engine: Engine;
beforeAll(() => {
  engine = new Engine(shippedModel());
});
const build = (spec: FigureSpec): Shape => atOnce(engine.build(spec));
/** Litres inside the skin. */
function litres({ skin }: Shape): number {
  const { n, skinQuads } = engine.model;
  const P = Float32Array.from({ length: 3 * n }, (_, i) => skin[4 * Math.floor(i / 3) + (i % 3)]!);
  return 1000 * volume(P, skinQuads);
}

describe("a body", () => {
  it.each([
    ["a slim woman", specOf({ height: "168cm", weight: "60kg", breasts: "EU 75C" }), 60],
    ["a heavy woman", specOf({ age: "45", height: "160cm", weight: "95kg", build: "plump" }), 95],
    [
      "a muscular man",
      specOf({ height: "190cm", weight: "98kg", build: "very muscular" }, "male"),
      98,
    ],
  ])("of %s stands at rest with the card's height and weight", (_, spec, kilograms) => {
    const shape = build(spec);
    expect(shape.skin.every(Number.isFinite)).toBe(true);
    expect(Math.abs(shape.height - spec.height)).toBeLessThan(0.7);
    // A body weighs about as many kilograms as it fills litres; muscle is denser, fat lighter.
    expect(Math.abs(litres(shape) / kilograms - 1)).toBeLessThan(0.1);
    expect(shape.residual).toBeLessThan(3e-3);
  });

  it("follows the words for its shape", () => {
    const plain = build(specOf({ height: "168cm", weight: "62kg" }));
    const hourglass = build(specOf({ height: "168cm", weight: "62kg", build: "hourglass figure" }));
    expect(hourglass.waist).toBeLessThan(plain.waist - 3);
    expect(hourglass.hips).toBeGreaterThan(plain.hips + 2);
  });

  it("meets girths the card states, beside training and age that would move them", () => {
    const shape = build(
      specOf({ age: "25", height: "170cm", weight: "65kg", build: "athletic, 90-70-95" }),
    );
    expect(Math.abs(shape.waist - 70)).toBeLessThan(1.5);
    expect(Math.abs(shape.hips - 95)).toBeLessThan(1.5);
  });

  it("comes out the same every time, whoever was built before", () => {
    const spec = specOf({ height: "172cm", weight: "70kg" });
    const first = build(spec);
    build(specOf({ height: "188cm", weight: "110kg" }, "male"));
    expect(build(spec).skin).toEqual(first.skin);
  });

  it("sculpts all distinct breast shapes with converged gravity settle and exact bilateral apex tracking", () => {
    const shapes = [
      "round",
      "teardrop",
      "bell-shaped",
      "athletic",
      "east-west",
      "side-set",
      "close-set",
      "slender",
      "conical",
      "relaxed pendulous",
      "asymmetric, left larger",
    ] as const;
    const built = new Map<string, Shape>();
    for (const desc of shapes) {
      const spec = specOf({
        age: "28",
        height: "168cm",
        weight: "60kg",
        breasts: `EU 75D, ${desc}`,
      });
      const shape = build(spec);
      expect(shape.skin.every(Number.isFinite)).toBe(true);
      expect(shape.residual).toBeLessThan(3e-3);
      expect(Math.abs(litres(shape) / 60 - 1)).toBeLessThan(0.1);
      expect(shape.nippleLeft[0]).toBeGreaterThan(0.05);
      expect(shape.nippleRight[0]).toBeLessThan(-0.05);
      built.set(desc, shape);
    }

    const round = built.get("round")!;
    const athletic = built.get("athletic")!;
    const conical = built.get("conical")!;
    const closeSet = built.get("close-set")!;
    const sideSet = built.get("side-set")!;
    const eastWest = built.get("east-west")!;
    const relaxed = built.get("relaxed pendulous")!;
    const asym = built.get("asymmetric, left larger")!;

    // Close-set breasts place apexes closer to midline than side-set and east-west.
    expect(closeSet.nipple[0]).toBeLessThan(sideSet.nipple[0] - 0.008);
    expect(closeSet.nipple[0]).toBeLessThan(eastWest.nipple[0] - 0.008);

    // Relaxed pendulous breasts settle lower under soft-tissue gravity than firm round/athletic ones.
    const maxZPointY = (shape: Shape, side: 1 | -1) => {
      const T = engine.model.template;
      let bestZ = -Infinity;
      let bestY = 0;
      for (let v = 0; v < engine.model.skinCount; v++) {
        if (T[3 * v]! * side > 0.03 && shape.traits[4 * v + 2]! > 0.005) {
          const z = shape.skin[4 * v + 2]!;
          if (z > bestZ) {
            bestZ = z;
            bestY = shape.skin[4 * v + 1]!;
          }
        }
      }
      return { bestZ, bestY };
    };
    expect(maxZPointY(relaxed, 1).bestY).toBeLessThan(maxZPointY(round, 1).bestY - 0.01);
    expect(maxZPointY(relaxed, 1).bestY).toBeLessThan(maxZPointY(athletic, 1).bestY - 0.01);

    // Conical breasts project further forward for the same volume than broad athletic breasts.
    const maxMoundH = (shape: Shape, side: 1 | -1) => {
      const T = engine.model.template;
      let best = 0;
      for (let v = 0; v < engine.model.skinCount; v++) {
        if (T[3 * v]! * side > 0.03 && shape.traits[4 * v + 2]! > best)
          best = shape.traits[4 * v + 2]!;
      }
      return best;
    };
    expect(maxMoundH(conical, 1)).toBeGreaterThan(maxMoundH(athletic, 1) + 0.004);

    // Asymmetric (left larger) builds a larger left breast (+x) and distinct bilateral apexes.
    expect(maxMoundH(asym, 1)).toBeGreaterThan(maxMoundH(asym, -1) + 0.003);
    expect(asym.nippleLeft[1]).toBeLessThan(asym.nippleRight[1] - 0.001);
  }, 30_000);

  it("conserves bilateral breast volume for asymmetric chests at the top of the supported range", () => {
    const symMax = build(
      specOf({ age: "28", height: "168cm", weight: "68kg", breasts: "EU 75K, teardrop" }),
    );
    const asymMax = build(
      specOf({
        age: "28",
        height: "168cm",
        weight: "68kg",
        breasts: "EU 75K, asymmetric, left larger",
      }),
    );
    expect(asymMax.residual).toBeLessThan(3e-3);
    expect(Math.abs(litres(asymMax) - litres(symMax))).toBeLessThan(0.04);
  });
});

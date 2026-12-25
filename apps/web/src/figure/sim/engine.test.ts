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
});

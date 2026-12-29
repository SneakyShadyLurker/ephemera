import { beforeAll, describe, it } from "vitest";
import { shippedModel } from "../testing.ts";
import { Engine } from "./engine.ts";
import { keepsCellsOriented, ORIENTED } from "./testing.ts";

let engine: Engine;
beforeAll(() => {
  engine = new Engine(shippedModel());
});

describe("soft tissue of extreme bodies", () => {
  it.each([
    [31, 149, 121, 1587, "conical", "round"],
    [18, 145, 32, 80, "teardrop", "flat"],
    [18, 205, 225, 80, "round", "bubble"],
    [30, 145, 115, 1500, "athletic", "saggy"],
    [30, 145, 115, 1500, "closeSet", "bubble"],
    [28, 168, 60, 5000, "teardrop", "round"],
    [28, 168, 60, 100_000, "round", "round"],
    [28, 168, 60, 1_000_000, "teardrop", "round"],
  ] as const)(
    ORIENTED,
    (age, height, weight, breast, breastShape, buttShape) =>
      keepsCellsOriented(engine, { age, height, weight, breast }, breastShape, buttShape),
    30_000,
  );
});

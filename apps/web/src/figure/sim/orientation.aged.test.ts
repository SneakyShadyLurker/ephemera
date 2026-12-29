import { beforeAll, describe, it } from "vitest";
import { shippedModel } from "../testing.ts";
import { Engine } from "./engine.ts";
import { keepsCellsOriented, ORIENTED } from "./testing.ts";

let engine: Engine;
beforeAll(() => {
  engine = new Engine(shippedModel());
});

describe("soft tissue of extreme bodies at 90", () => {
  it.each([
    [90, 145, 32, 1600, "relaxed", "square"],
    [90, 145, 32, 1600, "sideSet", "athletic"],
    [90, 155, 95, 1600, "athletic", "saggy"],
    [90, 155, 95, 1600, "round", "bubble"],
    [90, 155, 95, 1600, "conical", "round"],
    [90, 155, 95, 1600, "sideSet", "athletic"],
  ] as const)(
    ORIENTED,
    (age, height, weight, breast, breastShape, buttShape) =>
      keepsCellsOriented(engine, { age, height, weight, breast }, breastShape, buttShape),
    30_000,
  );
});

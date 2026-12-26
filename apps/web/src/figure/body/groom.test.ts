import { beforeAll, describe, expect, it } from "vitest";
import { Engine } from "../sim/engine.ts";
import { shippedModel, specOf } from "../testing.ts";
import { Faces } from "./face.ts";
import {
  groom,
  growBeard,
  growPubic,
  prepareHair,
  type Strands,
  skinSurfaceData,
} from "./groom.ts";
import type { BodyModel } from "./model.ts";
import { atOnce } from "./work.ts";

let model: BodyModel;
let skin: Float32Array;
let crown = 0;
beforeAll(() => {
  model = shippedModel();
  ({ skin } = atOnce(new Engine(model).build(specOf({ height: "168cm", weight: "60kg" }))));
  for (let v = 0; v < model.skinCount; v++) crown = Math.max(crown, skin[4 * v + 1]!);
});

const hairOf = (hair: string): Strands | null => {
  const spec = specOf({ hair });
  return atOnce(groom(model, skin, spec.hair, spec.seed));
};
/** The heights of every strand's tip, as centimetres below the crown, from the shortest. */
function tips({ at, count, points }: Strands): number[] {
  return Array.from(
    { length: count },
    (_, i) => 100 * (crown - at[4 * (i * points + points - 1) + 1]!),
  ).sort((a, b) => a - b);
}

describe("hair", () => {
  it("leaves a bald head bare", () => {
    expect(hairOf("bald")).toBeNull();
  });

  it.each([
    ["long straight blonde hair", 45, 75],
    ["black bob with bangs", 15, 40],
    ["waist-length red hair in a single braid", 55, 95],
    ["long brown hair in a ponytail", 35, 70],
  ])("hangs as long as the card has it: %s", (words, from, to) => {
    const strands = hairOf(words)!;
    expect(strands.at.every(Number.isFinite)).toBe(true);
    const lowest = tips(strands)[Math.floor(strands.count * 0.95)]!;
    expect(lowest).toBeGreaterThan(from);
    expect(lowest).toBeLessThan(to);
  });

  it.each(["long straight blonde hair", "long wavy brown hair", "shoulder-length dreadlocks"])(
    "never climbs again once it falls: %s",
    (words) => {
      const { at, count, points } = hairOf(words)!;
      let climbing = 0;
      for (let i = 0; i < count; i++) {
        let rise = 0;
        for (let p = Math.ceil(points * 0.45); p < points; p++) {
          const o = 4 * (i * points + p) + 1;
          rise += Math.max(0, at[o]! - at[o - 4]!);
        }
        if (rise > 0.02) climbing++;
      }
      expect(climbing / count).toBeLessThan(0.01);
    },
  );

  it("grows a beard only where one was asked for", () => {
    expect(atOnce(growBeard(model, skin, "none", 1))).toBeNull();
    const beard = atOnce(growBeard(model, skin, "full", 1))!;
    // Below the eyes and above the throat, all of it.
    expect(tips(beard)[0]).toBeGreaterThan(12);
    expect(tips(beard).at(-1)).toBeLessThan(32);
  });

  it("defers shared skin surface construction when no strands are planted", () => {
    let built = 0;
    const getSurface = () => {
      built++;
      return skinSurfaceData(model, skin);
    };
    const bald = specOf({ hair: "bald" });
    expect(atOnce(prepareHair(model, skin, bald.hair, bald.seed, getSurface))).toBeNull();
    expect(atOnce(growBeard(model, skin, "none", 1, getSurface))).toBeNull();
    expect(atOnce(growBeard(model, skin, "stubble", 1, getSurface))).toBeNull();
    const vulva = bald.intimate.vulva;
    expect(atOnce(growPubic(model, skin, "none", "female", vulva, 1, getSurface))).toBeNull();
    expect(built).toBe(0);

    // Calling a generator that plants strands evaluates the thunk once.
    const pubic = atOnce(growPubic(model, skin, "trimmed", "female", vulva, 1, getSurface));
    expect(pubic).not.toBeNull();
    expect(built).toBe(1);
  });
});

describe("a face", () => {
  it("has the features the card names, and its own ones where it names none", () => {
    const faces = new Faces(model);
    const looks = (face: string, name = "Mara Battin") => faces.shape(specOf({ face, name }));
    /** The widest the nose gets, in millimetres beside the template's. */
    const nose = (shape: Float32Array) => {
      const bit = 1 << model.regionNames.indexOf("nose_region");
      let [left, right] = [-Infinity, Infinity];
      for (let v = 0; v < model.skinCount; v++) {
        if ((model.regions[v]! & bit) === 0 || model.template[3 * v + 1]! > 1.57) continue;
        const x = model.template[3 * v]! + shape[3 * v]!;
        left = Math.max(left, x);
        right = Math.min(right, x);
      }
      return 1000 * (left - right);
    };
    expect(nose(looks("broad nose"))).toBeGreaterThan(nose(looks("narrow nose")) + 1);
    expect(looks("")).toEqual(looks(""));
    expect(looks("")).not.toEqual(looks("", "Ilse Brandt"));
  });
});

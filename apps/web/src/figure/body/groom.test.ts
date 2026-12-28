import { beforeAll, describe, expect, it } from "vitest";
import { Engine } from "../sim/engine.ts";
import { shippedModel, specOf } from "../testing.ts";
import { Faces } from "./face.ts";
import { growBeard, growPubic, prepareHair, type Strands, skinSurfaceData } from "./groom.ts";
import { type BodyModel, mix, smooth } from "./model.ts";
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
  const plan = atOnce(prepareHair(model, skin, spec.hair, spec.seed));
  if (!plan) return null;
  // Scalar rest-pose reference for the WebGPU followers. Exercise the final
  // trimmed strands in these tests without shipping a second renderer.
  const { count, points, own, bindings: b, locks, release } = plan;
  const at = new Float32Array(count * points * 4);
  for (let i = 0; i < count; i++) {
    const r = 12 * i;
    const start = 4 * points * b[r]!,
      second = 4 * points * b[r + 1]!,
      third = 4 * points * b[r + 2]!;
    const blend = (j: number, f: number) => {
      const sample = (o: number) => mix(locks[o + j]!, locks[o + j + 4]!, f);
      const a = sample(start);
      return a + (sample(second) - a) * b[r + 8]! + (sample(third) - a) * b[r + 9]!;
    };
    for (let k = 0; k < points; k++) {
      const p = k * b[r + 3]!,
        j = Math.min(Math.floor(p), points - 2);
      const f = p - j,
        t = p / (points - 1),
        o = 4 * (i * points + k);
      const pull = smooth(0, release, t) * smooth(0, 0.5, own[4 * i + 1]!);
      const phase = t * plan.frizz + own[4 * i]! * 2 * Math.PI,
        wild = b[r + 7]! * pull;
      const spread = blend(4 * j + 3, f);
      let x = b[r + 10]!,
        z = b[r + 11]!;
      if (plan.twist) {
        const c = Math.cos(t * plan.twist),
          s = Math.sin(t * plan.twist);
        [x, z] = [c * x - s * z, s * x + c * z];
      } else if (plan.plait) {
        const turn = t * plan.plait + b[r]! * 1.717 + (i % 3) * ((2 * Math.PI) / 3);
        x += 1.3 * Math.sin(turn);
        z += 1.3 * 0.64 * Math.sin(2 * turn);
      }
      at[o] = blend(4 * j, f) + b[r + 4]! * (1 - pull) + x * spread + Math.sin(phase) * wild;
      at[o + 1] =
        blend(4 * j + 1, f) +
        b[r + 5]! * (1 - pull) +
        b[r + 11]! * spread * 0.36 +
        Math.sin(phase * 1.63) * wild;
      at[o + 2] =
        blend(4 * j + 2, f) + b[r + 6]! * (1 - pull) + z * spread + Math.cos(phase * 1.24) * wild;
      at[o + 3] = t;
    }
  }
  return { count, points, own, at };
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
    ["sleek lob", 22, 32],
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

  it.each([
    { style: "low ponytail" },
    { style: "twin braids" },
    { style: "sleek ponytail" },
    { style: "undercut ponytail" },
    { style: "long skater cut" },
    { style: "skater cut", length: 0.12 },
    { style: "soft crop", length: 0.12 },
  ])("keeps longer hair clear of the forehead: $style", ({ style, length }) => {
    // Seed 51 plants a guide almost directly opposite the tie on this head.
    const { hair } = specOf({ hair: style });
    if (length !== undefined) hair.length = length;
    const { locks } = atOnce(prepareHair(model, skin, hair, 51))!;
    let lowest = crown;
    for (let i = 0; i < locks.length; i += 4) {
      if (Math.abs(locks[i]!) < 0.065 && locks[i + 2]! > 0.065)
        lowest = Math.min(lowest, locks[i + 1]!);
    }
    expect(crown - lowest).toBeLessThan(0.07);
  });

  it("keeps the brush standing up when a measurement extends the tips", () => {
    const { hair } = specOf({ hair: "brush cut" });
    const { locks, points } = atOnce(prepareHair(model, skin, { ...hair, length: 0.045 }, 51))!;
    let highestTip = -Infinity;
    for (let i = 4 * (points - 1) + 1; i < locks.length; i += 4 * points) {
      highestTip = Math.max(highestTip, locks[i]!);
    }
    expect(highestTip - crown).toBeGreaterThan(0.04);
  });

  it("keeps the turns in long coils instead of sampling through them", () => {
    const spec = specOf({ hair: "long coily black hair" });
    const { locks, points } = atOnce(prepareHair(model, skin, spec.hair, spec.seed))!;
    // Count complete lateral turns and the longest chord on each curled lock.
    let resolved = 0;
    for (let i = 0; i < locks.length; i += 4 * points) {
      let flips = 0,
        previous = 0,
        chord = 0;
      for (let j = i + 4; j < i + 4 * points; j += 4) {
        const x = locks[j]! - locks[j - 4]!;
        if (previous * x < 0) flips++;
        previous = x;
        chord = Math.max(
          chord,
          Math.hypot(x, locks[j + 1]! - locks[j - 3]!, locks[j + 2]! - locks[j - 2]!),
        );
      }
      if (flips >= 16 && chord < 0.009) resolved++;
    }
    expect(resolved / (locks.length / (4 * points))).toBeGreaterThan(0.7);
  });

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

import { beforeAll, describe, expect, it } from "vitest";
import { Engine } from "../sim/engine.ts";
import { shippedModel, specOf } from "../testing.ts";
import { growBeard } from "./beard.ts";
import type { Collider } from "./collider.ts";
import { Faces } from "./face.ts";
import { BINDING, GUIDE_POINTS, prepareHair } from "./groom.ts";
import { type BodyModel, mix, smooth } from "./model.ts";
import { type Strands, skinSurfaceData } from "./plant.ts";
import { growPubic } from "./pubic.ts";
import { atOnce } from "./work.ts";

let model: BodyModel;
let skin: Float32Array;
let broad: Float32Array;
let crown = 0;
beforeAll(() => {
  model = shippedModel();
  const engine = new Engine(model);
  ({ skin } = atOnce(engine.build(specOf({ height: "168cm", weight: "60kg" }))));
  ({ skin: broad } = atOnce(
    engine.build(specOf({ height: "192cm", weight: "130kg", face: "wide face" }, "male")),
  ));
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
    const r = BINDING * i;
    const start = 4 * points * b[r]!,
      second = 4 * points * b[r + 1]!,
      third = 4 * points * b[r + 2]!;
    for (let k = 0; k < points; k++) {
      const p = k * b[r + 3]!,
        j = Math.min(Math.floor(p), points - 2);
      const f = p - j,
        t = p / (points - 1),
        o = 4 * (i * points + k);
      const wisp = smooth(0.03, 0.85, t);
      const [wb, wc, u, v] = [0, 1, 4, 5].map((n) => mix(b[r + 8 + n]!, b[r + 10 + n]!, wisp)) as [
        number,
        number,
        number,
        number,
      ];
      const blend = (c: number) => {
        const sample = (o: number) => mix(locks[o + 4 * j + c]!, locks[o + 4 * j + c + 4]!, f);
        const a = sample(start);
        return a + (sample(second) - a) * wb + (sample(third) - a) * wc;
      };
      const pull = smooth(0, release, t) * smooth(0, 0.5, own[4 * i + 1]!);
      const phase = t * plan.frizz + own[4 * i]! * 2 * Math.PI,
        wild = b[r + 7]! * pull;
      const spread = blend(3);
      let [x, z] = [u, v];
      if (plan.twist) {
        const c = Math.cos(t * plan.twist),
          s = Math.sin(t * plan.twist);
        [x, z] = [c * x - s * z, s * x + c * z];
      } else if (plan.plait) {
        const turn = t * plan.plait + b[r]! * 1.717 + (i % 3) * ((2 * Math.PI) / 3);
        x += 1.3 * Math.sin(turn);
        z += 1.3 * 0.64 * Math.sin(2 * turn);
      }
      at[o] = blend(0) + b[r + 4]! * (1 - pull) + x * spread + Math.sin(phase) * wild;
      at[o + 1] =
        blend(1) + b[r + 5]! * (1 - pull) + v * spread * 0.36 + Math.sin(phase * 1.63) * wild;
      at[o + 2] = blend(2) + b[r + 6]! * (1 - pull) + z * spread + Math.cos(phase * 1.24) * wild;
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
    // The hairline itself comes this low at the temple. The brows lie below it.
    expect(crown - lowest).toBeLessThan(0.078);
  });

  it("holds every guide of a neat bun, so that it costs nothing to move", () => {
    const { hair } = specOf({ hair: "chignon" });
    for (const seed of [1, 5, 9]) {
      const { spines } = atOnce(prepareHair(model, skin, hair, seed))!;
      expect(spines.every((v, i) => i % 4 !== 3 || v % 1 === 0)).toBe(true);
    }
  });

  it("gathers locs into the tail a card asks for", () => {
    const { hair } = specOf({ hair: "dreadlocks in a high ponytail" });
    const { bands, spines } = atOnce(prepareHair(model, skin, hair, 5))!;
    expect(bands).toHaveLength(1);
    // Every guide is held as far as the tie, and swings below it.
    for (let i = 0; i < spines.length; i += 4 * GUIDE_POINTS) {
      expect(spines[i + 4 * 8 + 3]! % 1).toBe(0);
      expect(spines[i + 4 * 15 + 3]! % 1).toBeGreaterThan(0);
    }
  });

  it.each([
    // Shaved, half as long, and an afro, which grows outwards and not down.
    ["long black hair with an undercut and shaved sides", 0.55, 0.01],
    ["long straight hair", 0.55, 0.28],
    ["afro", 0.3, 0.15],
  ])("cuts the sides to their own length: %s", (words, length, sides) => {
    const { hair } = specOf({ hair: words });
    /** How long the hair is that grows behind the ears, on average. */
    const nape = (sides: number) => {
      const { spines } = atOnce(prepareHair(model, skin, { ...hair, length, sides }, 5))!;
      let sum = 0;
      let count = 0;
      for (let i = 0; i < spines.length; i += 4 * GUIDE_POINTS) {
        if (crown - spines[i + 1]! < 0.11) continue;
        for (let j = i; j < i + 4 * (GUIDE_POINTS - 1); j += 4)
          sum += Math.hypot(...[0, 1, 2].map((k) => spines[j + 4 + k]! - spines[j + k]!));
        count++;
      }
      return sum / count;
    };
    expect(nape(sides)).toBeLessThan(0.75 * nape(length));
  });

  // One cut for every way a guide grows. A tall, heavy man and a slight woman differ most.
  it.each([
    "long straight hair",
    "ringlets",
    "wolf cut",
    "side part",
    "afro",
    "messy bun",
    "pigtails",
    "french braid",
    "cornrows",
    "locs",
  ])("rests outside the skin of any head: %s", (words) => {
    for (const [body, seed] of [
      [skin, 3],
      [broad, 8],
    ] as const) {
      const { hair } = specOf({ hair: words });
      const { locks, points, spines, skull } = atOnce(prepareHair(model, body, hair, seed))!;
      const read = (list: Float32Array, o: number) =>
        (skull as Collider).read(list[o]!, list[o + 1]!, list[o + 2]!);
      let sunk = 0;
      for (let i = 0; i < locks.length; i += 4)
        if ((i / 4) % points > 1 && read(locks, i) < -0.0005) sunk++;
      expect(sunk / (locks.length / 4)).toBeLessThan(0.001);
      // In motion a node keeps its lock's reach from the skin, never more than it has at rest.
      for (let i = 4; i < spines.length; i += 4) {
        if ((i / 4) % GUIDE_POINTS < 2) continue;
        const gap = Math.floor(spines[i + 3]!) * 1e-4;
        expect(gap).toBeGreaterThanOrEqual(0.001);
        if (gap > 0.0011) expect(gap).toBeLessThan(read(spines, i) + 0.0002);
      }
    }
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
      if (flips >= 8 && chord < 0.009) resolved++;
    }
    expect(resolved / (locks.length / (4 * points))).toBeGreaterThan(0.7);
  });

  it("grows a beard only where one was asked for", () => {
    expect(atOnce(growBeard(model, skin, "none", 1))).toBeNull();
    const beard = atOnce(growBeard(model, skin, "full", 1))!;
    // Below the eyes and above the throat, all of it.
    expect(tips(beard)[0]).toBeGreaterThan(12);
    expect(tips(beard).at(-1)).toBeLessThan(32);
    // The tip of the nose is the most forward place on a face, and stays bare.
    let nose = 0;
    for (let v = 1; v < model.skinCount; v++)
      if (skin[4 * v + 1]! > 1.3 && skin[4 * v + 2]! > skin[4 * nose + 2]!) nose = v;
    for (let i = 0; i < beard.at.length; i += 4 * beard.points) {
      const away = [0, 1, 2].map((k) => beard.at[i + k]! - skin[4 * nose + k]!);
      expect(Math.hypot(...away)).toBeGreaterThan(0.012);
    }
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

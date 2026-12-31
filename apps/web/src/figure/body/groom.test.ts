import { beforeAll, describe, expect, it } from "vitest";
import { Engine } from "../sim/engine.ts";
import { CURVY, MAN, shippedModel, specOf } from "../testing.ts";
import { growBeard } from "./beard.ts";
import type { Collider } from "./collider.ts";
import { prepareHair } from "./groom.ts";
import type { BodyModel } from "./model.ts";
import { atOnce } from "./work.ts";

let model: BodyModel;
let woman: Float32Array;
let man: Float32Array;
beforeAll(() => {
  model = shippedModel();
  const engine = new Engine(model);
  ({ skin: woman } = atOnce(engine.build(CURVY)));
  ({ skin: man } = atOnce(engine.build(MAN)));
});

const crownOf = (skin: Float32Array) =>
  Math.max(...Array.from({ length: model.skinCount }, (_, v) => skin[4 * v + 1]!));
/** Someone's hair as its guiding locks, each from its root to its tip. */
function groomed(words: string, skin: Float32Array, seed = 51) {
  const plan = atOnce(prepareHair(model, skin, specOf({ hair: words }).hair, seed));
  if (!plan) return null;
  const { locks, points, skull } = plan;
  return {
    skull: skull as Collider,
    locks: Array.from({ length: locks.length / (4 * points) }, (_, lock) =>
      Array.from({ length: points }, (_, k) => {
        const o = 4 * (lock * points + k);
        return [locks[o]!, locks[o + 1]!, locks[o + 2]!] as const;
      }),
    ),
  };
}

describe("hair", () => {
  it("leaves a bald head bare", () => {
    expect(groomed("bald", woman)).toBeNull();
  });

  it("trims a fringe with the crown, even on a cut with cheek-length bangs", () => {
    const hair = { ...specOf({ hair: "wolf cut" }).hair, length: 0.01 };
    const { locks, points } = atOnce(prepareHair(model, woman, hair, 51))!;
    let reach = 0;
    for (let i = 0; i < locks.length; i += 4) {
      const root = i - (i % (4 * points));
      reach = Math.max(
        reach,
        Math.hypot(
          locks[i]! - locks[root]!,
          locks[i + 1]! - locks[root + 1]!,
          locks[i + 2]! - locks[root + 2]!,
        ),
      );
    }
    expect(reach).toBeLessThan(0.011);
  });

  it("trims an undercut separately from the locs above it", () => {
    const { locks } = groomed("dreadlocks with an undercut", woman)!;
    const low = locks.filter(([root]) => root![1] < 1.55);
    expect(low.length).toBeGreaterThan(0);
    for (const lock of low) {
      const [x, y, z] = lock[0]!;
      expect(lock.every(([a, b, c]) => Math.hypot(a - x, b - y, c - z) < 0.013)).toBe(true);
    }
    expect(locks.some((lock) => lock[0]![1] - lock.at(-1)![1] > 0.2)).toBe(true);
  });

  it("keeps the sides of an Afro full when only the crown grows", () => {
    const afro = specOf({ hair: "afro" }).hair;
    const temples = crownOf(woman) - 0.12;
    const sideReach = (length: number) => {
      const { locks, points } = atOnce(prepareHair(model, woman, { ...afro, length }, 51))!;
      const spans: number[] = [];
      for (let root = 0; root < locks.length; root += 4 * points) {
        if (locks[root + 1]! > temples) continue;
        const tip = root + 4 * (points - 1);
        spans.push(Math.hypot(...[0, 1, 2].map((k) => locks[tip + k]! - locks[root + k]!)));
      }
      return spans.sort((a, b) => a - b)[Math.floor(spans.length / 2)]!;
    };
    expect(sideReach(1.2)).toBeCloseTo(sideReach(afro.length), 2);
  });

  it.each([
    ["long wavy brown hair", 0.4, 0.75],
    ["waist-length red hair in a single braid", 0.5, 0.95],
  ])("falls as far as the card has it, and never climbs again: %s", (words, from, to) => {
    const { locks } = groomed(words, woman)!;
    const crown = crownOf(woman);
    const falls = locks.map((lock) => crown - lock.at(-1)![1]).sort((a, b) => a - b);
    const longest = falls[Math.floor(0.95 * falls.length)]!;
    expect(longest).toBeGreaterThan(from);
    expect(longest).toBeLessThan(to);
    const climbing = locks.filter((lock) => {
      const lower = lock.slice(Math.floor(0.45 * lock.length));
      const rise = lower.reduce(
        (sum, [, y], i) => sum + Math.max(0, y - (lower[i - 1]?.[1] ?? y)),
        0,
      );
      return rise > 0.02;
    });
    expect(climbing.length / locks.length).toBeLessThan(0.01);
  });

  it.each(["low ponytail", "long skater cut"])("stays clear of the eyes: %s", (words) => {
    const { locks } = groomed(words, woman)!;
    const front = locks.flat().filter(([x, , z]) => Math.abs(x) < 0.065 && z > 0.065);
    // The hairline itself comes this low at the temple. The brows lie below it.
    expect(crownOf(woman) - Math.min(...front.map(([, y]) => y))).toBeLessThan(0.078);
  });

  // One cut for each way a guide grows, over the two heads.
  it.each([
    ["long straight hair", "woman"],
    ["afro", "man"],
    ["messy bun", "woman"],
    ["cornrows", "man"],
  ])("rests outside the skin: %s on a %s", (words, who) => {
    const { locks, skull } = groomed(words, who === "man" ? man : woman)!;
    const points = locks.flatMap((lock) => lock.slice(2));
    const sunk = points.filter((point) => skull.read(...point) < -0.0005);
    expect(sunk.length / points.length).toBeLessThan(0.001);
  });

  it("grows a beard only where one was asked for, and none on the nose", () => {
    expect(atOnce(growBeard(model, man, "none", 1))).toBeNull();
    const beard = atOnce(growBeard(model, man, "full", 1))!;
    let nose = 0;
    for (let v = 1; v < model.skinCount; v++)
      if (man[4 * v + 1]! > 1.45 && man[4 * v + 2]! > man[4 * nose + 2]!) nose = v;
    const crown = crownOf(man);
    for (let i = 0; i < beard.at.length; i += 4 * beard.points) {
      const root = beard.at.subarray(i, i + 3);
      expect(crown - root[1]!).toBeGreaterThan(0.12);
      expect(crown - root[1]!).toBeLessThan(0.32);
      expect(Math.hypot(...root.map((v, k) => v - man[4 * nose + k]!))).toBeGreaterThan(0.012);
    }
  });
});

import { beforeAll, describe, expect, it } from "vitest";
import { Engine } from "../sim/engine.ts";
import { CURVY, MAN, shippedModel, specOf } from "../testing.ts";
import { growBeard } from "./beard.ts";
import { GUIDE_POINTS, prepareHair } from "./groom.ts";
import type { BodyModel } from "./model.ts";
import { moveTie, tieOf } from "./ties.ts";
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
    skull,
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

  it("only gathers locks which reach a low tie and spends the remaining length once", () => {
    const hair = { ...specOf({ hair: "low ponytail" }).hair, length: 0.22, sides: 0.22 };
    const { spines } = atOnce(prepareHair(model, woman, hair, 51))!;
    const stride = 4 * GUIDE_POINTS;
    let gathered = 0,
      loose = 0,
      longest = 0;
    for (let root = 0; root < spines.length; root += stride) {
      // The fixed section reaches the band. The tail beyond it can swing.
      const fixed = (j: number) => spines[root + 4 * j + 3]! % 1 === 0;
      if (!fixed(8)) loose++;
      else if (!fixed(9)) {
        gathered++;
        let spent = 0;
        for (let i = root + 4; i < root + stride; i += 4)
          spent += Math.hypot(...[0, 1, 2].map((k) => spines[i + k]! - spines[i + k - 4]!));
        longest = Math.max(longest, spent);
      }
    }
    expect(gathered).toBeGreaterThan(loose);
    expect(loose).toBeGreaterThan(0);
    expect(longest).toBeLessThanOrEqual(hair.length + 1e-6);
  });

  it("moves a low tie from the nape even if its saved offset was beyond it", () => {
    const hair = { ...specOf({ hair: "low ponytail" }).hair, dressing: { tieY: -65, tieX: 17 } };
    const root: [number, number, number] = [1, -19, -84];
    const after = (drag?: [number, number, number]) =>
      tieOf({ ...hair, dressing: moveTie(hair, root, drag) }, 1).towards;
    expect(after()[1]).toBeCloseTo(-0.019, 5);
    expect(after([0, 5, 0])[1]).toBeCloseTo(-0.061, 5);
  });

  it("turns the whole plait when a brush catches only a few roots", () => {
    const hair = specOf({ hair: "French braid" }).hair;
    const root: [number, number, number] = [0, 99, 0];
    const pull: [number, number, number] = [94, 0, -12];
    const strokes = (["curl", "brush"] as const).map((tool) => ({
      tool,
      root,
      pull,
      strength: 1,
      radius: 28,
    }));
    const { spines } = atOnce(prepareHair(model, woman, { ...hair, dressing: { strokes } }, 51))!;
    // Sample one cross section 13 cm below the band. The ends differ in
    // length, so comparing tips would mistake taper for a split.
    const stride = 4 * GUIDE_POINTS;
    const shifts: number[] = [];
    for (let i = 0; i < spines.length; i += stride) {
      const band = i + 4 * 8;
      if (spines[band + 3]! % 1 !== 0 || spines[band + 7]! % 1 === 0) continue;
      const y = spines[band + 1]! - 0.13;
      for (let j = band + 4; j < i + stride; j += 4) {
        if (spines[j + 1]! > y) continue;
        const t = (y - spines[j - 3]!) / (spines[j + 1]! - spines[j - 3]!);
        shifts.push(spines[j - 4]! + t * (spines[j]! - spines[j - 4]!) - spines[band]!);
        break;
      }
    }
    expect(shifts.length).toBeGreaterThan(100);
    expect(Math.min(...shifts)).toBeGreaterThan(0.01);
    expect(Math.max(...shifts) - Math.min(...shifts)).toBeLessThan(0.002);
  });

  it("trims a section without moving distant locks or reshuffling the roots", () => {
    const hair = specOf({ hair: "long wavy brown hair" }).hair;
    const before = atOnce(prepareHair(model, woman, hair, 51))!;
    const root: [number, number, number] = [0, 90, 0];
    const after = atOnce(
      prepareHair(
        model,
        woman,
        {
          ...hair,
          dressing: {
            strokes: [{ tool: "cut", root, pull: [0, 0, 0], strength: 0.8, radius: 32 }],
          },
        },
        51,
      ),
    )!;
    const stride = 4 * GUIDE_POINTS;
    let changed = 0,
      outside = 0;
    for (let i = 0; i < before.sites.length / 3; i++) {
      const d = Math.hypot(...root.map((v, k) => before.sites[3 * i + k]! - v));
      const start = i * stride;
      const moved = before.spines
        .subarray(start, start + stride)
        .some((v, k) => v !== after.spines[start + k]);
      if (moved) {
        changed++;
        if (d >= 32) outside++;
      }
    }
    expect(after.sites).toEqual(before.sites);
    expect(changed).toBeGreaterThan(0);
    expect(outside).toBe(0);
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

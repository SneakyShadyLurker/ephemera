import type { FigureSpec } from "@ephemera/core";
import { beforeAll, describe, expect, it } from "vitest";
import { Anatomy, breasts } from "../body/anatomy.ts";
import { Fitter } from "../body/fit.ts";
import { volume } from "../body/model.ts";
import { bodyVolume } from "../body/person.ts";
import { Poser } from "../body/pose.ts";
import { atOnce } from "../body/work.ts";
import { anchorOnSurface, CURVY, MAN, shippedModel, specOf, wardrobe } from "../testing.ts";
import { contactSlope } from "./contact.ts";
import { coloredCageOf } from "./dynamic.ts";
import { Engine, positions, type Shape } from "./engine.ts";

let engine: Engine;
let body: (spec: FigureSpec) => Shape;
beforeAll(() => {
  engine = new Engine(shippedModel());
  body = wardrobe(engine);
});

/** Litres inside the skin. */
const litres = ({ skin }: Shape) => 1000 * volume(positions(skin), engine.model.skinQuads);
/** The furthest any point of the skin lies from the other body's, in metres. */
const apart = (a: Shape, b: Shape) => {
  let far = 0;
  for (let v = 0; v < 4 * engine.model.skinCount; v += 4)
    far = Math.max(far, Math.hypot(...[v, v + 1, v + 2].map((i) => a.skin[i]! - b.skin[i]!)));
  return far;
};

describe("a body", () => {
  it.each([
    [
      "a cup size with full tapes",
      specOf({ height: "170cm", weight: "65kg", build: "athletic, 105-70-95", breasts: "EU 75D" }),
      { chest: 105, waist: 70, hips: 95 },
    ],
    [
      "a ribcage under a chest tape",
      specOf({ height: "168cm", weight: "60kg", build: "underbust 80 cm, bust 92 cm" }),
      { underbust: 80, chest: 92 },
    ],
    [
      "a large cup on a slight frame",
      specOf({
        height: "157cm",
        weight: "43kg",
        build: "waifish, waist 57cm, hips 84cm, underbust 66cm",
        breasts: "GG cup",
      }),
      { waist: 57, hips: 84, underbust: 66 },
    ],
    [
      "wide hips",
      specOf({ height: "168cm", weight: "60kg", build: "waist 66cm, hips 110cm" }),
      { waist: 66, hips: 110 },
    ],
    [
      "a man's chest",
      specOf({ height: "185cm", weight: "98kg", build: "muscular, chest 111cm" }, "male"),
      { chest: 111 },
    ],
  ] as const)("holds the card's height, weight and tapes at rest: %s", (_, spec, tapes) => {
    const shape = body(spec);
    expect(shape.residual).toBeLessThan(3e-3);
    expect(Math.abs(shape.height - spec.height)).toBeLessThan(0.7);
    const target = 1000 * bodyVolume(spec.weight, shape.composition.fatPercent);
    expect(Math.abs(litres(shape) / target - 1)).toBeLessThan(0.02);
    for (const [tape, cm] of Object.entries(tapes))
      expect(Math.abs(shape[tape as keyof typeof tapes] - cm), tape).toBeLessThan(1.5);
  });

  it("matches the average man of the survey where the card gives no tape", () => {
    // ANSUR II, 176 cm and 76 kg: hips 96.9 cm, chest 99.9 cm.
    const man = body(MAN);
    expect(Math.abs(man.hips - 96.9)).toBeLessThan(2);
    const chest = new Fitter(engine.model).tape(positions(man.skin), "chest");
    expect(Math.abs(chest - 99.9)).toBeLessThan(2);
  });

  it("bounds an incompatible chest tape without distorting a lean frame", () => {
    const shape = body({ ...MAN, proportions: { ...MAN.proportions, bustGirth: 175 } });
    const radius = 1.25 * 100 * new Fitter(engine.model).proportionSd.chest;
    const usual = body(MAN);
    expect(shape.chest).toBeGreaterThan(usual.chest);
    expect(shape.chest).toBeLessThan(shape.composition.chest + radius + 1.5);
    // The ribs themselves should broaden with the requested chest.
    expect(shape.underbust - usual.underbust).toBeGreaterThan((shape.chest - usual.chest) / 4);
    expect(Math.abs(shape.height - MAN.height)).toBeLessThan(0.8);
  });

  it("follows the card's proportions without losing its height", () => {
    const fitter = new Fitter(engine.model);
    const shaped = (sign: number) => {
      const shape = body({
        ...MAN,
        proportions: {
          ...MAN.proportions,
          shoulders: 1.5 * sign,
          arms: 1.4 * sign,
          legRatio: 1.5 * sign,
          glutes: 1.4 * sign,
        },
      });
      expect(Math.abs(shape.height - MAN.height)).toBeLessThan(0.8);
      return positions(shape.skin);
    };
    const [large, small] = [shaped(1), shaped(-1)];
    for (const [part, metres] of [
      ["shoulders", 0.025],
      ["arm", 0.015],
      ["legRatio", 0.015],
      ["glute", 0.005],
    ] as const)
      expect(fitter.measure(large, part) - fitter.measure(small, part), part).toBeGreaterThan(
        metres,
      );
  });

  it("comes out the same every time, whoever was built before, and apart for each person", () => {
    const first = body(MAN);
    body(CURVY);
    expect(atOnce(engine.build(MAN)).skin).toEqual(first.skin);
    expect(body({ ...MAN, seed: MAN.seed ^ 0x55aa }).skin).not.toEqual(first.skin);
  });

  it("keeps the relaxed upper arm full beside the ribs while clearing the hips", () => {
    const { model } = engine;
    const { skin, rig } = body(specOf({ height: "168cm", weight: "49kg", build: "slim" }));
    const pose = new Poser(model).evaluate(rig.joints, rig.standingQuats, null, rig.floorY);
    for (const [side, sign] of [
      ["left", 1],
      ["right", -1],
    ] as const) {
      const joint = (name: string, d: number) =>
        pose.worldJoints[3 * model.jointNames.indexOf(`${side}_${name}`) + d]!;
      const mid = (joint("arm", 1) + joint("elbow", 1)) / 2;
      let inner = Infinity,
        outer = 0,
        ribs = 0,
        hip = 0;
      for (let v = 0; v < model.skinCount; v++) {
        const x = sign * skin[4 * v]!,
          y = skin[4 * v + 1]!;
        const tx = sign * model.template[3 * v]!;
        if (tx < 0) continue;
        if (tx < 0.24 && y > 0.7 && y < 1) hip = Math.max(hip, x);
        if (Math.abs(y - mid) > 0.006) continue;
        if (tx < 0.19) ribs = Math.max(ribs, x);
        else {
          inner = Math.min(inner, x);
          outer = Math.max(outer, x);
        }
      }
      // With the fixed shoulder angle this figure had a 22 mm air gap
      // and the upper arm narrowed to just 53 mm in the back view.
      expect(inner - ribs).toBeLessThan(0.009);
      expect(outer - inner).toBeGreaterThan(0.057);
      expect(sign * joint("hand", 0) - hip).toBeGreaterThan(0.03);
    }
  });

  it("retains arm and rib contact across the flat chest boundary", () => {
    const { rig } = body({ ...specOf({}, "male"), male: 0.75 });
    expect(rig.female).toBe(false);
    expect(rig.axillaryTether.some(Boolean)).toBe(false);
    expect(rig.overhang.some(Boolean)).toBe(false);
    const folds = rig.skinBindings.subarray(4 * engine.model.skinCount);
    expect(folds.some((w, k) => k % 4 === 3 && w > 0)).toBe(true);
    expect(folds.some((w, k) => k % 4 === 3 && w < 0)).toBe(false);
    const limbs = new Set(Array.from(engine.model.cage.nodes, (_, i) => rig.patches[4 * i + 3]));
    expect(limbs).toEqual(new Set([0, 1, -1, 2, -2]));
  });

  it("grows the abdomen by stage from the waist measured at an earlier one", () => {
    const measured = {
      ...specOf({ height: "157 cm", weight: "43 kg", build: "waifish, underbust 63 cm" }),
      pregnancyWeeks: 24,
      measuredPregnancyWeeks: 24,
      girths: { waist: 72, hips: 84, exact: true },
    };
    const start = body(measured);
    const later = body({ ...measured, pregnancyWeeks: 40 });
    expect(Math.abs(start.waist - 72)).toBeLessThan(1);
    expect(later.waist).toBeGreaterThan(start.waist + 10);
    expect(later.waist).toBeLessThan(start.waist + 20);
    expect(Math.abs(later.underbust - 63)).toBeLessThan(1);
    expect(Math.abs(later.hips - 84)).toBeLessThan(1);
  });

  it("gives each breast its share of the stated volume", () => {
    const { template, skinQuads, skinCount } = engine.model;
    const anatomy = new Anatomy(engine.model);
    const chest = template.slice();
    atOnce(anatomy.flattenChest(chest));
    const base = volume(chest, skinQuads);
    const preset = specOf({ breasts: "EU 75D" }).intimate.breasts;
    for (const size of [80, 1600, 25_000]) {
      const { height, direction } = breasts(anatomy, chest, size, { ...preset, asymmetry: 0.21 });
      for (const side of [-1, 1]) {
        const skin = chest.slice();
        for (let v = 0; v < skinCount; v++) {
          if (template[3 * v]! * side <= 0) continue;
          for (let k = 3 * v; k < 3 * v + 3; k++) skin[k]! += height[v]! * direction[k]!;
        }
        const ml = 1e6 * (volume(skin, skinQuads) - base);
        expect(Math.abs(ml - size * (1 + side * 0.21))).toBeLessThan(0.02);
      }
    }
  });

  it("moves little when a volume is edited a little, from a flat chest on", () => {
    const flat = specOf({ height: "168cm", weight: "60kg", breasts: "flat chest" });
    const zero = body(flat);
    expect(apart(zero, body({ ...flat, breast: 1 }))).toBeLessThan(0.001);
    // Both sides stand on the same wall. Allow for compression after settling.
    expect(litres(body({ ...flat, breast: 80 })) - litres(zero)).toBeCloseTo(0.16, 1);
    const heavy = { ...CURVY, breast: 1281 };
    expect(apart(body(heavy), body({ ...heavy, breast: 1282 }))).toBeLessThan(0.001);
  });

  it("hangs lower with volume and age, and leaves the tapes below alone", () => {
    /** How far the free part of the chest settles below its unloaded place, by mass. */
    const drop = ({ rig }: Shape, side?: 1 | -1) => {
      const n = engine.model.cage.nodes.length;
      let mass = 0,
        sum = 0;
      for (let i = 0; i < n; i++) {
        const node = 2 * n + i;
        if (!rig.overhang[i] || !rig.nodeInvMass[node]) continue;
        if (side && side * engine.model.template[3 * engine.model.cage.nodes[i]!]! <= 0) continue;
        const kg = 1 / rig.nodeInvMass[node]!;
        mass += kg;
        sum += kg * (rig.standingCageX[3 * node + 1]! - rig.settledCage[3 * node + 1]!);
      }
      return sum / mass;
    };
    const spec = specOf({ height: "168cm", weight: "60kg", breasts: "460 mL each, round" });
    const young = body(spec);
    const larger = body({ ...spec, breast: 1500 });
    expect(drop(young)).toBeGreaterThan(0.002);
    expect(drop(larger)).toBeGreaterThan(drop(young) + 0.005);
    expect(drop(body({ ...spec, age: 80 }))).toBeGreaterThan(drop(young) + 0.002);
    expect(Math.abs(larger.waist - young.waist)).toBeLessThan(1);
    expect(Math.abs(larger.hips - young.hips)).toBeLessThan(1);

    // Same ribs and volume. The supported side should keep a higher
    // landmark and travel less under its own weight.
    const pair = specOf({
      height: "168cm",
      weight: "60kg",
      breasts: "460 mL each, left breast augmented, right breast pendulous",
    });
    pair.intimate.breasts.asymmetry = 0;
    const mixed = body(pair);
    expect(mixed.nippleLeft[1]).toBeGreaterThan(mixed.nippleRight[1] + 0.015);
    expect(drop(mixed, -1)).toBeGreaterThan(drop(mixed, 1) + 0.002);
  });

  it("gives the named shapes their own silhouettes", () => {
    const { skinCount, template: T } = engine.model;
    const shaped = (breasts: string, ass: string) => {
      const shape = body(
        specOf({ height: "168cm", weight: "60kg", breasts: `EU 75D, ${breasts}`, ass }),
      );
      const [x, y] = shape.nippleLeft;
      const { N } = anchorOnSurface(engine.model, shape.skin, x, y, 0.08, shape.traits);
      let cleft = -Infinity,
        cheek = Infinity,
        opposite = Infinity,
        sacrum = -Infinity,
        upper = Infinity,
        top = 0,
        count = 0,
        width = 0;
      for (let v = 0; v < skinCount; v++) {
        const [tx, ty, tz] = [T[3 * v]!, T[3 * v + 1]!, T[3 * v + 2]!];
        // Nothing may bridge the breastbone.
        if (Math.abs(tx) < 0.007 && ty > 1.15 && ty < 1.32 && tz > 0.05)
          expect(shape.traits[4 * v + 2]).toBeLessThan(0.001);
        if (tz > -0.02) continue;
        const z = shape.skin[4 * v + 2]!;
        const side = tx > 0.05 && tx < 0.11;
        if (Math.abs(ty - 0.83) < 0.015) {
          if (Math.abs(tx) < 0.012) cleft = Math.max(cleft, z);
          if (side) cheek = Math.min(cheek, z);
          if (tx < -0.05 && tx > -0.11) opposite = Math.min(opposite, z);
        }
        if (Math.abs(ty - 0.915) < 0.012) {
          if (Math.abs(tx) < 0.003) sacrum = Math.max(sacrum, z);
          if (side) upper = Math.min(upper, z);
        }
        if (side && ty > 0.865 && ty < 0.92) {
          top -= z;
          count++;
        }
        if (tx > 0.11 && ty > 0.77 && ty < 0.83) width = Math.max(width, shape.skin[4 * v]!);
      }
      // Both sides must project beyond the attachment, even on a flat
      // profile. The groove should fade up the back.
      expect(cleft - opposite, ass).toBeGreaterThan(0.01);
      return {
        apart: x,
        height: y,
        N,
        cleft: cleft - cheek,
        root: sacrum - upper,
        top: top / count,
        width,
      };
    };
    const lifted = shaped("perky", "high bubble butt");
    const low = shaped("relaxed pendulous", "saggy drooping butt");
    const wide = shaped("side-set", "pear-shaped butt");
    const narrow = shaped("close-set", "V-shaped butt");
    const outward = shaped("east-west", "flat pancake butt");
    expect(lifted.height).toBeGreaterThan(low.height + 0.015);
    expect(lifted.N[1]).toBeGreaterThan(0.04);
    expect(low.N[1]).toBeLessThan(-0.12);
    expect(wide.apart).toBeGreaterThan(narrow.apart + 0.008);
    expect(outward.N[0]).toBeGreaterThan(wide.N[0] + 0.07);
    expect(lifted.top).toBeGreaterThan(low.top + 0.008);
    expect(lifted.cleft).toBeGreaterThan(outward.cleft + 0.015);
    expect(lifted.root).toBeLessThan(0.7 * lifted.cleft);
    expect(outward.cleft).toBeGreaterThan(0.01);
    expect(wide.width).toBeGreaterThan(narrow.width + 0.004);
  });

  it.each([
    [28, 168, 60, 25_000, "close-set", "round butt", 0],
    [84, 147, 95, 1563, "side-set", "square butt", 0.0538],
  ] as const)(
    "keeps every cell open and the two sides apart at age %i, %i cm, %i kg, %i ml",
    (age, height, weight, breast, shape, ass, asymmetry) => {
      const spec = specOf({ breasts: `EU 75D, ${shape} breasts`, ass });
      spec.intimate.breasts.asymmetry = asymmetry;
      const { rig, residual, skin, traits } = body({ ...spec, age, height, weight, breast });
      expect(residual).toBeLessThan(3e-3);
      const { tetCount, tetOrder } = coloredCageOf(engine.model);
      let lost = 0;
      for (let e = 0; e < tetCount; e++)
        if (engine.preSculptValid[tetOrder[e]!] && !rig.tetMat[4 * e]) lost++;
      expect(lost).toBe(0);
      const z = rig.trunkField!.sternumZ;
      const slope = contactSlope(rig.breastSites, rig.settledCage, z);
      let clearance = Infinity;
      for (let v = 0; v < engine.model.skinCount; v++) {
        if (traits[4 * v + 2]! <= 0.005) continue;
        const plane = slope * Math.max(0, skin[4 * v + 2]! - z);
        const side = Math.sign(engine.model.template[3 * v]!);
        clearance = Math.min(clearance, side * (skin[4 * v]! - plane));
      }
      expect(clearance).toBeGreaterThan(0);
    },
  );
});

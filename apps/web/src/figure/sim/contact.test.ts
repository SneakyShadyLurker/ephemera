import { describe, expect, it } from "vitest";
import { CONTACT_EPSILON } from "../body/anatomy.ts";
import { atOnce } from "../body/work.ts";
import {
  armSites,
  contactField,
  EMPTY_HEIGHT,
  resolveArmSkin,
  resolvePatches,
  SKIN_CONTACT,
  SKIN_FRICTION,
  trunkContact,
} from "./contact.ts";
import { fibreResponse, Tissue } from "./tissue.ts";

describe("soft tissue in contact", () => {
  it("stiffens under tension, with a force that follows from its energy", () => {
    const rest = 0.02;
    const energy = (s: number) => 0.5 * s * s * fibreResponse(s, rest).energy;
    const force = (s: number) => s * fibreResponse(s, rest).force;
    const h = 1e-7;
    for (const s of [0.004, 0.012])
      expect((energy(s + h) - energy(s - h)) / (2 * h)).toBeCloseTo(force(s), 9);
    expect(force(0.012)).toBeGreaterThan(3 * force(0.004));
  });

  it("indents on both sides, spreads outwards and returns on release", () => {
    // Two mirrored prisms with fixed roots 6 mm apart. Their free
    // surfaces would overlap by 4 mm without bilateral contact.
    const tissue = new Tissue(6, Uint32Array.of(0, 1, 2, 3, 4, 5), new Uint8Array(6));
    const rest = Float64Array.from(
      [0, 0.01, 0.02].flatMap((z) => {
        const x = 0.003 - 0.25 * z;
        const left = [x, 1.2, z, x + 0.02, 1.2, z, x, 1.22, z];
        const right = [-x, 1.2, z, -x, 1.22, z, -x - 0.02, 1.2, z];
        return [...left, ...right];
      }),
    );
    tissue.setRest(rest, { young: () => 4000, compression: 192 });
    tissue.setFibres(rest, 36, () => 1);
    tissue.x.set(rest);
    const settle = () => expect(atOnce(tissue.settle(1e-4))).toBeLessThan(1e-4);
    settle();
    const free = tissue.x.slice();
    tissue.overhang.fill(1);
    tissue.medial.fill(CONTACT_EPSILON, 0, 3);
    tissue.medial.fill(-CONTACT_EPSILON, 3);
    settle();
    for (const [i, side] of [
      [36, 1],
      [45, -1],
    ] as const) {
      expect(side * (tissue.x[i]! - free[i]!)).toBeGreaterThan(0.0015);
      expect(tissue.x[i + 2]! - free[i + 2]!).toBeGreaterThan(0.0004);
    }
    tissue.medial.fill(0);
    settle();
    for (const i of [36, 38, 45, 47]) expect(tissue.x[i]).toBeCloseTo(free[i]!, 6);
  });

  it("parts an overlapping arm and chest, and leaves the skin that is clear", () => {
    // At each shoulder one point is on the trunk and one on the arm.
    const template = Float32Array.from(
      [0.15, 0.25, -0.15, -0.25].flatMap((x) => [x, 1.22, Math.abs(x) < 0.2 ? 0.07 : 0.02]),
    );
    const map = {
      armSites: armSites({ template, skinCount: 4 }),
      vertexToSoft: Uint32Array.of(0, 1, 2, 3),
      adjOffset: Uint32Array.of(0, 1, 2, 3, 4),
      adjIndex: Uint32Array.of(0, 1, 2, 3),
      adjWeight: Float32Array.of(1, 1, 1, 1),
    };
    const axes = Float32Array.of(0.2, 1.3, 0, 0.2, 1, 0, -0.2, 1.3, 0, -0.2, 1, 0);
    // The left side overlaps by 6 mm. The right has space to spare.
    const skin = Float32Array.of(0.16, 1.2, 0, 0.154, 1.2, 0, -0.14, 1.2, 0, -0.154, 1.2, 0);
    const before = skin.slice();
    resolveArmSkin(skin, axes, 0.05, map);
    expect(skin[3]! - skin[0]!).toBeCloseTo(SKIN_CONTACT.thickness, 6);
    expect(skin[0]).toBeLessThan(before[0]!);
    expect(skin[3]).toBeGreaterThan(before[3]!);
    expect(skin.subarray(6)).toEqual(before.subarray(6));
    // The closest points on two sloping surfaces can lie halfway between
    // adjacent controls. Contact at this offset should still indent both sides.
    const staggered = before.slice();
    staggered[1] = 1.218;
    staggered[3] = staggered[0]!;
    resolveArmSkin(staggered, axes, 0.05, map);
    expect(staggered[3]! - staggered[0]!).toBeCloseTo(
      SKIN_CONTACT.thickness - 0.018 ** 2 / (8 * 0.05),
      6,
    );
    expect(staggered[3]).toBeGreaterThan(staggered[0]!);
    expect(staggered[3]! - staggered[0]!).toBeLessThan(SKIN_CONTACT.thickness);
    expect(staggered[1]).toBeCloseTo(1.218, 6);
  });

  it("stops the chest at the ribs, and nowhere the ribs were not sampled", () => {
    const z = new Float32Array([0.2, 0.21, 0.18, 0.19]);
    const normal = new Float64Array(3);
    // z = .2 + .5x - y. The vertical overlap is 135 mm, the normal gap is 90 mm.
    const field = contactField(0, 0, 0.02, 2, 2, z);
    expect(trunkContact(field, 0.01, 0.01, 0.06, normal)).toBeCloseTo(0.09, 6);
    [-1 / 3, 2 / 3, 2 / 3].forEach((n, k) => {
      expect(normal[k]).toBeCloseTo(n, 6);
    });
    expect(trunkContact(field, 0.01, 0.01, 0.21, normal)).toBe(0);
    z[3] = EMPTY_HEIGHT;
    expect(trunkContact(contactField(0, 0, 0.02, 2, 2, z), 0.001, 0.001, 0.06, normal)).toBe(0);
  });

  it("parts two patches by their masses, also after they crossed within a step", () => {
    const pairs = new Float32Array([
      2, 3, 0, 0, 3, 4, 0, 0, 1, 0.012, 0.75, 1e-5, 0, 0.012, 0.25, 1e-5,
    ]);
    const resolve = (x: number[], previous: number[]) => {
      const now = new Float32Array(x);
      resolvePatches(pairs, now, new Float32Array(previous), now.slice(), 1e5, new Float32Array(0));
      return now;
    };
    // A six millimetre penetration, halved by compliance, that rubs along its 3 mm of travel.
    const pressed = resolve([0.003, 0, 0, -0.003, 0, 0], [0.003, 0.003, 0, -0.003, 0, 0]);
    expect(pressed[0]! - pressed[3]!).toBeCloseTo(0.009, 7);
    expect(pressed[0]! + 3 * pressed[3]!).toBeCloseTo(-0.006, 7);
    expect(pressed[1]! - pressed[4]!).toBeCloseTo(0.003 * SKIN_FRICTION, 7);
    const crossed = resolve([-0.009, 0, 0, 0.009, 0, 0], [0.009, 0, 0, -0.009, 0, 0]);
    expect(crossed[0]! - crossed[3]!).toBeCloseTo(0.006, 7);
    // Clear of each other, now and before.
    const clear = [0.02, 0, 0, -0.003, 0, 0];
    expect(resolve(clear, clear)).toEqual(new Float32Array(clear));
  });
});

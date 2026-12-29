import { describe, expect, it } from "vitest";
import { CONTACT_EPSILON } from "../body/anatomy.ts";
import { atOnce } from "../body/work.ts";
import {
  armSites,
  contactField,
  contactSlope,
  EMPTY_HEIGHT,
  resolveArmSkin,
  resolvePatches,
  SKIN_CONTACT,
  SKIN_FRICTION,
  settleSkin,
  trunkContact,
} from "./contact.ts";
import { fibreResponse, Tissue } from "./tissue.ts";

describe("regional soft tissue", () => {
  it("stiffens under tension with forces and tangents consistent with the stored energy", () => {
    const rest = 0.02;
    const energy = (s: number) => 0.5 * s * s * fibreResponse(s, rest).energy;
    const force = (s: number) => s * fibreResponse(s, rest).force;
    const h = 1e-7;
    for (const s of [0.0001, 0.004, 0.012]) {
      expect((energy(s + h) - energy(s - h)) / (2 * h)).toBeCloseTo(force(s), 9);
      expect((force(s + h) - force(s - h)) / (2 * h)).toBeCloseTo(
        fibreResponse(s, rest).tangent,
        7,
      );
    }
    expect(force(0.012)).toBeGreaterThan(3 * force(0.004));
  });

  it("shares compression by area at rest and by inertia in motion, then releases", () => {
    // At a 10 cm reach one side indents by 3 mm and the other by 1.5 mm.
    // The wider patch carries twice the area but half the moving mass.
    const gap = CONTACT_EPSILON;
    const sites = Float32Array.of(0, gap, 0.002, 0.01, 1, -gap, 0.001, 0.02);
    const skin = Float32Array.of(gap - 0.003, 1.2, 0.2, 0.0015 - gap, 1.2, 0.2);
    const standing = Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
    expect(contactSlope(sites, skin, 0.1)).toBeCloseTo(-0.015, 6);
    expect(contactSlope(sites, skin, 0.1, standing)).toBeCloseTo(0, 6);
    skin[0] = 0.01;
    skin[3] = -0.01;
    expect(contactSlope(sites, skin, 0.1)).toBe(0);
  });

  it("indents both sides and displaces tissue outwards until the load is released", () => {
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

  it("opens a compressed axillary fold without flattening the breast or restraining vertical motion", () => {
    const template = Float32Array.of(
      0.196,
      1.315,
      0.031,
      0.19,
      1.37,
      0.04,
      0.202,
      1.31,
      0.022,
      0.18,
      1.3,
      0.051,
      -0.196,
      1.315,
      0.031,
      -0.19,
      1.31,
      0.04,
    );
    const model = { template, skinCount: 6 };
    const rest = template.slice();
    // Two separate surfaces meet at each shoulder. The fourth vertex
    // has 15 mm of breast projection and must retain its own movement.
    for (const [v, c] of [
      [1, 0],
      [2, 0],
      [5, 4],
    ] as const) {
      rest[3 * v] = rest[3 * c]!;
      rest[3 * v + 2] = rest[3 * c + 2]!;
    }
    const lift = new Float32Array(rest.length);
    const sag = lift.slice();
    sag[4] = -0.012;
    sag[9] = 0.008;
    const h = Float32Array.of(0, 0, 0, 0.015, 0, 0);
    const skinAtHeight = (cm: number) =>
      settleSkin(model, rest, lift, sag, h, true, cm, 0.045).skin;
    const p = skinAtHeight(168);
    expect(p[3]).toBeLessThan(p[0]!);
    expect(p[6]).toBeGreaterThan(p[0]!);
    expect(p[5]).toBeGreaterThan(p[8]!);
    expect(p[4]).toBeCloseTo(rest[4]! - 0.012, 6);
    expect(p[9]).toBeCloseTo(rest[9]! + 0.008, 6);
    // The upper end of a compressed fold needs the same opening as
    // the opposite side lower down, even as the arm contact tapers off.
    expect(p[15]).toBeCloseTo(-p[3]!, 6);
    expect(skinAtHeight(190)[5]).toBeGreaterThan(p[5]!);
    const thick = settleSkin(model, rest, lift, sag, h, true, 168, 0.07);
    expect(thick.skin[5]).toBeGreaterThan(p[5]!);
    // Stored values correct only the residual relative to the skinned
    // arm. Additional arm travel cannot change this residual.
    const open = settleSkin(model, template, lift, sag, h, true, 168, 0.045);
    const row = 4 * (model.skinCount + 1);
    expect(open.bindings[row]).toBeCloseTo(0, 7);
    expect(open.bindings[row + 2]).toBeCloseTo(0, 7);
    sag[3] = 0.08;
    const loaded = skinAtHeight(168);
    const travel = Math.hypot(loaded[3]! - rest[3]! - sag[3]!, loaded[5]! - rest[5]!);
    expect(travel).toBeGreaterThan(0.014);
    expect(travel).toBeLessThanOrEqual(0.35 * 0.045);
  });
  it("recovers both smoothed contact surfaces without moving disjoint or already separated skin", () => {
    // At each shoulder one point is on the trunk and one on the arm.
    const template = Float32Array.of(
      0.15,
      1.22,
      0.07,
      0.25,
      1.22,
      0.02,
      -0.15,
      1.22,
      0.07,
      -0.25,
      1.22,
      0.02,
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
    const atContact = skin.slice();
    resolveArmSkin(skin, axes, 0.05, map);
    for (let i = 0; i < skin.length; i++) expect(skin[i]).toBeCloseTo(atContact[i]!, 7);
    // The closest points on two sloping surfaces can lie halfway between
    // adjacent controls. Contact at this offset should still indent both sides.
    const staggered = before.slice();
    staggered[1] = 1.218;
    staggered[3] = staggered[0]!;
    resolveArmSkin(staggered, axes, 0.05, map);
    expect(staggered[3]! - staggered[0]!).toBeGreaterThan(0.003);
    expect(staggered[3]! - staggered[0]!).toBeLessThan(SKIN_CONTACT.thickness);
    expect(staggered[1]).toBeCloseTo(1.218, 6);
    before[1] = 1.28;
    const disjoint = before.slice();
    resolveArmSkin(disjoint, axes, 0.05, map);
    expect(disjoint).toEqual(before);
  });

  it("integrates both material layers and carries their actual constants into motion order", () => {
    // Triangle of area 4 cm² extruded into 8 ml and 12 ml layers.
    const prism = new Tissue(3, new Uint32Array([0, 1, 2]), new Uint8Array(3));
    const rest = Float64Array.from(
      [0, 0.02, 0.05].flatMap((z) => [0, 0, z, 0.02, 0, z, 0, 0.04, z]),
    );
    prism.setRest(rest, {
      young: (_a, _b, _c, layer) => (layer ? 1800 : 3600),
      density: (_a, _b, _c, layer) => (layer ? 930 : 1040),
    });
    const area = 4e-4;
    const kg = prism.mass.reduce((sum, m) => sum + m, 0);
    expect(kg).toBeCloseTo(8e-6 * 1040 + 12e-6 * 930 + area * (1.4 + 0.2 + 1.8), 10);
    prism.setFibres(
      rest,
      18,
      () => 1.05,
      (a, b) => (a === 0 && b === 1 ? 2 : 1),
    );
    const order = new Uint32Array([5, 2, 4, 0, 3, 1]);
    const packed = prism.pack(order, new Uint32Array([2, 1, 0]));
    let deep = 0,
      superficial = 0;
    for (const [j, e] of order.entries()) {
      const v = packed.tetMat[4 * j]!;
      if (e < 3) deep += v;
      else superficial += v;
    }
    expect(deep).toBeCloseTo(8e-6, 11);
    expect(superficial).toBeCloseTo(12e-6, 11);
    expect(packed.tetMat[5]! / packed.tetMat[1]!).toBeCloseTo(2, 6);
    expect(packed.fibreMaterial[4]).toBeCloseTo(0.021, 7);
    expect(packed.fibreMaterial[3]! / packed.fibreMaterial[5]!).toBeCloseTo(2, 6);
  });

  it("balances two staggered surfaces under standing pressure and releases them", () => {
    // Two separate prisms. The sampled points are 15 mm apart along the
    // arm but only 2 mm apart in the direction of compression.
    const tissue = new Tissue(6, Uint32Array.of(0, 1, 2, 3, 4, 5), new Uint8Array(6));
    const rest = Float64Array.from(
      [0, 0.01, 0.02].flatMap((z) => [
        0.15,
        1.2,
        z,
        0.17,
        1.2,
        z,
        0.15,
        1.22,
        z,
        0.152,
        1.215,
        z,
        0.172,
        1.215,
        z,
        0.152,
        1.235,
        z,
      ]),
    );
    tissue.setRest(rest, { young: () => 4000 });
    tissue.setFibres(rest, 36, () => 1);
    tissue.x.set(rest);
    const arms = {
      axes: Float32Array.of(0.2, 1.3, 0.02, 0.2, 1, 0.02),
      pairs: Float64Array.of(36, 45, 1, 0.005, 200),
    };
    expect(atOnce(tissue.settle(1e-4))).toBeLessThan(1e-4);
    const before = tissue.x.slice();
    expect(atOnce(tissue.settle(1e-4, 40, arms))).toBeLessThan(1e-4);
    expect(before[36]! - tissue.x[36]!).toBeGreaterThan(0.001);
    expect(tissue.x[45]! - before[45]!).toBeGreaterThan(0.001);
    expect(tissue.x[45]! - tissue.x[36]!).toBeLessThan(0.005);
    expect(atOnce(tissue.settle(1e-4))).toBeLessThan(1e-4);
    expect(tissue.x[36]).toBeCloseTo(before[36]!, 6);
    expect(tissue.x[45]).toBeCloseTo(before[45]!, 6);
  });

  it("measures deep contact normal to the ribcage and ignores missing raster samples", () => {
    const z = new Float32Array([0.2, 0.21, 0.18, 0.19]);
    const field = contactField(0, 0, 0.02, 2, 2, z);
    const normal = new Float64Array(3);
    // z = .2 + .5x - y. The vertical overlap is 135 mm, the normal gap is 90 mm.
    expect(trunkContact(field, 0.01, 0.01, 0.06, normal)).toBeCloseTo(0.09, 6);
    expect(normal[0]).toBeCloseTo(-1 / 3, 6);
    expect(normal[1]).toBeCloseTo(2 / 3, 6);
    expect(normal[2]).toBeCloseTo(2 / 3, 6);
    expect(trunkContact(field, 0.01, 0.01, 0.21, normal)).toBe(0);
    expect(trunkContact(field, -0.001, 0.01, 0.06, normal)).toBe(0);
    z[3] = EMPTY_HEIGHT;
    expect(trunkContact(contactField(0, 0, 0.02, 2, 2, z), 0.001, 0.001, 0.06, normal)).toBe(0);
  });

  it("keeps contact force continuous at raster seams and consistent with the energy gradient", () => {
    const field = contactField(
      0,
      0,
      0.005,
      3,
      3,
      new Float32Array([0.11, 0.113, 0.114, 0.114, 0.115, 0.115, 0.112, 0.115, 0.113]),
    );
    const gradient = new Float64Array(3);
    const depth = (x: number, y: number, z: number) => trunkContact(field, x, y, z, gradient, true);
    const eps = 1e-8;
    const lhs = depth(0.003, 0.005 - eps, 0.11),
      before = gradient.slice();
    const rhs = depth(0.003, 0.005 + eps, 0.11);
    expect(lhs).toBeGreaterThan(0.001);
    expect(Math.abs(lhs - rhs)).toBeLessThan(3 * eps);
    for (let k = 0; k < 3; k++) expect(Math.abs(gradient[k]! - before[k]!)).toBeLessThan(1e-5);
    const x = 0.003,
      y = 0.006,
      z = 0.11;
    depth(x, y, z);
    const g = gradient.slice();
    for (const [k, dx, dy, dz] of [
      [0, eps, 0, 0],
      [1, 0, eps, 0],
      [2, 0, 0, eps],
    ] as const) {
      const derivative =
        (depth(x - dx, y - dy, z - dz) - depth(x + dx, y + dy, z + dz)) / (2 * eps);
      expect(g[k]).toBeCloseTo(derivative, 6);
    }
  });

  it("indents both arm and chest by mass after a seek, with friction and finite contact area", () => {
    // Collinear patches, already 5 mm past each other. A radial impulse
    // must resolve the overlap towards the outside of the arm.
    const pairs = Float32Array.of(
      2,
      3,
      2,
      1,
      3,
      4,
      3,
      -1,
      1,
      0.007,
      0.75,
      1e-5,
      0,
      0.007,
      0.25,
      1e-5,
    );
    const axes = Float32Array.of(0, -0.1, 0, 0, 0.1, 0);
    const x = Float32Array.of(0.045, 0, 0, 0.05, 0, 0);
    const previous = x.slice();
    previous[1] = 0.007;
    const snapshot = new Float32Array(x.length);
    resolvePatches(pairs, x, previous, snapshot, 1e5, axes);
    expect(x[0]).toBeCloseTo(0.045 + 0.75 * 0.006, 7);
    expect(x[3]).toBeCloseTo(0.05 - 0.25 * 0.006, 7);
    expect(x[1]! + 3 * x[4]!).toBeCloseTo(0, 7);
    expect(x[1]! - x[4]!).toBeCloseTo(0.006 * SKIN_FRICTION, 7);
    // Tangentially disjoint samples, then radial separation.
    for (const [offset, radius] of [
      [0.03, 0.045],
      [0, 0.06],
    ] as const) {
      x.set([radius, offset, 0, 0.05, 0, 0]);
      const free = x.slice();
      resolvePatches(pairs, x, previous, snapshot, 1e5, axes);
      expect(x).toEqual(free);
    }
  });

  it("separates opposing patches in inverse mass proportion without attraction or excess friction", () => {
    const pairs = new Float32Array([
      2, 3, 0, 0, 3, 4, 0, 0, 1, 0.012, 0.75, 1e-5, 0, 0.012, 0.25, 1e-5,
    ]);
    const noLimbs = new Float32Array(0);
    const previous = new Float32Array([0.003, 0.003, 0, -0.003, 0, 0]);
    const x = new Float32Array([0.003, 0, 0, -0.003, 0, 0]);
    const snapshot = new Float32Array(x.length);
    resolvePatches(pairs, x, previous, snapshot, 1e5, noLimbs);
    // A six millimetre penetration, halved by compliance. Only the relative
    // tangential displacement can create shear, bounded by the normal impulse.
    expect(x[0]! - x[3]!).toBeCloseTo(0.009, 7);
    expect(x[0]! + 3 * x[3]!).toBeCloseTo(-0.006, 7);
    expect(x[1]! + 3 * x[4]!).toBeCloseTo(0, 7);
    expect(x[1]! - x[4]!).toBeCloseTo(0.003 * SKIN_FRICTION, 7);
    x[0] = 0.02;
    const separated = x.slice();
    resolvePatches(pairs, x, previous, snapshot, 1e5, noLimbs);
    expect(x).toEqual(separated);

    // Exactly coincident current points still have a direction in the last frame.
    x.fill(0);
    previous[1] = 0;
    resolvePatches(pairs, x, previous, snapshot, 1e5, noLimbs);
    expect(x[0]).toBeGreaterThan(0);
    expect(x[3]).toBeLessThan(0);

    // Disjoint at both ends, but the surfaces crossed during the step.
    previous.set([0.009, 0, 0, -0.009, 0, 0]);
    x.set([-0.009, 0, 0, 0.009, 0, 0]);
    resolvePatches(pairs, x, previous, snapshot, 1e5, noLimbs);
    expect(x[0]! - x[3]!).toBeCloseTo(0.006, 7);
    expect(x[0]! + 3 * x[3]!).toBeCloseTo(0.018, 7);

    // The same motion just beyond contact must pass freely.
    previous[1] = 0.0121;
    x.set([-0.009, 0.0121, 0, 0.009, 0, 0]);
    const miss = x.slice();
    resolvePatches(pairs, x, previous, snapshot, 1e5, noLimbs);
    expect(x).toEqual(miss);
  });
});

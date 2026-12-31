import * as THREE from "three/webgpu";
import { beforeAll, expect, it } from "vitest";
import { retractBareFeet } from "../body/feet.ts";
import type { BodyModel } from "../body/model.ts";
import { atOnce } from "../body/work.ts";
import { Engine } from "../sim/engine.ts";
import { MAN, shippedModel } from "../testing.ts";
import { bareFootMesh } from "./feet.ts";

let model: BodyModel;
let skin: Float32Array;
beforeAll(() => {
  model = shippedModel();
  ({ skin } = atOnce(new Engine(model).build(MAN)));
});

it("keeps the toes apart in front of the web between them", () => {
  const position = bareFootMesh(
    model,
    skin,
    1,
    new THREE.MeshBasicMaterial(),
  ).shown.geometry.getAttribute("position");
  // A toe is 28 rings of 28 points and two caps, from the big one outwards.
  const size = 28 * 28 + 2;
  const points = (toe: number) =>
    Array.from({ length: size }, (_, i) => [
      position.getX(toe * size + i),
      position.getZ(toe * size + i),
    ]) as [number, number][];
  const tip = Math.max(...points(0).map(([, z]) => z));
  const across = (toe: number, behind: number) =>
    points(toe)
      .filter(([, z]) => z > tip - behind && z < tip - behind + 0.01)
      .map(([x]) => x);
  for (const [toe, behind, overlap] of [
    [1, 0.02, 0],
    [2, 0.026, 0.0005],
    [3, 0.032, 0.0005],
  ] as const)
    expect(Math.min(...across(toe, behind))).toBeGreaterThan(
      Math.max(...across(toe - 1, behind)) - overlap,
    );
});

it("draws the scanned toes back under the modelled ones without folding them", () => {
  const retracted = skin.slice(0, 4 * model.skinCount);
  retractBareFeet(model, retracted);
  const { skinQuads: quads } = model;
  let edges = 0,
    folded = 0;
  for (let i = 0; i < quads.length; i++) {
    const [a, b] = [quads[i]!, quads[i % 4 === 3 ? i - 3 : i + 1]!];
    if (skin[4 * a + 1]! > 0.065 || skin[4 * a + 2]! < 0.065) continue;
    const forward = skin[4 * b + 2]! - skin[4 * a + 2]!;
    if (forward < 0.002 || Math.abs(skin[4 * b]! - skin[4 * a]!) > forward / 2) continue;
    edges++;
    if (retracted[4 * b + 2]! - retracted[4 * a + 2]! < -1e-5) folded++;
  }
  expect(edges).toBeGreaterThan(20);
  expect(folded).toBe(0);
});

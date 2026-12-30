import * as THREE from "three/webgpu";
import { describe, expect, it } from "vitest";
import { BEND_SECONDS, forwardLoad, sampleMotion } from "../body/motion.ts";
import { Poser } from "../body/pose.ts";
import { atOnce } from "../body/work.ts";
import { Engine } from "../sim/engine.ts";
import { shippedModel, specOf } from "../testing.ts";
import { SUN } from "./daylight.ts";
import { framed, type Stage, stageOf } from "./sunlight.ts";

describe("the sun's view of the people", () => {
  const alone: Stage[] = [{ x: 0, radius: 0.83, top: 2.3 }];
  const row: Stage[] = [
    { x: -1.4, radius: 0.7, top: 1.9 },
    { x: 0.1, radius: 1.1, top: 2 },
    { x: 1.9, radius: 0.95, top: 2.6 },
  ];

  it.each([
    ["one person", alone],
    ["a row", row],
  ])("holds all of %s, whichever way they turn", (_, people) => {
    const box = framed(people);
    const camera = new THREE.OrthographicCamera();
    camera.position.copy(SUN);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    for (const { x, radius, top } of people) {
      for (let turn = 0; turn < 2 * Math.PI; turn += 0.1) {
        for (const y of [0, top]) {
          const seen = new THREE.Vector3(
            x + radius * Math.cos(turn),
            y,
            radius * Math.sin(turn),
          ).applyMatrix4(camera.matrixWorldInverse);
          expect(seen.x).toBeGreaterThanOrEqual(box.left - 1e-9);
          expect(seen.x).toBeLessThanOrEqual(box.right + 1e-9);
          expect(seen.y).toBeGreaterThanOrEqual(box.bottom - 1e-9);
          expect(seen.y).toBeLessThanOrEqual(box.top + 1e-9);
        }
      }
    }
    expect(Math.max(box.columns, box.rows)).toBeLessThanOrEqual(4096);
  });

  it("holds the outstretched hands all through a squat", () => {
    const model = shippedModel();
    const spec = specOf({ height: "150cm", weight: "75kg", breasts: "30 L" });
    const { rig, height } = atOnce(new Engine(model).build(spec));
    const poser = new Poser(model);
    const load = forwardLoad(model, rig, spec.weight);
    let reach = 0;
    for (let time = 0; time < BEND_SECONDS; time += 0.05) {
      const pose = sampleMotion("bend", time, 0, rig.legLength, "relaxed", load);
      const { worldJoints } = poser.evaluate(
        rig.joints,
        rig.standingQuats,
        pose,
        rig.floorY,
        undefined,
        rig.ground,
      );
      for (let i = 0; i < worldJoints.length; i += 3) {
        reach = Math.max(reach, Math.hypot(worldJoints[i]!, worldJoints[i + 2]!));
      }
    }
    // A fingertip's skin ends about a centimetre past its joint, and the filter looks two further.
    expect(stageOf(0, 0, height / 100).radius).toBeGreaterThan(reach + 0.03);
  }, 20_000);
});

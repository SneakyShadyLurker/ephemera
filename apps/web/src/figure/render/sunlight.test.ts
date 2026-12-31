import * as THREE from "three/webgpu";
import { describe, expect, it } from "vitest";
import { BEND_SECONDS, forwardLoad, sampleMotion } from "../body/motion.ts";
import { Poser } from "../body/pose.ts";
import { atOnce } from "../body/work.ts";
import { Engine } from "../sim/engine.ts";
import { shippedModel, specOf } from "../testing.ts";
import { SUN } from "./daylight.ts";
import { framed, stageOf } from "./sunlight.ts";

describe("the sun's view of the people", () => {
  it("holds all of a row, whichever way they turn", () => {
    const people = [
      { x: -1.4, radius: 0.7, top: 1.9 },
      { x: 0.1, radius: 1.1, top: 2 },
      { x: 1.9, radius: 0.95, top: 2.6 },
    ];
    const box = framed(people);
    const camera = new THREE.OrthographicCamera();
    camera.position.copy(SUN);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    for (const { x, radius, top } of people)
      for (let turn = 0; turn < 2 * Math.PI; turn += 0.1)
        for (const y of [0, top]) {
          const [u, v] = new THREE.Vector3(
            x + radius * Math.cos(turn),
            y,
            radius * Math.sin(turn),
          ).applyMatrix4(camera.matrixWorldInverse);
          expect(Math.min(u! - box.left, box.right - u!)).toBeGreaterThan(-1e-9);
          expect(Math.min(v! - box.bottom, box.top - v!)).toBeGreaterThan(-1e-9);
        }
  });

  it("holds the outstretched hands all through a squat", () => {
    const model = shippedModel();
    const spec = specOf({ height: "150cm", weight: "75kg" }, "male");
    const { rig, height } = atOnce(new Engine(model).build(spec));
    const poser = new Poser(model);
    const load = forwardLoad(model, rig, spec.weight);
    let reach = 0;
    for (let time = 0; time < BEND_SECONDS; time += 0.1) {
      const pose = sampleMotion("bend", time, 0, rig.legLength, "relaxed", load);
      const { worldJoints } = poser.evaluate(
        rig.joints,
        rig.standingQuats,
        pose,
        rig.floorY,
        undefined,
        rig.ground,
      );
      for (let i = 0; i < worldJoints.length; i += 3)
        reach = Math.max(reach, Math.hypot(worldJoints[i]!, worldJoints[i + 2]!));
    }
    // A fingertip's skin ends about a centimetre past its joint, and the filter looks two further.
    expect(stageOf(0, 0, height / 100).radius).toBeGreaterThan(reach + 0.03);
  });
});

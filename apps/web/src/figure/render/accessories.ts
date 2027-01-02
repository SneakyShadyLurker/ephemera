import {
  type Accessories,
  type Accessory,
  accessory,
  accessorySlots,
  type Rgb,
} from "@ephemera/core";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import * as THREE from "three/webgpu";
import { browPoint, type Lashes } from "../body/brows.ts";
import type { GroomedHair } from "../body/groom.ts";
import { areaNormals, type BodyModel, clamp, nearestSkin, smooth } from "../body/model.ts";
import { Crown } from "../body/ornaments.ts";
import { type EvaluatedPose, twistSkinningOf } from "../body/pose.ts";
import { positions } from "../sim/engine.ts";
import { finishClay } from "./clay.ts";
import { StudioLighting } from "./light.ts";
import { motionOutput, tsl } from "./nodes.ts";
import { marks, mountedMotion } from "./visible.ts";

const v = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const down = v(0, -1),
  forward = v(0, 0, 1);
type Point = THREE.Vector3;
type Geometry = THREE.BufferGeometry;
const tube = (points: Point[], thickness: number, closed = false) =>
  new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3(points, closed),
    Math.max(12, points.length * 3),
    thickness,
    8,
    closed,
  );
const bead = (at: Point, x: number, y = x, z = x) =>
  new THREE.SphereGeometry(1, 20, 12).scale(x, y, z).translate(at.x, at.y, at.z);
const around = (n: number, fn: (x: number, y: number) => Point) =>
  Array.from({ length: n }, (_, i) =>
    fn(Math.cos((i * 2 * Math.PI) / n), Math.sin((i * 2 * Math.PI) / n)),
  );
const oval = (centre: Point, a: Point, b: Point, wire: number) =>
  tube(
    around(24, (x, y) => centre.clone().addScaledVector(a, x).addScaledVector(b, y)),
    wire,
    true,
  );

function headband(arch: Point[], radius: number) {
  const band = tube(arch, radius);
  const position = band.getAttribute("position");
  const normal = band.getAttribute("normal");
  const uv = band.getAttribute("uv");
  const tip = 0.54 * radius;
  const p = v(),
    n = v();
  for (let i = 0; i < position.count; i++) {
    const u = uv.getX(i);
    const taper = smooth(0.18, 0, Math.min(u, 1 - u));
    if (!taper) continue;
    p.fromBufferAttribute(position, i).addScaledVector(
      n.fromBufferAttribute(normal, i),
      (tip - radius) * taper,
    );
    position.setXYZ(i, p.x, p.y, p.z);
  }
  return [band, bead(arch[0]!, tip), bead(arch.at(-1)!, tip)];
}

function object(
  parts: Geometry[],
  colour: Rgb,
  clay: boolean,
  finish: "metal" | "fabric" | "glass" | "shade" = "metal",
) {
  const lens = finish === "glass" || finish === "shade";
  const metal = finish === "metal";
  const surface = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color(...colour),
    metalness: metal ? 0.68 : 0,
    roughness: lens ? 0.055 : metal ? 0.27 : 0.85,
    ...(lens && {
      transparent: true,
      depthWrite: false,
      opacity: finish === "shade" ? 0.88 : 0.095,
    }),
  });
  if (clay) finishClay(surface);
  else surface.setupLightingModel = () => new StudioLighting(null, false) as never;
  const mesh = new THREE.Mesh(parts.length === 1 ? parts[0]! : mergeGeometries(parts), surface);
  // Transparent lenses leave the visible eye and skin motion in the history buffer.
  if (!lens) {
    marks(surface);
    const motion = mountedMotion();
    surface.mrtNode = motionOutput(motion.drawn(tsl.positionLocal), "historyOnly");
    motion.track(mesh);
  }
  if (parts.length > 1) for (const part of parts) part.dispose();
  mesh.receiveShadow = true;
  return mesh;
}

/** Pendant bob in the moving body frame. After each gravity step satisfy
 * the inextensible link and the fitted skin, then keep the tangential speed. */
function hanging(
  mesh: THREE.Object3D,
  at: Point,
  length: number,
  radius: number,
  skin: Float32Array,
  normals: Float32Array,
  count: number,
) {
  mesh.position.copy(at);
  const near: { point: Point; normal: Point }[] = [];
  for (let i = 0; i < count; i++) {
    const point = v().fromArray(skin, 4 * i);
    if (point.distanceToSquared(at) < (length + radius + 0.017) ** 2)
      near.push({ point, normal: v().fromArray(normals, 3 * i) });
  }
  const bob = v(),
    velocity = v(),
    old = v(),
    local = v(),
    origin = v(),
    inverse = new THREE.Matrix4(),
    pivot = v(),
    start = v();
  let ready = false;
  return (dt: number, reset: boolean) => {
    const mount = mesh.parent!.matrix;
    inverse.copy(mount).invert();
    pivot.copy(at).applyMatrix4(mount);
    if (!ready || reset) {
      bob.copy(pivot).addScaledVector(down, length);
      velocity.setScalar(0);
      start.copy(pivot);
      dt = 0;
      ready = true;
    }
    const steps = Math.max(1, Math.ceil(dt * 120)),
      h = dt / steps;
    for (let step = 1; step <= steps; step++) {
      old.copy(bob);
      velocity.y -= 9.81 * h;
      bob.addScaledVector(velocity, h);
      origin.lerpVectors(start, pivot, step / steps);
      bob.sub(origin).setLength(length).add(pivot);
      const q = local.copy(bob).applyMatrix4(inverse);
      let nearest: (typeof near)[number] | undefined,
        limit = 0.018 ** 2;
      for (const hit of near) {
        const d = hit.point.distanceToSquared(q);
        if (d < limit) {
          nearest = hit;
          limit = d;
        }
      }
      if (nearest) {
        const { point, normal } = nearest;
        const depth = radius + point.dot(normal) - q.dot(normal);
        if (depth > 0) q.addScaledVector(normal, depth).sub(at).setLength(length).add(at);
      }
      bob.copy(q).applyMatrix4(mount).sub(pivot).add(origin);
      if (h > 0) velocity.subVectors(bob, old).multiplyScalar(Math.exp(-4.2 * h) / h);
    }
    start.copy(pivot);
    mesh.quaternion.setFromUnitVectors(down, local.sub(at).normalize());
  };
}

type Mount = {
  joint: number;
  rotation: number;
  origin: Point;
  inverse: THREE.Quaternion;
  group: THREE.Group;
};
export class Wearables {
  readonly root = new THREE.Group();
  private readonly mounts: Mount[] = [];
  private readonly pivot = v();
  private readonly loose: ReturnType<typeof hanging>[] = [];

  constructor(
    model: BodyModel,
    skin: Float32Array,
    standing: EvaluatedPose,
    lashes: Lashes,
    hair: GroomedHair | null,
    pieces: Accessories,
    clay: boolean,
  ) {
    const joints = standing.worldJoints;
    const mount = (name: string) => {
      const joint = model.jointNames.indexOf(name);
      const found = this.mounts.find((m) => m.joint === joint);
      if (found) return found.group;
      const group = new THREE.Group();
      group.matrixAutoUpdate = false;
      this.root.add(group);
      // The wrist follows the same distal twist as its skin. The helper
      // rotates around the elbow and excludes bending of the hand.
      const limb =
        name.endsWith("_elbow") && twistSkinningOf(model).limbs.find((l) => l.bone === joint);
      const rotation = 8 * (limb ? limb.helperBase + 2 : joint);
      const origin = v().fromArray(joints, 3 * joint);
      const inverse = new THREE.Quaternion().fromArray(standing.dualQuats, rotation).invert();
      this.mounts.push({ joint, rotation, origin, inverse, group });
      return group;
    };
    const joint = (name: string) => v().fromArray(joints, 3 * model.jointNames.indexOf(name));
    const point = (i: number) => v().fromArray(skin, 4 * i);
    const landmark = (x: number, y: number, z: number) => point(nearestSkin(model, x, y, z));
    let normals: Float32Array | undefined;
    const drop = (group: THREE.Group, at: Point, item: Accessory, necklace = false) => {
      const r = (necklace ? 0.0065 : 0.0043) * item.size;
      const l = (necklace ? 0.015 : 0.029) * item.size;
      const parts = [
        tube([v(), v(0, -l)], 0.00072 * item.size),
        bead(v(0, -l), r, r * 1.35, r * 0.68),
      ];
      const mesh = object(parts, item.colour, clay);
      group.add(mesh);
      normals ??= areaNormals(positions(skin), model.skinQuads, model.skinCount);
      this.loose.push(hanging(mesh, at, l, 0.68 * r, skin, normals, model.skinCount));
    };
    const head = mount("head");
    // Pins placed with a styling stroke and permanent ties share these mounts.
    for (const band of hair?.bands ?? []) {
      if (band.clip) {
        const pin = accessory("Barrette", "aa834a");
        const mesh = hairAccessory(pin, band, clay);
        mesh.scale.setScalar(band.radius / 0.022);
        head.add(mesh);
      } else {
        const elastic = object(
          [new THREE.TorusGeometry(band.radius, 0.0038, 10, 32)],
          [0.03, 0.018, 0.024],
          clay,
          "fabric",
        );
        elastic.position.set(...band.at);
        elastic.quaternion.setFromUnitVectors(forward, v(...band.axis));
        elastic.scale.z = 1.38;
        head.add(elastic);
      }
    }
    let crown: Crown | undefined;
    const surface = () => (crown ??= new Crown(model, skin, hair));
    for (const slot of accessorySlots) {
      const item = pieces[slot];
      if (!item) continue;
      const { kind, colour, size } = item;
      const offset = item.offset * 0.001,
        side = slot.startsWith("Right") ? -1 : 1;
      if (slot === "Glasses") {
        const frames: Geometry[] = [],
          lenses: Geometry[] = [];
        const dark = kind === "Sunglasses",
          readers = kind === "Readers";
        const bridge = landmark(0, 1.598 + offset, 0.143);
        const inside: Point[] = [];
        for (const { upper } of lashes.lids) {
          const eye = point(upper[0]!).lerp(point(upper.at(-1)!), 0.5);
          const s = Math.sign(eye.x);
          const rx = Math.min(Math.abs(eye.x) - 0.005, (dark ? 0.029 : 0.025) * size);
          const ry = (dark ? 0.022 : readers ? 0.012 : 0.018) * size;
          eye.y += offset - (readers ? 0.007 : 0);
          eye.z = Math.max(bridge.z + 0.004, eye.z + 0.019);
          frames.push(oval(eye, v(rx), v(0, ry), dark ? 0.0021 : 0.00135));
          lenses.push(bead(eye, rx, ry, 0.0014));
          inside.push(eye.clone().add(v(-s * rx)));
          const hinge = eye.clone().add(v(s * rx));
          const ear = landmark(s * 0.079, 1.601, 0.021);
          frames.push(
            tube(
              [
                hinge,
                hinge.clone().add(v(s * 0.009, 0, -0.005)),
                v(ear.x + s * 0.004, ear.y + 0.006, ear.z + 0.024),
                ear,
                ear.clone().add(v(0, -0.02, -0.012)),
              ],
              0.00145,
            ),
            bead(hinge, 0.0021),
          );
        }
        const middle = inside[0]!
          .clone()
          .lerp(inside[1]!, 0.5)
          .add(v(0, 0.004, 0.0005));
        frames.push(tube([inside[0]!, middle, inside[1]!], 0.00142));
        head.add(
          object(frames, colour, clay),
          object(
            lenses,
            dark ? [0.018, 0.016, 0.029] : [0.6, 0.77, 0.81],
            clay,
            dark ? "shade" : "glass",
          ),
        );
      } else if (slot === "Neck") {
        const chain = around(40, (x, z) => {
          const y = 1.46 - 0.061 * Math.max(0, z) ** 2 + offset;
          const p = landmark(0.06 * x, y, 0.021 + (z > 0 ? 0.091 : 0.064) * z);
          return p.addScaledVector(v(x, 0, z), 0.003);
        });
        // Ease the polygonal scan without pulling a taut chord through it.
        const rim = chain.map((p, i) =>
          p
            .clone()
            .multiplyScalar(0.5)
            .addScaledVector(chain[(i + 1) % 40]!, 0.25)
            .addScaledVector(chain[(i + 39) % 40]!, 0.25),
        );
        const chest = mount("spine_3");
        chest.add(object([tube(rim, 0.00136 * size, true)], colour, clay));
        if (kind === "Pendant") drop(chest, rim[10]!, item, true);
      } else if (slot.endsWith("wrist") || slot.endsWith("ring")) {
        const prefix = side > 0 ? "left_" : "right_",
          finger = kind === "Ring";
        const name = prefix + (finger ? "hand_ring_1" : "elbow");
        const from = joint(name),
          to = joint(prefix + (finger ? "hand_ring_2" : "hand"));
        const axis = to.clone().sub(from).normalize();
        const c = finger
          ? from.clone().lerp(to, clamp(0.38 + offset / 0.04, 0.12, 0.85))
          : to.addScaledVector(axis, -0.026 - offset);
        const a = v(side).projectOnPlane(axis).normalize(),
          b = axis.clone().cross(a);
        let width = finger ? 0.007 : 0.018,
          depth = width;
        const q = v();
        for (let i = 0; i < model.skinCount; i++) {
          q.fromArray(skin, 4 * i).sub(c);
          if (
            q.lengthSq() > (finger ? 0.014 : 0.052) ** 2 ||
            Math.abs(q.dot(axis)) > (finger ? 0.005 : 0.008)
          )
            continue;
          if (
            finger &&
            !model.jointNames[model.boneIndex[4 * i]!]!.startsWith(`${prefix}hand_ring`)
          )
            continue;
          width = Math.max(width, Math.abs(q.dot(a)));
          depth = Math.max(depth, Math.abs(q.dot(b)));
        }
        const wire = (finger ? 0.00155 : kind === "Watch" ? 0.005 : 0.0028) * size;
        width += wire * 0.82;
        depth += wire * 0.82;
        const band = oval(
          c,
          a.clone().multiplyScalar(width),
          b.clone().multiplyScalar(depth),
          wire,
        );
        const group = mount(name);
        group.add(object([band], colour, clay, kind === "Watch" ? "fabric" : "metal"));
        if (kind === "Watch") {
          const dial = c.clone().addScaledVector(a, width + wire * 0.77);
          const r = 0.017 * size;
          const face = bead(v(), r, r, 0.0032)
            .applyQuaternion(new THREE.Quaternion().setFromUnitVectors(forward, a))
            .translate(...dial.toArray());
          const hand = dial.clone().addScaledVector(a, 0.0034);
          group.add(
            object([face], [0.026, 0.03, 0.044], clay),
            object(
              [
                oval(dial, b.clone().multiplyScalar(r), axis.clone().multiplyScalar(r), 0.0018),
                tube(
                  [
                    hand.clone().addScaledVector(b, -0.009),
                    hand,
                    hand.clone().addScaledVector(axis, 0.012),
                  ],
                  0.00074,
                ),
              ],
              colour,
              clay,
            ),
          );
        }
      } else if (slot === "Headband") {
        const arch = surface()
          .band(item)
          .map((p) => v(...p));
        head.add(object(headband(arch, 0.0045 * size), colour, clay, "fabric"));
      } else if (slot.endsWith("hair")) {
        const tie = hair?.bands.find(
          (b) => !b.clip && (side * b.at[0] >= 0 || hair.bands.length === 1),
        );
        const tied = tie && (kind === "Scrunchie" || kind === "Ribbon");
        const fit = tied ? tie : surface().clip(side, item);
        const clip = hairAccessory(item, fit, clay, side);
        head.add(clip);
      } else {
        const ear = slot.endsWith("ear"),
          nose = slot.endsWith("nose");
        const [x, y] = browPoint(lashes.arch, lashes.fullness[2], side, 0.83);
        const p = ear
          ? landmark(0.079 * side, 1.553 + offset, 0.041)
          : nose
            ? landmark(0.0187 * side, 1.564 + offset * 0.5, 0.149)
            : landmark(x, y + offset - (kind === "Bar" ? 0.005 * size : 0), 0.119);
        p.addScaledVector(ear ? v(side, 0, 0.65) : forward, 0.001);
        if (kind === "Hoop" && !ear) {
          // Wrap the alar rim or the outer brow ridge. Only an earlobe
          // carries a hanging hoop with a bead at the top.
          const loop = (nose ? 0.004 : 0.005) * size;
          if (nose) p.add(v(-side * 0.001, -0.002, 0).multiplyScalar(size));
          const outward = nose ? v(side * 0.85, 0, 0.53) : v(side * 0.46, 0, 0.89);
          head.add(
            object(
              [oval(p, outward.multiplyScalar(loop), v(0, loop), 0.00072 * size)],
              colour,
              clay,
            ),
          );
          continue;
        }
        const r = (ear ? 0.0036 : 0.0021) * size;
        const parts: Geometry[] = [bead(p, r)];
        if (kind === "Hoop") {
          const loop = 0.0155 * size;
          parts.push(
            oval(
              p.clone().add(v(0, -loop)),
              v(side * 0.44, 0, 0.9).multiplyScalar(loop),
              v(0, loop),
              0.00112 * size,
            ),
          );
        }
        if (kind === "Bar") {
          const end = landmark(x + side * 0.003, y + offset + 0.005 * size, 0.119).addScaledVector(
            forward,
            0.001,
          );
          parts.push(bead(end, r), tube([p, end], 0.00094));
        }
        head.add(object(parts, colour, clay));
        if (kind === "Drop") drop(head, p, item);
      }
    }
  }

  move(pose: EvaluatedPose, dt: number, reset: boolean) {
    for (const { joint, rotation, origin, inverse, group } of this.mounts) {
      group.quaternion.fromArray(pose.dualQuats, rotation).multiply(inverse);
      group.position
        .fromArray(pose.worldJoints, 3 * joint)
        .sub(this.pivot.copy(origin).applyQuaternion(group.quaternion));
      group.updateMatrix();
    }
    for (const step of this.loose) step(dt, reset);
  }

  release() {
    this.root.removeFromParent();
    this.root.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.geometry.dispose();
        object.material.dispose();
      }
    });
  }
}

function hairAccessory(
  item: Accessory,
  fit: Pick<GroomedHair["bands"][number], "at" | "axis"> & { radius?: number },
  clay: boolean,
  side = 1,
) {
  const { kind, size } = item;
  const { radius } = fit;
  const fabric = kind === "Scrunchie" || kind === "Ribbon";
  const parts: Geometry[] = [];
  if (kind === "Scrunchie") {
    const r = (radius ?? 0.012) + 0.004;
    const gathers = around(80, (x, y) => {
      const t = 16 * Math.atan2(y, x);
      const d = r + 0.0017 * Math.cos(t);
      return v(x * d, y * d, 0.0025 * Math.sin(t));
    });
    parts.push(tube(gathers, 0.0058, true));
  } else if (kind === "Ribbon") {
    for (const s of [-1, 1]) {
      parts.push(
        tube(
          [v(), v(0.021 * s, 0.012), v(0.024 * s, -0.001), v(0.012 * s, -0.003, 0.006)],
          0.0046,
          true,
        ).scale(1, 1, 0.58),
        tube([v(), v(0.009 * s, -0.012, 0.005), v(0.015 * s, -0.029, 0.001)], 0.0036).scale(
          1.34,
          1,
          0.42,
        ),
      );
    }
    parts.push(bead(v(0, 0, 0.004), 0.006, 0.007, 0.005));
  } else if (kind === "Hairpin") {
    parts.push(
      tube(
        [
          v(-0.02, -0.002),
          v(0.016, -0.002),
          v(0.019, 0),
          v(0.016, 0.002),
          v(0.008, 0.0015),
          v(0, 0.0025),
          v(-0.018, 0.002),
        ],
        0.0011,
      ),
    );
  } else {
    parts.push(
      oval(v(), v(0.022), v(0, 0.0062), 0.0016),
      bead(v(0, 0, 0.001), 0.019, 0.0042, 0.002),
    );
  }
  const mesh = object(parts, item.colour, clay, fabric ? "fabric" : "metal");
  const axis = v(...fit.axis).normalize();
  mesh.position.set(...fit.at);
  if (fabric && radius) mesh.position.addScaledVector(axis, item.offset * 0.001);
  if (kind === "Ribbon" && radius) {
    // Perch the knot on the upper edge of the tie and keep the tails
    // pointing down even when the ponytail points back towards the viewer.
    const outward = v(side * 0.55, 1, 0.45)
      .projectOnPlane(axis)
      .normalize();
    mesh.position.addScaledVector(outward, radius + 0.0045 * size).addScaledVector(axis, 0.006);
    mesh.lookAt(mesh.position.clone().add(v(side * 0.55, Math.max(0, axis.y) + 0.18, -1)));
  } else mesh.quaternion.setFromUnitVectors(forward, axis);
  mesh.rotateZ(fabric ? 0 : -0.22 * Math.sign(axis.x));
  mesh.scale.setScalar(size);
  return mesh;
}

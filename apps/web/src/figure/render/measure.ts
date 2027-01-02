import { Box3, Vector3 } from "three/webgpu";
import { GUIDE_POINTS, Near } from "../body/groom.ts";
import { areaNormals, type BodyModel, edgesOf, inRegion, movedBy } from "../body/model.ts";
import { positions } from "../sim/engine.ts";
import type { Studio } from "./studio.ts";

type Step = ReturnType<NonNullable<Studio["lab"]>["step"]>;

export const distance = (a: Float32Array, i: number, b: Float32Array, j: number) =>
  Math.hypot(a[i]! - b[j]!, a[i + 1]! - b[j + 1]!, a[i + 2]! - b[j + 2]!);

// Narrow phase for inspection only. Signed distances to nearby oriented
// samples are evidence to look at the frame, never a proof of clipping.
function surface(
  model: BodyModel,
  skin: Float32Array,
  hand: (v: number) => boolean,
  normals: Float32Array,
) {
  const omit = inRegion(model, "mouth_sock", "eye_sockets");
  const grid = new Near(0.025);
  const indices: number[] = [];
  for (let v = 0; v < model.skinCount; v++) {
    if (hand(v) || omit(v)) continue;
    const i = 4 * v;
    grid.put([skin[i]!, skin[i + 1]!, skin[i + 2]!]);
    indices.push(v);
  }
  return (p: Vector3, wrist?: number) => {
    // A wrist stays connected to its own forearm throughout a reach.
    const distinct =
      wrist === undefined
        ? undefined
        : (j: number) =>
            distance(model.template, 3 * wrist, model.template, 3 * indices[j]!) > 0.065;
    if (!grid.find([p.x, p.y, p.z], 1, 1, distinct) || grid.away[0]! > 0.025 ** 2) return;
    const v = indices[grid.found[0]!]!;
    const depth =
      (skin[4 * v]! - p.x) * normals[3 * v]! +
      (skin[4 * v + 1]! - p.y) * normals[3 * v + 1]! +
      (skin[4 * v + 2]! - p.z) * normals[3 * v + 2]!;
    return { v, depth };
  };
}

// Pairs of close guides at rest. A parting already present at rest is intentional.
function neighbours(source: Float32Array) {
  const grid = new Near(0.02);
  const paired = new Int32Array(source.length / (4 * GUIDE_POINTS)).fill(-1);
  for (let j = 0; j < paired.length; j++) {
    const i = j * 4 * GUIDE_POINTS;
    grid.put([source[i]!, source[i + 1]!, source[i + 2]!]);
    if (
      grid.find([source[i]!, source[i + 1]!, source[i + 2]!], 1, 1, (k) => k !== j) &&
      grid.away[0]! < 0.015 ** 2
    )
      paired[j] = grid.found[0]!;
  }
  return paired;
}

// Mean change in luma, including authored motion. A spike points to a pair
// of frames worth inspecting for flicker. Keep this outside the frame timer.
function imageSteps() {
  const width = 120,
    height = 160;
  const ctx = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true })!;
  let prior: Uint8ClampedArray | undefined;
  return (picture: ImageBitmap) => {
    ctx.drawImage(picture, 0, 0, width, height);
    const { data } = ctx.getImageData(0, 0, width, height);
    let delta = 0;
    if (prior) {
      for (let i = 0; i < data.length; i += 4) {
        delta += Math.abs(
          0.213 * (data[i]! - prior[i]!) +
            0.715 * (data[i + 1]! - prior[i + 1]!) +
            0.072 * (data[i + 2]! - prior[i + 2]!),
        );
      }
    }
    prior = data;
    return (100 * delta) / (width * height * 255);
  };
}

export function measurements(floorTravel: number) {
  const imageStep = imageSteps();
  let pairs: Int32Array | undefined;
  let previous:
    | { skin: Float32Array; local: Float32Array; expression: number[]; offset: Float32Array }
    | undefined;
  let edges: Uint32Array | undefined;
  let first: Float32Array | undefined;
  return async ({ figure, camera, read }: Step, picture: ImageBitmap) => {
    const {
      model,
      skin: control,
      kinematic,
      guides,
      head,
      hips,
      lids,
      expression,
    } = figure.probe!();
    const [mesh, soft, strands] = await Promise.all([
      read(control),
      read(kinematic),
      guides && !guides.pinned && read(guides.current),
    ]);
    const skin = new Float32Array(mesh),
      offset = new Float32Array(soft);
    const stride = model.skinCount * 4;
    for (let i = 0; i < stride; i++) offset[i] = skin[i]! - offset[i]! - offset[i + stride]!;
    first ??= offset;
    const hand = inRegion(model, "left_hand", "right_hand");
    const foot = movedBy(model, /foot|toe/);
    const face = movedBy(model, /head|eye/);
    const point = new Vector3(),
      normal = new Vector3(),
      other = new Vector3(),
      start = new Vector3();
    const normals = areaNormals(positions(skin), model.skinQuads, model.skinCount);
    const near = surface(model, skin, hand, normals);
    const support = new Box3();
    const rest = figure.shape.clothedSkin;
    let drift = 0,
      slide = 0,
      floor = Infinity,
      left = Infinity,
      right = Infinity;
    let handDepth = 0,
      contacts = 0,
      slip = 0,
      change = 0,
      movement = 0,
      recovery = 0;
    for (let v = 0; v < model.skinCount; v++) {
      const i = v * 4;
      const d = Math.hypot(offset[i]!, offset[i + 1]!, offset[i + 2]!);
      movement = Math.max(movement, d);
      recovery = Math.max(
        recovery,
        Math.abs(d - Math.hypot(first[i]!, first[i + 1]!, first[i + 2]!)),
      );
      if (previous) change = Math.max(change, distance(offset, i, previous.offset, i));
      point.fromArray(skin, i);
      if (foot(v)) {
        // Grounded footprint only. This is a geometric balance cue, not a force estimate.
        if (point.y < 0.01) support.expandByPoint(point);
        floor = Math.min(floor, point.y);
        if (model.template[3 * v]! > 0) left = Math.min(left, point.y);
        else right = Math.min(right, point.y);
        if (previous && point.y < 0.003 && previous.skin[i + 1]! < 0.003)
          slide = Math.max(
            slide,
            Math.hypot(point.x - previous.skin[i]!, point.z - previous.skin[i + 2]! + floorTravel),
          );
      }
      if (hand(v)) {
        const hit = near(point, v);
        if (hit && hit.depth > -0.003) {
          contacts++;
          handDepth = Math.max(handDepth, hit.depth);
          if (previous) {
            const j = 4 * hit.v;
            normal.fromArray(previous.skin, i).sub(other.fromArray(previous.skin, j));
            if (normal.length() < 0.012)
              slip = Math.max(slip, normal.distanceTo(point.sub(other.fromArray(skin, j))));
          }
        }
      }
      if (face(v))
        drift = Math.max(drift, point.distanceTo(other.fromArray(rest, i).applyMatrix4(head)));
    }
    let stretch = 1,
      folds = 0;
    edges ??= edgesOf(model.skinQuads, model.skinCount);
    for (let k = 0; k < edges.length; k += 2) {
      const a = edges[k]!,
        b = edges[k + 1]!;
      const length = distance(rest, 4 * a, rest, 4 * b);
      if (length < 0.003) continue;
      stretch = Math.max(stretch, distance(skin, 4 * a, skin, 4 * b) / length);
      if (normal.fromArray(normals, 3 * a).dot(other.fromArray(normals, 3 * b)) < -0.35) folds++;
    }
    let swing = 0,
      travel = 0,
      hairDepth = 0,
      tension = 1,
      bend = 0,
      gap = 0,
      suspect = -1;
    const source = guides?.rest ?? new Float32Array();
    pairs ??= neighbours(source);
    const world = strands ? new Float32Array(strands) : source;
    const local = new Float32Array(source.length);
    const projected = new Float32Array((source.length / 4) * 3);
    const inverse = head.clone().invert();
    for (let i = 0; i < source.length; i += 4) {
      const n = (i / 4) % GUIDE_POINTS;
      point.fromArray(world, i);
      if (!strands) point.applyMatrix4(head);
      other
        .copy(point)
        .project(camera)
        .toArray(projected, (3 * i) / 4);
      normal.copy(point).applyMatrix4(inverse).toArray(local, i);
      if (!n) continue;
      const lock = Math.floor(i / (4 * GUIDE_POINTS));
      const pair = pairs[lock]!;
      if (pair >= 0 && n < GUIDE_POINTS / 2) {
        const j = i + (pair - lock) * 4 * GUIDE_POINTS;
        const span = distance(source, i, source, j);
        if (span < 0.02) gap = Math.max(gap, distance(local, i, local, j) - span);
      }
      const length = distance(source, i, source, i - 4);
      if (length > 0.001) tension = Math.max(tension, distance(local, i, local, i - 4) / length);
      if (n > 1 && length > 0.001) {
        normal.sub(other.fromArray(local, i - 4));
        other.sub(start.fromArray(local, i - 8));
        if (other.lengthSq() > 1e-6) bend = Math.max(bend, normal.angleTo(other));
      }
      if (source[i + 3]! % 1 < 0.02) continue;
      swing = Math.max(swing, distance(local, i, source, i));
      if (previous) travel = Math.max(travel, distance(local, i, previous.local, i));
      const hit = near(point);
      if (hit && hit.depth > hairDepth) {
        hairDepth = hit.depth;
        suspect = Math.floor(i / (4 * GUIDE_POINTS));
      }
    }
    const expressionStep = previous
      ? Math.hypot(...expression.map((x, i) => x - previous!.expression[i]!))
      : 0;
    previous = { skin, local, expression, offset };
    return {
      projected,
      suspect,
      values: {
        "Image step · %": imageStep(picture),
        "Swing · mm": 1000 * swing,
        "Travel · mm": 1000 * travel,
        "Hair depth · mm": 1000 * hairDepth,
        "Lock gap · mm": 1000 * gap,
        "Guide stretch · ×": tension,
        "Bend · °": (bend * 180) / Math.PI,
        "Tissue · mm": 1000 * movement,
        "Tissue step · mm": 1000 * change,
        "From start · mm": 1000 * recovery,
        "Skin stretch · ×": stretch,
        "Sharp folds": folds,
        "Hand contacts": contacts,
        "Hand depth · mm": 1000 * handDepth,
        "Contact slip · mm": 1000 * slip,
        "Floor · mm": 1000 * floor,
        "Left sole · mm": 1000 * left,
        "Right sole · mm": 1000 * right,
        "Hips off support · mm": support.isEmpty()
          ? 0
          : 1000 * support.distanceToPoint(hips.setY(support.min.y)),
        "Slide · mm": 1000 * slide,
        "Left lid · %": lids[0]! * 100,
        "Right lid · %": lids[1]! * 100,
        "Expression step": expressionStep,
        "Head drift · mm": 1000 * drift,
      },
    };
  };
}

export function lockAt(projected: Float32Array, x: number, y: number) {
  let lock = -1,
    best = 0.04 ** 2;
  for (let i = 0; i < projected.length; i += 3) {
    const d = (projected[i]! / 2 + 0.5 - x) ** 2 + (0.5 - projected[i + 1]! / 2 - y) ** 2;
    if (d < best) {
      best = d;
      lock = Math.floor(i / (3 * GUIDE_POINTS));
    }
  }
  return lock;
}

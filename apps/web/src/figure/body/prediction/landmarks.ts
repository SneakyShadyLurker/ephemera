import type { DensePortrait } from "../dense.ts";
import type { ModelFile } from "../packing.ts";
import { contourField } from "./contour.ts";
import { type Box, overlap, type Photo, rgb, zoom } from "./detect.ts";
import type { Predict } from "./models.ts";
import { camera, fitViews, type Observations, readHead } from "./solve.ts";
import type { Failure } from "./types.ts";

const SIDE = 448;
const COUNT = 729;
const MIN_FACE = 80;

export interface Measurement {
  box: Box;
  observations: Observations;
  iris: Float32Array;
  yaw: number;
  scale: number;
  size: number;
  roll: number;
  portrait: DensePortrait;
  coefficients: readonly number[];
}

/** GNM GLR edge_xxs predicts 729 pairs and one variance per point.
 * Undo the crop and the anatomical mirror before comparing passes. */
async function look(photo: Photo, box: Box, predict: Predict, mirror?: Uint16Array) {
  const [positions, variance] = await predict(rgb(photo.crop(box, SIDE), SIDE, !!mirror));
  if (positions?.length !== 2 * COUNT || variance?.length !== COUNT)
    throw new RangeError("Invalid GLR output");
  const scale = box.side / SIDE;
  const points = new Float32Array(3 * COUNT);
  for (let i = 0; i < COUNT; i++) {
    const j = mirror?.[i] ?? i;
    const x = positions[2 * j]!;
    points[3 * i] = box.x + (mirror ? SIDE - 1 - x : x) * scale;
    points[3 * i + 1] = box.y + positions[2 * j + 1]! * scale;
    points[3 * i + 2] = Math.sqrt(Math.max(0, variance[j]!)) * scale;
  }
  return points;
}

function bounds(points: Float32Array) {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (let i = 0; i < points.length; i += 3) {
    left = Math.min(left, points[i]!);
    right = Math.max(right, points[i]!);
    top = Math.min(top, points[i + 1]!);
    bottom = Math.max(bottom, points[i + 1]!);
  }
  const side = Math.max(right - left, bottom - top);
  return {
    x: (left + right - side) / 2,
    y: (top + bottom - side) / 2,
    side,
    size: Math.sqrt((right - left) * (bottom - top)),
  };
}

/** Combine native, mirrored and wider views as in PhotoHuman. Disagreement
 * increases uncertainty even when the network was confident on each view. */
function combine(views: Float32Array[], marks: Uint16Array) {
  const out = new Float32Array(3 * marks.length);
  marks.forEach((mark, i) => {
    const at = 3 * mark;
    const x = views.reduce((sum, v) => sum + v[at]!, 0) / views.length;
    const y = views.reduce((sum, v) => sum + v[at + 1]!, 0) / views.length;
    const variance =
      views.reduce(
        (sum, v) => sum + v[at + 2]! ** 2 + ((v[at]! - x) ** 2 + (v[at + 1]! - y) ** 2) / 3,
        0,
      ) / views.length;
    out[3 * i] = x;
    out[3 * i + 1] = y;
    out[3 * i + 2] = Math.max(0.1, Math.sqrt(variance));
  });
  return out;
}

function medianSigma(points: Float32Array, box: Box) {
  const sigmas = points.filter((_, i) => i % 3 === 2).sort();
  return (sigmas[sigmas.length >> 1]! * SIDE) / box.side;
}

export async function measure(
  photo: Photo,
  proposals: Box[],
  model: ModelFile,
  predict: Predict,
  headFile?: ModelFile,
  primary?: readonly Observations[],
  multiple = false,
) {
  const marks = model.part("marks", "Uint16Array");
  const mirror = model.part("mirror", "Uint16Array");
  const xyz = Float64Array.from(model.part("mean", "Float32Array"));
  let head: ReturnType<typeof readHead> | undefined;
  const focal = 1.35 * Math.max(photo.width, photo.height);
  const faces: Measurement[] = [];
  // Proposals arrive in descending detector confidence. A background
  // face should not change the advice for the strongest rejected face.
  let failure: Failure | undefined;
  for (const proposal of proposals) {
    let box = proposal;
    let first = await look(photo, box, predict);
    for (let i = 0; i < 2; i++) {
      const next = zoom(bounds(first), 1.2);
      if (!(next.side > 32 && next.side < 2 * focal) || overlap(box, next) > 0.88) break;
      box = next;
      first = await look(photo, box, predict);
    }
    const coarse = combine([first], marks);
    if (!(medianSigma(coarse, box) < 12) || !coarse.every(Number.isFinite)) continue;
    const region = bounds(coarse);
    if (faces.some((f) => overlap(f.box, region) > 0.35)) continue;
    // Avoid two further passes on every distant background face. Give
    // borderline detections the benefit of the other views.
    if (region.size < MIN_FACE * 0.85) {
      failure ??= "small";
      continue;
    }
    const views = [
      first,
      await look(photo, box, predict, mirror),
      await look(photo, zoom(box, 1.15), predict),
    ];
    const points = combine(views, marks);
    const face = bounds(points);
    if (!points.every(Number.isFinite) || !(face.size > 0)) continue;
    if (face.size < MIN_FACE) {
      failure ??= "small";
      continue;
    }
    let missing = 0;
    for (let i = 0; i < points.length; i += 3) {
      if (
        points[i]! < 0 ||
        points[i]! >= photo.width ||
        points[i + 1]! < 0 ||
        points[i + 1]! >= photo.height ||
        (points[i + 2]! * SIDE) / box.side > 6
      )
        missing++;
    }
    if (missing > 0.3 * marks.length || medianSigma(points, box) > 5) {
      failure ??= "unclear";
      continue;
    }
    // A profile offers little information on the far cheek or eye.
    let view: ReturnType<typeof camera>;
    try {
      view = camera(xyz, points);
    } catch {
      // Discard a degenerate proposal without losing another visible face.
      failure ??= "unclear";
      continue;
    }
    if (
      view.z[2] < (primary ? 0.5 : 0.65) ||
      Math.abs(view.y[2]) > 0.58 ||
      Math.abs(view.x[2]) > (primary ? 0.86 : 0.7)
    ) {
      failure ??= "turned";
      continue;
    }
    if (!faces.some((f) => overlap(f.box, face) > 0.35)) {
      if (headFile === undefined) throw new RangeError("Missing GNM head basis");
      head ??= readHead(model, headFile);
      const outline = combine(views, model.part("outline", "Uint16Array"));
      const iris = combine(views, model.part("iris", "Uint16Array"));
      // The centre alone qualifies a face. Ignore unusable outline
      // predictions instead of throwing away otherwise good observations.
      const extended = new Float32Array(points.length + outline.length);
      extended.set(points);
      extended.set(outline, points.length);
      const withOutline = outline.every(Number.isFinite);
      const observations = {
        points: withOutline ? extended : points,
        focal,
        ...(multiple && withOutline && face.size >= 160
          ? { field: contourField(photo, face) }
          : {}),
      };
      let fit: ReturnType<typeof fitViews>;
      try {
        fit = fitViews(head, primary ? [...primary, observations] : [observations]);
      } catch (error) {
        // A degenerate solve for a bystander must not discard the group.
        if (!(error instanceof RangeError)) throw error;
        failure ??= "unclear";
        continue;
      }
      faces.push({
        box: face,
        observations,
        iris,
        yaw: view.x[2],
        scale: view.scale,
        size: Math.round(face.size),
        roll: Math.atan2(-view.y[0], view.x[0]),
        ...fit,
      });
    }
  }
  return { faces: faces.sort((a, b) => a.box.x - b.box.x), failure: failure ?? "none" } as const;
}

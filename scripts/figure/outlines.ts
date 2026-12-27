/** Local numeric comparison only. Run with bun scripts/figure/outlines.ts [figure-references]. */
import { createRequire } from "node:module";
import { join } from "node:path";
import type { BodyOutline } from "../../apps/web/src/figure/body/fit.ts";
import { atOnce } from "../../apps/web/src/figure/body/work.ts";
import { Engine, type Shape } from "../../apps/web/src/figure/sim/engine.ts";
import { shippedModel, specOf } from "../../apps/web/src/figure/testing.ts";
import { buttShapePreset } from "../../packages/core/src/figure/intimate.ts";
import { BUTT_SHAPES, type ButtShape } from "../../packages/core/src/figure/spec.ts";

// Use the existing test decoder from the workspace that owns it.
const { decode } = createRequire(new URL("../../apps/server/package.json", import.meta.url))(
  "fast-png",
);
const directory = process.argv[2] ?? "docs/figure-references";

async function trace(shape: ButtShape, rear: boolean) {
  const name = `${shape}_${rear ? "rear" : "side"}.png`;
  const { data, width, height, depth, channels } = decode(
    await Bun.file(join(directory, "butt", name)).bytes(),
  );
  if (width !== 1280 || height !== 1600 || depth !== 8 || channels < 3) {
    throw new Error(`Unexpected plate format for ${name}`);
  }
  // These plates use a neutral grey background. Bridge tiny gaps, reject specks,
  // and exclude detached arms above the pelvis. Never use this rule on general photos.
  const scan = (y: number) => {
    if (y < 0 || y >= height) throw new RangeError(`Row ${y} outside ${name}`);
    const runs: [number, number][] = [];
    let gap = 0;
    for (let x = 0; x < width; x++) {
      const i = channels * (width * y + x);
      if (data[i] - data[i + 2] <= 12) {
        if (x >= 0.46 * width && x < 0.54 * width) gap++;
        continue;
      }
      const last = runs.at(-1);
      if (last && x - last[1] <= 4) last[1] = x;
      else runs.push([x, x]);
    }
    const body = runs.filter(
      ([l, r]) => r - l >= 18 && (!rear || y >= 500 || (l < width / 2 && r > width / 2)),
    );
    const left = body[0]?.[0];
    const right = body.at(-1)?.[1];
    if (left === undefined || right === undefined)
      throw new Error(`No outline on ${name} at row ${y}`);
    return { y, left, span: right - left + 1, gap };
  };
  const band = (start: number, stop: number) =>
    Array.from({ length: (stop - start) / 5 }, (_, i) => scan(start + 5 * i));
  const waistY = band(140, 365).reduce((a, b) => (a.span <= b.span ? a : b)).y;
  // Approximate hip height from the waist-to-thigh split or the rear profile extremum.
  const split = rear ? band(720, 1450).find((row) => row.gap >= 10) : undefined;
  if (rear && !split) throw new Error(`No thigh split on ${name}`);
  const hipY = split
    ? waistY + Math.round(0.625 * (split.y - waistY))
    : band(550, 980).reduce((a, b) => (a.left <= b.left ? a : b)).y;
  const view = { yaw: rear ? Math.PI : Math.PI / 2, waistY, hipY, hipWidth: scan(hipY).span };
  const sample = (steps: number[]): BodyOutline => {
    // Omit rows where an arm touches the torso.
    const visible = steps.filter(
      (i) => !rear || !((shape === "bubble" && i <= 2 && i > 0) || (shape === "saggy" && i === 1)),
    );
    return {
      ...view,
      samples: visible.map((i) => {
        const y = Math.round(waistY + (i * (hipY - waistY)) / 4);
        return [y, scan(y).span] as const;
      }),
    };
  };
  return { fit: sample([0, 2, 6, 8]), check: sample([1, 3, 5, 7]) };
}

const engine = new Engine(shippedModel());
const person = specOf({ height: "168cm", weight: "60kg", build: "90-70-95" });
const mean = (errors: number[]) =>
  (errors.reduce((s, x) => s + Math.abs(x), 0) / errors.length).toFixed(2);
const before: number[] = [];
const after: number[] = [];
for (const shape of BUTT_SHAPES) {
  const spec = {
    ...person,
    intimate: { ...person.intimate, butt: { ...buttShapePreset(shape), shape } },
  };
  const views = [await trace(shape, true), await trace(shape, false)];
  const heldOut = views.map((v) => v.check);
  const training = views.map((v) => v.fit);
  const score = (body: Shape) => engine.outlineErrors(body, heldOut);
  const base = score(atOnce(engine.build(spec)));
  const fit = score(atOnce(engine.build(spec, undefined, training)));
  console.log(shape, mean(base), mean(fit));
  before.push(...base);
  after.push(...fit);
}
console.log(
  `${after.length} held-out widths, mean absolute error in px (baseline, fitted)`,
  mean(before),
  mean(after),
);

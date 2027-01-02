import type { Accessory } from "@ephemera/core";
import { type GroomedHair, GUIDE_POINTS, lockClearance } from "./groom.ts";
import { type BodyModel, clamp, smooth } from "./model.ts";
import { Head, SKULL } from "./scalp.ts";
import { add, cross, unit, type Vec } from "./vec.ts";

// Lean the crown forward, with the tips tucked just behind the ears.
// The arch and its pressure strip occupy the same plane.
const slope = 0.32;
const bandZ = (centre: Vec, item: Accessory) => centre[2] - 0.014 + item.offset * 0.001;

/** Rigid ornaments sit on the styled locks, with skin as the lower bound.
 * Work in the standing head frame, before the solver adds loose motion. */
export class Crown {
  readonly centre: Vec;
  private readonly skin: Float32Array;
  private readonly hair: GroomedHair | null;
  constructor(model: BodyModel, skin: Float32Array, hair: GroomedHair | null) {
    this.skin = skin;
    this.hair = hair;
    this.centre = new Head(model, skin).toBody(SKULL);
  }

  private support(origin: Vec, axis: Vec) {
    let best = 0;
    const project = (points: Float32Array, locks: boolean) => {
      for (let i = 0; i < points.length; i += 4) {
        const y = points[i + 1]! - origin[1];
        if (y < -0.07) continue;
        const x = points[i]! - origin[0],
          z = points[i + 2]! - origin[2];
        const d = x * axis[0] + y * axis[1] + z * axis[2];
        if (d < best - 0.012) continue;
        const r2 = x * x + y * y + z * z - d * d;
        // A rounded probe bridges sparse locks without catching a neighbouring knot.
        if (r2 < 0.0004) best = Math.max(best, d + (locks ? points[i + 3]! : 0) - 48 * r2);
      }
    };
    project(this.skin, false);
    if (this.hair) project(this.hair.locks, true);
    return best;
  }

  clip(side: number, item: Accessory) {
    const normal = unit([side, 0.36 + item.offset / 85, 0.65]);
    const across = unit(cross([0, 1, 0], normal)),
      up = cross(normal, across);
    const step = 0.012 * item.size;
    let dx = 0,
      dy = 0;
    const patch = [];
    for (const i of [-1, 0, 1])
      for (const j of [-1, 0, 1]) {
        const d = this.support(add(add(this.centre, across, i * step), up, j * step), normal);
        dx += (i * d) / 6;
        dy += (j * d) / 6;
        patch.push({ i, j, d });
      }
    // Fit a plane to the nine heights and lift it to the outer support.
    dx = clamp(dx, -step, step);
    dy = clamp(dy, -step, step);
    const height = Math.max(...patch.map(({ i, j, d }) => d - i * dx - j * dy));
    return {
      at: add(this.centre, normal, height - 0.0014),
      axis: unit(add(add(normal, across, -dx / step), up, -dy / step)),
    };
  }

  band(item: Accessory) {
    const centre: Vec = [this.centre[0], this.centre[1], bandZ(this.centre, item)];
    const samples = Array.from({ length: 29 }, (_, i) => {
      const t = (i / 28 - 0.5) * 3.19;
      const axis = unit([Math.sin(t), Math.cos(t), slope * Math.cos(t)]);
      return { axis, d: this.support(centre, axis) };
    });
    // A spring band spans little valleys and presses the high locks flat.
    let radius = samples.map((p) => p.d);
    for (let pass = 0; pass < 6; pass++)
      radius = radius.map((r, i) => (2 * r + (radius[i - 1] ?? r) + (radius[i + 1] ?? r)) / 4);
    return samples.map(({ axis }, i) => add(centre, axis, radius[i]! - 0.0015));
  }
}

/** Tighten a narrow strip under the band. Never deform the cached unadorned
 * cut or move its roots. The collision allowance belongs to the guide. */
export function underBand(hair: GroomedHair, centre: Vec, item: Accessory): GroomedHair {
  const { skull } = hair;
  const line = bandZ(centre, item);
  // Solver guides and visible locks have different sampling and a different
  // fourth component (packed clearance/mobility versus spread in metres).
  const press = (key: "spines" | "locks") => {
    const data = hair[key].slice();
    const guide = key === "spines";
    const points = guide ? GUIDE_POINTS : hair.points;
    for (let i = 0; i < data.length; i += 4) {
      if ((i / 4) % points === 0) continue;
      const x = data[i]!,
        y = data[i + 1]!,
        z = data[i + 2]!;
      const height = y - centre[1];
      if (height < -0.005) continue;
      const rise = slope * height;
      const weight = 1 - smooth(0.003, 0.011, Math.abs(z - line - rise) / item.size);
      if (weight <= 0) continue;
      const w = data[i + 3]!;
      const radius = Math.floor(w);
      const spread = w * (1 - 0.33 * weight);
      data[i + 3] = guide ? radius + (w - radius) * (1 - weight) : spread;
      const gap = guide ? radius * 0.0001 : lockClearance(spread);
      const depth = clamp(skull.read(x, y, z) - gap, 0, 0.003) * weight;
      const axis = unit([x - centre[0], height, rise]);
      data[i]! -= axis[0] * depth;
      data[i + 1]! -= axis[1] * depth;
      data[i + 2]! -= axis[2] * depth;
    }
    return data;
  };
  return { ...hair, spines: press("spines"), locks: press("locks") };
}

import { MAKEUP, type Makeup, makeupName, makeupSchema } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { type N, tsl } from "./nodes.ts";

const { uniform, float, exp, smoothstep, mix, vec3, abs, max, min } = tsl;
const channels = () => uniform(new THREE.Vector4());
const correction = {
  Neutral: [1, 1, 1],
  Peach: [1.12, 0.98, 0.89],
  Green: [0.89, 1.08, 0.98],
  Lavender: [1.03, 0.97, 1.16],
} as const;
const marks = {
  None: [0, 0, 0],
  "Left cheek": [38, 1572, 1.4],
  "Right cheek": [-38, 1572, 1.4],
  "Above lip": [-13, 1545, 1.15],
  "Beside eye": [44, 1593, 1.1],
} as const;
const lines = {
  Fine: [0.83, 0, 0],
  Defined: [1.45, 0, 0.13],
  Wing: [1.68, 1, 0.14],
  Smoky: [2.15, 0.28, 0.63],
} as const;

/** All finish channels stay per person. Updating them never touches the
 * identity atlas, the fitted lid points or the portrait coefficients. */
export class Cosmetics {
  readonly active = uniform(0);
  readonly mascara = channels();
  readonly freckles = uniform(0);
  readonly liner = channels();
  readonly shadow = channels();
  readonly blush = channels();
  readonly lipstick = channels();
  readonly paint = channels();
  private readonly foundation = channels();
  private readonly cheek = channels();
  private readonly shape = channels();
  private readonly lip = channels();
  private readonly mark = channels();

  set(value?: Makeup) {
    const m = value ?? MAKEUP.None;
    this.active.value = Number(makeupName(value) !== "None");
    this.freckles.value = m.freckles;
    for (const key of ["mascara", "liner", "shadow", "blush", "lipstick", "paint"] as const) {
      const tint = m[key];
      this[key].value.set(...tint.colour, tint.amount);
    }
    const [red, green, blue] = correction[m.correction];
    this.foundation.value.set(red, green, blue, m.coverage);
    const [width, wing, lower] = lines[m.line];
    this.shape.value.set(width, wing, lower, makeupSchema.shape.shade.options.indexOf(m.shade));
    const [x, y, size] = marks[m.mark];
    this.mark.value.set(x, y, size, makeupSchema.shape.motif.options.indexOf(m.motif));
    const matte = m.finish === "Matte" ? 0.14 : m.finish === "Luminous" ? -0.1 : 0;
    this.cheek.value.set(
      m.contour,
      m.highlight,
      makeupSchema.shape.placement.options.indexOf(m.placement),
      matte,
    );
    this.lip.value.set(
      m.gloss,
      m.lipFinish === "Stain" ? 0.52 : 1,
      { Matte: 0.62, Stain: 0.45, Satin: 0.35, Vinyl: 0.23 }[m.lipFinish],
      { Matte: 0.02, Stain: 0.08, Satin: 0.19, Vinyl: 0.55 }[m.lipFinish],
    );
  }

  /** Material coordinates move with the actual skin. All distances below
   * are template millimetres. Tears thin the pigment before covering it. */
  apply({
    r,
    mask,
    colour,
    lips,
    upper,
    lower,
    water,
    rough,
    coat,
    film,
  }: {
    r: N;
    mask: N;
    colour: N;
    lips: N;
    upper: N;
    lower: N;
    water: N;
    rough: N;
    coat: N;
    film: N;
  }) {
    const x = abs(r.x).mul(1000).toVar(),
      y = r.y.mul(1000).toVar();
    const square = (a: N) => a.mul(a);
    const oval = (u: N, v: N, w: number, h: number) =>
      exp(
        square(u.div(w))
          .add(square(v.div(h)))
          .negate(),
      );
    const face = mask.mul(water.mul(0.47).oneMinus()).toVar();
    const base = vec3(colour).toVar();
    const cover = this.foundation.w.mul(lips.oneMinus());
    const flat = base.dot(vec3(0.26, 0.59, 0.15)).mul(vec3(1.34, 0.91, 0.79));
    const painted = mix(base, mix(base, flat, 0.37).mul(this.foundation.xyz), cover).toVar();
    const layer = (tint: N, area: N) =>
      painted.assign(mix(painted, tint.xyz, area.mul(tint.w).clamp()));
    // A diagonal cheek hollow and the lit ridge immediately above it.
    const cheekY = y.sub(1574).sub(x.sub(35).mul(0.42)).toVar();
    const hollow = oval(x.sub(46), cheekY.add(13), 22, 7);
    const ridge = oval(x.sub(40), cheekY.sub(6), 18, 4.7);
    const light = ridge.add(oval(x, y.sub(1581), 3.7, 14).mul(0.65)).mul(this.cheek.y);
    const apples = oval(x.sub(35), y.sub(1571), 17, 10);
    const blush = this.cheek.z
      .lessThan(0.5)
      .select(
        apples,
        this.cheek.z
          .lessThan(1.5)
          .select(oval(x.sub(43), cheekY, 18, 8), oval(x.sub(21), y.sub(1576), 30, 8)),
      );
    painted.mulAssign(hollow.mul(this.cheek.x).mul(-0.4).add(1));
    layer(this.blush, blush.mul(0.75));
    painted.addAssign(light.mul(vec3(0.15, 0.12, 0.09)));

    const outer = x.sub(44);
    const eyelid = y.sub(1607).sub(outer.mul(0.12));
    const wash = oval(x.sub(34), eyelid.sub(1), 15, 7);
    const shadow = this.shape.w.lessThan(0.5).select(
      wash,
      this.shape.w.lessThan(1.5).select(
        oval(x.sub(34), eyelid.sub(4), 14, 3.8),
        wash.mul(
          smoothstep(0, 8, abs(x.sub(32)))
            .mul(0.8)
            .add(0.2),
        ),
      ),
    );
    layer(this.shadow, shadow.mul(0.83));
    const wing = smoothstep(-3, 1, outer)
      .mul(smoothstep(11, 2, outer))
      .mul(smoothstep(2.2, 0.35, abs(y.sub(1603).sub(outer.mul(0.49)))))
      .mul(this.shape.y);
    const tight = upper.max(0).pow(float(1).div(this.shape.x.mul(this.shape.x)));
    layer(this.liner, max(wing, max(tight, lower.mul(this.shape.z))));
    layer(this.lipstick, lips.mul(this.lip.y).mul(0.96));

    const markD = square(r.x.mul(1000).sub(this.mark.x)).add(square(y.sub(this.mark.y)));
    const spot = smoothstep(square(this.mark.z).add(0.7), square(this.mark.z).mul(0.54), markD).mul(
      smoothstep(0, 0.5, this.mark.z),
    );
    painted.mulAssign(spot.mul(-0.86).add(1));
    const stripe = cheekY.add(2);
    const strokes = smoothstep(2.4, 1.5, min(abs(stripe), abs(stripe.add(7))))
      .mul(smoothstep(21, 25, x))
      .mul(smoothstep(57, 53, x));
    const visor = smoothstep(18, 14, abs(y.sub(1602).sub(outer.mul(0.06))))
      .mul(smoothstep(66, 60, x))
      .mul(smoothstep(0.5, 0.95, oval(x.sub(32), y.sub(1602), 19, 9)).oneMinus());
    const u = abs(r.x.mul(1000).sub(41)).div(6),
      v = y.sub(1577).div(6);
    const heart = smoothstep(0.7, 0.49, square(u).add(square(v.sub(u.sqrt().mul(0.77)))));
    layer(
      this.paint,
      this.mark.w.lessThan(0.5).select(strokes, this.mark.w.lessThan(1.5).select(visor, heart)),
    );
    colour.assign(mix(base, painted, face));

    const lipMask = face.mul(lips).toVar();
    const pigment = lipMask.mul(this.lipstick.w);
    const gloss = lipMask.mul(this.lip.x);
    rough.assign(
      mix(rough.add(cover.mul(this.cheek.w).sub(light.mul(0.14)).mul(face)), this.lip.z, pigment),
    );
    rough.assign(mix(rough, 0.19, gloss));
    coat.assign(
      mix(coat, this.lip.w, pigment).add(light.mul(0.25).mul(face)).add(gloss.mul(0.72)).clamp(),
    );
    film.assign(mix(film, 0.085, gloss));
  }
}

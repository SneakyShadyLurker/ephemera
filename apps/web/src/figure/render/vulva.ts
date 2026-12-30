import type { FigureSpec, FigureState } from "@ephemera/core";
import * as THREE from "three/webgpu";
import { type BodyModel, clamp, mix, smooth } from "../body/model.ts";
import { LABIA, section } from "../body/sections.ts";
import { PelvicTissue } from "../sim/pelvic.ts";
import { evalSpine, measureFemalePelvis, type PelvisRig } from "./anatomy.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";

/**
 * One sheet, from the crown of one outer fold to the other. The inner
 * margins actually turn back on themselves. The centre of the sheet runs
 * down the canal and back out, with no free boundary at the entrance.
 * Dimensions within a section are millimetres on a 168 cm body.
 */
const ROWS = 352;
// Column counts along one half-section. Every join lies on an even
// column so the stride-two caster retains the edges of the grooves.
const FLOOR = 28;
const FILLET = 4;
const WALL = 26;
const MARGIN = 12;
const SULCUS = 8;
const CUSHION = 20;
const DOME = 12;
const FLANK = 6;
const SKIRT = 2;
const ROOT = FLOOR + FILLET;
const LIP = ROOT + WALL;
const RETURN = LIP + MARGIN + WALL;
const OUTER = RETURN + SULCUS;
const SHOULDER = OUTER + CUSHION;
const CROWN = SHOULDER + DOME;
const JOIN = CROWN + FLANK;
const HALF = JOIN + SKIRT;
const STRIDE = HALF * 2 + 1;
// Displacement along (0, -1, SLOPE) leaves z + SLOPE * y unchanged. This
// gives the body, the sculpt and the aperture a common longitudinal chart.
const SLOPE = 0.42;
const sq = (v: number) => v * v;
const bell = (v: number) => Math.exp(-sq(v));

/** The skin and the attachment share the exact same moving frame and outer
 * shoulder. Each row gives the transverse slope, fitted y and z, and half width. */
export interface VulvaBed {
  rows: THREE.StorageBufferAttribute;
  mount: Uniform<THREE.Matrix4>;
  /** Rest midline, body scale and aperture half-width on the template. */
  chart: Uniform<THREE.Vector3>;
}

export function vulvaBed(matrix: THREE.Matrix4): VulvaBed {
  return {
    rows: new THREE.StorageBufferAttribute(new Float32Array(4 * (ROWS + 1)), 4),
    mount: tsl.uniform(matrix),
    chart: tsl.uniform(new THREE.Vector3(0, 1, 0)),
  };
}

/** Let the fine body skin roll under both margins of the sculpture. Work
 * from the rest chart so motion never slides a vertex across the seam. */
export function joinVulva(bed: VulvaBed, r: N, displaced: N, bare: N): void {
  const { abs, float, If, mix, smoothstep, storage, uint, vec3, vec4 } = tsl;
  const x = r.x.mul(bed.chart.y);
  If(
    bare
      .greaterThan(0)
      .and(abs(r.x).lessThan(0.055))
      .and(r.y.greaterThan(0.734))
      .and(r.y.lessThan(0.91))
      .and(r.z.greaterThan(0.008))
      .and(r.z.lessThan(0.17)),
    () => {
      // At the two end landmarks the template projects to 145 and 33 mm.
      const t = float(0.145)
        .sub(r.z.add(r.y.sub(0.77).mul(SLOPE)))
        .div(0.112)
        .toVar();
      const u = t.mul(ROWS);
      const i = uint(u.clamp(0, ROWS - 1));
      const data = storage(bed.rows, "vec4").toReadOnly();
      const row = mix(data.element(i), data.element(i.add(uint(1))), u.sub(float(i))).toVar();
      const edge = abs(x).sub(row.w);
      // During flexion the abdomen can travel over two centimetres relative to
      // the pelvic frame. Carry the first tangent up the mons so the skin
      // has enough length to ease into that frame without folding back.
      const apron = mix(bed.chart.y.mul(0.047), 0.015, smoothstep(0.025, 0.48, t));
      const support = smoothstep(-0.465, 0.199, t)
        .mul(smoothstep(1.094, 0.923, t))
        .mul(smoothstep(0.738, 0.762, r.y))
        .mul(smoothstep(0.91, 0.89, r.y))
        .mul(smoothstep(mix(apron, 0.011, smoothstep(0.22, 0.85, t)), 0.001, edge));
      const d = edge.max(-0.0012);
      // Turn the backing more tightly under the fold than on the exposed
      // side. Both arcs meet on the same tangent, even at the narrow ends.
      const fall = d.mul(row.x).div(d.mul(190).max(d.mul(-800)).add(1));
      // Sink the backing only under raised folds. An unrelated axial
      // fade can put a pinhole in the mons beyond the end of the cleft.
      const bedWidth = row.w.mul(mix(0.34, 1, smoothstep(0, 0.38, row.x)));
      // Ease across the centre so the narrowing support never cuts a V into the mons.
      const distance = x
        .mul(x)
        .add(0.0007 ** 2)
        .sqrt()
        .sub(0.0007);
      const tuck = smoothstep(-0.00115, -0.00505, distance.sub(bedWidth))
        .mul(row.x)
        .mul(0.042)
        .mul(bed.chart.y)
        .add(fall);
      const target = vec3(x.add(bed.chart.x), row.y.add(tuck), row.z.sub(tuck.mul(SLOPE)));
      // Slide skin into register along the mound first. Taking its full
      // depth from the pelvic frame too early would pull a long groove up
      // the abdomen as it bends toward the thighs.
      const delta = bed.mount.mul(vec4(target, 1)).xyz.sub(displaced).toVar();
      const depth = bed.mount.mul(vec4(0, -1, SLOPE, 0)).xyz.toVar();
      const lift = delta.dot(depth).div(depth.dot(depth));
      const follow = smoothstep(0.212, -0.23, t).mul(0.86);
      displaced.addAssign(delta.sub(depth.mul(lift.mul(follow))).mul(support));
    },
  );
}

function grid(position: THREE.BufferAttribute, step: number): THREE.BufferGeometry {
  const index = new Uint32Array((6 * ROWS * (STRIDE - 1)) / (step * step));
  let i = 0;
  for (let row = 0; row < ROWS; row += step) {
    for (let col = 0; col < STRIDE - 1; col += step) {
      const a = row * STRIDE + col;
      const b = a + step * STRIDE;
      index[i++] = a;
      index[i++] = b;
      index[i++] = b + step;
      index[i++] = a;
      index[i++] = b + step;
      index[i++] = a + step;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  geo.setAttribute("position", position);
  return geo;
}

/** Use centred tangents to avoid a diagonal bias across the thin curved margins. */
function gridNormals(position: THREE.BufferAttribute, normal: THREE.BufferAttribute): void {
  const along = new THREE.Vector3();
  const across = new THREE.Vector3();
  const start = new THREE.Vector3();
  for (let row = 0; row <= ROWS; row++) {
    for (let col = 0; col < STRIDE; col++) {
      // The buried skirt closes the join. Keep its steep descent out
      // of the shading by extending the last exposed tangent over it.
      const c = clamp(col, SKIRT, STRIDE - 1 - SKIRT);
      const i = row * STRIDE + c;
      along
        .fromBufferAttribute(position, row === ROWS ? i : i + STRIDE)
        .sub(start.fromBufferAttribute(position, row === 0 ? i : i - STRIDE));
      across
        .fromBufferAttribute(position, c === STRIDE - 1 - SKIRT ? i : i + 1)
        .sub(start.fromBufferAttribute(position, c === SKIRT ? i : i - 1));
      along.cross(across).normalize();
      normal.setXYZ(row * STRIDE + col, along.x, along.y, along.z);
    }
  }
  normal.needsUpdate = true;
}

export function createClayVulva(
  model: BodyModel,
  skin: Float32Array,
  spec: FigureSpec,
  initial: FigureState,
  material: THREE.Material,
  bed: VulvaBed,
): PelvisRig {
  const { spine, spineU, spineT, midX, clearance, bodyScale, phase, thighHalf } =
    measureFemalePelvis(model, skin, spec, true);
  const mm = bodyScale * 0.001;
  const v = spec.intimate.vulva;
  const profile = LABIA[v.shape];
  const point = (t: number) => evalSpine(spine, spineU, spineT, t).p;
  const pos = new THREE.BufferAttribute(new Float32Array(3 * STRIDE * (ROWS + 1)), 3);
  const geometry = grid(pos, 1);
  const normal = new THREE.BufferAttribute(new Float32Array(3 * pos.count), 3);
  geometry.setAttribute("normal", normal);
  const opening = new THREE.Matrix4();
  const length = 0.875 + (v.cleftLength - 1) * 0.52;
  const middle = 0.569;
  const rim = point(middle + 0.18 * length);
  const margin = Math.min(1, thighHalf / (mm * 15));
  const tissue = new PelvicTissue(
    new THREE.Vector3(...rim),
    clearance,
    bodyScale,
    v.majoraFullness,
    v.minoraThickness,
  );

  function update(state: FigureState): void {
    const cold = state === "cold" ? 1 : 0;
    const swelling = state === "aroused" ? 1 : state === "semi" ? 0.48 : 0;
    const spread = (v.majoraSpread - 0.55) / 0.9;
    const glans = v.clitorisScale * (1 + 0.14 * swelling - 0.05 * cold);
    const width = (1.55 + 1.65 * spread + 0.65 * swelling - 0.16 * cold) * margin;
    const reach = 9.5 * length * (1 + 0.12 * swelling);
    // Keep the original skin behind the entrance out of both visibility
    // and shadow passes. Leave an overlap behind the continuous lining.
    const rx = mm * (width + 0.55);
    const rz = mm * (reach + 0.6);
    // In a deep bend an inner thigh can enter the opening's projection.
    // Only the pinned strip behind the lining should ever be cut away.
    bed.chart.value.set(midX, bodyScale, rx / bodyScale);
    const guard = mm * 36;
    opening.set(
      1 / rx,
      0,
      0,
      -midX / rx,
      0,
      1 / guard,
      0,
      -rim[1] / guard,
      0,
      SLOPE / rz,
      1 / rz,
      -(rim[2] + SLOPE * rim[1]) / rz,
      0,
      0,
      0,
      1,
    );
    const cap = 0.284 + 0.055 * v.hoodCoverage - 0.009 * swelling;
    const tucked = clamp((1.45 - v.minoraScale) * (1 - spread) * 1.5, 0, 1);
    const [, capY, capZ] = point(middle + (cap - 0.5) * length);
    for (let row = 0; row <= ROWS; row++) {
      const t = row / ROWS;
      const [, y, z] = point(t);
      const q = (z - rim[2] + SLOPE * (y - rim[1])) / mm;
      const s = 0.5 + (t - middle) / length;
      const depthFade = smooth(0.102, 0.355, s) * smooth(0.917, 0.756, s);
      const cleft = depthFade * mix(0.32, 1, smooth(0, 0.43, depthFade));
      const taper = 0.084 + 0.916 * smooth(0.136, 0.482, t) * smooth(1, 0.726, t);
      const mons = 4.65 * v.monsFullness * bell((t + 0.034) / 0.234);
      const outer =
        8.7 *
        v.majoraFullness *
        (1 + 0.055 * swelling) *
        smooth(0.102, 0.405, t) *
        smooth(0.935, 0.579, t);
      const crest = mons + outer + 0.2;
      const foot = -4.85 - 0.84 * tucked + 1.18 * bell((s - 0.86) / 0.058);
      const part = section(profile.parting, (s - 0.08) / 0.847);
      const edge = (capZ - z + SLOPE * (capY - y)) / (mm * glans);
      const hood = bell((s - (cap - 0.039)) / 0.089);
      const cover =
        (8.35 - 1.14 * tucked) * glans * smooth(0.12, cap - 0.009, s) * smooth(4.65, -1.35, edge);
      // The upper limbs of the two folds join over the glans, while
      // their posterior ends trace a much narrower V to the fourchette.
      const lift = 0.86 * cover;
      const split = smooth(0.179, 0.498 - 0.096 * part, s) * smooth(0.897, 0.74, s);
      const throat = 0.226 + 0.774 * split * (0.645 + 0.355 * part);
      const root =
        margin *
        (2.04 +
          1.66 * spread +
          0.84 * part +
          0.54 * swelling +
          hood * (0.91 * glans - 1.2 * spread));
      const rootWidth = 2.04 * v.minoraThickness * margin;
      const gap = 0.72 + 0.38 * spread;
      const start = root + rootWidth + gap;
      const separation = 0.16 + (4.59 + 2.25 * spread) * part + 0.83 * swelling;
      const depth = crest - foot;
      const span =
        margin *
        (14.2 + 1.35 * spread + 3.2 * (v.majoraFullness - 0.94) - 4.6 * smooth(0.32, 0.955, t));
      const w = Math.max(span, start + 2.35, separation + 2.35);
      const shoulderWidth = Math.min(4.4, (w - Math.max(start, separation)) * 0.58);
      const summit = w - shoulderWidth;
      const slope = 0.69 * (0.82 + 0.18 * v.majoraFullness);
      const shoulderY = crest - 0.5 * slope * shoulderWidth * taper * cleft;
      bed.rows.setXYZW(
        row,
        slope * cleft,
        y - mm * shoulderY,
        z + mm * shoulderY * SLOPE,
        w * mm * taper,
      );
      const center = row * STRIDE + HALF;
      // Bury the sheet where the two sides meet.
      const bury =
        14 * (1 - smooth(0, 0.209, t) * smooth(1, 0.927, t)) +
        0.125 * (1 - smooth(0, 0.115, cleft));
      const unfold = smooth(0.045, 0.52, cleft);
      const detail = smooth(0.078, 0.5, cleft);
      const put = (column: number, x: number, h: number, slide = 0) => {
        const c = Math.abs(column);
        const offset = Math.max(0, c - JOIN);
        // Both margins and the hood converge through a single rounded
        // crease. Unroll the walls together before that crease fades out.
        const round = smooth(SHOULDER, CROWN, c);
        const lateral = mix(throat, 1, round);
        let dx = x * lateral;
        if (c < CROWN && unfold < 1) {
          const u = c / CROWN;
          dx = mix(Math.sign(column) * u * summit * mix(0.4, 1, round), dx, unfold);
        }
        if (c < CROWN && detail < 1) {
          const hollow = Math.max(0, 1 - sq(dx / (summit * 0.56)));
          h = mix(crest - 0.32 * depth * hollow * hollow, h, detail);
        }
        dx *= taper;
        const height = mm * (mix(crest - 0.17 * sq(offset), h, cleft) + 0.016 - bury);
        pos.setXYZ(
          center + column,
          midX + mm * dx,
          y - height,
          z + SLOPE * height + mm * slide * cleft,
        );
      };

      // The vestibule lies between the two inner roots. Use a smaller
      // recess with its own rim anterior to the much deeper introitus.
      const fillet = 0.34;
      const longitudinal = q / reach;
      const arch = 1 + 0.24 * longitudinal + 0.12 * bell((longitudinal - 0.3) / 0.3);
      const divergence = 1.04 + 1.7 * smooth(0.394, 0.635, s);
      for (let col = -FLOOR; col <= FLOOR; col++) {
        const a = col / FLOOR;
        const x = (root - fillet) * a;
        const inside = sq(1 - a * a);
        const r = Math.sqrt(sq((x / width) * arch) + sq(longitudinal));
        // Ease the long walls to a rounded blind end. Flattening the
        // bottom in one triangle makes the normals there flip sides.
        const deep = smooth(0.827, 0.082, r);
        const canal =
          56 * deep * deep * (3 - 2 * deep) +
          13 * sq(smooth(1.31, 0.385, r)) * smooth(1, 0.8, Math.abs(a));
        // A short slit on the urethral ridge, with a low posterior lip.
        // The paired ridges diverge around the entrance below it.
        const meatus =
          0.62 * bell(x / 1.28) * bell((s - 0.552) / 0.018) -
          1.77 * bell(x / 0.53) * bell((s - 0.53) / 0.018);
        const rimRoll = (0.46 - 0.22 * longitudinal) * bell((r - 1.22) / 0.39);
        const ridge =
          1.35 * bell(x / 2.38) * bell((s - 0.5) / 0.126) +
          1.31 *
            (bell((x - divergence) / 0.98) + bell((x + divergence) / 0.98)) *
            bell((s - 0.466) / 0.155);
        // Roll the hood forward, then back under its free margin. The
        // change in longitudinal direction gives it a real underside.
        const slide = -2.67 * bell(edge / 1.42) * glans * sq(1 - sq(a * a));
        const dome = Math.sqrt(sq(x / (3.53 * glans)) + sq((s - 0.384) / (0.041 * glans)));
        const tip = (6.44 - 1.23 * tucked) * glans * bell(dome / 0.97) * smooth(1.52, 5.68, edge);
        const h = foot + lift - canal + inside * (rimRoll + meatus + ridge + cover - lift + tip);
        put(col, x, h, slide);
      }

      for (const side of [-1, 1]) {
        const skew = side * v.asymmetry;
        const u = (s - 0.203) / (0.681 + skew * 0.07);
        const peak = clamp(v.minoraPeak + 0.19 * skew, 0.2, 0.8);
        const lobe = section(
          profile.margin,
          u < peak ? (0.5 * u) / peak : 0.5 + (0.5 * (u - peak)) / (1 - peak),
        );
        const theta = 2 * Math.PI * u + 0.035 * Math.sin(2 * Math.PI * u + phase);
        const wave =
          v.minoraRuffle *
          (0.74 * Math.sin(3.2 * theta + side * phase) +
            0.26 * Math.sin(6.7 * theta - side * 0.73 * phase));
        const reach =
          1.66 +
          2.56 * hood +
          lobe *
            v.minoraScale *
            (10.32 + 0.83 * wave + 1.35 * swelling - 0.63 * cold) *
            (1 + 0.86 * skew) *
            (1 - 0.22 * tucked);
        const height = 0.5 * (lift + 0.84 + reach + Math.sqrt(sq(lift + 0.84 - reach) + 0.35));
        const radius =
          (0.49 + 0.48 * lobe) * v.minoraThickness * (1 + 0.14 * swelling + 0.11 * wave);
        const exposed =
          margin *
          Math.max(
            0.23,
            0.41 +
              (1.85 * spread +
                6.85 * sq(v.minoraFlare) +
                0.55 * swelling +
                1.1 * wave +
                2.63 * skew) *
                lobe +
              0.72 * hood,
          );
        // A wide free edge can flare beyond the outer cushion only
        // after clearing its summit. Leave the groove open below it.
        const short = smooth(10, 4, height) * smooth(0.76, 1.24, glans);
        const target = mix(
          root * 0.93,
          exposed,
          smooth(0.356 + 0.077 * short, 0.493 + 0.074 * short, s),
        );
        const inner = Math.min(target, summit - gap - Math.max(rootWidth, radius * 2) - 0.95);
        const tipX = mix(inner, target, smooth(depth, depth + 3.5, height));
        const wall = (f: number) =>
          mix(root, inner, smooth(0.29 * v.minoraFlare, 1, f)) +
          (tipX - inner) * smooth(depth, Math.max(height, depth + 0.2), f * height) +
          margin * (0.18 + 0.36 * wave) * lobe * Math.sin(Math.PI * f);
        const thickness = (f: number) => mix(rootWidth, radius * 2, smooth(0, 1, f));
        const vertex = (col: number, x: number, h: number) => put(side * col, side * x, h);
        // Inner and outer walls share a curved centreline. Fit the free
        // margin with a half round, independent of the height of the fold.
        for (let i = 1; i <= FILLET; i++) {
          const a = (Math.PI * 0.5 * i) / FILLET;
          vertex(
            FLOOR + i,
            root - fillet * (1 - Math.sin(a)),
            foot + lift + fillet * (1 - Math.cos(a)),
          );
        }
        for (let i = 0; i <= WALL; i++) {
          const f = i / WALL;
          const x = wall(f);
          const h = foot + f * height;
          if (i > 0) vertex(ROOT + i, x, h + (lift + fillet) * (1 - f));
          vertex(RETURN - i, x + thickness(f), h);
        }
        for (let i = 1; i < MARGIN; i++) {
          const angle = (Math.PI * i) / MARGIN;
          vertex(
            LIP + i,
            tipX + radius * (1 - Math.cos(angle)),
            foot + height + radius * Math.sin(angle),
          );
        }
        // A narrow rounded sulcus turns outward into each outer cushion.
        // Hold the medial wall clear of the inner fold at the same height.
        for (let i = 1; i < SULCUS; i++) {
          const angle = (Math.PI * i) / SULCUS;
          vertex(
            RETURN + i,
            root + rootWidth + 0.5 * gap * (1 - Math.cos(angle)),
            foot - 0.7 * Math.sin(angle),
          );
        }
        const roof = Math.max(
          height + radius,
          (8.48 - 1.14 * tucked) *
            glans *
            smooth(0.115, cap - 0.05, s) *
            smooth(0.462, cap + 0.05, s),
        );
        const innerWall = (f: number) => {
          const h = f * depth;
          const level = clamp(h / height, 0, 1);
          const bound = wall(level) + thickness(level) + gap;
          const free = smooth(roof - 0.11, roof + 2.52, h);
          const desired = mix(start, separation, smooth(0, 0.86, f));
          const outside =
            0.5 * (desired + bound + Math.sqrt(sq(desired - bound) + 0.11 * smooth(0, 0.25, f)));
          return mix(outside, desired, free);
        };
        // Finish on a horizontal tangent to the shared crown. Bury the
        // last 0.85 mm under the surrounding skin to close the join.
        const shoulder = 0.685 + 0.058 * tucked;
        for (let i = 0; i <= CUSHION; i++) {
          const f = (shoulder * i) / CUSHION;
          vertex(OUTER + i, innerWall(f), foot + f * depth);
        }
        for (let i = 1; i <= DOME; i++) {
          const a = (Math.PI * 0.5 * i) / DOME;
          const f = shoulder + (1 - shoulder) * Math.sin(a);
          vertex(SHOULDER + i, mix(innerWall(f), summit, 1 - Math.cos(a)), foot + depth * f);
        }
        for (let i = 1; i <= FLANK; i++) {
          const d = i / FLANK;
          vertex(
            CROWN + i,
            summit + d * shoulderWidth,
            crest - 0.5 * slope * shoulderWidth * taper * d * d,
          );
        }
        for (let i = 1; i <= SKIRT; i++) {
          const d = i * 0.43;
          vertex(JOIN + i, w + d, crest - slope * taper * (0.5 * shoulderWidth + d) - 0.3 * d * d);
        }
      }
    }
    bed.rows.needsUpdate = true;
    pos.needsUpdate = true;
    gridNormals(pos, normal);
  }

  update(initial);
  const shown = new THREE.Mesh(geometry, material);
  shown.receiveShadow = true;
  shown.frustumCulled = false;
  const caster = new THREE.Mesh(grid(pos, 2), new THREE.MeshBasicNodeMaterial());
  caster.castShadow = true;
  caster.frustumCulled = false;
  return { shown, caster, tissue, opening, update };
}

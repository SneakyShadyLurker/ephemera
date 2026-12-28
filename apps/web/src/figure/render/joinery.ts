import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import * as THREE from "three/webgpu";
import { random } from "../body/face.ts";
import { type Finish, SWATCH } from "./finishes.ts";

export type Point = [number, number, number];
export type Paint = number | { colour: number; finish?: Finish; roughness?: number };
const VERTICAL = new THREE.Vector3(0, 1, 0);

/** Build in metres in the local frame of each piece. Only the combined buffers reach the renderer. */
export class Joinery {
  readonly next = random(1025);
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly uv: number[] = [];
  private readonly stain: number[] = [];
  private readonly indices: number[] = [];
  private frame: THREE.Matrix4;

  footprint?: (shape: THREE.BufferGeometry) => void;

  constructor(turn = 0) {
    this.frame = new THREE.Matrix4().makeRotationY(turn);
  }

  at(origin: Point, turn: number, build: () => void): void {
    const saved = this.frame;
    this.frame = saved
      .clone()
      .multiply(new THREE.Matrix4().makeRotationY(turn).setPosition(...origin));
    build();
    this.frame = saved;
  }

  add(shape: THREE.BufferGeometry, paint: Paint, at: Point, tilt?: Point): void {
    const {
      colour,
      finish = "linen",
      roughness = 0.84,
    } = typeof paint === "number" ? { colour: paint } : paint;
    const [u, v] = SWATCH[finish];
    const side = finish === "wool" ? 2 : 1;
    const tint = new THREE.Color(colour);
    if (tilt)
      shape.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...tilt)));
    shape.translate(...at).applyMatrix4(this.frame);
    this.footprint?.(shape);
    const start = this.positions.length / 3;
    const coords = shape.getAttribute("uv");
    const point = shape.getAttribute("position");
    const normal = shape.getAttribute("normal");
    const reverse = finish === "walnut" && this.next() < 0.5;
    for (let i = 0; i < point.count; i++) {
      this.positions.push(point.getX(i), point.getY(i), point.getZ(i));
      this.normals.push(normal.getX(i), normal.getY(i), normal.getZ(i));
      const s = reverse ? 1 - coords.getX(i) : coords.getX(i);
      this.uv.push(
        (u + 0.01 + s * (side - 0.02)) / 4,
        1 - (v + 0.01 + (1 - coords.getY(i)) * (side - 0.02)) / 2,
      );
      this.stain.push(tint.r, tint.g, tint.b, roughness);
    }
    const index = shape.index;
    for (let i = 0; i < (index?.count ?? point.count); i++)
      this.indices.push(start + (index ? index.getX(i) : i));
    shape.dispose();
  }

  box(paint: Paint, at: Point, size: Point, radius = 0, tilt?: Point): void {
    const shape =
      radius > 0
        ? new RoundedBoxGeometry(...size, radius < 0.025 ? 1 : 2, radius)
        : new THREE.BoxGeometry(...size);
    this.add(shape, paint, at, tilt);
  }

  /** A turned profile, going up the outside and back down the inside. */
  turn(paint: Paint, at: Point, profile: [number, number][], tilt?: Point): void {
    this.add(
      new THREE.LatheGeometry(
        profile.map(([r, y]) => new THREE.Vector2(r, y)),
        32,
      ),
      paint,
      at,
      tilt,
    );
  }

  post(paint: Paint, from: Point, to: Point, bottom: number, top = bottom, facets = 12): void {
    const a = new THREE.Vector3(...from);
    const b = new THREE.Vector3(...to);
    const rod = new THREE.CylinderGeometry(top, bottom, a.distanceTo(b), facets);
    rod.applyQuaternion(
      new THREE.Quaternion().setFromUnitVectors(VERTICAL, b.clone().sub(a).normalize()),
    );
    this.add(rod, paint, a.lerp(b, 0.5).toArray());
  }

  geometry(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setIndex(this.indices);
    geo.setAttribute("position", new THREE.Float32BufferAttribute(this.positions, 3));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(this.normals, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    geo.setAttribute("stain", new THREE.Float32BufferAttribute(this.stain, 4));
    return geo;
  }
}

import type { FigureSpec } from "@ephemera/core";
import * as THREE from "three/webgpu";
import type { Lashes } from "../body/brows.ts";
import { random } from "../body/face.ts";
import { groom, growBeard, growPubic, type Strands } from "../body/groom.ts";
import type { BodyModel } from "../body/model.ts";
import type { Work } from "../body/work.ts";
import type { Engine, Shape } from "../sim/engine.ts";
import { malePelvisMeshes } from "./anatomy.ts";
import { browMesh, eyeMesh } from "./face.ts";
import { bareFeetMeshes } from "./feet.ts";
import { type N, tsl, type Uniform } from "./nodes.ts";
import { attachedSkinMaterial, type Look, type Scans, skinMaterial } from "./skin.ts";
import { hairMeshes } from "./strands.ts";
import { Surface, type Weave } from "./surface.ts";

const { storage, uniform, vertexIndex } = tsl;

/** What casts shadows stands on a layer of its own. */
export const CASTERS = 1;

const vector = (rgb: readonly [number, number, number]) => new THREE.Vector3(...rgb);

/** A person as calculated, before anything reaches the graphics chip. */
export interface Build {
  spec: FigureSpec;
  shape: Shape;
  hair: Strands | null;
  beard: Strands | null;
  pubic: Strands | null;
}

export function* buildFigure(engine: Engine, spec: FigureSpec): Work<Build> {
  const shape = yield* engine.build(spec);
  const { model } = engine;
  return {
    spec,
    shape,
    hair: yield* groom(model, shape.skin, spec.hair, spec.seed),
    beard: yield* growBeard(model, shape.skin, spec.beard, spec.seed),
    pubic: yield* growPubic(model, shape.skin, spec.pubic, spec.male, spec.seed),
  };
}

/** Someone standing in the studio. */
export class Figure {
  readonly group = new THREE.Group();
  readonly shape: Shape;
  readonly spec: FigureSpec;
  private readonly look: Look;
  private readonly surface: Surface;
  private readonly bareOnly: THREE.Mesh[] = [];

  constructor(
    { spec, shape, hair, beard, pubic }: Build,
    shared: {
      renderer: THREE.WebGPURenderer;
      model: BodyModel;
      weave: Weave;
      scans: Scans;
      lashes: Lashes;
      pixel: Uniform<number>;
      clothed: boolean;
    },
  ) {
    const { renderer, model, weave, scans, lashes, pixel, clothed } = shared;
    this.shape = shape;
    this.spec = spec;
    const root = uniform(vector(spec.hair.root));
    // Body/pubic hair is naturally darker and greys much later than scalp hair.
    const pubicTint = uniform(vector(spec.hair.root).multiplyScalar(0.52).clampScalar(0.004, 0.14));
    const next = random(spec.seed);
    const seed = uniform(new THREE.Vector3(next() * 23, next() * 23, next() * 23));
    const look: Look = {
      female: uniform(1 - spec.male),
      age: uniform(Math.min(1, Math.max(0, (spec.age - 20) / 60))),
      topped: uniform(spec.male > 0.75 ? 0 : 1),
      clothed: uniform(clothed ? 1 : 0),
      nipple: uniform(new THREE.Vector2(shape.nipple[0], shape.nipple[1])),
      areolaRadius: uniform(shape.areolaRadius),
      bust: uniform(shape.bust),
      tone: uniform(spec.skin.tone),
      freckles: uniform(spec.skin.freckles),
      tint: uniform(vector(spec.skin.tint ?? [1, 1, 1])),
      tinted: uniform(spec.skin.tint === null ? 0 : 1),
      hair: root,
      scalp: uniform(hair === null ? 0 : 1),
      stubble: uniform(spec.beard === "stubble" ? 1 : spec.beard === "none" ? 0.05 : 0.45),
      pubicDensity: uniform(spec.pubic === "none" ? 0 : spec.pubic === "trimmed" ? 0.55 : 1),
      seed,
    };
    this.look = look;
    const surface = new Surface(renderer, weave, model, shape, look, clothed);
    this.surface = surface;
    const skin = new THREE.Mesh(weave.fine, skinMaterial(weave, surface, look, scans));
    skin.receiveShadow = true;
    skin.frustumCulled = false;
    const dark = new THREE.MeshBasicNodeMaterial();
    (dark as unknown as Record<string, N>).positionNode = storage(surface.coarse, "vec4")
      .toReadOnly()
      .element(vertexIndex).xyz;
    const casters: THREE.Mesh[] = [new THREE.Mesh(weave.caster, dark)];
    this.group.add(
      skin,
      eyeMesh(
        model,
        shape.skin,
        {
          inner: uniform(vector(spec.eyes.inner)),
          outer: uniform(vector(spec.eyes.outer)),
        },
        scans.iris,
      ),
      browMesh(lashes, shape.skin, root),
    );

    const addBare = (pair: { shown: THREE.Mesh; caster: THREE.Mesh }) => {
      pair.shown.visible = !clothed;
      pair.caster.visible = !clothed;
      this.group.add(pair.shown);
      casters.push(pair.caster);
      this.bareOnly.push(pair.shown, pair.caster);
    };

    // High-poly bare 5-toe feet (swaps cleanly to ribbed socks in Clothed mode).
    addBare(bareFeetMeshes(model, shape.skin, attachedSkinMaterial(look, scans, "foot")));

    // High-poly male external pelvic anatomy (visible in Bare mode).
    if (spec.male > 0.5) {
      addBare(
        malePelvisMeshes(model, shape.skin, spec, attachedSkinMaterial(look, scans, "pelvis")),
      );
    }

    // Marschner strand-based pubic hair (visible in Bare mode).
    if (pubic !== null) {
      addBare(hairMeshes(pubic, { root: pubicTint, tip: pubicTint }, pixel));
    }

    const dye = { root, tip: uniform(vector(spec.hair.tip)) };
    for (const [strands, colour] of [
      [hair, dye],
      [beard, { root, tip: root }],
    ] as const) {
      if (strands === null) continue;
      const { shown, caster } = hairMeshes(strands, colour, pixel);
      this.group.add(shown);
      casters.push(caster);
    }
    for (const caster of casters) {
      caster.castShadow = true;
      caster.frustumCulled = false;
      caster.layers.set(CASTERS);
      this.group.add(caster);
    }
  }

  /** Switches immediately between bare anatomy and plain training clothes. */
  setClothed(renderer: THREE.WebGPURenderer, clothed: boolean): void {
    this.look.clothed.value = clothed ? 1 : 0;
    this.surface.update(renderer, clothed);
    for (const mesh of this.bareOnly) mesh.visible = !clothed;
  }

  /** Half the room the figure takes from side to side, in metres. */
  get half(): number {
    let most = 0;
    for (let i = 0; i < this.shape.skin.length; i += 4)
      most = Math.max(most, Math.abs(this.shape.skin[i]!));
    return most;
  }

  dispose(shared: Weave): void {
    this.group.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      if (object.geometry !== shared.fine && object.geometry !== shared.caster)
        object.geometry.dispose();
      (object.material as THREE.Material).dispose();
    });
    this.group.removeFromParent();
  }
}

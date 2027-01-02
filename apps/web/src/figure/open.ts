import { apiFetch } from "../api.ts";
import bodyUrl from "./assets/body.gnm?url";
import headUrl from "./assets/head.gnm?url";
import { type HeadBasis, readHeadBasis } from "./body/dense.ts";
import { readModel } from "./body/model.ts";
import { readFile, receive } from "./body/packing.ts";
import { paced } from "./body/work.ts";
import { clearZeros } from "./render/blank.ts";
import type { Build } from "./render/figure.ts";
import { paintings } from "./render/paint.ts";
import { type Sitting, Studio } from "./render/studio.ts";
import { buildMeshTopology, type WeaveTopology } from "./render/surface.ts";
import { Engine } from "./sim/engine.ts";

/*
 * The figure's heavy half, a chunk of its own: three.js, the body model and
 * all that calculates and draws. It loads when a figure is opened, never before.
 */

export type { Studio } from "./render/studio.ts";
export { NoGraphics } from "./render/studio.ts";

/** The body model and static subdivision topology stay with the tab once built, so reopening is immediate. */
let kept: Sitting | null = null;
/** The unpacked GNM Head v4 identity basis stays with the tab for generated and reconstructed faces. */
let keptHead: HeadBasis | null = null;

/** Tab-memory LRU of built figures (keyed by canonical spec string), cleared on pagehide. */
const BUILD_CACHE_MAX = 8;
const buildCache = new Map<string, Build>();

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    buildCache.clear();
    clearZeros();
  });
}

function rememberBuild(key: string, build: Build): void {
  buildCache.delete(key);
  buildCache.set(key, build);
  while (buildCache.size > BUILD_CACHE_MAX) {
    const oldest = buildCache.keys().next().value;
    if (oldest === undefined) break;
    buildCache.delete(oldest);
  }
}

function recallBuild(key: string): Build | undefined {
  const hit = buildCache.get(key);
  if (hit === undefined) return undefined;
  buildCache.delete(key);
  buildCache.set(key, hit);
  return hit;
}

/** `arrived` is told once nothing of it is on its way any more. */
async function loadShared(signal: AbortSignal, arrived: () => void): Promise<Sitting> {
  if (kept !== null) {
    arrived();
    return kept;
  }
  const response = await apiFetch(bodyUrl, { signal });
  if (!response.ok || response.body === null) throw new Error("The body model did not load");
  // The browser unzips it on its way here. The mesh comes first, and is refined while the rest arrives.
  const { file, rest } = await receive(response.body, "skinQuads");
  // Start the surface downloads as soon as both buffers have arrived.
  // Unpacking the head can continue alongside them.
  const head = loadHead(signal, () => void rest.then(arrived, () => undefined));
  const loaded = Promise.all([rest, head]);
  loaded.catch(() => undefined);
  const template = file.part("template", "Float32Array");
  const quads = file.part("skinQuads", "Uint32Array");
  const mesh = await paced(
    buildMeshTopology(quads, file.head.counts.skinCount ?? 0, template),
    signal,
  );
  const [, basis] = await loaded;
  const model = await paced(readModel(file, basis), signal);
  const topology: WeaveTopology = { ...mesh, ...paintings(model) };
  kept = { engine: new Engine(model), topology };
  return kept;
}

async function loadHead(signal: AbortSignal, arrived?: () => void): Promise<HeadBasis> {
  if (keptHead !== null) {
    arrived?.();
    return keptHead;
  }
  const response = await apiFetch(headUrl, { signal });
  if (!response.ok) throw new Error("The head basis did not load");
  const buffer = await response.arrayBuffer();
  signal.throwIfAborted();
  arrived?.();
  const basis = await paced(readHeadBasis(readFile(buffer)), signal);
  keptHead = basis;
  return basis;
}

/** Sets a studio up on a canvas; `lost` when the browser takes the graphics device back. */
export const openStudio = (
  canvas: HTMLCanvasElement,
  lost: () => void,
  signal: AbortSignal,
): Promise<Studio> =>
  Studio.open(
    canvas,
    loadShared,
    lost,
    signal,
    {
      get: recallBuild,
      set: rememberBuild,
    },
    loadHead,
  );

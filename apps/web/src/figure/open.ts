import { apiFetch } from "../api.ts";
import bodyUrl from "./assets/body.bin?url";
import { readModel } from "./body/model.ts";
import { paced } from "./body/work.ts";
import type { Build } from "./render/figure.ts";
import { clearSharedHairBacking } from "./render/strands.ts";
import { Studio } from "./render/studio.ts";
import { buildWeaveTopology, type WeaveTopology } from "./render/surface.ts";
import { Engine } from "./sim/engine.ts";

/*
 * The figure's heavy half, a chunk of its own: three.js, the body model and
 * all that calculates and draws. It loads when a figure is opened, never before.
 */

export type { Studio } from "./render/studio.ts";
export { NoGraphics } from "./render/studio.ts";

/** The body model and static subdivision topology stay with the tab once built, so reopening is immediate. */
let keptEngine: Engine | null = null;
let keptTopology: WeaveTopology | null = null;

/** Tab-memory LRU of built figures (keyed by canonical spec string), cleared on pagehide. */
const BUILD_CACHE_MAX = 8;
const buildCache = new Map<string, Build>();

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    buildCache.clear();
    clearSharedHairBacking();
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

async function loadShared(
  signal: AbortSignal,
): Promise<{ engine: Engine; topology: WeaveTopology }> {
  if (keptEngine === null) {
    const response = await apiFetch(bodyUrl, { signal });
    if (!response.ok || response.body === null) throw new Error("The body model did not load");
    const unzipped = response.body.pipeThrough(new DecompressionStream("gzip"));
    const model = await paced(readModel(await new Response(unzipped).arrayBuffer()), signal);
    keptEngine = new Engine(model);
  }
  if (keptTopology === null) {
    keptTopology = await paced(buildWeaveTopology(keptEngine.model), signal);
  }
  return { engine: keptEngine, topology: keptTopology };
}

/** Sets a studio up on a canvas; `lost` when the browser takes the graphics device back. */
export const openStudio = async (
  canvas: HTMLCanvasElement,
  lost: () => void,
  signal: AbortSignal,
): Promise<Studio> => {
  const { engine, topology } = await loadShared(signal);
  return Studio.open(canvas, engine, lost, signal, {
    topology,
    cache: { get: recallBuild, set: rememberBuild },
  });
};

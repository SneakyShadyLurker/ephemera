import { apiFetch } from "../api.ts";
import bodyUrl from "./assets/body.bin?url";
import { readModel } from "./body/model.ts";
import { paced } from "./body/work.ts";
import { Studio } from "./render/studio.ts";
import { Engine } from "./sim/engine.ts";

/*
 * The figure's heavy half, a chunk of its own: three.js, the body model and
 * all that calculates and draws. It loads when a figure is opened, never before.
 */

export type { Studio } from "./render/studio.ts";
export { NoGraphics } from "./render/studio.ts";

/** The body model stays with the tab once it is read, so the next figure starts at once. */
let kept: Engine | null = null;

async function engine(signal: AbortSignal): Promise<Engine> {
  if (kept !== null) return kept;
  const response = await apiFetch(bodyUrl, { signal });
  if (!response.ok || response.body === null) throw new Error("The body model did not load");
  const unzipped = response.body.pipeThrough(new DecompressionStream("gzip"));
  const model = await paced(readModel(await new Response(unzipped).arrayBuffer()), signal);
  kept = new Engine(model);
  return kept;
}

/** Sets a studio up on a canvas; `lost` when the browser takes the graphics device back. */
export const openStudio = async (
  canvas: HTMLCanvasElement,
  lost: () => void,
  signal: AbortSignal,
): Promise<Studio> => Studio.open(canvas, await engine(signal), lost, signal);

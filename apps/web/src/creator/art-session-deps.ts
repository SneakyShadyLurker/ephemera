import type { PortraitOrigin } from "@ephemera/core";
import { queryClient } from "@/app/query.ts";
import { trackedStream } from "@/tracked-stream";
import { fetchModels, modelsQuery } from "../api.ts";
import { setPortrait } from "../portraits/queries.ts";
import { currentSettings } from "../settings/settings.ts";
import { identity } from "../signin/identity.ts";
import { retryable, SignedOut, signIn } from "../signin/signin.ts";
import type { ArtImage, ArtSliceDeps } from "./art-slice.ts";
import { fetchArtStatus, streamArt } from "./stream.ts";

/*
 * What every art session reads and sends, whoever hosts it (the creator, a
 * character's sheet): settings, the art status, the model list and the one
 * portrait upload.
 */

/** Only the preparation GETs retry here. A picker query may pause its retries until the tab returns. */
export async function prepare<T>(
  read: () => Promise<T>,
  signal: AbortSignal,
  retries: number,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await read();
    } catch (error) {
      if (signal.aborted || attempt >= retries || !retryable(error)) throw error;
    }
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, 1_000 * 2 ** attempt);
      signal.addEventListener("abort", done, { once: true });
    });
  }
}

/** Reuse the picker's catalog, but never wait on a paused query or overwrite a newer answer. */
export async function modelInfo(model: string, signal: AbortSignal) {
  const key = modelsQuery.queryKey;
  try {
    const models = await prepare(
      async () => {
        const cached = queryClient.getQueryData(key);
        if (cached) return cached;
        const list = await fetchModels(signal);
        if (!signal.aborted && !identity.hasChanged() && !queryClient.getQueryData(key))
          queryClient.setQueryData(key, list);
        return list;
      },
      signal,
      3,
    );
    return models.find((info) => info.id === model);
  } catch (error) {
    if (error instanceof SignedOut || signal.aborted) throw error;
    return undefined;
  }
}

export const artSessionDeps = {
  streamArt: trackedStream("creator.art", streamArt),
  // Asked when art is about to start, so a status changed in Settings meanwhile counts.
  artStatus: (workflow, signal) => prepare(() => fetchArtStatus(workflow, signal), signal, 1),
  workflow: () => currentSettings().comfyuiWorkflow,
  imagePromptModel: () => currentSettings().imagePromptModel,
  modelInfo,
  signedIn: signIn.signedIn,
  // A candidate kept goes through the server's one portrait pipeline, with what painted it.
  savePortrait: (id: string, png: ArtImage, origin: PortraitOrigin | null, signal: AbortSignal) =>
    setPortrait("characters", id, new File([png], "portrait.png", { type: "image/png" }), {
      signal,
      ...(origin === null ? {} : { origin }),
    }),
} satisfies Partial<ArtSliceDeps> & Record<string, unknown>;

import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import { apiFetch } from "../api.ts";
import { portraitUrl } from "../portraits/queries.ts";
import { signedOutNow } from "../signin/signin.ts";
import headUrl from "./assets/head.gnm?url";
import partsUrl from "./assets/parts.gnm?url";
import modelUrl from "./assets/prediction.gnm?url";
import workerUrl from "./body/prediction/portrait-worker.ts?worker&url";
import { acceptsReference } from "./body/prediction/reference.ts";
import {
  type Input,
  MAX_VIEWS,
  type Reference,
  type Reply,
  type Stage,
} from "./body/prediction/types.ts";

type Result = Exclude<Reply, { stage: Stage }>;
// This TypeScript DOM library does not yet include Trusted Types. The
// opaque object is passed to the native constructor without stringifying it.
type WithTrustedTypes = Window & {
  trustedTypes?: {
    createPolicy(
      name: string,
      policy: { createScriptURL: () => string },
    ): { createScriptURL(value: string): object };
  };
};
let script: object | string | undefined;

function openWorker() {
  // The only permitted Trusted Types policy can produce only the bundled
  // worker's URL. No user-controlled string is ever interpreted as a URL.
  script ??=
    (window as WithTrustedTypes).trustedTypes
      ?.createPolicy("ephemera-portrait", {
        createScriptURL: () => workerUrl,
      })
      .createScriptURL(workerUrl) ?? workerUrl;
  return new Worker(script as string, { type: "module", name: "portrait" });
}

async function bytes(url: string, signal: AbortSignal) {
  const response = await apiFetch(url, { signal });
  if (!response.ok) throw new Error("Missing prediction model");
  return response.arrayBuffer();
}

/** One cancellable job per visit. Never send an image to an inference API.
 * A stale version URL returns the current image *without* a validator. */
export async function scanPortrait(
  id: string,
  version: number,
  signal: AbortSignal,
  progress: (stage: Stage) => void,
  reference?: Reference,
): Promise<Result> {
  const job = new AbortController();
  const deadline = AbortSignal.timeout(120_000);
  const life = AbortSignal.any([signal, job.signal, deadline]);
  let failure: "network" | "model" = "network";
  let worker: Worker | undefined;
  try {
    if (reference) {
      const earlier = reference.earlier ?? [];
      if (earlier.length > MAX_VIEWS - 2) return { failure: "image" };
      for (const { image } of [reference, ...earlier]) {
        life.throwIfAborted();
        if (!(await acceptsReference(image).catch(() => false))) return { failure: "image" };
      }
    }
    life.throwIfAborted();
    const response = await apiFetch(portraitUrl("characters", id, version, "full"), {
      signal: life,
      cache: "no-store",
    });
    if (!response.ok) return { failure: response.status === 404 ? "missing" : "network" };
    if (response.headers.get("Content-Type") !== "image/png") return { failure: "missing" };
    if (!response.headers.has("ETag")) return { failure: "changed" };
    const [png, wasm, model, head] = await Promise.all([
      response.blob(),
      bytes(wasmUrl, life),
      bytes(modelUrl, life),
      bytes(headUrl, life),
    ]);
    life.throwIfAborted();
    failure = "model";
    const target = openWorker();
    worker = target;
    return await new Promise<Result>((resolve, reject) => {
      life.addEventListener("abort", () => reject(life.reason), { once: true });
      target.onmessage = ({ data }: MessageEvent<Reply>) => {
        if (!("stage" in data)) return resolve(data);
        progress(data.stage);
        if (data.stage === "colours") {
          const limited = AbortSignal.any([life, AbortSignal.timeout(30_000)]);
          void bytes(partsUrl, limited).then(
            (parts) => target.postMessage(parts, [parts]),
            () => target.postMessage(null),
          );
        }
      };
      target.onerror = target.onmessageerror = () => reject(new Error("Prediction failed"));
      target.postMessage(
        { png, wasm, model, head, ...(reference ? { reference } : {}) } satisfies Input,
        [wasm, model, head],
      );
    });
  } catch (error) {
    if (signedOutNow(error)) return { failure: "signedOut" };
    if (deadline.aborted) return { failure: "timeout" };
    return { failure };
  } finally {
    worker?.terminate();
    job.abort();
  }
}

import type {
  ArtStreamEvent,
  CallAccounting,
  CallPurpose,
  CreatorBrainstormEvent,
  CreatorCardEvent,
  ReworkEvent,
} from "@ephemera/core";
import { chatStore } from "./chat/session.ts";
import { SignedOut } from "./signin/signin.ts";

type Event = CreatorCardEvent | CreatorBrainstormEvent | ArtStreamEvent | ReworkEvent;

/** One usage handle per request, including every provider attempt in its receipt.
 * The prompt can finish long before the image stream, which has no token cost. */
export function trackedStream<Request extends { model: string }, Part extends Event>(
  purpose: CallPurpose,
  open: (
    request: Request,
    signal: AbortSignal,
    receive: (receipt: CallAccounting) => void,
  ) => Promise<AsyncIterable<Part>>,
) {
  return async (request: Request, signal: AbortSignal) => {
    signal.throwIfAborted();
    const handle = chatStore.getState().trackUsage(purpose, request.model);
    let finished = false;
    const finish = (status?: "completed" | "failed" | "aborted") => {
      if (finished) return;
      finished = true;
      signal.removeEventListener("abort", stop);
      handle.finish(status);
    };
    const stop = () => finish("aborted");
    const receive = (receipt: CallAccounting) => {
      if (finished) return;
      handle.receive(receipt);
      finish();
    };
    signal.addEventListener("abort", stop, { once: true });
    let stream: AsyncIterable<Part>;
    try {
      stream = await open(request, signal, receive);
    } catch (error) {
      finish(error instanceof SignedOut ? undefined : "failed");
      throw error;
    }
    return (async function* () {
      try {
        for await (const event of stream) {
          if ("accounting" in event && event.accounting !== undefined) receive(event.accounting);
          if (
            event.type === "result" ||
            event.type === "done" ||
            (event.type === "progress" && event.phase === "prompt" && event.value === event.max)
          )
            finish("completed");
          if (event.type === "error") finish("failed");
          yield event;
        }
      } finally {
        finish("failed");
      }
    })();
  };
}

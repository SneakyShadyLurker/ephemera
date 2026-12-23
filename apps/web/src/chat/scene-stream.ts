import type { ArtStreamEvent, CallAccounting, SceneRequest } from "@ephemera/core";
import { api } from "../api.ts";
import { answered, artEvents } from "../creator/stream.ts";

/**
 * Pictures the chat's current moment (PRINCIPLES.md 1): the scene source goes
 * out, progress and one PNG come back as the art stream's events, and
 * nothing here keeps either. A sign-in refusal throws `SignedOut`.
 */
export async function streamScene(
  request: SceneRequest,
  signal: AbortSignal,
  onAccounting?: (accounting: CallAccounting) => void,
): Promise<AsyncGenerator<ArtStreamEvent>> {
  const call = api.scene.$post({ json: request }, { init: { signal } });
  const events = artEvents(await answered(call, onAccounting));
  return (async function* () {
    for await (const event of events) {
      if (!("accounting" in event)) yield event;
      else {
        const { accounting, ...content } = event;
        if (accounting !== undefined) onAccounting?.(accounting);
        yield content;
      }
    }
  })();
}

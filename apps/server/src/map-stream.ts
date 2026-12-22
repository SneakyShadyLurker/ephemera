/**
 * `source` with each chunk replaced by the ones `chunk` answers, read one at
 * a time as the reader asks, without the queues a pipe through a transform
 * adds at every step. `last` names a chunk nothing may follow, `end` answers
 * what is left when the source closes, and `settled` hears once how the
 * stream ended, before its reader does.
 */
export function mapStream<T>(
  source: ReadableStream<T>,
  handlers: {
    chunk: (chunk: T) => readonly T[];
    last?: (chunk: T) => boolean;
    end?: () => readonly T[];
    settled?: (how: "closed" | "failed" | "cancelled") => void;
  },
): ReadableStream<T> {
  const { chunk, last, end, settled } = handlers;
  const reader = source.getReader();
  /** The reader left: a read still pending then ends without a word of its own. */
  let left = false;
  return new ReadableStream<T>({
    async pull(controller) {
      try {
        for (let given = 0; given === 0; ) {
          const next = await reader.read();
          if (left) return;
          const over = next.done || last?.(next.value) === true;
          const chunks = next.done ? (end?.() ?? []) : chunk(next.value);
          for (const each of chunks) controller.enqueue(each);
          given = chunks.length;
          if (!over) continue;
          settled?.("closed");
          if (!next.done) void reader.cancel().catch(() => {});
          controller.close();
          return;
        }
      } catch (error) {
        if (left) return;
        settled?.("failed");
        controller.error(error);
      }
    },
    cancel(reason) {
      left = true;
      settled?.("cancelled");
      return reader.cancel(reason);
    },
  });
}

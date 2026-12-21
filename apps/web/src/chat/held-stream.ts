/** What asking the server for the rest of a held reply found (server `held.ts`). */
export type Reattached = ReadableStream<Uint8Array> | "complete" | "gone";

export interface HeldStreamDeps {
  /**
   * Asks for the reply's bytes from `offset` on. Throws when the server gave
   * no answer of its own (out of reach, a proxy's error page, no answer in
   * time): that is tried again; `gone` is final. `signal` is this try's own:
   * it also aborts when the page comes back into view before the answer, and
   * the stream it answers with ends with it.
   */
  attach: (offset: number, signal: AbortSignal) => Promise<Reattached>;
  /** Told once a try failed with the page in view, and again when reattaching ended. */
  onReconnecting?: ((reconnecting: boolean) => void) | undefined;
  /** Whether the page is hidden; the document's own state unless a test gives one. */
  hidden?: () => boolean;
  /** Calls `listener` each time the page comes back into view; returns the unsubscribe. */
  onReturn?: (listener: () => void) => () => void;
  /** The waits between tries, in ms; `RETRY_DELAYS_MS` unless a test shortens them. */
  delays?: readonly number[];
  /**
   * How long a connection may say nothing before it is taken as lost and the
   * reply asked for again (`SILENCE_MS`). Only for a reply the server holds:
   * dropping the connection of one it does not hold would end the reply.
   * Unset, silence is waited out.
   */
  silence?: { readonly stalled: number; readonly returned: number } | undefined;
}

/**
 * How long a held reply's connection may say nothing. The server writes a
 * frame at least every 20 s (server `keepalive.ts`), so past `stalled` the
 * connection is lost though nothing said so. Once the page is back in view,
 * the next byte is waited for `returned` only: a phone can hand the tab back
 * a connection it ended while the browser was suspended, without an error.
 * Asking again is cheap either way, the reply reads on from the same byte.
 */
export const SILENCE_MS = { stalled: 45_000, returned: 3_000 } as const;

/**
 * The waits between tries while the server gives no answer: the first try
 * after a phone wakes its browser often meets the dead connection it left
 * behind, so the next one is soon. In view, about a minute in all.
 */
export const RETRY_DELAYS_MS: readonly number[] = [
  300, 1_000, 2_000, 4_000, 8_000, 8_000, 8_000, 8_000, 8_000, 8_000,
];

/** The AI SDK's last frame of a UI message stream that ended on its own. */
const DONE = new TextEncoder().encode("data: [DONE]\n\n");

const pageHidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";

/** Calls `listener` each time the page comes back into view; returns the unsubscribe. */
export function pageReturn(listener: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  const changed = () => {
    if (!pageHidden()) listener();
  };
  document.addEventListener("visibilitychange", changed);
  return () => document.removeEventListener("visibilitychange", changed);
}

/**
 * Whether the page was hidden at any time since the call: `seen` answers,
 * `stop` ends the watch. A request that failed across such a time may have
 * been cut by the phone, not refused by the network.
 */
export function hiddenSince(): { seen: () => boolean; stop: () => void } {
  let seen = pageHidden();
  if (typeof document === "undefined") return { seen: () => seen, stop: () => {} };
  const changed = () => {
    seen ||= pageHidden();
  };
  document.addEventListener("visibilitychange", changed);
  return {
    seen: () => seen || pageHidden(),
    stop: () => document.removeEventListener("visibilitychange", changed),
  };
}

/**
 * Asks for a held reply's bytes from `offset` on until the server answers. A
 * try it did not answer is repeated after the next of `delays`, and at once,
 * with every wait to spend again, when the page comes back into view: a try
 * still unanswered then is dropped, since it went out over a connection the
 * phone ended. `gone` is the server's word, or the waits running out with the
 * page in view.
 */
export async function reattached(
  offset: number,
  signal: AbortSignal,
  deps: HeldStreamDeps,
): Promise<Reattached> {
  const hidden = deps.hidden ?? pageHidden;
  const onReturn = deps.onReturn ?? pageReturn;
  const delays = deps.delays ?? RETRY_DELAYS_MS;

  /** Waits `ms`, or less when the page comes back into view first: true then. */
  const returned = (ms: number): Promise<boolean> =>
    new Promise((resolve, reject) => {
      const settle = (end: () => void) => {
        clearTimeout(timer);
        unsubscribe();
        signal.removeEventListener("abort", aborted);
        end();
      };
      const aborted = () => settle(() => reject(signal.reason));
      const timer = setTimeout(() => settle(() => resolve(false)), ms);
      const unsubscribe = onReturn(() => settle(() => resolve(true)));
      signal.addEventListener("abort", aborted, { once: true });
      if (signal.aborted) aborted();
    });

  /** Tries the server left unanswered since the page last came into view. */
  let tries = 0;
  let told = false;
  try {
    for (;;) {
      signal.throwIfAborted();
      const away = hidden();
      const dropped = new AbortController();
      let back = false;
      const unsubscribe = onReturn(() => {
        back = true;
        dropped.abort(new TypeError("The page came back before the answer"));
      });
      try {
        return await deps.attach(offset, AbortSignal.any([signal, dropped.signal]));
      } catch (error) {
        if (signal.aborted) throw error;
      } finally {
        // An answer's stream is the caller's from here: only `signal` ends it.
        unsubscribe();
      }
      // Back in view during the try: it met the connection the phone left behind.
      if (back || (away && !hidden())) {
        tries = 0;
        continue;
      }
      if (!hidden()) {
        if (tries >= delays.length) return "gone";
        if (!told) {
          told = true;
          deps.onReconnecting?.(true);
        }
      }
      // In the background nothing gives up: the slowest wait repeats until the page returns.
      const wait = delays[Math.min(tries, delays.length - 1)] ?? 0;
      tries += 1;
      if (await returned(wait)) tries = 0;
    }
  } finally {
    if (told) deps.onReconnecting?.(false);
  }
}

/**
 * A reply's bytes across connections. A phone that suspends its browser (an
 * app switch, a locked screen) cuts the stream while the server keeps the
 * reply; when the body breaks off before the stream's own end, this asks for
 * the rest from the byte it stopped at (`reattached`) and reads on, so the
 * parser behind it sees one unbroken stream. Once the reply is gone, the
 * stream ends as its body did: errored when the body broke, closed early
 * when it was cut clean.
 */
export function heldStream(
  first: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  deps: HeldStreamDeps,
): ReadableStream<Uint8Array> {
  const { silence } = deps;
  let reader = first.getReader();
  let received = 0;
  /** The last bytes received, as many as `DONE` has. */
  let tail = new Uint8Array(0);
  const ended = () =>
    tail.length === DONE.length && tail.every((byte, index) => byte === DONE[index]);

  /** When the connection last said anything, by the wall clock: a suspended browser's time away counts. */
  let heard = Date.now();
  /** Counts bytes arriving and connections changing, so a wait can tell nothing happened since it began. */
  let activity = 0;
  /** Ends the wait for the read in flight; unset between reads. */
  let lost: (() => void) | undefined;
  let probe: ReturnType<typeof setTimeout> | undefined;
  let watch: ReturnType<typeof setInterval> | undefined;
  let unsubscribe = () => {};
  if (silence !== undefined) {
    watch = setInterval(
      () => {
        if (Date.now() - heard >= silence.stalled) lost?.();
      },
      Math.min(silence.stalled, 5_000),
    );
    unsubscribe = (deps.onReturn ?? pageReturn)(() => {
      clearTimeout(probe);
      const since = activity;
      probe = setTimeout(() => {
        if (activity === since) lost?.();
      }, silence.returned);
    });
  }
  const unwatch = () => {
    clearInterval(watch);
    clearTimeout(probe);
    unsubscribe();
  };
  /** The read's result, or `silent` once the connection said nothing for too long. */
  const said = (pending: Promise<ReadableStreamReadResult<Uint8Array>>) =>
    silence === undefined
      ? pending
      : Promise.race([
          pending,
          new Promise<"silent">((resolve) => {
            lost = () => resolve("silent");
          }),
        ]);

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        for (;;) {
          let broke: { error: unknown } | undefined;
          const pending = reader.read();
          try {
            const next = await said(pending);
            lost = undefined;
            if (next === "silent") {
              // Nothing more is read from it, and the server sees this connection leave.
              void pending.catch(() => {});
              void reader.cancel().catch(() => {});
              broke = { error: new TypeError("The connection went silent") };
            } else if (!next.done) {
              const { value } = next;
              received += value.byteLength;
              heard = Date.now();
              activity += 1;
              if (value.byteLength >= DONE.length) tail = value.slice(-DONE.length);
              else {
                const joined = new Uint8Array(tail.length + value.byteLength);
                joined.set(tail);
                joined.set(value, tail.length);
                tail = joined.slice(-DONE.length);
              }
              controller.enqueue(value);
              return;
            } else if (ended()) {
              unwatch();
              controller.close();
              return;
            }
          } catch (error) {
            lost = undefined;
            if (signal.aborted) throw error;
            broke = { error };
          }
          const next = await reattached(received, signal, deps);
          if (next === "complete" || (next === "gone" && broke === undefined)) {
            unwatch();
            controller.close();
            return;
          }
          if (next === "gone") throw broke?.error;
          reader = next.getReader();
          heard = Date.now();
          activity += 1;
        }
      } catch (error) {
        unwatch();
        throw error;
      }
    },
    cancel(reason) {
      unwatch();
      return reader.cancel(reason);
    },
  });
}

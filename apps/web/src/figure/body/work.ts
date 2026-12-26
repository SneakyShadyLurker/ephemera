/*
 * Long calculations on the page's own thread: the policy allows no workers
 * (PRINCIPLES.md 2), so they are written as generators that yield often, and
 * the page gets its turn in between.
 */

export type Work<T> = Generator<void, T>;

/** Milliseconds a calculation may hold the thread, well within a frame. */
const SLICE = 9;

/**
 * Lets whatever waits have its turn first. `scheduler.yield` would not: it goes
 * on ahead of other tasks, and a download or an unpacked picture would be heard
 * of only once the whole calculation is over.
 */
const turn = (): Promise<void> =>
  "scheduler" in globalThis && "postTask" in scheduler
    ? scheduler.postTask(() => undefined)
    : new Promise((resolve) => {
        setTimeout(resolve, 0);
      });

/** Runs work to its end in slices; stops between two of them once the signal aborts. */
export async function paced<T>(work: Work<T>, signal: AbortSignal): Promise<T> {
  for (;;) {
    signal.throwIfAborted();
    const until = performance.now() + SLICE;
    do {
      const step = work.next();
      if (step.done === true) return step.value;
    } while (performance.now() < until);
    await turn();
  }
}

/** Runs work to its end at once, for scripts and tests. */
export function atOnce<T>(work: Work<T>): T {
  for (;;) {
    const step = work.next();
    if (step.done === true) return step.value;
  }
}

/*
 * How each frame of a still view is shifted under the pixels.
 * Every pair of numbers comes from the same well-spread sequence
 * (Sobol's first two dimensions), scrambled and shuffled anew for each use
 * (Burley 2020, "Practical Hash-based Owen Scrambling"): any power of two of
 * frames covers the pixel evenly.
 */

const reversed = (x: number): number => {
  let v = x >>> 0;
  v = ((v >>> 1) & 0x55555555) | ((v & 0x55555555) << 1);
  v = ((v >>> 2) & 0x33333333) | ((v & 0x33333333) << 2);
  v = ((v >>> 4) & 0x0f0f0f0f) | ((v & 0x0f0f0f0f) << 4);
  v = ((v >>> 8) & 0x00ff00ff) | ((v & 0x00ff00ff) << 8);
  return ((v >>> 16) | (v << 16)) >>> 0;
};

/** Flips each binary digit by a rule that depends on the digits before it alone. */
function scrambled(value: number, seed: number): number {
  let x = reversed(value);
  x = (x + seed) >>> 0;
  x = (x ^ Math.imul(x, 0x6c50b47c)) >>> 0;
  x = (x ^ Math.imul(x, 0xb82f1e52)) >>> 0;
  x = (x ^ Math.imul(x, 0xc7afe638)) >>> 0;
  x = (x ^ Math.imul(x, 0x8d22f6e6)) >>> 0;
  return reversed(x);
}

/** A seed's own seeds. */
const hashed = (seed: number, k: number): number => {
  let x = (Math.imul(seed + 1, 0x9e3779b1) ^ Math.imul(k + 1, 0x85ebca6b)) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) >>> 0;
  x = Math.imul(x ^ (x >>> 12), 0x297a2d39) >>> 0;
  return (x ^ (x >>> 15)) >>> 0;
};

/** The second dimension of Sobol's sequence; the first is the index's own digits, reversed. */
function second(index: number): number {
  let out = 0;
  let direction = 0x80000000;
  for (let i = index >>> 0; i !== 0; i >>>= 1) {
    if ((i & 1) !== 0) out = (out ^ direction) >>> 0;
    direction = (direction ^ (direction >>> 1)) >>> 0;
  }
  return out;
}

/** Frame `i`'s point in the unit square for one `use`. */
export function spread(i: number, use: number): readonly [number, number] {
  const at = scrambled(i, hashed(use, 0));
  return [
    scrambled(reversed(at), hashed(use, 1)) / 2 ** 32,
    scrambled(second(at), hashed(use, 2)) / 2 ** 32,
  ];
}

/** Spend spare time on subpixel coverage during a camera turn. */
export class OrbitSamples {
  private next = 1;
  private pending = false;

  get count(): number {
    return this.pending ? 1 : this.next;
  }

  /** Never block a frame on the GPU or add another probe while it is behind. */
  async submitted(queue: Pick<GPUQueue, "onSubmittedWorkDone">, started: number): Promise<void> {
    if (this.pending) {
      this.next = 1;
      return;
    }
    this.pending = true;
    try {
      await queue.onSubmittedWorkDone();
      const elapsed = performance.now() - started;
      // Double only with room for twice the work within a 60 Hz frame.
      if (elapsed > 16) this.next = 1;
      else if (elapsed < 7) this.next = Math.min(4, this.next * 2);
    } catch {
      this.next = 1;
    } finally {
      this.pending = false;
    }
  }
}

/*
 * The body model's file: a JSON head and typed arrays, gzipped whole so the
 * browser unpacks it itself (`DecompressionStream`). Shape directions are
 * whole steps of a few micrometres, each vertex as the difference from the
 * neighbours before it, with low and high bytes apart: what is left is small
 * numbers, a third of the size. `scripts/figure/pack.ts` writes the file.
 */

export type Typed =
  | Float32Array<ArrayBuffer>
  | Uint32Array<ArrayBuffer>
  | Int32Array<ArrayBuffer>
  | Uint16Array<ArrayBuffer>
  | Uint8Array<ArrayBuffer>;

const KINDS = {
  Float32Array,
  Uint32Array,
  Int32Array,
  Uint16Array,
  Uint8Array,
} as const;
type Kind = keyof typeof KINDS;

interface Part {
  offset: number;
  length: number;
  kind: Kind;
}
export interface Head {
  parts: Record<string, Part>;
  /** Metres per step of each packed set of directions. */
  steps: Record<string, number>;
  counts: Record<string, number>;
  joints: string[];
  regions: string[];
}

/** For each vertex, its neighbours with a lower index; the vertex before it where there is none. */
export function earlier(
  quads: readonly Uint32Array[],
  count: number,
): { from: Uint32Array; to: Uint32Array } {
  const near: Set<number>[] = Array.from({ length: count }, () => new Set());
  for (const list of quads) {
    for (let i = 0; i < list.length; i++) {
      const a = list[i] ?? 0;
      const b = list[(i & ~3) + ((i + 1) & 3)] ?? 0;
      near[Math.max(a, b)]?.add(Math.min(a, b));
    }
  }
  const from = new Uint32Array(count + 1);
  const to: number[] = [];
  near.forEach((set, v) => {
    if (set.size === 0 && v > 0) set.add(v - 1);
    to.push(...[...set].sort((a, b) => a - b));
    from[v + 1] = to.length;
  });
  return { from, to: Uint32Array.from(to) };
}

/** What a vertex's coordinate is expected to be: the mean of the neighbours before it. */
function expected(
  values: Int16Array | Int32Array,
  { from, to }: ReturnType<typeof earlier>,
  start: number,
  v: number,
): number {
  const first = from[v] ?? 0;
  const last = from[v + 1] ?? 0;
  if (first === last) return 0;
  let sum = 0;
  for (let j = first; j < last; j++) sum += values[start + (to[j] ?? 0)] ?? 0;
  return Math.floor(sum / (last - first) + 0.5);
}

/** Directions of `count` vertices (x, y, z interleaved) as the bytes of their differences. */
export function squeeze(
  directions: Float32Array,
  count: number,
  step: number,
  before: ReturnType<typeof earlier>,
): Uint8Array<ArrayBuffer> {
  const total = directions.length;
  const out = new Uint8Array(2 * total);
  const plane = new Int32Array(count);
  let at = 0;
  for (let d = 0; d < total / (3 * count); d++) {
    for (let axis = 0; axis < 3; axis++) {
      for (let v = 0; v < count; v++) {
        plane[v] = Math.round((directions[3 * (d * count + v) + axis] ?? 0) / step);
      }
      for (let v = 0; v < count; v++) {
        const rest = (plane[v] ?? 0) - expected(plane, before, 0, v);
        const folded = (rest << 1) ^ (rest >> 31);
        if (folded > 0xffff) throw new Error("A difference does not fit two bytes");
        out[at] = folded & 255;
        out[total + at] = folded >> 8;
        at++;
      }
    }
  }
  return out;
}

/** The inverse of `squeeze`, in steps, interleaved again. Yields between directions. */
export function* unsqueeze(
  bytes: Uint8Array,
  count: number,
  before: ReturnType<typeof earlier>,
): Generator<void, Int16Array<ArrayBuffer>> {
  const total = bytes.length / 2;
  const out = new Int16Array(total);
  const plane = new Int16Array(count);
  let at = 0;
  for (let d = 0; d < total / (3 * count); d++) {
    for (let axis = 0; axis < 3; axis++) {
      for (let v = 0; v < count; v++, at++) {
        const folded = (bytes[at] ?? 0) | ((bytes[total + at] ?? 0) << 8);
        const value = ((folded >>> 1) ^ -(folded & 1)) + expected(plane, before, 0, v);
        plane[v] = value;
        out[3 * (d * count + v) + axis] = value;
      }
    }
    yield;
  }
  return out;
}

export function writeFile(
  head: Omit<Head, "parts">,
  arrays: Record<string, Typed>,
): Uint8Array<ArrayBuffer> {
  const parts: Head["parts"] = {};
  let size = 0;
  for (const [name, array] of Object.entries(arrays)) {
    parts[name] = { offset: size, length: array.length, kind: array.constructor.name as Kind };
    size += Math.ceil(array.byteLength / 4) * 4;
  }
  const text = new TextEncoder().encode(JSON.stringify({ ...head, parts }));
  const start = 4 + Math.ceil(text.length / 4) * 4;
  const file = new Uint8Array(start + size).fill(32, 4, start);
  new Uint32Array(file.buffer, 0, 1)[0] = start - 4;
  file.set(text, 4);
  for (const [name, array] of Object.entries(arrays)) {
    file.set(
      new Uint8Array(array.buffer, array.byteOffset, array.byteLength),
      start + (parts[name]?.offset ?? 0),
    );
  }
  return file;
}

export function readFile(buffer: ArrayBuffer) {
  const size = new Uint32Array(buffer, 0, 1)[0] ?? 0;
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, size))) as Head;
  const part = <K extends Kind>(name: string, kind: K): InstanceType<(typeof KINDS)[K]> => {
    const found = head.parts[name];
    if (found?.kind !== kind) throw new Error(`The body model has no ${kind} "${name}"`);
    const Type = KINDS[kind] as unknown as new (
      buffer: ArrayBuffer,
      offset: number,
      length: number,
    ) => InstanceType<(typeof KINDS)[K]>;
    return new Type(buffer, 4 + size + found.offset, found.length);
  };
  return { head, part };
}

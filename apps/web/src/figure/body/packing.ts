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
  // Room for every edge twice, as most are met from both of their quads.
  const from = new Uint32Array(count + 1);
  const meet = (heard: (low: number, high: number) => void) => {
    for (const list of quads) {
      for (let i = 0; i < list.length; i++) {
        const a = list[i]!;
        const b = list[(i & ~3) + ((i + 1) & 3)]!;
        if (a < b) heard(a, b);
        else heard(b, a);
      }
    }
  };
  meet((_, high) => {
    from[high + 1]!++;
  });
  for (let v = 0; v < count; v++) from[v + 1]! += from[v]!;
  const all = new Uint32Array(from[count]!);
  const at = from.slice(0, count);
  meet((low, high) => {
    all[at[high]!++] = low;
  });
  // Each vertex's list in order and without its doubles.
  const to = new Uint32Array(all.length + count);
  let size = 0;
  let first = 0;
  for (let v = 0; v < count; v++) {
    const own = all.subarray(first, from[v + 1]!).sort();
    first = from[v + 1]!;
    from[v] = size;
    for (let i = 0; i < own.length; i++) if (i === 0 || own[i] !== own[i - 1]) to[size++] = own[i]!;
    if (own.length === 0 && v > 0) to[size++] = v - 1;
  }
  from[count] = size;
  return { from, to: to.slice(0, size) };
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

/** Planes, one coordinate of one direction each, that `unsqueeze` works through side by side; a multiple of three. */
const ABREAST = 24;

/**
 * The inverse of `squeeze`, in steps, interleaved again. Yields between sets
 * of directions. How many neighbours a vertex has cannot be foretold, and
 * finding out costs a chip more than the sums do: so it is asked once for many
 * planes.
 */
export function* unsqueeze(
  bytes: Uint8Array,
  count: number,
  { from, to }: ReturnType<typeof earlier>,
): Generator<void, Int16Array<ArrayBuffer>> {
  const total = bytes.length / 2;
  const low = bytes.subarray(0, total);
  const high = bytes.subarray(total);
  const out = new Int16Array(total);
  const planes = total / count;
  // What each vertex came to in these planes, and what the next one is expected to be.
  const rows = new Int32Array(count * ABREAST);
  const mean = new Int32Array(ABREAST);
  for (let first = 0; first < planes; first += ABREAST) {
    const here = Math.min(ABREAST, planes - first);
    // Where no plane has moved a vertex yet, neither bytes nor neighbours say anything but 0.
    let begin = count;
    for (let k = 0; k < here; k++) {
      const plane = (first + k) * count;
      let v = 0;
      while (v < begin && low[plane + v] === 0 && high[plane + v] === 0) v++;
      begin = v;
    }
    rows.fill(0, 0, ABREAST * begin);
    for (let v = begin; v < count; v++) {
      const start = from[v]!;
      const near = from[v + 1]! - start;
      const a = near > 0 ? ABREAST * to[start]! : 0;
      if (near === 2) {
        const b = ABREAST * to[start + 1]!;
        for (let k = 0; k < here; k++) mean[k] = (rows[a + k]! + rows[b + k]! + 1) >> 1;
      } else if (near === 1) {
        for (let k = 0; k < here; k++) mean[k] = rows[a + k]!;
      } else if (near === 0) mean.fill(0);
      else {
        for (let k = 0; k < here; k++) {
          let sum = 0;
          for (let j = start; j < start + near; j++) sum += rows[ABREAST * to[j]! + k]!;
          mean[k] = Math.floor(sum / near + 0.5);
        }
      }
      const own = ABREAST * v;
      let at = first * count + v;
      let put = first * count + 3 * v;
      for (let k = 0; k < here; k += 3, put += 3 * count) {
        for (let axis = 0; axis < 3; axis++, at += count) {
          const folded = low[at]! | (high[at]! << 8);
          const value = ((folded >>> 1) ^ -(folded & 1)) + mean[k + axis]!;
          rows[own + k + axis] = value;
          out[put + axis] = value;
        }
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

export type ModelFile = ReturnType<typeof readFile>;

/**
 * Reads a file from a stream while the rest of it is still on its way: gives it
 * out once the part named `first` is there, and says when the others are.
 */
export async function receive(
  stream: ReadableStream<Uint8Array>,
  first: string,
): Promise<{ file: ModelFile; rest: Promise<void> }> {
  const reader = stream.getReader();
  let bytes = new Uint8Array(1 << 16);
  let size = 0;
  const room = (needed: number) => {
    if (needed <= bytes.length) return;
    const more = new Uint8Array(needed);
    more.set(bytes.subarray(0, size));
    bytes = more;
  };
  const upTo = async (end: number) => {
    while (size < end) {
      const { done, value } = await reader.read();
      if (done) throw new Error("The body model ends too soon");
      room(size + value.length);
      bytes.set(value, size);
      size += value.length;
    }
  };
  await upTo(4);
  const start = 4 + (new Uint32Array(bytes.buffer, 0, 1)[0] ?? 0);
  await upTo(start);
  const { parts } = JSON.parse(new TextDecoder().decode(bytes.subarray(4, start))) as Head;
  const ends = ({ offset, length, kind }: Part) =>
    start + offset + 4 * Math.ceil((length * KINDS[kind].BYTES_PER_ELEMENT) / 4);
  const total = Math.max(...Object.values(parts).map(ends));
  room(total);
  const file = readFile(bytes.buffer);
  const mark = parts[first];
  if (mark === undefined) throw new Error(`The body model has no "${first}"`);
  await upTo(ends(mark));
  const rest = upTo(total);
  rest.catch(() => undefined);
  return { file, rest };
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

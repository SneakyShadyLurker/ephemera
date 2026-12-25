import { inflateRawSync } from "node:zlib";

type Column =
  | Float32Array<ArrayBuffer>
  | Uint32Array<ArrayBuffer>
  | Int32Array<ArrayBuffer>
  | Uint8Array<ArrayBuffer>;

/** The numeric and text arrays of a NumPy archive, by name. */
export function readNpz(file: Uint8Array): Map<string, Column | string[] | number> {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const arrays = new Map<string, Column | string[] | number>();
  let end = file.length - 22;
  while (view.getUint32(end, true) !== 0x06054b50) end--;
  let at = view.getUint32(end + 16, true);
  for (let i = 0; i < view.getUint16(end + 10, true); i++) {
    const method = view.getUint16(at + 10, true);
    const packed = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(file.subarray(at + 46, at + 46 + nameLength));
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const bytes = file.slice(start, start + packed);
    arrays.set(name.replace(/\.npy$/, ""), readNpy(method === 0 ? bytes : inflateRawSync(bytes)));
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return arrays;
}

function readNpy(raw: Uint8Array): Column | string[] | number {
  const bytes = Uint8Array.from(raw);
  const headLength = new DataView(bytes.buffer).getUint16(8, true);
  const head = new TextDecoder().decode(bytes.subarray(10, 10 + headLength));
  const kind = /'descr': '[<|=]?([a-zA-Z]\d+)'/.exec(head)?.[1] ?? "";
  const data = bytes.buffer.slice(10 + headLength);
  switch (kind) {
    case "f4":
      return new Float32Array(data);
    case "u4":
      return new Uint32Array(data);
    case "i4":
      return new Int32Array(data);
    case "u1":
      return new Uint8Array(data);
    case "i8":
      return Number(new BigInt64Array(data)[0]);
  }
  const width = Number(kind.slice(1));
  if (!kind.startsWith("U")) throw new Error(`No reader for ${head}`);
  const codes = new Uint32Array(data);
  return Array.from({ length: codes.length / width }, (_, i) =>
    String.fromCodePoint(
      ...codes.subarray(i * width, (i + 1) * width).filter((code) => code !== 0),
    ),
  );
}

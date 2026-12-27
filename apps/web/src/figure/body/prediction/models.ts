import { env, InferenceSession, Tensor } from "onnxruntime-web/wasm";
import type { ModelFile } from "../packing.ts";

// PhotoHuman's GLR weights are kept in channel-major signed 12-bit pairs.
// Depthwise filters and small biases are half floats instead. The ONNX graph
// expects the expanded w file in its original tensor order. See assets/NOTICE.
type Layout = [16, number] | [12, number, number, 0 | 1];

export function expandWeights(model: ModelFile) {
  const { size, layout } = JSON.parse(
    new TextDecoder().decode(model.part("layout", "Uint8Array")),
  ) as {
    size: number;
    layout: Layout[];
  };
  if (size !== 33_070_592) throw new RangeError("Invalid GLR size");
  const input = model.part("weights", "Uint8Array");
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const output = new Float32Array(size / 4);
  let p = 0;
  let start = 0;
  for (const layer of layout) {
    if (layer[0] === 16) {
      for (let i = 0; i < layer[1]; i++, p += 2) {
        const bits = view.getUint16(p, true);
        const exponent = (bits >> 10) & 31;
        const mantissa = bits & 1023;
        const value =
          exponent === 0 ? mantissa * 2 ** -24 : (1024 + mantissa) * 2 ** (exponent - 25);
        output[start++] = bits & 32768 ? -value : value;
      }
    } else {
      const [, channels, width, transpose] = layer;
      const scales = new Float32Array(input.buffer, input.byteOffset + p, channels);
      p += 4 * channels;
      for (let c = 0; c < channels; c++) {
        const scale = scales[c]!;
        const step = transpose ? channels : 1;
        let dest = start + (transpose ? c : c * width);
        for (let k = 0; k < width; k++, dest += step) {
          const index = c * width + k;
          const word = view.getUint16(p + Math.floor(index * 1.5), true);
          const signed = ((word >> ((index & 1) * 4)) << 20) >> 20;
          output[dest] = signed * scale;
        }
      }
      const elements = width * channels;
      start += elements;
      p += 3 * Math.ceil(elements / 2);
    }
    p = (p + 3) & ~3;
  }
  if (p !== input.length || start !== output.length) throw new RangeError("Incomplete GLR weights");
  return new Uint8Array(output.buffer);
}

/** No URL, proxy, child worker or storage. The page supplies all bytes. */
export function configure(wasm: ArrayBuffer) {
  env.wasm.wasmBinary = wasm;
  env.wasm.numThreads = 1;
  env.wasm.proxy = false;
  env.logLevel = "error";
}

type Values = Uint8Array<ArrayBuffer> | Float32Array<ArrayBuffer>;
export type Predict = (rgb: Values) => Promise<Float32Array[]>;

/** One session at a time. Copy the outputs before releasing ORT's tensors. */
export async function usingModel<T>(
  graph: Uint8Array<ArrayBuffer>,
  side: number,
  work: (predict: Predict) => Promise<T>,
  weights?: Uint8Array<ArrayBuffer>,
) {
  const session = await InferenceSession.create(graph, {
    executionProviders: ["wasm"],
    ...(weights ? { externalData: [{ path: "w", data: weights }] } : {}),
  });
  try {
    return await work(async (rgb) => {
      const shape = [1, side, side, 3];
      const input =
        rgb instanceof Uint8Array
          ? new Tensor("uint8", rgb, shape)
          : new Tensor("float32", rgb, shape);
      let tensors: Tensor[] = [];
      try {
        tensors = Object.values(await session.run({ [session.inputNames[0]!]: input }));
        return tensors
          .map((tensor) => {
            const data = tensor.data;
            if (!(data instanceof Float32Array))
              throw new Error("Unexpected portrait model output");
            return data.slice();
          })
          .sort((a, b) => b.length - a.length);
      } finally {
        input.dispose();
        for (const tensor of tensors) tensor.dispose();
      }
    });
  } finally {
    await session.release();
  }
}

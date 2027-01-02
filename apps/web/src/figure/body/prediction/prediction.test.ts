import { describe, expect, it } from "vitest";
import { readFile, writeFile } from "../packing.ts";
import { colours } from "./colour.ts";
import { outlineTargets } from "./contour.ts";
import { type Box, locate, type Photo, tiles } from "./detect.ts";
import { measure } from "./landmarks.ts";

describe("the faces on a card", () => {
  it.each([
    [1024, 1536],
    [1536, 1024],
  ])("are looked for all over a card of %i by %i", (w, h) => {
    const boxes = tiles(w, h);
    for (const x of [0, w / 2, w - 86])
      for (const y of [0, h / 2, h - 86])
        expect(
          boxes.some(
            (b) =>
              b.side <= 480 &&
              x >= b.x &&
              y >= b.y &&
              x + 86 <= b.x + b.side &&
              y + 86 <= b.y + b.side,
          ),
        ).toBe(true);
  });

  it("uses a clear jaw boundary but ignores a narrow stripe or a flat crop", () => {
    const projected = Float64Array.of(-50, 0, 0, 0, -50, 0, 50, 0, 0);
    const xyz = Float64Array.of(-50, 1550, 100, 0, 1490, 120, 50, 1550, 100);
    const edge = (field: (x: number, y: number) => number) =>
      outlineTargets(field, projected, xyz, 2).get(3);
    const jaw = edge((_, y) => 100 + 70 * Math.tanh((y + 54) / 0.9));
    expect(jaw).toBeDefined();
    if (jaw) expect((jaw.target + 50 * jaw.ny) / 2).toBeGreaterThan(1.3);
    expect(edge((_, y) => (Math.abs(y + 52) < 1 ? 180 : 80))).toBeUndefined();
    expect(edge(() => 80)).toBeUndefined();
  });

  it("are found once each", async () => {
    let first = true;
    const photo = { width: 512, height: 512, crop: () => new Uint8ClampedArray(128 * 128 * 4) };
    const boxes = await locate(photo, async () => {
      const logits = new Float32Array(896),
        bounds = new Float32Array(896 * 16);
      if (first) {
        // Two anchors beside each other on one face.
        for (const i of [236, 237]) {
          logits[i] = i === 236 ? 3 : 1;
          bounds[16 * i + 2] = 25;
        }
        first = false;
      }
      return [bounds, logits];
    });
    expect(boxes).toHaveLength(1);
    expect(boxes[0]?.side).toBeCloseTo(224);
  });

  it("say why the largest could not be used", async () => {
    const model = readFile(
      writeFile(
        { steps: {}, counts: {}, regions: [], joints: [] },
        { marks: Uint16Array.of(0, 1), mirror: Uint16Array.of(1, 0), mean: new Float32Array(6) },
      ).buffer,
    );
    const photo = { width: 512, height: 512, crop: () => new Uint8ClampedArray(448 * 448 * 4) };
    const positions = Float32Array.from(
      { length: 729 * 2 },
      (_, i) => (448 * (i < 2 ? 1 : 11)) / 12,
    );
    const predict = async () => [positions, new Float32Array(729).fill(64)];
    const near = { x: 30, y: 30, side: 192 };
    const far = { x: 320, y: 80, side: 60 };
    expect((await measure(photo, [near, far], model, predict)).failure).toBe("unclear");
    expect((await measure(photo, [far, near], model, predict)).failure).toBe("small");
  });
});

describe("the colours of a face", () => {
  const head = { x: 64, y: 64, side: 128 };
  /** A picture of flat bands, each with the class the segmenter gives it, or none below 0. */
  const sample = (
    paint: (x: number, y: number) => [label: number, r: number, g: number, b: number],
    heads: Box[] = [head],
  ) => {
    const N = 256;
    const rgba = new Uint8ClampedArray(4 * N * N),
      logits = new Float32Array(6 * N * N);
    for (let i = 0; i < N * N; i++) {
      const [label, r, g, b] = paint(i % N, Math.floor(i / N));
      rgba.set([r, g, b, 255], 4 * i);
      if (label >= 0) logits[6 * i + label] = 10;
    }
    const photo: Photo = { width: N, height: N, crop: () => rgba };
    return colours(photo, head, heads, async () => [logits]);
  };

  it("come from its skin and hair, not from the clothes, the background or jewellery", async () => {
    const result = await sample((x, y) => {
      if (x < 85) return [5, 230, 200, 40];
      if (x > 177) return [0, 20, 210, 220];
      if (y > 168) return [4, 45, 190, 20];
      if (y < 75) return [1, 64, 32, 16];
      return [3, 172, 129, 105];
    });
    expect(result.skin?.sample[0]).toBeCloseTo(0.41254, 4);
    expect(result.hair?.sample[0]).toBeCloseTo(0.05127, 4);
  });

  it.each([
    ["uncertain", [-1, 174, 124, 91]],
    ["overexposed", [3, 255, 190, 168]],
    ["black and white", [3, 127, 127, 127]],
  ] as const)("are left out where the picture is %s", async (_, pixel) => {
    expect(await sample(() => [...pixel])).toEqual({});
  });

  it("leave out the hair of the face beside it", async () => {
    const paint = (x: number): [number, number, number, number] =>
      x > 184 ? [1, 87, 55, 32] : [0, 90, 120, 160];
    expect((await sample(paint)).hair).toBeDefined();
    expect((await sample(paint, [head, { x: 157, y: 64, side: 128 }])).hair).toBeUndefined();
  });
});

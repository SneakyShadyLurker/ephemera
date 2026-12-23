import { CREATOR_ART, type NodeMetaMap, type WorkflowGraph } from "@ephemera/core";
import sharp from "sharp";
import { imageHeader } from "../images.ts";
import { PRIVATE_LOAD_CLASS, PRIVATE_OUTPUT_CLASS } from "./allowlist.ts";
import { missing } from "./workflow.ts";

const CHECKPOINT = "sam3.1_multiplex_fp16.safetensors";
export const MASK_OUTPUT = "6";

/** Fixed private job. No user graph, scene text or model-written instruction enters it. */
export function faceMaskGraph(image: string, lease: string): WorkflowGraph {
  return {
    "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: CHECKPOINT } },
    "2": { class_type: PRIVATE_LOAD_CLASS, inputs: { image } },
    "3": { class_type: "CLIPTextEncode", inputs: { clip: ["1", 1], text: "face" } },
    "4": {
      class_type: "SAM3_Detect",
      inputs: {
        model: ["1", 0],
        image: ["2", 0],
        conditioning: ["3", 0],
        threshold: 0.5,
        refine_iterations: 2,
        individual_masks: false,
      },
    },
    "5": { class_type: "MaskToImage", inputs: { mask: ["4", 0] } },
    [MASK_OUTPUT]: {
      class_type: PRIVATE_OUTPUT_CLASS,
      inputs: { images: ["5", 0], job_id: lease },
    },
  };
}

export function canDetectFace(meta: NodeMetaMap, allowed: readonly string[]) {
  const graph = faceMaskGraph("readiness", "readiness");
  const { missingNodes } = missing({ graph, output: MASK_OUTPUT }, meta, allowed);
  // Absence of the loader's file list is also a refusal to send the portrait.
  return (
    missingNodes.length === 0 &&
    meta.get("CheckpointLoaderSimple")?.inputs.ckpt_name?.choices?.includes(CHECKPOINT) === true
  );
}

const { width, height } = CREATOR_ART;
const options = { limitInputPixels: width * height, failOn: "error" } as const;

/** Pad to the same canvas the lease decoder validates, leaving source pixels at their original size. */
export async function detectionPortrait(portrait: Uint8Array) {
  const size = await imageHeader(portrait);
  if (size.width > width || size.height > height) return undefined;
  const left = Math.floor((width - size.width) / 2);
  const top = Math.floor((height - size.height) / 2);
  const png = await sharp(portrait, options)
    .extend({ left, top, right: width - size.width - left, bottom: height - size.height - top })
    .png()
    .toBuffer();
  return { png: new Uint8Array(png), left, top, width: size.width, height: size.height };
}

/** Keep hair, ears and shoulders from the photograph, including pixels in holes in the mask. */
export async function faceReference(
  portrait: Uint8Array,
  frame: NonNullable<Awaited<ReturnType<typeof detectionPortrait>>>,
  mask: Uint8Array,
) {
  const pixels = await sharp(mask, options).extractChannel(0).raw().toBuffer();
  let minX: number = width;
  let minY: number = height;
  let maxX = -1;
  let maxY = -1;
  let area = 0;
  for (let y = 0; y < frame.height; y++) {
    const row = (frame.top + y) * width + frame.left;
    for (let x = 0; x < frame.width; x++) {
      if ((pixels[row + x] ?? 0) < 128) continue;
      area++;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  // Blank, tiny, sparse or implausibly shaped masks leave the classic crop in place.
  if (
    w < 16 ||
    h < 16 ||
    w > h * 1.6 ||
    h > w * 3 ||
    area < w * h * 0.25 ||
    area > frame.width * frame.height * 0.9
  )
    return undefined;
  const size = Math.max(w, h);
  const centre = minX + w / 2;
  const left = Math.max(0, Math.floor(centre - size));
  const top = Math.max(0, Math.floor(minY - size * 0.55));
  const right = Math.min(frame.width, Math.ceil(centre + size));
  const bottom = Math.min(frame.height, Math.ceil(maxY + 1 + size * 0.85));
  const png = await sharp(portrait, options)
    .extract({ left, top, width: right - left, height: bottom - top })
    .png()
    .toBuffer();
  return new Uint8Array(png);
}

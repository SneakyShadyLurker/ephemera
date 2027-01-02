import {
  type Accessories,
  type Bearing,
  type CastAnchor,
  cutFor,
  emptyCastAnchor,
  type FigureGesture,
  type FigureMotion,
  type FigureUserOverrides,
  type FigureView,
  HAIR_SWATCHES,
  type HairCondition,
  type HairStyle,
  type Makeup,
  readFigure,
} from "@ephemera/core";
import { walkSpeed } from "../body/motion.ts";
import { openStudio } from "../open.ts";
import { distance, measurements } from "../render/measure.ts";

export const subjects = {
  Petite: { height: "151 cm", weight: "45 kg", build: "slim" },
  Curvy: { height: "168 cm", weight: "74 kg", build: "curvy", breasts: "EU 75E" },
  Tall: { height: "189 cm", weight: "89 kg", build: "athletic", gender: "male" },
  Broad: { height: "176 cm", weight: "110 kg", build: "heavy", gender: "male" },
} satisfies Record<string, Partial<CastAnchor>>;

export interface Setup {
  subject: keyof typeof subjects;
  cut: HairStyle;
  bearing: Bearing;
  gesture: FigureGesture | "None";
  condition: HairCondition;
  colour: string;
  hairColour: NonNullable<FigureUserOverrides["hairColour"]> | null;
  accessories: Accessories | null;
  makeup: Makeup | null;
  motion: FigureMotion;
  angle: FigureView;
  hz: number;
  seconds: number;
}

export function baseColour(colour: string) {
  const swatch = HAIR_SWATCHES.find((s) => s.name === colour);
  if (!swatch) throw new Error("Choose a hair colour.");
  return swatch.value;
}

function synthetic({
  subject,
  cut,
  condition,
  colour,
  hairColour,
  makeup,
  accessories,
  bearing,
}: Setup) {
  const details: Partial<CastAnchor> = subjects[subject];
  const spec = readFigure({
    anchor: { ...emptyCastAnchor("Rowan", details.gender ?? "female"), age: "32", ...details },
  });
  const pigment = baseColour(colour);
  spec.hair = {
    ...spec.hair,
    ...cutFor(cut),
    style: cut,
    condition,
    root: pigment,
    tip: pigment,
    ...hairColour,
  };
  return {
    ...spec,
    bearing,
    ...(accessories && { accessories }),
    ...(makeup ? { makeup } : {}),
    naturalHair: pigment,
    statedAdult: true,
  };
}

export const SAMPLES = 15;

export type Take = Awaited<ReturnType<typeof capture>>;
type Frame = Awaited<ReturnType<ReturnType<typeof measurements>>> & { picture: ImageBitmap };

export async function capture(
  canvas: HTMLCanvasElement,
  setup: Setup,
  controller: AbortController,
  progress: (message: string) => void,
) {
  const { signal } = controller;
  progress("Preparing the stage…");
  const studio = await openStudio(canvas, () => controller.abort(), signal);
  const frames: Frame[] = [];
  try {
    const clock = studio.lab;
    if (!clock) throw new Error("Figure Lab needs a development build.");
    clock.start();
    studio.setClothed(true);
    const shape = await studio.invite("lab", synthetic(setup), signal);
    studio.show(["lab"], true);
    studio.setMotion(setup.motion);
    studio.look(setup.angle, false);
    await clock.ready();
    // Warm up the exact pipeline in use, without advancing the pose.
    await clock.step(0).done;
    if (setup.gesture !== "None") studio.gesture("lab", setup.gesture);
    const { hz, seconds } = setup;
    const measure = measurements(
      setup.motion === "walk" ? walkSpeed(shape.rig.legLength) / SAMPLES : 0,
    );
    const times: number[] = [];
    const total = hz * seconds;
    let memory = 0;
    for (let i = 0; i <= total; i++) {
      signal.throwIfAborted();
      const start = performance.now();
      const step = clock.step(i === 0 ? 0 : 1 / hz);
      memory = Math.max(memory, step.memory);
      if (i % (hz / SAMPLES) === 0) {
        // Copy in this task, while the current swap-chain texture is valid.
        const image = createImageBitmap(canvas, {
          resizeWidth: canvas.clientWidth,
          resizeHeight: canvas.clientHeight,
        });
        await step.done;
        const picture = await image;
        try {
          frames.push({ picture, ...(await measure(step, picture)) });
        } catch (error) {
          picture.close();
          throw error;
        }
        progress(`Sampling ${(i / hz).toFixed(2)} / ${seconds} s`);
      } else {
        await step.done;
        times.push(performance.now() - start);
      }
    }
    const { height, chest, waist, hips } = shape;
    times.sort((a, b) => a - b);
    return {
      setup,
      frames,
      contour: shape.clothedSkin.slice(),
      summary: {
        "Height · cm": height,
        "Chest · cm": chest,
        "Waist · cm": waist,
        "Hips · cm": hips,
        "Median · ms": times[Math.floor(times.length / 2)],
        "P95 · ms": times[Math.floor(times.length * 0.95)],
        "Tracked · MiB": memory / 2 ** 20,
      },
    };
  } catch (error) {
    for (const frame of frames) frame.picture.close();
    throw error;
  } finally {
    studio.dispose();
  }
}

export function contourDelta(a: Take, b: Take) {
  let peak = 0;
  for (let i = 0; i < a.contour.length; i += 4)
    peak = Math.max(peak, distance(a.contour, i, b.contour, i));
  return peak * 1000;
}

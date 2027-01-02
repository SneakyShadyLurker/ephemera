import {
  BEARINGS,
  FIGURE_MOTIONS,
  FIGURE_VIEWS,
  GESTURES,
  HAIR_CONDITIONS,
  HAIR_STYLES,
  HAIR_SWATCHES,
  hairPigment,
  makeupName,
} from "@ephemera/core";
import { useEffect, useMemo, useRef, useState } from "react";
import "../../styles.css";
import { AccessoryControls, accessorySummary } from "../AccessoryControls.tsx";
import { GUIDE_POINTS } from "../body/groom.ts";
import { HairColours } from "../LookColours.tsx";
import { MakeupControls } from "../MakeupControls.tsx";
import { lockAt } from "../render/measure.ts";
import {
  baseColour,
  capture,
  contourDelta,
  SAMPLES,
  type Setup,
  subjects,
  type Take,
} from "./capture.ts";
import "./lab.css";

type Slot = "A" | "B";
type Pin = { slot: Slot; frame: number; x: number; y: number; lock: number };
const initial: Setup = {
  subject: "Curvy",
  cut: "Shoulder waves",
  colour: "Chestnut",
  hairColour: null,
  accessories: null,
  makeup: null,
  condition: "Dry",
  bearing: "Neutral",
  gesture: "None",
  motion: "turn",
  angle: "face",
  hz: 60,
  seconds: 2,
};
const slots = ["A", "B"] as const;
const seconds = (i: number) => `${(i / SAMPLES).toFixed(2)} s`;
function Still({
  take,
  frame,
  pin,
  select,
}: {
  take: Take;
  frame: number;
  pin: Pin | undefined;
  select: (x: number, y: number, lock: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const sample = take.frames[frame];
  useEffect(() => {
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (!sample || !c || !ctx) return;
    const { picture, projected } = sample;
    ctx.drawImage(picture, 0, 0);
    if (!pin) return;
    ctx.strokeStyle = "#feb646";
    ctx.lineWidth = 2;
    ctx.beginPath();
    if (pin.lock >= 0) {
      const offset = pin.lock * GUIDE_POINTS * 3;
      for (let j = offset; j < offset + 3 * GUIDE_POINTS; j += 3) {
        const x = projected[j],
          y = projected[j + 1];
        if (x !== undefined && y !== undefined)
          ctx.lineTo(((x + 1) * c.width) / 2, ((1 - y) * c.height) / 2);
      }
    }
    ctx.stroke();
    if (pin.frame === frame) {
      ctx.beginPath();
      ctx.arc(pin.x * c.width, pin.y * c.height, 10, 0, Math.PI * 2);
      ctx.stroke();
    }
  }, [sample, pin, frame]);
  if (!sample) return null;
  return (
    <button
      type="button"
      className="still"
      aria-label="Pin a point or lock on this frame"
      onClick={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const x = e.detail ? (e.clientX - rect.x) / rect.width : 0.5;
        const y = e.detail ? (e.clientY - rect.y) / rect.height : 0.5;
        select(x, y, lockAt(sample.projected, x, y));
      }}
    >
      <canvas ref={canvas} width={sample.picture.width} height={sample.picture.height} />
    </button>
  );
}

const inspect = [
  "Image step · %",
  "Hair depth · mm",
  "Lock gap · mm",
  "Guide stretch · ×",
  "Bend · °",
  "Hand depth · mm",
  "Slide · mm",
  "Hips off support · mm",
  "Tissue step · mm",
] as const;
export function Lab() {
  const [setup, set] = useState(initial);
  const [takes, save] = useState<Partial<Record<Slot, Take>>>({});
  const [pin, mark] = useState<Pin>();
  const [frame, scrub] = useState(0);
  const [playing, play] = useState(false);
  const [progress, report] = useState("");
  const [error, warn] = useState("");
  const stage = useRef<HTMLDivElement>(null);
  const active = useRef<AbortController | null>(null);
  const [a, b] = [takes.A, takes.B];
  const limit = Math.min(a?.frames.length ?? Infinity, b?.frames.length ?? Infinity) - 1;
  const at = Math.min(frame, limit);
  const current = b ?? a;
  const natural = baseColour(setup.colour);
  const delta = useMemo(() => (a && b ? contourDelta(a, b) : undefined), [a, b]);
  const run = async (slot: Slot) => {
    if (active.current || !stage.current) return;
    warn("");
    play(false);
    const controller = new AbortController();
    active.current = controller;
    const canvas = document.createElement("canvas");
    stage.current.append(canvas);
    try {
      const take = await capture(canvas, setup, controller, report);
      for (const sample of takes[slot]?.frames ?? []) sample.picture.close();
      if (pin?.slot === slot) mark(undefined);
      save({ ...takes, [slot]: take });
      scrub(0);
    } catch (cause) {
      if (!controller.signal.aborted)
        warn(cause instanceof Error ? cause.message : "Capture failed.");
    }
    canvas.remove();
    active.current = null;
    report("");
  };
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => scrub((i) => (i + 1) % (limit + 1)), 1000 / SAMPLES);
    return () => clearInterval(timer);
  }, [playing, limit]);
  const choose = (
    label: string,
    key: Exclude<keyof Setup, "hairColour" | "makeup" | "accessories">,
    choices: readonly (string | number)[],
  ) => (
    <label>
      {label}
      <select
        value={setup[key]}
        onChange={(e) =>
          set({
            ...setup,
            [key]: typeof setup[key] === "number" ? Number(e.target.value) : e.target.value,
          })
        }
      >
        {choices.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </select>
    </label>
  );
  const row = (name: string, va?: number, vb?: number) => (
    <tr key={name}>
      <th scope="row">{name}</th>
      <td>{va?.toFixed(2) ?? "·"}</td>
      <td>{vb?.toFixed(2) ?? "·"}</td>
    </tr>
  );
  const jump = (i: number) => {
    play(false);
    scrub(i);
  };
  return (
    <main className="lab">
      <div ref={stage} className="stage" aria-hidden="true" />
      <section>
        <h1>Figure Lab</h1>
        <p>Synthetic figures · WebGPU</p>
        <fieldset disabled={!!progress}>
          {choose("Build", "subject", Object.keys(subjects))}
          {choose("Hair", "cut", HAIR_STYLES)}
          {choose(
            "Colour",
            "colour",
            HAIR_SWATCHES.map((c) => c.name),
          )}
          <details>
            <summary>Dye</summary>
            <HairColours
              base={{ root: natural, tip: natural }}
              value={setup.hairColour}
              source="Lab"
              change={(hairColour) => set({ ...setup, hairColour })}
            />
          </details>
          <details>
            <summary>Makeup · {makeupName(setup.makeup ?? undefined)}</summary>
            <MakeupControls value={setup.makeup} change={(makeup) => set({ ...setup, makeup })} />
          </details>
          <details>
            <summary>Accessories · {accessorySummary(undefined, setup.accessories)}</summary>
            <AccessoryControls
              value={setup.accessories}
              change={(accessories) => set({ ...setup, accessories })}
            />
          </details>
          {choose("Condition", "condition", HAIR_CONDITIONS)}
          {choose("Motion", "motion", FIGURE_MOTIONS)}
          {(setup.motion === "idle" || setup.motion === "standing") && (
            <>
              {choose("Bearing", "bearing", BEARINGS)}
              {choose("Gesture", "gesture", ["None", ...GESTURES])}
            </>
          )}
          {choose("Camera", "angle", FIGURE_VIEWS)}
          {choose("Display fps", "hz", [30, 60, 120])}
          {choose("Seconds", "seconds", [1, 2, 4, 6])}
          <div className="actions">
            {slots.map((slot) => (
              <button type="button" key={slot} onClick={() => void run(slot)}>
                Capture {slot}
              </button>
            ))}
          </div>
        </fieldset>
        {progress && (
          <button type="button" onClick={() => active.current?.abort()}>
            Stop capture
          </button>
        )}
        <p role="status">
          {progress ||
            error ||
            "Takes stay in this tab. Choose a point on a frame to mark it or follow a lock."}
        </p>
      </section>
      <section>
        <div className="comparison">
          {slots.map((slot) => {
            const take = takes[slot],
              s = take?.setup;
            return (
              <figure key={slot}>
                <figcaption>
                  <strong>{slot}</strong>
                  {s
                    ? `${s.subject} · ${s.motion} · ${s.angle} · ${s.hz} fps`
                    : slot === "A"
                      ? "Reference"
                      : "Comparison"}
                </figcaption>
                {take && s ? (
                  <>
                    <Still
                      take={take}
                      frame={at}
                      pin={pin?.slot === slot ? pin : undefined}
                      select={(x, y, lock) => {
                        play(false);
                        mark({ slot, frame: at, x, y, lock });
                      }}
                    />
                    <p>
                      {s.cut} · {s.hairColour ? hairPigment(s.hairColour) : s.colour} ·{" "}
                      {s.condition}
                      {(s.motion === "idle" || s.motion === "standing") &&
                        ` · ${s.bearing}${s.gesture === "None" ? "" : ` · ${s.gesture}`}`}
                      {s.makeup ? ` · ${makeupName(s.makeup)}` : ""}
                      {s.accessories ? ` · ${accessorySummary(undefined, s.accessories)}` : ""}
                    </p>
                    <button type="button" disabled={!!progress} onClick={() => set(s)}>
                      Use settings
                    </button>
                  </>
                ) : (
                  <div className="empty">{slot}</div>
                )}
              </figure>
            );
          })}
        </div>
        {current && (
          <>
            <div className="actions">
              <button type="button" onClick={() => play(!playing)}>
                {playing ? "Pause" : "Play"}
              </button>
              <input
                aria-label="Frame"
                type="range"
                min={0}
                max={limit}
                value={at}
                onChange={(e) => jump(e.currentTarget.valueAsNumber)}
              />
              <output>{seconds(at)}</output>
            </div>
            {pin && (
              <div className="actions">
                <button type="button" onClick={() => jump(pin.frame)}>
                  Pin {pin.slot} · {seconds(pin.frame)}
                  {pin.lock >= 0 ? ` · lock ${pin.lock}` : ""}
                </button>
                <button type="button" onClick={() => mark(undefined)}>
                  Clear pin
                </button>
              </div>
            )}
            <h2>Frames to inspect · {b ? "B" : "A"}</h2>
            <p>Peaks are inspection cues. Confirm visible issues on the image.</p>
            <div className="actions peaks">
              {inspect.map((name) => {
                let i = 0,
                  peak = 0;
                for (const [j, sample] of current.frames.entries()) {
                  if (j > limit) break;
                  if (sample.values[name] > peak) {
                    peak = sample.values[name];
                    i = j;
                  }
                }
                const sample = current.frames[i];
                if (!sample || !peak) return null;
                return (
                  <button type="button" key={name} onClick={() => jump(i)}>
                    {name} · {seconds(i)}
                    {name === "Hair depth · mm" && sample.suspect >= 0
                      ? ` · lock ${sample.suspect}`
                      : ""}
                  </button>
                );
              })}
            </div>
          </>
        )}
      </section>
      <aside>
        <h2>Measurements</h2>
        {current ? (
          <>
            <table>
              <thead>
                <tr>
                  <th>Take</th>
                  <th>A</th>
                  <th>B</th>
                </tr>
              </thead>
              <tbody>
                {(Object.keys(current.summary) as (keyof Take["summary"])[]).map((k) =>
                  row(k, a?.summary[k], b?.summary[k]),
                )}
                {a && b && row("Contour Δ · mm", 0, delta)}
              </tbody>
              <tbody>
                {(
                  Object.keys(
                    current.frames[at]?.values ?? {},
                  ) as (keyof Take["frames"][number]["values"])[]
                ).map((k) => row(k, a?.frames[at]?.values[k], b?.frames[at]?.values[k]))}
              </tbody>
            </table>
            <p>
              Frame times include the GPU fence and exclude readback frames. Memory covers resources
              tracked by the renderer. Image step includes motion. Hips off support measures how far
              the pelvis projects beyond the grounded feet.
            </p>
          </>
        ) : (
          <p>Capture a take to inspect contact, stretch and recovery at each sample.</p>
        )}
      </aside>
    </main>
  );
}

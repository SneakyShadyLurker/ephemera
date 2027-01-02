import { MAKEUP, type Makeup, makeupName, makeupSchema, makeups } from "@ephemera/core";
import { Button } from "@/components/ui/button";
import { Choice, ColourStop, Percent } from "./AppearanceFields.tsx";

export function MakeupControls({
  base,
  value,
  change,
}: {
  base?: Makeup | undefined;
  value: Makeup | null;
  change: (next: Makeup | null) => void;
}) {
  const wearing = value ?? base ?? MAKEUP.None;
  const name = makeupName(wearing);
  const patch = (changes: Partial<Makeup>) => change({ ...wearing, ...changes });
  const tint = (
    key: "mascara" | "liner" | "shadow" | "lipstick" | "blush" | "paint",
    label: string,
  ) => {
    const stop = wearing[key];
    return (
      <div className="grid min-w-0 grid-cols-2 items-center gap-2">
        <ColourStop
          label={label}
          value={stop.colour}
          change={(colour) => patch({ [key]: { colour, amount: stop.amount || 0.65 } })}
        />
        <Percent
          label={`${label} strength`}
          value={stop.amount}
          change={(amount) => patch({ [key]: { ...stop, amount } })}
        />
      </div>
    );
  };
  const strength = (
    key: "coverage" | "highlight" | "contour" | "freckles" | "gloss",
    label: string,
  ) => <Percent label={label} value={wearing[key]} change={(n) => patch({ [key]: n })} />;
  const choice = (
    key: "correction" | "finish" | "line" | "shade" | "placement" | "lipFinish" | "mark" | "motif",
    label: string,
  ) => (
    <Choice
      label={label}
      options={makeupSchema.shape[key].options}
      value={wearing[key]}
      change={(v) => patch({ [key]: v })}
    />
  );
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-note text-reed">
          {value ? "Edited" : base ? "From card" : "No makeup"}
        </span>
        {value && (
          <Button
            size="text"
            variant="quiet"
            onClick={() => change(null)}
            aria-label="Reset makeup"
          >
            Reset
          </Button>
        )}
      </div>
      <Choice
        label="Makeup preset"
        value={name}
        options={name === "Custom" ? ["Custom", ...makeups] : makeups}
        change={(v) => {
          if (v !== "Custom") change(MAKEUP[v]);
        }}
      />
      <div className="grid gap-1">
        {strength("coverage", "Foundation coverage")}
        <div className="grid grid-cols-2 gap-2">
          {choice("correction", "Correction")}
          {choice("finish", "Skin finish")}
        </div>
      </div>
      <div className="grid gap-2 border-rush border-t pt-3">
        {tint("mascara", "Mascara")}
        {tint("liner", "Eyeliner")}
        {tint("shadow", "Eyeshadow")}
        <div className="grid grid-cols-2 gap-2">
          {choice("line", "Liner shape")}
          {choice("shade", "Shadow shape")}
        </div>
      </div>
      <div className="grid gap-2 border-rush border-t pt-3">
        {tint("blush", "Blush")}
        {choice("placement", "Blush placement")}
        <div className="grid grid-cols-2 gap-2">
          {strength("contour", "Contour")}
          {strength("highlight", "Highlighter")}
        </div>
      </div>
      <div className="grid gap-2 border-rush border-t pt-3">
        {tint("lipstick", "Lip colour")}
        <div className="grid grid-cols-2 gap-2">
          {choice("lipFinish", "Lip finish")}
          {strength("gloss", "Gloss")}
        </div>
      </div>
      <div className="grid gap-2 border-rush border-t pt-3">
        {strength("freckles", "Faux freckles")}
        {choice("mark", "Beauty mark")}
        {tint("paint", "Face paint")}
        {choice("motif", "Design")}
      </div>
    </div>
  );
}

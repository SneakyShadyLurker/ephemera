import type { FigureFact, FigureSpec } from "@ephemera/core";
import { cn } from "@/lib/cn";
import { GROUP_HEADING } from "../sheet/fields.ts";
import type { Sitter } from "./match.ts";

/** What the tape reads on the finished body, in whole centimetres. */
export interface Girths {
  specKey: string;
  chest: number;
  underbust: number;
  waist: number;
  hips: number;
}

const LABELS: Record<FigureFact["key"], string> = {
  age: "Age",
  height: "Height",
  weight: "Weight",
  build: "Build",
  bust: "Bust",
  skin: "Skin",
  face: "Face",
  eyes: "Eyes",
  hair: "Hair",
  grooming: "Grooming",
};

/** Whether the finished body has the girths the card states, to the centimetre. */
const meets = (built: Girths, stated: FigureSpec["girths"]): boolean =>
  stated?.exact === true &&
  stated.waist !== undefined &&
  stated.hips !== undefined &&
  Math.abs(built.waist - stated.waist) <= 1 &&
  Math.abs(built.hips - stated.hips) <= 1;

/** One value and whether it is estimated or user-edited. */
function Fact({
  label,
  value,
  note,
}: {
  label: string;
  value: string;
  note?: "estimated" | "edited" | undefined;
}) {
  return (
    <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 border-rush border-t py-1.5 text-note">
      <dt className="text-reed">{label}</dt>
      <dd className="min-w-0 text-ink [overflow-wrap:anywhere] first-letter:uppercase">
        {value}
        {note !== undefined && <span className="text-meta text-reed"> ({note})</span>}
      </dd>
    </div>
  );
}

/** What one person's figure rests on: the card's own words, and what is typical where it is silent. */
export function FigureFacts({
  person: { name, spec, fit },
  girths,
  heading,
}: {
  person: Sitter;
  /** Undefined until the body is built. */
  girths: Girths | undefined;
  /** Whether the person needs naming, beside others. */
  heading: boolean;
}) {
  return (
    <section aria-label={name} className="grid gap-1.5">
      {heading && <h3 className={cn(GROUP_HEADING, "[overflow-wrap:anywhere]")}>{name}</h3>}
      <dl>
        {spec.facts.map(({ key, value, from }) => {
          if (
            fit &&
            (key === "face" || (key === "skin" && fit.skin) || (key === "hair" && fit.hair))
          )
            return (
              <Fact
                key={key}
                label={LABELS[key]}
                value={key === "face" ? "Fitted to portrait" : "Colour from portrait"}
              />
            );
          return (
            <Fact
              key={key}
              label={LABELS[key]}
              value={value}
              note={from === "estimate" ? "estimated" : from === "user" ? "edited" : undefined}
            />
          );
        })}
        {girths !== undefined && <Fact label="Chest" value={`${girths.chest} cm around`} />}
        {girths !== undefined && spec.proportions.underbustGirth !== undefined && (
          <Fact
            label="Underbust"
            value={`${girths.underbust} cm around`}
            note={
              Math.abs(girths.underbust - spec.proportions.underbustGirth) > 1
                ? "estimated"
                : undefined
            }
          />
        )}
        <Fact
          label="Girths"
          value={
            girths === undefined
              ? "Not measured yet"
              : `Waist ${girths.waist} cm, hips ${girths.hips} cm`
          }
          note={girths !== undefined && !meets(girths, spec.girths) ? "estimated" : undefined}
        />
      </dl>
    </section>
  );
}

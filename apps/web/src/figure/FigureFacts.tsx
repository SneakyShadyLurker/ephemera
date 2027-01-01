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

const meets = (built: number, stated: number | null | undefined) =>
  stated != null && Math.abs(built - stated) <= 1;

/** A single stated tape says nothing about its neighbour. */
function girthNote(built: Girths, stated: FigureSpec["girths"]) {
  if (!stated?.exact) return "estimated";
  const waist = meets(built.waist, stated.waist);
  const hips = meets(built.hips, stated.hips);
  if (waist && hips) return undefined;
  if (waist) return "hips estimated";
  if (hips) return "waist estimated";
  return "estimated";
}

/** One value and whether it is estimated or user-edited. */
function Fact({
  label,
  value,
  note,
}: {
  label: string;
  value: string;
  note?: ReturnType<typeof girthNote> | "edited";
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
  person: { name, spec, fit, current },
  girths,
  unavailable,
  heading,
}: {
  person: Sitter;
  /** Undefined until the body is built. */
  girths: Girths | undefined;
  unavailable: boolean;
  /** Whether the person needs naming, beside others. */
  heading: boolean;
}) {
  return (
    <section aria-label={name} className="grid gap-1.5">
      {heading && <h3 className={cn(GROUP_HEADING, "[overflow-wrap:anywhere]")}>{name}</h3>}
      <dl>
        {current && <Fact label="Now" value={current} />}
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
        {girths !== undefined && (
          <Fact
            label="Chest"
            value={`${girths.chest} cm around`}
            note={meets(girths.chest, spec.proportions.bustGirth) ? undefined : "estimated"}
          />
        )}
        {girths !== undefined && spec.proportions.underbustGirth !== undefined && (
          <Fact
            label="Underbust"
            value={`${girths.underbust} cm around`}
            note={
              meets(girths.underbust, spec.proportions.underbustGirth) ? undefined : "estimated"
            }
          />
        )}
        <Fact
          label="Girths"
          value={
            girths === undefined
              ? unavailable
                ? "Needs a 3D preview"
                : "Not measured yet"
              : `Waist ${girths.waist} cm, hips ${girths.hips} cm`
          }
          note={girths && girthNote(girths, spec.girths)}
        />
      </dl>
      {current && <p className="text-meta text-reed">The editor keeps the saved measurements.</p>}
    </section>
  );
}

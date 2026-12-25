import type { FigureFact, FigureRefusal, FigureSpec } from "@ephemera/core";
import { cn } from "@/lib/cn";
import { GROUP_HEADING, HELP } from "../sheet/fields.ts";
import type { FigurePerson } from "./people.ts";

/** What the tape reads on the finished body, in whole centimetres. */
export interface Girths {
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
};

/** Why someone has no figure, in words. The body model holds adults alone. */
const REFUSALS: Record<FigureRefusal, string> = {
  age_unknown: "Not drawn: the card gives no clear adult age.",
  under_age: "Not drawn: figures are of adults only.",
};

/** Whether the finished body has the girths the card states, to the centimetre. */
const meets = (built: Girths, stated: FigureSpec["girths"]): boolean =>
  stated?.exact === true &&
  Math.abs(built.waist - stated.waist) <= 1 &&
  Math.abs(built.hips - stated.hips) <= 1;

/** One value and, where the card does not say it, that it is an estimate. */
function Fact({ label, value, estimated }: { label: string; value: string; estimated: boolean }) {
  return (
    <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 border-rush border-t py-1.5 text-note">
      <dt className="text-reed">{label}</dt>
      <dd className="min-w-0 text-ink [overflow-wrap:anywhere] first-letter:uppercase">
        {value}
        {estimated && <span className="text-meta text-reed"> (estimated)</span>}
      </dd>
    </div>
  );
}

/** What one person's figure rests on: the card's own words, and what is typical where it is silent. */
export function FigureFacts({
  person: { name, reading },
  girths,
  heading,
}: {
  person: FigurePerson;
  /** Undefined until the body is built. */
  girths: Girths | undefined;
  /** Whether the person needs naming, beside others. */
  heading: boolean;
}) {
  return (
    <section aria-label={name} className="grid gap-1.5">
      {heading && <h3 className={cn(GROUP_HEADING, "[overflow-wrap:anywhere]")}>{name}</h3>}
      {reading.ok ? (
        <dl>
          {reading.spec.facts.map(({ key, value, from }) => (
            <Fact key={key} label={LABELS[key]} value={value} estimated={from === "estimate"} />
          ))}
          <Fact
            label="Girths"
            value={
              girths === undefined
                ? "Not measured yet"
                : `Waist ${girths.waist} cm, hips ${girths.hips} cm`
            }
            estimated={girths !== undefined && !meets(girths, reading.spec.girths)}
          />
        </dl>
      ) : (
        <p className={HELP}>{REFUSALS[reading.reason]}</p>
      )}
    </section>
  );
}

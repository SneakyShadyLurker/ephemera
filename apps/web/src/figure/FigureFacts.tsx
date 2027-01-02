import { describeEyes, type FigureFact, type FigureSpec, hairPigment } from "@ephemera/core";
import { EditIcon } from "@/components/icons";
import { cn } from "@/lib/cn";
import { GROUP_HEADING } from "../sheet/fields.ts";
import { cutName, EyeSwatch, HairSwatch, strandLength } from "./LookSwatches.tsx";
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

type EditLook = (feature: "Hair" | "Eyes") => void;

/** The sample always follows the displayed person, including a preview.
 * Keep the original phrasing when it carries additional details like eye shape. */
function LookFact({
  person,
  fact,
  onEdit,
}: {
  person: Sitter;
  fact: FigureFact;
  onEdit: EditLook | undefined;
}) {
  const { name, spec, fit, currentColours } = person;
  const { hair, eyes } = spec;
  const isHair = fact.key === "hair";
  const label = isHair ? "Hair" : "Eyes";
  const fromPhoto = isHair ? fit?.hair : fit?.eyes;
  const fromStory = isHair ? currentColours?.hair : currentColours?.eyes;
  const note = fromStory
    ? "Now"
    : fromPhoto
      ? isHair
        ? "Colour from portrait"
        : "Iris from portrait"
      : fact.from === "user"
        ? "Edited"
        : fact.from === "estimate"
          ? "Estimated"
          : undefined;
  const title = isHair ? cutName(hair) : describeEyes(eyes);
  const eyeDetail = fact.value
    .toLowerCase()
    .replace(new RegExp(`\\b${title.toLowerCase()}\\b`, "u"), "")
    .replace(/^[, ]+|[, ]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const detail = isHair
    ? hair.length > 0
      ? [
          hairPigment(hair),
          strandLength(hair.length),
          hair.condition === "Dry" ? undefined : hair.condition,
        ]
          .filter(Boolean)
          .join(" · ")
      : undefined
    : !note && !eyes.right && eyeDetail !== "eyes" && eyeDetail !== "eye"
      ? eyeDetail
      : undefined;
  const sample = isHair ? (
    hair.length > 0 && <HairSwatch hair={hair} natural={spec.naturalHair} />
  ) : (
    <EyeSwatch eyes={eyes} />
  );
  const value = (
    <span className="grid min-w-0 flex-1 [overflow-wrap:anywhere]">
      <span className="text-note font-medium text-ink">
        {title}
        {note && <span className="font-normal text-meta text-reed"> · {note}</span>}
      </span>
      {detail && <span className="text-meta text-reed first-letter:uppercase">{detail}</span>}
    </span>
  );
  return (
    <div className="relative grid min-h-14 grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-x-3 border-rush border-t text-note">
      <dt className="flex items-center justify-between gap-1 text-reed">
        {label}
        {sample}
      </dt>
      <dd className="min-w-0">
        {onEdit ? (
          <button
            type="button"
            data-look-shortcut=""
            onClick={() => onEdit(label)}
            className="group flex min-h-14 w-full items-center gap-1.5 py-2 text-left outline-none after:absolute after:inset-0 after:rounded-md after:transition-colors after:duration-(--duration-tint-quick) hover:after:bg-dusk/5 focus-visible:after:ring-2 focus-visible:after:ring-dusk"
          >
            <span className="sr-only">
              Edit {label.toLowerCase()} for {name},{" "}
            </span>
            {value}
            <EditIcon
              size={16}
              className="mr-1 shrink-0 text-reed transition-[color,transform] duration-(--duration-quick) ease-spring group-hover:text-dusk motion-safe:group-hover:-translate-y-0.5"
            />
          </button>
        ) : (
          value
        )}
      </dd>
    </div>
  );
}

/** What one person's figure rests on: the card's own words, and what is typical where it is silent. */
export function FigureFacts({
  person,
  onEdit,
  girths,
  unavailable,
  heading,
}: {
  person: Sitter;
  onEdit?: EditLook | undefined;
  /** Undefined until the body is built. */
  girths: Girths | undefined;
  unavailable: boolean;
  /** Whether the person needs naming, beside others. */
  heading: boolean;
}) {
  const { name, spec, fit, current } = person;
  return (
    <section aria-label={name} className="grid gap-1.5">
      {heading && <h3 className={cn(GROUP_HEADING, "[overflow-wrap:anywhere]")}>{name}</h3>}
      <dl>
        {current && <Fact label="Now" value={current} />}
        {spec.facts.map((fact) => {
          const { key, value, from } = fact;
          if (key === "hair" || key === "eyes")
            return <LookFact key={key} person={person} fact={fact} onEdit={onEdit} />;
          if (fit && (key === "face" || (key === "skin" && fit.skin)))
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

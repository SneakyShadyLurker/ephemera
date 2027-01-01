import {
  BREAST_SHAPES,
  type BreastShape,
  BUTT_SHAPES,
  type ButtShape,
  estimatedBand,
  FACE_REGIONS,
  FACE_TRAITS,
  type FaceTrait,
  FIGURE_RANGE,
  type FigureBeard,
  type FigureIntimate,
  type FigurePubic,
  type FigureSpec,
  type FigureUserOverrides,
  FRECKLE_ZONES,
  type FreckleZones,
  faceValues,
  HAIR_CONDITIONS,
  HAIR_STYLES,
  type HairCondition,
  type HairDressing,
  type HairStyle,
  isFaceShift,
  NIPPLE_SHAPES,
  type NippleShape,
  PUBIC_LABELS,
  PUBIC_STYLES,
  SCULPT,
  SCULPT_KEYS,
  type SculptKey,
  skinDetails,
  TAN_LINES,
  type TanLines,
  VULVA_SHAPES,
  type VulvaShape,
} from "@ephemera/core";
import { hashKey, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  type ReactNode,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { motionMs } from "@/app/motion-tokens.ts";
import { scrollBehavior } from "@/app/reduced-motion.ts";
import { CheckIcon, InfoIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { DisclosureChevron, SUMMARY_LINE, Unfold } from "@/components/ui/disclosure";
import { NumberField } from "@/components/ui/number-field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { cn } from "@/lib/cn";
import { HELP } from "../sheet/fields.ts";
import { FACE_HELP, SCULPT_HELP } from "./anatomy-help.ts";
import { compose, waistGrowth } from "./body/person.ts";
import type { HairSession } from "./HairTools.tsx";
import { applyPortraitFace } from "./match.ts";
import type { FigurePerson } from "./people.ts";
import { commitFigureProfile, FIGURE_PROFILE_KEY, patchFigureSubject } from "./queries.ts";
import type { RefitFigure } from "./use-reading.ts";

const PROPORTIONS = [
  ["shoulders", "Shoulders", "Broaden the frame across the shoulders."],
  ["legRatio", "Leg length", "Give the legs more of the total height and shorten the torso."],
  ["thighs", "Thighs", "Add fullness around the upper legs."],
  ["arms", "Arms", "Thicken the upper arms between the shoulder and elbow."],
  [
    "hipBreadth",
    "Hip width",
    "Widen the hips from side to side. A fixed hip measurement leaves less room at the back.",
  ],
  [
    "glutes",
    "Glutes",
    "Move the seat farther back. With a fixed hip measurement, this can narrow the hips.",
  ],
  [
    "belly",
    "Belly",
    "Push the lower abdomen forward. A saved belly setting takes priority over growth during a story.",
  ],
] as const;

const untouched: HairDressing = {};
interface Draft
  extends Record<SculptKey, number>,
    Record<FaceTrait, number | null>,
    Record<(typeof PROPORTIONS)[number][0], number> {
  waistCm: number;
  hipsCm: number;
  chestCm: number;
  underbustCm: number | null;
  breastLeftShare: number;
  anatomy: FigureIntimate["anatomy"];
  penisForeskin: FigureIntimate["penis"]["foreskin"];
  penisLeftLower: 1 | -1;
  beard: FigureBeard;
  parting: FigureSpec["hair"]["parting"];
  dressing: HairDressing;
  fringe: boolean;
  canTrimSides: boolean;
  length: number;
  sides: number;
  volume: number;
  curl: number;
  mess: number;
  age: number;
  height: number;
  weight: number;
  activity: number;
  breast: number;
  breastShape: BreastShape;
  nippleShape: NippleShape;
  buttShape: ButtShape;
  vulvaShape: VulvaShape;
  skinTone: number;
  undertone: number;
  freckles: number;
  freckleZones: FreckleZones;
  moles: number;
  sunExposure: number;
  tanLines: TanLines;
  skinSheen: number;
  bodyGrain: number;
  vascularity: number;
  stretchMarks: number;
  skinBlemishes: number;
  bodyHair: number;
  cellulite: number;
  bodyScars: number;
  pubic: FigurePubic;
  hairstyle: HairStyle | "From card" | "Custom";
  hairCondition: HairCondition | "From card";
}

const BREAST_LABELS: Record<BreastShape, string> = {
  round: "Round",
  perky: "Perky",
  augmented: "Augmented",
  full: "Full",
  teardrop: "Teardrop",
  bell: "Bell",
  athletic: "Athletic",
  eastWest: "East-west",
  sideSet: "Side-set",
  closeSet: "Close-set",
  conical: "Conical",
  relaxed: "Saggy / Relaxed",
  slender: "Slender",
  asymmetric: "Asymmetric",
};

const BUTT_LABELS: Record<ButtShape, string> = {
  round: "Round",
  bubble: "Bubble",
  heart: "Heart",
  pear: "Pear",
  square: "Square",
  vShape: "V-shape",
  athletic: "Athletic",
  saggy: "Saggy / Relaxed",
  flat: "Flat",
};

const NIPPLE_LABELS: Record<NippleShape, string> = {
  classic: "Classic",
  petite: "Petite / Button",
  puffy: "Puffy",
  prominent: "Prominent",
  broad: "Broad",
  conical: "Conical",
  flat: "Flat",
  inverted: "Inverted",
  bumpy: "Bumpy",
  saucer: "Wide areola",
};

const VULVA_LABELS: Record<VulvaShape, string> = {
  closed: "Closed",
  tulip: "Tulip",
  horseshoe: "Horseshoe",
  curtain: "Curtain",
  butterfly: "Butterfly",
  asymmetric: "Asymmetric",
  puffy: "Puffy",
  open: "Open",
};

const FRECKLE_ZONE_LABELS: Record<FreckleZones, string> = {
  auto: "Natural",
  face: "Face only",
  shoulders: "Shoulders & arms",
  body: "Full body",
};

const TAN_LINE_LABELS: Record<TanLines, string> = {
  none: "None",
  bikini: "Bikini",
  onePiece: "One-piece",
  shorts: "Shorts & tank",
  farmer: "T-shirt & shorts",
};

// Use the slider's precision for both its starting point and its changes.
// Moving back to the displayed value then clears the edit.
const sculptDigits: Partial<Record<SculptKey, number>> = {
  penisErectAngle: 0,
  penisFlaccidLength: 1,
  penisFlaccidGirth: 1,
  penisErectLength: 1,
  penisErectGirth: 1,
};

export function draftFromSpec(
  spec: FigureSpec,
  overrides?: FigureUserOverrides,
  cardWeeks = 0,
): Draft {
  const face = Object.fromEntries(
    FACE_TRAITS.map((key) => [key, overrides?.face?.[key] ?? null]),
  ) as Record<FaceTrait, number | null>;
  const sd = skinDetails(spec);
  const sizes = compose(spec);
  const growth =
    overrides?.waist === undefined && overrides?.proportions?.belly === undefined
      ? waistGrowth(cardWeeks, spec.height)
      : 0;
  const { breasts, penis, anatomy } = spec.intimate;
  const { length, sides, curl, volume, mess, parting, fringe } = spec.hair;
  const shape = Object.fromEntries(
    SCULPT_KEYS.map((key) => [
      key,
      Number(SCULPT[key].read(spec.intimate).toFixed(sculptDigits[key] ?? 2)),
    ]),
  ) as Record<SculptKey, number>;
  return {
    ...face,
    ...shape,
    anatomy,
    waistCm:
      spec.girths?.waist ??
      Math.max(
        FIGURE_RANGE.waist[0],
        Math.min(FIGURE_RANGE.waist[1], Math.round(sizes.waist + growth)),
      ),
    hipsCm:
      spec.girths?.hips ??
      Math.max(FIGURE_RANGE.hips[0], Math.min(FIGURE_RANGE.hips[1], Math.round(sizes.hips))),
    chestCm: spec.proportions.bustGirth ?? Math.round(sizes.chest),
    underbustCm: spec.proportions.underbustGirth ?? null,
    breastLeftShare: Number((breasts.measuredLeftShare ?? (1 + breasts.asymmetry) / 2).toFixed(2)),
    penisForeskin: penis.foreskin,
    penisLeftLower: penis.leftLower,
    beard: spec.beard,
    parting,
    dressing: spec.hair.dressing ?? untouched,
    fringe,
    canTrimSides: spec.hair.style !== "Cornrows",
    length: Number(length.toFixed(2)),
    sides: Number(sides.toFixed(2)),
    curl: Number(curl.toFixed(2)),
    volume: Number(volume.toFixed(2)),
    mess: Number(mess.toFixed(2)),
    age: Math.round(spec.age),
    height: Math.round(spec.height),
    weight: Math.round(spec.weight),
    activity: Number(spec.activity.toFixed(1)),
    shoulders: Number(spec.proportions.shoulders.toFixed(1)),
    legRatio: Number(spec.proportions.legRatio.toFixed(1)),
    thighs: Number(spec.proportions.thighs.toFixed(1)),
    arms: Number(spec.proportions.arms.toFixed(1)),
    hipBreadth: Number((spec.proportions.hipBreadth ?? 0).toFixed(1)),
    glutes: Number(spec.proportions.glutes.toFixed(1)),
    belly: Number(spec.proportions.belly.toFixed(1)),
    breast: spec.breast,
    breastShape: spec.intimate.breasts.shape,
    nippleShape: spec.intimate.nipples.shape,
    buttShape: spec.intimate.butt.shape,
    vulvaShape: spec.intimate.vulva.shape,
    skinTone: Number(spec.skin.tone.toFixed(2)),
    undertone: Number(spec.skin.undertone.toFixed(2)),
    freckles: Number(spec.skin.freckles.toFixed(2)),
    freckleZones: sd.freckleZones,
    moles: Number(sd.moles.toFixed(2)),
    sunExposure: Number(sd.sunExposure.toFixed(2)),
    tanLines: sd.tanLines,
    skinSheen: Number(sd.sheen.toFixed(2)),
    bodyGrain: Number(sd.grain.toFixed(2)),
    vascularity: Number(sd.vascularity.toFixed(2)),
    stretchMarks: Number(sd.stretchMarks.toFixed(2)),
    skinBlemishes: Number(sd.blemishes.toFixed(2)),
    bodyHair: Number(sd.bodyHair.toFixed(2)),
    cellulite: Number(sd.cellulite.toFixed(2)),
    bodyScars: Number(sd.scars.toFixed(2)),
    pubic: spec.pubic,
    hairstyle: overrides?.hairstyle ?? (overrides?.hair ? "Custom" : "From card"),
    hairCondition: overrides?.hairCondition ?? "From card",
  };
}

/** A dressing is the one structured edit. Returning to the same strokes
 * must release the field so a refreshed profile can supply its new value. */
function sameEdit(key: PropertyKey, a: unknown, b: unknown) {
  return a === b || (key === "dressing" && hashKey([a]) === hashKey([b]));
}

export function diffToOverrides(base: Draft, next: Draft): FigureUserOverrides | null {
  const patch: FigureUserOverrides = {};
  for (const key of FACE_TRAITS)
    if (next[key] !== base[key]) {
      patch.face ??= {};
      patch.face[key] = next[key];
    }
  if (next.hairstyle !== base.hairstyle && next.hairstyle !== "Custom")
    patch.hairstyle = next.hairstyle === "From card" ? null : next.hairstyle;
  if (next.hairCondition !== base.hairCondition)
    patch.hairCondition = next.hairCondition === "From card" ? null : next.hairCondition;
  for (const key of ["age", "height", "weight", "activity", "waistCm", "hipsCm", "breast"] as const)
    if (next[key] !== base[key]) patch[key] = next[key];
  if (next.beard !== base.beard) patch.beard = next.beard;
  const hair: NonNullable<FigureUserOverrides["hair"]> = {};
  for (const key of ["length", "sides", "curl", "volume", "mess"] as const)
    if (next[key] !== base[key]) hair[key] = next[key];
  if (next.fringe !== base.fringe) hair.fringe = next.fringe;
  if (next.parting !== base.parting) hair.parting = next.parting;
  if (!sameEdit("dressing", next.dressing, base.dressing)) hair.dressing = next.dressing;
  if (Object.keys(hair).length) patch.hair = hair;

  const proportions: NonNullable<FigureUserOverrides["proportions"]> = {};
  for (const [key] of PROPORTIONS) if (next[key] !== base[key]) proportions[key] = next[key];
  if (next.chestCm !== base.chestCm) proportions.bustGirth = next.chestCm;
  if (next.underbustCm !== base.underbustCm) proportions.underbustGirth = next.underbustCm;
  if (Object.keys(proportions).length) patch.proportions = proportions;

  const intimate: NonNullable<FigureUserOverrides["intimate"]> = {};
  for (const key of SCULPT_KEYS) if (next[key] !== base[key]) intimate[key] = next[key];
  if (next.breastLeftShare !== base.breastLeftShare)
    intimate.breastLeftShare = next.breastLeftShare;
  if (next.anatomy !== base.anatomy) intimate.anatomy = next.anatomy;
  if (next.penisForeskin !== base.penisForeskin) intimate.penisForeskin = next.penisForeskin;
  if (next.penisLeftLower !== base.penisLeftLower) intimate.penisLeftLower = next.penisLeftLower;
  if (next.breastShape !== base.breastShape) intimate.breastShape = next.breastShape;
  if (next.nippleShape !== base.nippleShape) intimate.nippleShape = next.nippleShape;
  if (next.buttShape !== base.buttShape) intimate.buttShape = next.buttShape;
  if (next.vulvaShape !== base.vulvaShape) intimate.vulvaShape = next.vulvaShape;
  if (Object.keys(intimate).length) patch.intimate = intimate;

  const skinPatch: NonNullable<FigureUserOverrides["skin"]> = {};
  let hasSkin = false;
  const setSkinNum = <K extends keyof NonNullable<FigureUserOverrides["skin"]>>(
    draftKey: keyof Draft,
    skinKey: K,
  ) => {
    if (next[draftKey] !== base[draftKey]) {
      skinPatch[skinKey] = next[draftKey] as NonNullable<FigureUserOverrides["skin"]>[K];
      hasSkin = true;
    }
  };
  setSkinNum("skinTone", "tone");
  setSkinNum("undertone", "undertone");
  setSkinNum("freckles", "freckles");
  setSkinNum("moles", "moles");
  setSkinNum("sunExposure", "sunExposure");
  setSkinNum("skinSheen", "sheen");
  setSkinNum("bodyGrain", "grain");
  setSkinNum("vascularity", "vascularity");
  setSkinNum("stretchMarks", "stretchMarks");
  setSkinNum("skinBlemishes", "blemishes");
  setSkinNum("bodyHair", "bodyHair");
  setSkinNum("cellulite", "cellulite");
  setSkinNum("bodyScars", "scars");
  if (next.freckleZones !== base.freckleZones) {
    skinPatch.freckleZones = next.freckleZones;
    hasSkin = true;
  }
  if (next.tanLines !== base.tanLines) {
    skinPatch.tanLines = next.tanLines;
    hasSkin = true;
  }
  if (hasSkin) patch.skin = skinPatch;

  if (next.pubic !== base.pubic) patch.pubic = next.pubic;
  return Object.keys(patch).length > 0 ? patch : null;
}

/**
 * Updates sparse dirty edits and the set of pending-revert keys when a field changes:
 * - Removes fields reverted to the currently displayed `base` when not part of `pendingFields`.
 * - Records `key` in `reverted` when reverted to the currently displayed `base` while
 *   `pendingFields` holds it, and removes `key` from `reverted` on any genuine change away
 *   from the displayed `base`, so a failed Reset only drops true reverts and preserves real edits.
 */
export function nextDirtyStateAfterEdit<T extends object, K extends keyof T>(
  prev: { dirty: Partial<T>; reverted: ReadonlySet<keyof T> },
  base: T,
  key: K,
  value: T[K],
  pendingFields: ReadonlySet<keyof T> | null,
): { dirty: Partial<T>; reverted: ReadonlySet<keyof T> } {
  const sameAsBase = sameEdit(key, value, base[key]);
  if (sameAsBase && !(pendingFields?.has(key) ?? false)) {
    const dirty = key in prev.dirty ? { ...prev.dirty } : prev.dirty;
    if (key in dirty) delete dirty[key];
    if (!prev.reverted.has(key)) return { dirty, reverted: prev.reverted };
    const reverted = new Set(prev.reverted);
    reverted.delete(key);
    return { dirty, reverted };
  }
  const dirty = { ...prev.dirty, [key]: value };
  if (sameAsBase) {
    if (prev.reverted.has(key)) return { dirty, reverted: prev.reverted };
    const reverted = new Set(prev.reverted);
    reverted.add(key);
    return { dirty, reverted };
  }
  if (!prev.reverted.has(key)) return { dirty, reverted: prev.reverted };
  const reverted = new Set(prev.reverted);
  reverted.delete(key);
  return { dirty, reverted };
}

/** Drops only fields marked as reverted-to-displayed-base during a failed Reset, preserving genuine edits. */
export function pruneRevertedOnFailure<T extends object>(
  prev: Partial<T>,
  reverted: ReadonlySet<keyof T>,
): Partial<T> {
  if (reverted.size === 0) return prev;
  const next: Partial<T> = {};
  for (const key of Object.keys(prev) as (keyof T)[]) {
    if (!reverted.has(key)) next[key] = prev[key];
  }
  return next;
}

/**
 * Clears dirty fields whose current value matches the acknowledged submission snapshot,
 * and (when `resolvedBase` is supplied on Reset) prunes any retained field that equals
 * the returned subject's resolved base so an unrelated revert during Reset cannot linger.
 */
export function pruneDirtyAfterSave<T extends object>(
  prev: Partial<T>,
  submitted: Partial<T>,
  resolvedBase?: T,
): Partial<T> {
  const next: Partial<T> = {};
  for (const key of Object.keys(prev) as (keyof T)[]) {
    if (key in submitted && sameEdit(key, prev[key], submitted[key])) continue;
    if (resolvedBase !== undefined && sameEdit(key, prev[key], resolvedBase[key])) continue;
    next[key] = prev[key];
  }
  return next;
}

function Group({
  label,
  summary,
  children,
}: {
  label: string;
  summary: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  // Near the end of the editor there is no room to scroll until Unfold
  // has grown. Measure the panel, including when reduced motion skips growth.
  const reveal = useCallback(
    (fields: HTMLDivElement | null) => {
      const panel = fields?.parentElement;
      if (!open || !fields || !panel) return;
      const focus = document.activeElement;
      const observer = new ResizeObserver(() => {
        if (!panel.clientHeight || panel.clientHeight < fields.offsetHeight) return;
        observer.disconnect();
        if (document.activeElement === focus)
          trigger.current?.scrollIntoView({ block: "nearest", behavior: scrollBehavior() });
      });
      observer.observe(panel);
      return () => observer.disconnect();
    },
    [open],
  );
  return (
    <div className="min-w-0 border-rush border-t">
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
        className="row -mx-1.5 flex min-h-12 w-[calc(100%+0.75rem)] scroll-mb-48 items-center gap-2 rounded-md px-1.5 text-left touch:min-h-14 short:scroll-mb-12"
      >
        <span className="shrink-0 font-medium text-ink text-ui">{label}</span>
        <span className="ml-auto truncate text-note text-reed">{summary}</span>
        <DisclosureChevron className="text-reed" />
      </button>
      <Unfold show={open} id={id}>
        <div ref={reveal} className="grid min-w-0 gap-2 px-1 pt-1 pb-4">
          {children}
        </div>
      </Unfold>
    </div>
  );
}

/** The label and its value form one help target for mouse, touch and keyboard. */
function Caption({
  label,
  tip,
  value,
  changed,
}: {
  label: string;
  tip: string;
  value?: string;
  changed?: boolean;
}) {
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        delay={motionMs("--delay-tip")}
        closeDelay={motionMs("--delay-tip-close")}
        aria-label={`About ${label}`}
        className={cn(
          "flex min-h-6 min-w-0 flex-1 items-center gap-1 rounded-sm text-left text-note text-reed hover:text-ink data-popup-open:text-ink touch:min-h-11",
          changed && "font-medium text-dusk",
        )}
      >
        <span>{label}</span>
        <InfoIcon size={14} className="shrink-0" />
        {value && <span className="ml-auto shrink-0 font-medium tabular-nums">{value}</span>}
      </PopoverTrigger>
      <PopoverContent title={label} side="top" className="p-3 text-pretty text-ink text-note">
        {tip}
      </PopoverContent>
    </Popover>
  );
}

function Choice<T extends string>({
  changed = false,
  label,
  tip,
  value,
  options,
  labels,
  change,
}: {
  label: string;
  tip: string;
  value: T;
  options: readonly T[];
  labels?: Record<T, string>;
  changed?: boolean;
  change: (value: T) => void;
}) {
  return (
    <div className="grid min-w-0 gap-1">
      <Caption label={label} tip={tip} changed={changed} />
      <Select<T>
        value={value}
        {...(labels ? { items: labels } : {})}
        onValueChange={(v) => {
          if (v !== null) change(v);
        }}
      >
        <SelectTrigger aria-label={label} placeholder={label} title={tip} />
        <SelectContent label={label}>
          {options.map((key) => (
            <SelectItem key={key} value={key}>
              {labels?.[key] ?? key}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

const signed = (n: number) => `${n > 0 ? "+" : ""}${n.toFixed(1)}`;
const percent = (n: number) => `${Math.round(n * 100)}%`;
type Edit = <K extends keyof Draft>(key: K, value: Draft[K]) => void;

function FaceEditor({
  spec,
  draft,
  edit,
  portrait,
}: {
  spec: FigureSpec;
  draft: Draft;
  edit: Edit;
  portrait: boolean;
}) {
  type Region = (typeof FACE_REGIONS)[number][0];
  const [region, setRegion] = useState<Region>("Head");
  const items = FACE_REGIONS.find(([key]) => key === region)?.[1] ?? FACE_REGIONS[0][1];
  const inferred = faceValues(spec);
  const locks = FACE_TRAITS.filter((key) => draft[key] !== null).length;
  return (
    <Group
      label="Facial features"
      summary={locks ? `${locks} locked` : portrait ? "From portrait" : "Automatic"}
    >
      <Choice
        label="Facial region"
        tip="Pick a part of the face to change. Your edits stay in place as you switch regions."
        options={FACE_REGIONS.map(([key]) => key)}
        value={region}
        change={setRegion}
      />
      <p className={HELP}>
        Move a slider to lock it. A shift of zero keeps the{" "}
        {portrait ? "portrait" : "generated shape"}. Reset lets it follow the face again.
      </p>
      {items.map(([name, label]) => {
        const mark = name === "beautyMark" || name === "scar" || name === "blemishes";
        const locked = draft[name] !== null;
        const shift = isFaceShift(spec.face, name, portrait);
        const value = draft[name] ?? (shift ? 0 : inferred[name]);
        const shown = Number((mark ? Math.max(0, value) : value).toFixed(1));
        return (
          <div key={name} className="grid min-w-0">
            <div className="flex items-center gap-1">
              <Caption
                label={label}
                tip={FACE_HELP[name]}
                value={`${shift ? "Shift " : ""}${signed(shown)}`}
                changed={locked}
              />
              <Button
                variant="quiet"
                size="text"
                aria-label={`${locked ? "Reset" : "Lock"} ${label}`}
                onClick={() => edit(name, locked ? null : value)}
              >
                {locked ? "Reset" : "Lock"}
              </Button>
            </div>
            <Slider
              thumbLabel={label}
              title={FACE_HELP[name]}
              min={mark ? 0 : -2.5}
              max={2.5}
              step={0.1}
              centered={!mark}
              value={shown}
              onValueChange={(next) => edit(name, Math.round(next * 10) / 10)}
            />
          </div>
        );
      })}
    </Group>
  );
}

type Numeric = { [K in keyof Draft]: Draft[K] extends number ? K : never }[keyof Draft];
const HAIRCUTS = ["From card", ...HAIR_STYLES] as const;
const CUSTOM_HAIRCUTS = ["Custom", ...HAIRCUTS] as const;
const HAIR_DETAILS = [
  "length",
  "sides",
  "curl",
  "volume",
  "mess",
  "parting",
  "dressing",
  "fringe",
] as const;
const CONDITIONS = ["From card", ...HAIR_CONDITIONS] as const;
const BEARDS = {
  none: "Clean-shaven",
  stubble: "Stubble",
  moustache: "Moustache",
  goatee: "Goatee",
  short: "Short beard",
  full: "Full beard",
};
const PARTS = { middle: "Centre", side: "Side", back: "Swept back" };

// Each row can change the defaults in later rows. Age can change an
// inferred height, height an inferred weight, and the frame its contours.
const FIT_ORDER = [
  ["age", "activity", "hairstyle", "belly"],
  ["height"],
  ["weight"],
  ["breastShape", "nippleShape", "buttShape", "vulvaShape"],
  ["length", "penisErectLength", "penisErectGirth"],
] as const;
type FitKey = (typeof FIT_ORDER)[number][number];

/** Refit only the rows with edits. Compare each input to its value before
 * its row took effect, and fine adjustments to the resulting defaults.
 * This lets a player choose the old waist after changing the weight. */
function pendingBaseline(
  person: FigurePerson,
  refit: RefitFigure,
  original: Draft,
  inputs: { [K in FitKey]: Draft[K] | undefined },
): Draft {
  let base = original;
  const before: Partial<Draft> = {};
  const edits: Partial<Draft> = {};
  for (const row of FIT_ORDER) {
    let changed = false;
    for (const key of row) {
      const value = inputs[key];
      if (value === undefined || value === base[key]) continue;
      Object.assign(before, { [key]: base[key] });
      Object.assign(edits, { [key]: value });
      changed = true;
    }
    if (!changed) continue;
    const patch = diffToOverrides(base, { ...base, ...edits });
    if (!patch) continue;
    const fitted = refit(person, patch);
    const { spec } = applyPortraitFace(fitted, fitted.profileSubject?.portraitFace);
    base = {
      ...draftFromSpec(
        spec,
        fitted.profileSubject?.overrides,
        person.cardDevelopment.pregnancy?.weeks,
      ),
      ...before,
    };
  }
  return base;
}

export type EditStatus = "unsaved" | "saving" | "review";

/**
 * Unobtrusive collapsible anatomy adjuster for one person. Keeps only sparse
 * dirty edits in local state so incoming extraction updates refresh untouched
 * fields without clearing active edits, and writes only changed fields as
 * user-locked overrides.
 */
export function FigureEditor({
  characterId,
  person,
  refit,
  previewing,
  onPreview,
  onStyle,
  revision,
  appearanceHash,
  onStatus,
}: {
  characterId: string;
  person: FigurePerson;
  refit: RefitFigure;
  previewing: boolean;
  onPreview: ((patch: FigureUserOverrides | null, trigger?: HTMLElement) => void) | undefined;
  onStyle?: (session: HairSession) => void;
  revision: number;
  appearanceHash: string | null;
  onStatus: (id: string, status: EditStatus | null) => void;
}) {
  const queryClient = useQueryClient();
  const measurements = useRef<HTMLDivElement>(null);
  // Start at the saved portrait's skin, beard and face. Neither preview nor
  // temporary story changes should become the baseline for an edit.
  const { spec, fit } = useMemo(
    () => applyPortraitFace(person, person.profileSubject?.portraitFace),
    [person],
  );
  const [editState, setEditState] = useState<{
    dirty: Partial<Draft>;
    reverted: ReadonlySet<keyof Draft>;
  }>(() => ({ dirty: {}, reverted: new Set() }));
  const { dirty } = editState;
  const stageBelly = person.cardDevelopment.pregnancy ? dirty.belly : undefined;
  // Fine slider drags reuse the fit until an input that sets defaults changes.
  const base = useMemo(
    () =>
      pendingBaseline(
        person,
        refit,
        draftFromSpec(
          spec,
          person.profileSubject?.overrides,
          person.cardDevelopment.pregnancy?.weeks,
        ),
        {
          age: dirty.age,
          belly: stageBelly,
          activity: dirty.activity,
          height: dirty.height,
          weight: dirty.weight,
          breastShape: dirty.breastShape,
          nippleShape: dirty.nippleShape,
          buttShape: dirty.buttShape,
          vulvaShape: dirty.vulvaShape,
          hairstyle: dirty.hairstyle,
          length: dirty.length,
          penisErectLength: dirty.penisErectLength,
          penisErectGirth: dirty.penisErectGirth,
        },
      ),
    [
      person,
      refit,
      spec,
      dirty.age,
      stageBelly,
      dirty.activity,
      dirty.height,
      dirty.weight,
      dirty.breastShape,
      dirty.nippleShape,
      dirty.buttShape,
      dirty.vulvaShape,
      dirty.hairstyle,
      dirty.length,
      dirty.penisErectLength,
      dirty.penisErectGirth,
    ],
  );
  const [pendingFields, setPendingFields] = useState<ReadonlySet<keyof Draft> | null>(null);
  const [saved, setSaved] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const draft: Draft = { ...base, ...dirty };
  const hasOverrides =
    person.profileSubject?.overrides !== undefined &&
    Object.keys(person.profileSubject.overrides).length > 0;
  const showBust = person.spec.breast > 0 || person.spec.male < 0.75;
  const hM = draft.height / 100;
  const minWeight = Math.ceil(FIGURE_RANGE.bmi[0] * hM ** 2);
  const maxWeight = Math.floor(FIGURE_RANGE.bmi[1] * hM ** 2);
  const weight = Math.max(minWeight, Math.min(maxWeight, draft.weight));
  if (dirty.weight !== undefined) draft.weight = weight;
  // The slider and the fitted spec limit each pair for display. Keep the
  // chosen values so lengthening the crown can restore a simultaneous side edit.
  const patch = diffToOverrides(base, draft);

  const save = useMutation({
    onMutate: () => {
      setSaved(false);
      setNotice(null);
    },
    mutationFn: async (mode: "apply" | "reset") => {
      if (appearanceHash === null) return null;
      const submitted = { ...dirty };
      const submittedHash = appearanceHash;
      if (mode === "reset") {
        setPendingFields(new Set(Object.keys(base) as (keyof Draft)[]));
        const outcome = await patchFigureSubject(characterId, person.id, {
          revision,
          patch: {},
          reset: true,
        });
        return { mode, outcome, submitted, submittedHash };
      }
      if (patch === null) return null;
      setPendingFields(new Set(Object.keys(submitted) as (keyof Draft)[]));
      const outcome = await patchFigureSubject(characterId, person.id, { revision, patch });
      return { mode, outcome, submitted, submittedHash };
    },
    onSettled: () => {
      setPendingFields(null);
    },
    onSuccess: (result) => {
      if (result === null) return;
      const { mode, outcome, submitted, submittedHash } = result;
      if (outcome.ok) {
        // Merge into cache first so Reset prunes against the accepted cache state rather than a superseded response.
        const accepted = commitFigureProfile(
          queryClient,
          characterId,
          outcome.response,
          submittedHash,
        );
        const superseded = accepted.profile !== outcome.response.profile;
        setSaved(!superseded);
        setNotice(superseded ? "A newer version is showing. Check the latest settings." : null);
        const acceptedSubject =
          mode === "reset" ? accepted.profile?.subjects.find((s) => s.id === person.id) : undefined;
        const resolvedBase =
          acceptedSubject === undefined
            ? undefined
            : draftFromSpec(
                {
                  ...acceptedSubject.spec,
                  seed: acceptedSubject.seed,
                  facts: acceptedSubject.facts,
                },
                acceptedSubject.overrides,
                person.cardDevelopment.pregnancy?.weeks,
              );
        setEditState((prev) => ({
          dirty: pruneDirtyAfterSave(prev.dirty, submitted, resolvedBase),
          reverted: new Set(),
        }));
        return;
      }
      // On failed Reset, drop only fields reverted to whatever base was displayed at edit time,
      // preserving genuine post-click edits even if an intervening Refresh replaced the displayed base.
      if (mode === "reset") {
        setEditState((prev) => ({
          dirty: pruneRevertedOnFailure(prev.dirty, prev.reverted),
          reverted: new Set(),
        }));
      }
      if ("conflict" in outcome) {
        setNotice("Another edit saved first. Check the latest settings and apply again.");
        void queryClient.invalidateQueries({ queryKey: FIGURE_PROFILE_KEY(characterId) });
        return;
      }
      setNotice("Could not save anatomy adjustments.");
    },
  });

  // A failed reset has no draft. Keep its notice through a person switch
  // or a pending navigation until the user can see and acknowledge it.
  const status = save.isPending ? "saving" : patch ? "unsaved" : notice ? "review" : null;
  useLayoutEffect(() => {
    if (status === null) return;
    onStatus(person.id, status);
    return () => onStatus(person.id, null);
  }, [person.id, status, onStatus]);

  const edit = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    if (previewing) onPreview?.(null);
    setSaved(false);
    setEditState((prev) => {
      const next = nextDirtyStateAfterEdit(prev, base, key, value, pendingFields);
      if (key === "parting" && draft.dressing.part !== undefined) {
        const dressing = { ...draft.dressing };
        delete dressing.part;
        return nextDirtyStateAfterEdit(next, base, "dressing", dressing, pendingFields);
      }
      if (key !== "hairstyle" && key !== "nippleShape") return next;
      const dirty = { ...next.dirty };
      const reverted = new Set(next.reverted);
      for (const field of key === "hairstyle" ? HAIR_DETAILS : (["nippleInversion"] as const)) {
        delete dirty[field];
        reverted.delete(field);
      }
      return { dirty, reverted };
    });
  };

  function numberField(
    key: "age" | "height" | "weight" | "breast" | "hipsCm" | "waistCm" | "chestCm" | "underbustCm",
    label: string,
    name: string,
    tip: string,
    [min, max]: readonly [number, number],
  ) {
    return (
      <div className="grid min-w-0 gap-1">
        <Caption label={label} tip={tip} changed={draft[key] !== base[key]} />
        <NumberField
          label={`${person.name} ${name}`}
          title={tip}
          inputMode="numeric"
          inputClassName="scroll-mb-4 px-0"
          min={min}
          max={max}
          step={key === "breast" ? 25 : 1}
          largeStep={key === "breast" ? 250 : 10}
          placeholder="Auto"
          format={{ useGrouping: false }}
          value={key === "weight" ? weight : draft[key]}
          onValueChange={(v, { reason, event }) => {
            if (key === "underbustCm" && draft.underbustCm === null) {
              // Step from the fitted band when the field is still automatic.
              const up =
                reason === "increment-press" || (reason === "keyboard" && event.key === "ArrowUp");
              const down =
                reason === "decrement-press" ||
                (reason === "keyboard" && event.key === "ArrowDown");
              if (up || down) {
                const start = estimatedBand(weight / hM ** 2);
                const step = event.shiftKey ? 10 : 1;
                edit(key, Math.max(min, Math.min(max, start + (up ? step : -step))));
                return;
              }
            }
            if (key === "underbustCm" && v === null) {
              edit(
                key,
                person.profileSubject?.overrides?.proportions?.underbustGirth != null
                  ? null
                  : base.underbustCm,
              );
            } else if (v !== null)
              edit(key, key === "age" || key === "weight" || key === "height" ? Math.round(v) : v);
          }}
        />
      </div>
    );
  }

  function slider(
    key: Numeric,
    label: string,
    tip: string,
    min = 0,
    max = 1,
    step = 0.01,
    display?: string,
  ) {
    return (
      <div key={key} className="grid min-w-0 scroll-mb-20">
        <Caption
          label={label}
          tip={tip}
          value={display ?? percent(draft[key])}
          changed={draft[key] !== base[key]}
        />
        <Slider
          thumbLabel={label}
          title={tip}
          min={min}
          max={max}
          step={step}
          centered={min === -max}
          value={Math.min(max, draft[key])}
          onValueChange={(v) => edit(key, Number(v.toFixed(2)))}
        />
      </div>
    );
  }

  function details(region: FigureIntimate["anatomy"] | "breasts" | "nipples" | "butt") {
    const group = region === "female" ? "vulva" : region === "male" ? "penis" : region;
    return SCULPT_KEYS.filter((key) => SCULPT[key].region === group).map((key) => {
      const { min, max } = SCULPT[key];
      const [label, tip] = SCULPT_HELP[key];
      const value = draft[key];
      if (sculptDigits[key] === 0) return slider(key, label, tip, min, max, 1, `${value}°`);
      if (sculptDigits[key] === 1) {
        const bound =
          key === "penisFlaccidLength"
            ? draft.penisErectLength
            : key === "penisFlaccidGirth"
              ? draft.penisErectGirth
              : max;
        return slider(
          key,
          label,
          tip,
          min,
          Math.min(max, bound),
          0.1,
          `${Math.min(value, bound).toFixed(1)} cm`,
        );
      }
      return slider(key, label, tip, min, max);
    });
  }

  const regions = (...names: (typeof PROPORTIONS)[number][0][]) =>
    PROPORTIONS.filter(([key]) => names.includes(key)).map(([key, label, tip]) =>
      slider(key, label, tip, -2, 2, 0.1, signed(draft[key])),
    );

  return (
    <details
      onToggle={(event) => {
        const editor = event.currentTarget;
        if (!editor.open) {
          setSaved(false);
          if (previewing) onPreview?.(null);
          return;
        }
        // Until ::details-content opens, the scroller can end halfway through the fields.
        const focus = document.activeElement;
        const opening = editor
          .getAnimations({ subtree: true })
          .filter((animation) => animation instanceof CSSTransition)
          .map((animation) => animation.finished);
        void Promise.allSettled(opening).then(() => {
          if (editor.open && document.activeElement === focus)
            measurements.current?.scrollIntoView({ block: "nearest", behavior: scrollBehavior() });
        });
      }}
      className="disclosure min-w-0 border-rush border-t pt-1.5"
    >
      <summary className={cn(SUMMARY_LINE, "w-full min-h-9 gap-2 text-ui font-medium text-ink")}>
        <DisclosureChevron />
        <span>Adjust anatomy</span>
        {patch && <span className="ml-auto text-dusk text-meta">Unsaved</span>}
      </summary>
      <div className="@container grid min-w-0 pt-1">
        <div
          ref={measurements}
          className="grid grid-cols-3 items-end gap-2 pb-4 touch:grid-cols-2 touch:[&>:first-child]:col-span-2 @max-[18.5rem]:grid-cols-1 @max-[18.5rem]:[&>:first-child]:col-span-1"
        >
          {numberField(
            "age",
            "Age",
            "age",
            "Change how old the figure looks, including skin and body shape.",
            FIGURE_RANGE.age,
          )}
          {numberField(
            "height",
            "Height cm",
            "height in cm",
            "Set standing height in centimetres. The available weight range follows height.",
            FIGURE_RANGE.height,
          )}
          {numberField(
            "weight",
            "Weight kg",
            "weight in kg",
            "Set body weight in kilograms. Use Muscle & training to change how much is muscle.",
            [minWeight, maxWeight],
          )}
        </div>

        <Group label="Build & limbs" summary="Shoulders, arms & legs">
          {slider(
            "activity",
            "Muscle & training",
            "Trade body fat for muscle at the same weight. Move right for a more athletic build.",
            0,
            4,
            0.1,
            draft.activity.toFixed(1),
          )}
          {regions("shoulders", "arms", "legRatio", "thighs")}
        </Group>
        <Group label="Waist & abdomen" summary={`Target ${draft.waistCm} cm`}>
          {numberField(
            "waistCm",
            "Waist cm",
            "waist in cm",
            "Set the target distance around the waist. A saved waist also holds its size during a story.",
            FIGURE_RANGE.waist,
          )}
          {regions("belly")}
        </Group>
        <Group
          label={showBust ? "Breasts" : "Chest"}
          summary={showBust ? BREAST_LABELS[draft.breastShape] : `Target ${draft.chestCm} cm`}
        >
          {showBust ? (
            <>
              <Choice
                label="Breast shape"
                tip="Choose the starting contour for both breasts. Your fine adjustments take priority."
                options={BREAST_SHAPES}
                labels={BREAST_LABELS}
                changed={draft.breastShape !== base.breastShape}
                value={draft.breastShape}
                change={(v) => edit("breastShape", v)}
              />
              {numberField(
                "breast",
                "mL per breast",
                "volume per breast in mL",
                "Set the average volume on each side. This replaces a chest measurement from the card and keeps the left and right shares.",
                [0, FIGURE_RANGE.breast[1]],
              )}
              {numberField(
                "underbustCm",
                "Underbust cm",
                "underbust in cm",
                "Set the distance around the ribs just below the breasts. Clear the field to use the card measurement or the fitted ribcage.",
                FIGURE_RANGE.underbustGirth,
              )}
              {slider(
                "breastLeftShare",
                "Left share",
                "Divide the total volume between the two breasts. At 50% both have equal volume.",
                0,
                1,
                0.01,
              )}
              {details("breasts")}
            </>
          ) : (
            numberField(
              "chestCm",
              "Chest cm",
              "chest in cm",
              "Set the distance around the widest part of the chest. The result stays within the range the frame can support.",
              FIGURE_RANGE.chest,
            )
          )}
        </Group>
        <Group label="Nipples & areolae" summary={NIPPLE_LABELS[draft.nippleShape]}>
          <Choice
            label="Nipple shape"
            tip="Choose the basic shape and starting inversion for both nipples. The areola is the coloured skin around each one."
            options={NIPPLE_SHAPES}
            labels={NIPPLE_LABELS}
            changed={draft.nippleShape !== base.nippleShape}
            value={draft.nippleShape}
            change={(v) => edit("nippleShape", v)}
          />
          {details("nipples")}
        </Group>
        <Group label="Hips & buttocks" summary={BUTT_LABELS[draft.buttShape]}>
          <Choice
            label="Butt shape"
            tip="Choose the outline from behind and from the side. Fine adjustments change individual curves."
            options={BUTT_SHAPES}
            labels={BUTT_LABELS}
            changed={draft.buttShape !== base.buttShape}
            value={draft.buttShape}
            change={(v) => edit("buttShape", v)}
          />
          {numberField(
            "hipsCm",
            "Hips cm",
            "hips in cm",
            "Set the target distance around the widest part of the hips and buttocks.",
            FIGURE_RANGE.hips,
          )}
          {regions("hipBreadth", "glutes")}
          {details("butt")}
        </Group>
        <Group label="Pelvis & grooming" summary={draft.anatomy === "female" ? "Vulva" : "Penis"}>
          <Choice
            label="Anatomy"
            tip="Choose which external anatomy to show. The rest of the body keeps its proportions."
            options={["female", "male"]}
            labels={{ female: "Vulva", male: "Penis" }}
            changed={draft.anatomy !== base.anatomy}
            value={draft.anatomy}
            change={(v) => edit("anatomy", v)}
          />
          <Choice
            label="Grooming"
            tip="Choose how much pubic hair grows and how it is shaped."
            options={PUBIC_STYLES}
            labels={PUBIC_LABELS}
            changed={draft.pubic !== base.pubic}
            value={draft.pubic}
            change={(v) => edit("pubic", v)}
          />
          {draft.anatomy === "female" ? (
            <Choice
              label="Vulva shape"
              tip="Choose the starting shape and arrangement of the inner and outer lips."
              options={VULVA_SHAPES}
              labels={VULVA_LABELS}
              changed={draft.vulvaShape !== base.vulvaShape}
              value={draft.vulvaShape}
              change={(v) => edit("vulvaShape", v)}
            />
          ) : (
            <>
              <Choice
                label="Foreskin"
                tip="Choose whether the foreskin is intact, partially present or removed."
                options={["intact", "partial", "circumcised"]}
                labels={{ intact: "Intact", partial: "Partial", circumcised: "Circumcised" }}
                changed={draft.penisForeskin !== base.penisForeskin}
                value={draft.penisForeskin}
                change={(v) => edit("penisForeskin", v)}
              />
              <Choice
                label="Lower side"
                tip="Choose which testicle hangs lower, from the character’s point of view."
                options={["Left", "Right"]}
                changed={draft.penisLeftLower !== base.penisLeftLower}
                value={draft.penisLeftLower === 1 ? "Left" : "Right"}
                change={(v) => edit("penisLeftLower", v === "Left" ? 1 : -1)}
              />
            </>
          )}
          {details(draft.anatomy)}
        </Group>
        <FaceEditor spec={spec} portrait={!!fit} draft={draft} edit={edit} />
        <Group label="Hair" summary={draft.hairstyle}>
          <Choice
            label="Hairstyle"
            tip="A new cut replaces earlier hair adjustments. Choose From card to restore the original style."
            options={base.hairstyle === "Custom" ? CUSTOM_HAIRCUTS : HAIRCUTS}
            changed={draft.hairstyle !== base.hairstyle}
            value={draft.hairstyle}
            change={(v) => edit("hairstyle", v)}
          />
          {draft.hairstyle !== "Shaved" && (
            <>
              {onPreview && onStyle && draft.length >= 0.01 && (
                <Button
                  variant="outline"
                  disabled={save.isPending}
                  onClick={(event) =>
                    onStyle({
                      trigger: event.currentTarget,
                      person,
                      initial: { dressing: draft.dressing, hairCondition: draft.hairCondition },
                      patch: (changes) => diffToOverrides(base, { ...draft, ...changes }),
                      stage: ({ dressing, hairCondition }) => {
                        setSaved(false);
                        setEditState((prev) => {
                          const next = nextDirtyStateAfterEdit(
                            prev,
                            base,
                            "dressing",
                            dressing,
                            null,
                          );
                          return nextDirtyStateAfterEdit(
                            next,
                            base,
                            "hairCondition",
                            hairCondition,
                            null,
                          );
                        });
                      },
                    })
                  }
                >
                  Style hair on figure
                </Button>
              )}
              <Choice
                label="Hair condition"
                tip="Change how the strands hang, clump and catch the light."
                options={CONDITIONS}
                changed={draft.hairCondition !== base.hairCondition}
                value={draft.hairCondition}
                change={(v) => edit("hairCondition", v)}
              />
              {slider(
                "length",
                "Crown length",
                "Shorten the hair from the crown or set it to zero to shave it. Ties and braids loosen on short cuts and return as the hair grows.",
                0,
                1.2,
                0.01,
                `${Math.round(draft.length * 100)} cm`,
              )}
              {draft.length > 0 &&
                draft.canTrimSides &&
                slider(
                  "sides",
                  "Side length",
                  "Trim the sides and nape up to the length of the crown. Tied styles show this best with very short sides.",
                  0,
                  draft.length,
                  0.01,
                  `${Math.round(Math.min(draft.sides, draft.length) * 100)} cm`,
                )}
              {slider("curl", "Curl", "Go from straight strands to tight coils.")}
              {slider("volume", "Volume", "Give the hair more body and lift.")}
              {slider("mess", "Tousle", "Loosen the combed shape and let more strands stray.")}
              <div className="grid grid-cols-2 gap-2">
                <Choice
                  label="Parting"
                  tip="Choose where loose hair parts or sweep it back. Some short cuts have a fixed direction."
                  options={["middle", "side", "back"]}
                  labels={PARTS}
                  changed={draft.parting !== base.parting}
                  value={draft.parting}
                  change={(v) => edit("parting", v)}
                />
                <Choice
                  label="Fringe"
                  tip="Let shorter strands fall over the forehead when the cut allows it."
                  options={["On", "Off"]}
                  changed={draft.fringe !== base.fringe}
                  value={draft.fringe ? "On" : "Off"}
                  change={(v) => edit("fringe", v === "On")}
                />
              </div>
            </>
          )}
          <Choice
            label="Facial hair"
            tip="Choose a beard, moustache or clean shave. This takes priority over a matched portrait."
            options={Object.keys(BEARDS) as FigureBeard[]}
            labels={BEARDS}
            changed={draft.beard !== base.beard}
            value={draft.beard}
            change={(v) => edit("beard", v)}
          />
        </Group>
        <Group label="Skin details" summary="Tone, texture & marks">
          {slider("skinTone", "Skin tone", "Move from lighter to deeper skin tones.")}
          {slider(
            "undertone",
            "Undertone",
            "Shift from cool and rosy through neutral to warm and golden.",
            -1,
          )}
          {slider(
            "skinSheen",
            "Sheen",
            "Change how much light the skin reflects, from matte to dewy.",
            -1,
          )}
          {slider("bodyGrain", "Texture", "Make the fine grain of body skin more visible.", -1)}
          {slider("freckles", "Freckles", "Add more freckles in the selected areas.")}
          <Choice
            label="Freckle zones"
            tip="Choose where freckles appear. Natural follows the figure’s usual pattern."
            options={FRECKLE_ZONES}
            labels={FRECKLE_ZONE_LABELS}
            changed={draft.freckleZones !== base.freckleZones}
            value={draft.freckleZones}
            change={(v) => edit("freckleZones", v)}
          />
          <Choice
            label="Tan lines"
            tip="Choose which areas look sheltered from the sun."
            options={TAN_LINES}
            labels={TAN_LINE_LABELS}
            changed={draft.tanLines !== base.tanLines}
            value={draft.tanLines}
            change={(v) => edit("tanLines", v)}
          />
          {slider(
            "sunExposure",
            "Sun exposure",
            "Deepen the colour difference between exposed and sheltered areas.",
          )}
          {slider("moles", "Moles", "Scatter more small dark marks across the skin.")}
          {slider(
            "stretchMarks",
            "Stretch marks",
            "Bring out fine streaks on the hips, thighs, abdomen and chest.",
          )}
          {slider("vascularity", "Vascularity", "Make veins beneath the skin easier to see.")}
          {slider(
            "skinBlemishes",
            "Imperfections",
            "Bring out small spots and hair follicles on the body.",
          )}
          {slider(
            "bodyHair",
            "Body hair",
            "Make fine hair more visible on the arms, legs and torso.",
          )}
          {slider(
            "cellulite",
            "Cellulite",
            "Deepen small dimples on the hips, buttocks and thighs.",
          )}
          {slider("bodyScars", "Body scars", "Make more fine, healed scars visible on the body.")}
        </Group>
        <div
          className={cn(
            "grid gap-2 border-rush border-t bg-canvas py-2",
            (status || saved) &&
              "sticky bottom-0 z-10 short:py-1 [[data-soft-keyboard]_&]:static touch:[details:has(input[inputmode=numeric]:focus)_&]:static",
          )}
        >
          <div className="flex flex-wrap items-center gap-2">
            {patch ? (
              <Button
                size="text"
                variant="quiet"
                disabled={save.isPending}
                onClick={() => {
                  if (previewing) onPreview?.(null);
                  setEditState({ dirty: {}, reverted: new Set() });
                  setNotice(null);
                }}
              >
                Discard
              </Button>
            ) : (
              hasOverrides && (
                <Button
                  size="text"
                  variant="quiet"
                  disabled={save.isPending || appearanceHash === null}
                  onClick={() => save.mutate("reset")}
                >
                  Reset to card
                </Button>
              )
            )}
            {patch && onPreview && (
              <Button
                variant="outline"
                size="text"
                aria-pressed={previewing}
                disabled={save.isPending}
                onClick={(event) => onPreview(previewing ? null : patch, event.currentTarget)}
              >
                {previewing ? "Show saved" : "Preview"}
              </Button>
            )}
            {status === "review" ? (
              <Button className="ml-auto" variant="outline" onClick={() => setNotice(null)}>
                Dismiss
              </Button>
            ) : (
              <Button
                className="ml-auto min-w-20"
                variant="primary"
                disabled={!patch || save.isPending || appearanceHash === null}
                onClick={() => save.mutate("apply")}
              >
                {save.isPending ? "Saving" : "Apply"}
              </Button>
            )}
          </div>
          {appearanceHash === null ? (
            <p role="status" className={HELP}>
              Waiting for matching card measurements before saving.
            </p>
          ) : notice ? (
            <p role="alert" className={cn(HELP, "text-ink")}>
              {notice}
            </p>
          ) : (
            <p
              role="status"
              className={cn(
                HELP,
                "flex items-center gap-1.5",
                patch && !previewing && "short:sr-only",
              )}
            >
              {previewing ? (
                "Preview only. Apply to save to this card."
              ) : saved && !patch ? (
                <>
                  <CheckIcon size={14} />
                  Saved to this card
                </>
              ) : (
                "Apply saves these settings to this card."
              )}
            </p>
          )}
        </div>
      </div>
    </details>
  );
}

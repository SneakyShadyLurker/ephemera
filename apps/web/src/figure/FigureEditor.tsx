import {
  BREAST_SHAPES,
  type BreastShape,
  BUTT_SHAPES,
  type ButtShape,
  FACE_REGIONS,
  FACE_TRAITS,
  type FaceTrait,
  FIGURE_RANGE,
  type FigurePubic,
  type FigureSpec,
  type FigureUserOverrides,
  FRECKLE_ZONES,
  type FreckleZones,
  faceValues,
  HAIR_CONDITIONS,
  HAIR_STYLES,
  type HairCondition,
  type HairStyle,
  isFaceShift,
  NIPPLE_SHAPES,
  type NippleShape,
  skinDetails,
  TAN_LINES,
  type TanLines,
  VULVA_SHAPES,
  type VulvaShape,
} from "@ephemera/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { DisclosureChevron, SettingsRow, SUMMARY_LINE } from "@/components/ui/disclosure";
import { NumberField } from "@/components/ui/number-field";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { cn } from "@/lib/cn";
import { COMPACT_LABEL, HELP } from "../sheet/fields.ts";
import type { FigurePerson } from "./people.ts";
import { commitFigureProfile, FIGURE_PROFILE_KEY, patchFigureSubject } from "./queries.ts";

const PROPORTIONS = [
  ["shoulders", "Shoulders"],
  ["legRatio", "Leg length"],
  ["thighs", "Thighs"],
  ["arms", "Arms"],
  ["hipBreadth", "Hip width"],
  ["glutes", "Glutes"],
  ["belly", "Belly"],
] as const;

interface Draft
  extends Record<FaceTrait, number | null>,
    Record<(typeof PROPORTIONS)[number][0], number> {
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
  hairstyle: HairStyle | "From card";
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

const PUBIC_STYLES: readonly FigurePubic[] = ["natural", "trimmed", "none"];
const PUBIC_LABELS: Record<FigurePubic, string> = {
  natural: "Natural",
  trimmed: "Trimmed",
  none: "Bare",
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

export function draftFromSpec(spec: FigureSpec, overrides?: FigureUserOverrides): Draft {
  const face = Object.fromEntries(
    FACE_TRAITS.map((key) => [key, overrides?.face?.[key] ?? null]),
  ) as Record<FaceTrait, number | null>;
  const sd = skinDetails(spec);
  return {
    ...face,
    age: Math.round(spec.age),
    height: Math.round(spec.height),
    weight: Math.round(spec.weight),
    activity: Number(spec.activity.toFixed(2)),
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
    hairstyle: overrides?.hairstyle ?? "From card",
    hairCondition: overrides?.hairCondition ?? "From card",
  };
}

const differs = (a: number, b: number, eps = 0.015) => Math.abs(a - b) > eps;

// Unlike the sliders, the volume field accepts exact measurements, including
// a fraction of a millilitre when a stated total is split between sides.
function matchesField(key: PropertyKey, value: unknown, base: unknown): boolean {
  if (key === "breast" || typeof value !== "number" || typeof base !== "number") {
    return value === base;
  }
  return !differs(value, base);
}

export function diffToOverrides(base: Draft, next: Draft): FigureUserOverrides | null {
  const patch: FigureUserOverrides = {};
  for (const key of FACE_TRAITS)
    if (!matchesField(key, next[key], base[key])) {
      patch.face ??= {};
      patch.face[key] = next[key];
    }
  if (next.hairstyle !== base.hairstyle)
    patch.hairstyle = next.hairstyle === "From card" ? null : next.hairstyle;
  if (next.hairCondition !== base.hairCondition)
    patch.hairCondition = next.hairCondition === "From card" ? null : next.hairCondition;
  if (differs(next.age, base.age, 0.5)) patch.age = next.age;
  if (differs(next.height, base.height, 0.5)) patch.height = next.height;
  if (differs(next.weight, base.weight, 0.5)) patch.weight = next.weight;
  if (differs(next.activity, base.activity)) patch.activity = next.activity;

  const propPatch: NonNullable<FigureUserOverrides["proportions"]> = {};
  let hasProp = false;
  for (const [key] of PROPORTIONS) {
    if (differs(next[key], base[key], 0.05)) {
      propPatch[key] = next[key];
      hasProp = true;
    }
  }
  if (hasProp) patch.proportions = propPatch;

  if (next.breast !== base.breast) {
    patch.breast = next.breast;
  }
  const intPatch: NonNullable<FigureUserOverrides["intimate"]> = {};
  if (next.breastShape !== base.breastShape) intPatch.breastShape = next.breastShape;
  if (next.nippleShape !== base.nippleShape) intPatch.nippleShape = next.nippleShape;
  if (next.buttShape !== base.buttShape) intPatch.buttShape = next.buttShape;
  if (next.vulvaShape !== base.vulvaShape) intPatch.vulvaShape = next.vulvaShape;
  if (Object.keys(intPatch).length) patch.intimate = intPatch;

  const skinPatch: NonNullable<FigureUserOverrides["skin"]> = {};
  let hasSkin = false;
  const setSkinNum = <K extends keyof NonNullable<FigureUserOverrides["skin"]>>(
    draftKey: keyof Draft,
    skinKey: K,
  ) => {
    if (differs(next[draftKey] as number, base[draftKey] as number)) {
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

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  centered = false,
  display,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  centered?: boolean;
  display: string;
  onChange: (next: number) => void;
}) {
  return (
    <div className="grid gap-0.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className={COMPACT_LABEL}>{label}</span>
        <span className="text-meta text-reed tabular-nums">{display}</span>
      </div>
      <Slider
        thumbLabel={label}
        min={min}
        max={max}
        step={step}
        centered={centered}
        value={value}
        onValueChange={(v) => onChange(v)}
      />
    </div>
  );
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
  const sameAsBase = matchesField(key, value, base[key]);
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
    if (key in submitted && prev[key] === submitted[key]) continue;
    if (resolvedBase !== undefined && matchesField(key, prev[key], resolvedBase[key])) continue;
    next[key] = prev[key];
  }
  return next;
}

/** A numeric zero is a deliberate setting, null follows the source. */
function FaceEditor({
  spec,
  draft,
  edit,
  portrait,
}: {
  spec: FigureSpec;
  draft: Draft;
  edit: (key: FaceTrait, value: number | null) => void;
  portrait: boolean;
}) {
  type Region = (typeof FACE_REGIONS)[number][0];
  const [region, setRegion] = useState<Region>("Head");
  const heading = useId();
  const [open, setOpen] = useState(false);
  const items = FACE_REGIONS.find(([key]) => key === region)?.[1] ?? FACE_REGIONS[0][1];
  const inferred = faceValues(spec);
  const locks = FACE_TRAITS.filter((key) => draft[key] !== null).length;
  return (
    <SettingsRow
      compact
      label="Facial features"
      answer={locks > 0 ? `${locks} locked` : portrait ? "From portrait" : "Automatic"}
      open={open}
      onOpenChange={setOpen}
    >
      <div className="grid gap-2 pt-2 pb-1">
        <p className={HELP}>
          A shift of zero keeps the {portrait ? "portrait" : "generated shape"}. Moving a slider
          locks the setting. Reset lets it follow the face again.
        </p>
        <span id={heading} className="sr-only">
          Facial region
        </span>
        <Select
          value={region}
          onValueChange={(next) => {
            if (next !== null) setRegion(next);
          }}
        >
          <SelectTrigger aria-labelledby={heading} placeholder="Facial region" />
          <SelectContent label="Facial region">
            {FACE_REGIONS.map(([key]) => (
              <SelectItem key={key} value={key}>
                {key}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {items.map(([name, label]) => {
          const mark = name === "beautyMark" || name === "scar" || name === "blemishes";
          const locked = draft[name] !== null;
          const shift = isFaceShift(spec.face, name, portrait);
          const value = draft[name] ?? (shift ? 0 : inferred[name]);
          const shown = Number((mark ? Math.max(0, value) : value).toFixed(1));
          return (
            <div key={name} className="grid min-w-0">
              <div className="flex items-center gap-1">
                <span className={COMPACT_LABEL}>{label}</span>
                <span className="ml-auto text-meta text-reed tabular-nums">
                  {shift ? "Shift " : ""}
                  {shown > 0 ? "+" : ""}
                  {shown.toFixed(1)}
                </span>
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
      </div>
    </SettingsRow>
  );
}

function HairChoice<T extends string>({
  label,
  choices,
  value,
  onChange,
}: {
  label: string;
  choices: readonly T[];
  value: T | "From card";
  onChange: (value: T | "From card") => void;
}) {
  const id = useId();
  return (
    <div className="grid min-w-0 gap-1">
      <span id={id} className={COMPACT_LABEL}>
        {label}
      </span>
      <Select
        value={value}
        onValueChange={(next) => {
          if (next !== null) onChange(next);
        }}
      >
        <SelectTrigger aria-labelledby={id} placeholder={label} />
        <SelectContent label={label}>
          <SelectItem value="From card">From card</SelectItem>
          {choices.map((choice) => (
            <SelectItem key={choice} value={choice}>
              {choice}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function SkinDetailsEditor({
  draft,
  edit,
}: {
  draft: Draft;
  edit: <K extends keyof Draft>(key: K, value: Draft[K]) => void;
}) {
  const [open, setOpen] = useState(false);
  const zoneId = useId();
  const tanId = useId();
  const summary =
    draft.tanLines !== "none"
      ? TAN_LINE_LABELS[draft.tanLines]
      : draft.stretchMarks >= 0.45
        ? "Stretch marks"
        : draft.bodyScars >= 0.35
          ? "Body scars"
          : "Natural";
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const signedPct = (n: number) => `${n > 0 ? "+" : ""}${Math.round(n * 100)}%`;
  return (
    <SettingsRow compact label="Skin details" answer={summary} open={open} onOpenChange={setOpen}>
      <div className="grid gap-2.5 pt-2 pb-1">
        <div className="grid grid-cols-2 gap-2">
          <div className="grid gap-1">
            <span id={zoneId} className={COMPACT_LABEL}>
              Freckle zones
            </span>
            <Select
              value={draft.freckleZones}
              items={FRECKLE_ZONE_LABELS}
              onValueChange={(value) => {
                if (value !== null) edit("freckleZones", value);
              }}
            >
              <SelectTrigger aria-labelledby={zoneId} placeholder="Zones" />
              <SelectContent label="Freckle zones">
                {FRECKLE_ZONES.map((zone) => (
                  <SelectItem key={zone} value={zone}>
                    {FRECKLE_ZONE_LABELS[zone]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1">
            <span id={tanId} className={COMPACT_LABEL}>
              Tan lines
            </span>
            <Select
              value={draft.tanLines}
              items={TAN_LINE_LABELS}
              onValueChange={(value) => {
                if (value !== null) edit("tanLines", value);
              }}
            >
              <SelectTrigger aria-labelledby={tanId} placeholder="Tan lines" />
              <SelectContent label="Tan lines">
                {TAN_LINES.map((tan) => (
                  <SelectItem key={tan} value={tan}>
                    {TAN_LINE_LABELS[tan]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-x-3 gap-y-2">
          <SliderRow
            label="Sheen"
            value={draft.skinSheen}
            min={-1}
            max={1}
            step={0.05}
            centered
            display={draft.skinSheen < -0.15 ? "Matte" : draft.skinSheen > 0.15 ? "Dewy" : "Satin"}
            onChange={(v) => edit("skinSheen", v)}
          />
          <SliderRow
            label="Texture"
            value={draft.bodyGrain}
            min={-1}
            max={1}
            step={0.05}
            centered
            display={signedPct(draft.bodyGrain)}
            onChange={(v) => edit("bodyGrain", v)}
          />
          <SliderRow
            label="Sun exposure"
            value={draft.sunExposure}
            min={0}
            max={1}
            step={0.05}
            display={pct(draft.sunExposure)}
            onChange={(v) => edit("sunExposure", v)}
          />
          <SliderRow
            label="Moles"
            value={draft.moles}
            min={0}
            max={1}
            step={0.05}
            display={pct(draft.moles)}
            onChange={(v) => edit("moles", v)}
          />
          <SliderRow
            label="Stretch marks"
            value={draft.stretchMarks}
            min={0}
            max={1}
            step={0.05}
            display={pct(draft.stretchMarks)}
            onChange={(v) => edit("stretchMarks", v)}
          />
          <SliderRow
            label="Vascularity"
            value={draft.vascularity}
            min={0}
            max={1}
            step={0.05}
            display={pct(draft.vascularity)}
            onChange={(v) => edit("vascularity", v)}
          />
          <SliderRow
            label="Imperfections"
            value={draft.skinBlemishes}
            min={0}
            max={1}
            step={0.05}
            display={pct(draft.skinBlemishes)}
            onChange={(v) => edit("skinBlemishes", v)}
          />
          <SliderRow
            label="Body hair"
            value={draft.bodyHair}
            min={0}
            max={1}
            step={0.05}
            display={pct(draft.bodyHair)}
            onChange={(v) => edit("bodyHair", v)}
          />
          <SliderRow
            label="Cellulite"
            value={draft.cellulite}
            min={0}
            max={1}
            step={0.05}
            display={pct(draft.cellulite)}
            onChange={(v) => edit("cellulite", v)}
          />
          <SliderRow
            label="Body scars"
            value={draft.bodyScars}
            min={0}
            max={1}
            step={0.05}
            display={pct(draft.bodyScars)}
            onChange={(v) => edit("bodyScars", v)}
          />
        </div>
      </div>
    </SettingsRow>
  );
}

/**
 * Unobtrusive collapsible anatomy adjuster for one person. Keeps only sparse
 * dirty edits in local state so incoming extraction updates refresh untouched
 * fields without clearing active edits, and writes only changed fields as
 * user-locked overrides.
 */
export function FigureEditor({
  characterId,
  person,
  portrait,
  revision,
  appearanceHash,
}: {
  characterId: string;
  person: FigurePerson;
  portrait?: FigureSpec;
  revision: number;
  appearanceHash: string;
}) {
  const queryClient = useQueryClient();
  const base = draftFromSpec(person.spec, person.profileSubject?.overrides);
  const [editState, setEditState] = useState<{
    dirty: Partial<Draft>;
    reverted: ReadonlySet<keyof Draft>;
  }>(() => ({ dirty: {}, reverted: new Set() }));
  const { dirty } = editState;
  const [pendingFields, setPendingFields] = useState<ReadonlySet<keyof Draft> | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const breastLabelId = useId();
  const nippleLabelId = useId();
  const buttLabelId = useId();
  const vulvaLabelId = useId();
  const pubicLabelId = useId();

  const draft: Draft = { ...base, ...dirty };
  const hasOverrides =
    person.profileSubject?.overrides !== undefined &&
    Object.keys(person.profileSubject.overrides).length > 0;
  const showBust = person.spec.breast > 0 || person.spec.male < 0.75;
  const hM = draft.height / 100;
  const minWeight = Math.ceil(FIGURE_RANGE.bmi[0] * hM * hM);
  const maxWeight = Math.floor(FIGURE_RANGE.bmi[1] * hM * hM);
  const patch = diffToOverrides(base, draft);

  const save = useMutation({
    mutationFn: async (mode: "apply" | "reset") => {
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
        setNotice(null);
        // Merge into cache first so Reset prunes against the accepted cache state rather than a superseded response.
        const accepted = commitFigureProfile(
          queryClient,
          characterId,
          outcome.response,
          submittedHash,
        );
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
        setNotice("Another edit saved first. Reloaded latest anatomy.");
        void queryClient.invalidateQueries({ queryKey: FIGURE_PROFILE_KEY(characterId) });
        return;
      }
      setNotice("Could not save anatomy adjustments.");
    },
  });

  const edit = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setEditState((prev) => nextDirtyStateAfterEdit(prev, base, key, value, pendingFields));
  };

  const formatSigned = (n: number) => `${n > 0 ? "+" : ""}${n.toFixed(1)}`;

  return (
    <details className="disclosure border-rush border-t pt-1.5">
      <summary className={SUMMARY_LINE}>
        <DisclosureChevron />
        <span>Adjust anatomy</span>
      </summary>
      <div className="grid gap-3 pt-3 pb-1">
        <div className="grid grid-cols-3 gap-2">
          <div className="grid gap-1">
            <span className={COMPACT_LABEL}>Age</span>
            <NumberField
              label={`${person.name} age`}
              min={FIGURE_RANGE.age[0]}
              max={FIGURE_RANGE.age[1]}
              step={1}
              value={draft.age}
              onValueChange={(v) => {
                if (v !== null) edit("age", v);
              }}
            />
          </div>
          <div className="grid gap-1">
            <span className={COMPACT_LABEL}>Height cm</span>
            <NumberField
              label={`${person.name} height in cm`}
              min={FIGURE_RANGE.height[0]}
              max={FIGURE_RANGE.height[1]}
              step={1}
              value={draft.height}
              onValueChange={(v) => {
                if (v !== null) edit("height", v);
              }}
            />
          </div>
          <div className="grid gap-1">
            <span className={COMPACT_LABEL}>Weight kg</span>
            <NumberField
              label={`${person.name} weight in kg`}
              min={minWeight}
              max={maxWeight}
              step={1}
              value={draft.weight}
              onValueChange={(v) => {
                if (v !== null) edit("weight", v);
              }}
            />
          </div>
        </div>

        <FaceEditor
          spec={portrait ?? person.spec}
          portrait={!!portrait}
          draft={draft}
          edit={edit}
        />
        <SliderRow
          label="Muscle & training"
          value={draft.activity}
          min={0}
          max={4}
          step={0.1}
          display={draft.activity.toFixed(1)}
          onChange={(v) => edit("activity", v)}
        />

        <div className="grid grid-cols-2 gap-x-3 gap-y-2 [&>:last-child]:col-span-2">
          {PROPORTIONS.map(([key, label]) => (
            <SliderRow
              key={key}
              label={label}
              value={draft[key]}
              min={-2}
              max={2}
              step={0.1}
              centered
              display={formatSigned(draft[key])}
              onChange={(v) => edit(key, v)}
            />
          ))}
        </div>

        {showBust && (
          <div className="grid grid-cols-2 gap-2">
            <div className="grid gap-1">
              <span className={COMPACT_LABEL}>mL per breast</span>
              <NumberField
                label={`${person.name} volume per breast in mL`}
                min={0}
                step={25}
                largeStep={250}
                value={draft.breast}
                onValueChange={(v) => {
                  if (v !== null) edit("breast", v);
                }}
              />
            </div>
            <div className="grid gap-1">
              <span id={breastLabelId} className={COMPACT_LABEL}>
                Breast shape
              </span>
              <Select
                value={draft.breastShape}
                onValueChange={(value) => {
                  if (value !== null) edit("breastShape", value);
                }}
              >
                <SelectTrigger aria-labelledby={breastLabelId} placeholder="Shape" />
                <SelectContent label="Breast shape">
                  {BREAST_SHAPES.map((shape) => (
                    <SelectItem key={shape} value={shape}>
                      {BREAST_LABELS[shape]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="col-span-2 grid gap-1">
              <span id={nippleLabelId} className={COMPACT_LABEL}>
                Nipple shape
              </span>
              <Select
                value={draft.nippleShape}
                items={NIPPLE_LABELS}
                onValueChange={(value) => {
                  if (value !== null) edit("nippleShape", value);
                }}
              >
                <SelectTrigger aria-labelledby={nippleLabelId} placeholder="Shape" />
                <SelectContent label="Nipple shape">
                  {NIPPLE_SHAPES.map((shape) => (
                    <SelectItem key={shape} value={shape}>
                      {NIPPLE_LABELS[shape]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <HairChoice
            label="Hairstyle"
            choices={HAIR_STYLES}
            value={draft.hairstyle}
            onChange={(v) => edit("hairstyle", v)}
          />
          <HairChoice
            label="Hair condition"
            choices={HAIR_CONDITIONS}
            value={draft.hairCondition}
            onChange={(v) => edit("hairCondition", v)}
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="grid gap-1">
            <span id={buttLabelId} className={COMPACT_LABEL}>
              Butt shape
            </span>
            <Select
              value={draft.buttShape}
              onValueChange={(value) => {
                if (value !== null) edit("buttShape", value);
              }}
            >
              <SelectTrigger aria-labelledby={buttLabelId} placeholder="Shape" />
              <SelectContent label="Butt shape">
                {BUTT_SHAPES.map((shape) => (
                  <SelectItem key={shape} value={shape}>
                    {BUTT_LABELS[shape]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1">
            <span id={pubicLabelId} className={COMPACT_LABEL}>
              Grooming
            </span>
            <Select
              value={draft.pubic}
              onValueChange={(value) => {
                if (value !== null) edit("pubic", value);
              }}
            >
              <SelectTrigger aria-labelledby={pubicLabelId} placeholder="Grooming" />
              <SelectContent label="Grooming">
                {PUBIC_STYLES.map((style) => (
                  <SelectItem key={style} value={style}>
                    {PUBIC_LABELS[style]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {person.spec.intimate.anatomy === "female" && (
            <div className="col-span-2 grid gap-1">
              <span id={vulvaLabelId} className={COMPACT_LABEL}>
                Vulva shape
              </span>
              <Select
                value={draft.vulvaShape}
                items={VULVA_LABELS}
                onValueChange={(value) => {
                  if (value !== null) edit("vulvaShape", value);
                }}
              >
                <SelectTrigger aria-labelledby={vulvaLabelId} placeholder="Shape" />
                <SelectContent label="Vulva shape">
                  {VULVA_SHAPES.map((shape) => (
                    <SelectItem key={shape} value={shape}>
                      {VULVA_LABELS[shape]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 gap-x-3 gap-y-2">
          <SliderRow
            label="Skin tone"
            value={draft.skinTone}
            min={0}
            max={1}
            step={0.02}
            display={`${Math.round(draft.skinTone * 100)}%`}
            onChange={(v) => edit("skinTone", v)}
          />
          <SliderRow
            label="Undertone"
            value={draft.undertone}
            min={-1}
            max={1}
            step={0.05}
            centered
            display={draft.undertone < -0.15 ? "Cool" : draft.undertone > 0.15 ? "Warm" : "Neutral"}
            onChange={(v) => edit("undertone", v)}
          />
          <SliderRow
            label="Freckles"
            value={draft.freckles}
            min={0}
            max={1}
            step={0.05}
            display={`${Math.round(draft.freckles * 100)}%`}
            onChange={(v) => edit("freckles", v)}
          />
        </div>

        <SkinDetailsEditor draft={draft} edit={edit} />

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button
            size="inline"
            variant="outline"
            disabled={patch === null || save.isPending}
            onClick={() => save.mutate("apply")}
          >
            {save.isPending ? "Saving" : "Apply"}
          </Button>
          {hasOverrides && (
            <Button
              size="inline"
              variant="quiet"
              disabled={save.isPending}
              onClick={() => save.mutate("reset")}
            >
              Reset to card
            </Button>
          )}
        </div>
        {notice !== null && (
          <p role="alert" className={cn(HELP, "text-ink")}>
            {notice}
          </p>
        )}
      </div>
    </details>
  );
}

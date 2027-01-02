import {
  FACE_TRAITS,
  type FigurePortraitFace,
  type FigureUserOverrides,
  isFaceShape,
  PORTRAIT_MIME_TYPES,
  portraitFaceKey,
  type Rgb,
} from "@ephemera/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/cn";
import { clearOnPageHide } from "@/lib/pagehide.ts";
import { characterQuery } from "../characters/queries.ts";
import { GROUP_HEADING, HELP } from "../sheet/fields.ts";
import { useSignedIn } from "../signin/hooks.ts";
import type { DensePortrait } from "./body/dense.ts";
import {
  type Face,
  type Failure,
  MAX_VIEWS,
  type Reply,
  type Stage,
  THUMB,
} from "./body/prediction/types.ts";
import { canMatch, type Match, toPortraitFace } from "./match.ts";
import type { FigurePerson } from "./people.ts";
import { scanPortrait } from "./scan.ts";

const STAGE: Record<Stage, string> = {
  loading: "Loading portrait and models…",
  finding: "Looking for faces…",
  measuring: "Measuring facial features…",
  colours: "Sampling colours and facial details…",
  pairing: "Fitting the views…",
};
const FAILURE: Record<Failure, string> = {
  image: "Try a PNG, JPEG or WebP up to 32 MB and 25 megapixels.",
  missing: "Could not load the portrait. Refresh to check if the card still has one.",
  changed: "The portrait has changed. Refresh to use the new one.",
  referenceChanged: "An earlier photo has changed. Choose it again or use the portrait alone.",
  duplicate: "That view is already included. Try a different angle.",
  network: "Could not download the portrait or face model. Check your connection and try again.",
  signedOut: "The scan stopped when you were signed out. Sign in to try again.",
  timeout: "The scan took too long. Try again.",
  model: "The face model could not run. Try again in a browser with WebAssembly enabled.",
  none: "No clear face found. Try a closer portrait with both eyes visible.",
  small: "The face is too small to fit reliably. Try a larger image or a closer portrait.",
  unclear: "Too much of the face is obscured or blurred. Try a sharper portrait.",
  turned: "The face is turned too far away. Use a portrait with both cheeks visible.",
};

type SavedFaces = ReadonlyMap<string, FigurePortraitFace>;
interface Props {
  characterId: string;
  version: number | null;
  people: readonly FigurePerson[];
  person: FigurePerson | undefined;
  available: boolean;
  reading: boolean;
  savedFaces: SavedFaces;
  /** Screen-level failure notice that survives cast-revision remounts until the user acts again. */
  notice?: string | null;
  onClearNotice?: () => void;
  /** Caches a precomputed head surface for the current visit without passing pixels/meshes into mutation state. */
  onStageHead: (faceKey: string, portrait: DensePortrait) => void;
  onApply: (
    personId: string,
    face: FigurePortraitFace,
    patch: FigureUserOverrides,
  ) => Promise<string | null>;
  onRemove: (personId: string, patch: FigureUserOverrides) => Promise<string | null>;
}

/** Whether `face` is already matched to a different subject in `savedFaces`. */
export function isFaceTakenByOther(
  savedFaces: SavedFaces,
  personId: string,
  coefficients: readonly number[],
  primaryKey?: string,
): boolean {
  const key = primaryKey ?? portraitFaceKey(coefficients);
  for (const [id, saved] of savedFaces) {
    if (id !== personId && (saved.primaryKey ?? portraitFaceKey(saved.coefficients)) === key)
      return true;
  }
  return false;
}

/** Reconciles a user's selected crop against current group assignments so a newly taken crop cannot stay selected. */
export function reconcileChosenFace(
  faces: readonly Face[],
  chosen: Face | undefined,
  savedFaces: SavedFaces,
  personId: string,
): Face | undefined {
  if (chosen !== undefined && !isFaceTakenByOther(savedFaces, personId, chosen.coefficients)) {
    return chosen;
  }
  const applied = savedFaces.get(personId);
  const appliedKey = applied
    ? (applied.primaryKey ?? portraitFaceKey(applied.coefficients))
    : undefined;
  const matchedFace =
    appliedKey === undefined
      ? undefined
      : faces.find(
          (face) =>
            portraitFaceKey(face.coefficients) === appliedKey &&
            !isFaceTakenByOther(savedFaces, personId, face.coefficients),
        );
  return (
    matchedFace ??
    faces.find((face) => !isFaceTakenByOther(savedFaces, personId, face.coefficients))
  );
}

/**
 * Local face reconstruction panel. Runs inference in a dedicated browser worker
 * on request, shows temporary face crops in memory (cleared on pagehide), and
 * persists chosen face coefficients + optional colours to the character's
 * encrypted figure profile so revisits never need to re-run inference.
 */
export function PortraitPanel({
  characterId,
  version,
  people,
  person,
  available,
  reading,
  savedFaces,
  notice = null,
  onClearNotice,
  onStageHead,
  onApply,
  onRemove,
}: Props) {
  const life = useRef<AbortController | null>(null);
  const [scan, setScan] = useState<Reply | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const client = useQueryClient();
  const signedIn = useSignedIn();
  // Mutation variables carry only compact numeric face coefficients (never crop thumbnails or head meshes).
  const save = useMutation({
    mutationFn: (
      action:
        | { kind: "apply"; personId: string; face: FigurePortraitFace; patch: FigureUserOverrides }
        | { kind: "remove"; personId: string; patch: FigureUserOverrides },
    ) =>
      action.kind === "apply"
        ? onApply(action.personId, action.face, action.patch)
        : onRemove(action.personId, action.patch),
    onMutate: () => {
      setSaveError(null);
      onClearNotice?.();
    },
    onSuccess: (error) => setSaveError(error),
    onError: () => setSaveError("Could not update the reconstructed face."),
  });
  const saving = save.isPending;
  const refresh = useMutation({
    mutationFn: () =>
      client.refetchQueries(
        { queryKey: characterQuery(characterId).queryKey, exact: true },
        { throwOnError: true },
      ),
    // A changed version remounts this panel. If the read failure was
    // transient, offer another scan of the same version.
    onSuccess: () => {
      setScan(null);
      setSaveError(null);
      onClearNotice?.();
    },
  });
  const cancel = () => {
    life.current?.abort();
    life.current = null;
    setScan(null);
    setSaveError(null);
    onClearNotice?.();
  };
  useEffect(() => {
    const clear = clearOnPageHide(() => {
      life.current?.abort();
      life.current = null;
      setScan(null);
    });
    return () => {
      clear();
      life.current?.abort();
    };
  }, []);
  const start = async () => {
    if (version === null) return;
    life.current?.abort();
    const next = new AbortController();
    life.current = next;
    setSaveError(null);
    onClearNotice?.();
    setScan({ stage: "loading" });
    const result = await scanPortrait(characterId, version, next.signal, (stage) => {
      if (!next.signal.aborted) setScan({ stage });
    });
    if (!next.signal.aborted) {
      life.current = null;
      setScan(result);
    }
  };
  const applyMatch = (target: FigurePerson, match: Match, patch: FigureUserOverrides) => {
    if (isFaceTakenByOther(savedFaces, target.id, match.face.coefficients, match.face.primaryKey)) {
      setSaveError("This face is already matched to someone else.");
      return;
    }
    const nextFace = toPortraitFace(target, match, version ?? undefined, savedFaces.get(target.id));
    onStageHead(portraitFaceKey(nextFace.coefficients), match.face.portrait);
    save.mutate({ kind: "apply", personId: target.id, face: nextFace, patch });
  };
  const working = scan && "stage" in scan;
  const found = scan && "faces" in scan;
  const stale =
    scan && "failure" in scan && (scan.failure === "changed" || scan.failure === "missing");
  const savedKeys = new Set(
    Array.from(
      savedFaces.values(),
      (face) => face.primaryKey ?? portraitFaceKey(face.coefficients),
    ),
  );
  const matchedInScan = found
    ? scan.faces.filter((face) => savedKeys.has(portraitFaceKey(face.coefficients))).length
    : 0;
  const hasCurrentSaved = person !== undefined && savedFaces.has(person.id);
  const busy = reading || saving;
  const remove = person && hasCurrentSaved && (
    <MatchAction
      key={person.id}
      person={person}
      action="remove"
      disabled={busy}
      saving={saving && save.variables?.kind === "remove"}
      commit={(patch) => save.mutate({ kind: "remove", personId: person.id, patch })}
    />
  );

  return (
    <section aria-label="Portrait match" className="grid gap-2 rounded-lg border border-rush p-3">
      <h3 className={GROUP_HEADING}>Face from portrait</h3>
      <p className={HELP}>
        {scan === null && savedFaces.size === 0
          ? "Find faces in full-body portraits. A scan downloads about 34 MB and saves the face with this character."
          : "Reconstructed faces stay saved with this character."}{" "}
        No portrait upload.
      </p>
      <div role="status" className={cn(HELP, "empty:sr-only")}>
        {saveError ??
          notice ??
          (working
            ? STAGE[scan.stage]
            : scan && "failure" in scan
              ? stale && refresh.isError
                ? "Could not refresh the card. Try again."
                : FAILURE[scan.failure]
              : found
                ? person
                  ? hasCurrentSaved
                    ? "Face saved."
                    : "Check the crop before applying it."
                  : matchedInScan === scan.faces.length
                    ? "All faces are matched. Choose a person above to change or remove their match."
                    : `${scan.faces.length === 1 ? "One face" : `${scan.faces.length} faces`} found. Choose a person above to match a face.`
                : person
                  ? hasCurrentSaved
                    ? "Saved face applied."
                    : null
                  : savedFaces.size > 0
                    ? savedFaces.size >= people.length
                      ? "All faces are saved. Choose a person above to change or remove a face."
                      : `${savedFaces.size === 1 ? "One face is" : `${savedFaces.size} faces are`} saved. Choose a person above to remove one, or scan the portrait to match another.`
                    : null)}
      </div>
      {working ? (
        <Button variant="outline" onClick={cancel}>
          Cancel
        </Button>
      ) : stale ? (
        <Button
          variant="outline"
          disabled={!signedIn || refresh.isPending}
          onClick={() => refresh.mutate()}
        >
          {refresh.isPending ? "Refreshing…" : "Refresh portrait"}
        </Button>
      ) : !found ? (
        <div className="flex flex-wrap items-center gap-2">
          {version !== null && (
            <Button variant="outline" disabled={!available || !signedIn || saving} onClick={start}>
              {scan ? "Try again" : "Reconstruct face"}
            </Button>
          )}
          {remove}
        </div>
      ) : (
        <>
          {person && (
            <Choose
              key={person.id}
              person={person}
              characterId={characterId}
              version={version}
              faces={scan.faces}
              savedFaces={savedFaces}
              busy={busy}
              saving={saving && save.variables?.kind === "apply"}
              onApply={(next, patch) => applyMatch(person, next, patch)}
              remove={remove}
            />
          )}
          {scan.colourFailure && (
            <p className={HELP}>Colour sampling failed. You can still use the face shape.</p>
          )}
          <Button variant="quiet" size="inline" disabled={saving} onClick={cancel}>
            Discard crops
          </Button>
        </>
      )}
    </section>
  );
}

function Crop({ face }: { face: Face }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    canvas.current
      ?.getContext("2d")
      ?.putImageData(new ImageData(face.thumbnail, THUMB, THUMB), 0, 0);
  }, [face]);
  return (
    <canvas
      ref={canvas}
      width={THUMB}
      height={THUMB}
      className="aspect-square size-full rounded-md"
    />
  );
}

function Sample({
  colour,
  checked,
  onChange,
  label,
}: {
  colour: Rgb;
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
}) {
  return (
    <label className="flex min-h-9 cursor-pointer items-center gap-2.5 text-ink text-note touch:min-h-11">
      <Checkbox checked={checked} onCheckedChange={onChange} />
      {label}
      <span
        aria-hidden="true"
        className="ml-auto size-5 rounded-full border border-control-edge"
        style={{ backgroundColor: `color(srgb-linear ${colour.join(" ")})` }}
      />
    </label>
  );
}

const ordinal = ["first", "second", "third", "fourth", "fifth"] as const;

interface Pair {
  crop: string;
  image: File;
  previous: Pair | null;
  reply: Reply;
  selected?: Face;
}

/** Keep the local files only for the current crop, so the worker can
 * remeasure them and Undo can restore the previous fit immediately. */
function useReference(characterId: string, version: number | null, chosen: Face | undefined) {
  const [pair, setPair] = useState<Pair | null>(null);
  const life = useRef<AbortController | null>(null);
  const crop = chosen?.id;
  useEffect(() => {
    // A group assignment in another tab can displace the chosen crop.
    setPair((previous) => (previous?.crop === crop ? previous : null));
    if (crop === undefined) return;
    const clear = clearOnPageHide(() => {
      life.current?.abort();
      setPair(null);
    });
    return () => {
      clear();
      life.current?.abort();
    };
  }, [crop]);
  const discard = () => {
    life.current?.abort();
    setPair(null);
  };
  const current = pair?.crop === crop ? pair : null;
  const previous = current?.selected ? current : (current?.previous ?? null);
  const accepted: { image: File; face: Face }[] = [];
  for (let p = previous; p?.selected; p = p.previous)
    accepted.unshift({ image: p.image, face: p.selected });
  const choose = (attempt: Pair, selected: Face): Pair => {
    const last = attempt.previous?.selected ?? chosen;
    return last && portraitFaceKey(last.coefficients) === portraitFaceKey(selected.coefficients)
      ? {
          crop: attempt.crop,
          image: attempt.image,
          previous: attempt.previous,
          reply: { failure: "duplicate" },
        }
      : { ...attempt, selected };
  };
  const pick = async (image: File | undefined) => {
    if (!image || !chosen || version === null || accepted.length >= MAX_VIEWS - 1) return;
    life.current?.abort();
    const next = new AbortController();
    life.current = next;
    const crop = chosen.id;
    const stage = (stage: Stage) => {
      if (!next.signal.aborted) setPair({ crop, image, previous, reply: { stage } });
    };
    stage("loading");
    const reply = await scanPortrait(characterId, version, next.signal, stage, {
      image,
      primaryKey: portraitFaceKey(chosen.coefficients),
      earlier: accepted.map(({ image, face }) => ({
        image,
        key: portraitFaceKey(face.coefficients),
      })),
    });
    if (!next.signal.aborted) {
      const only = "faces" in reply && reply.faces.length === 1 ? reply.faces[0] : undefined;
      const attempt = { crop, image, previous, reply };
      setPair(only ? choose(attempt, only) : attempt);
    }
  };
  return {
    pair: current,
    accepted: accepted.map(({ face }) => face),
    undo: () => {
      life.current?.abort();
      setPair(current?.previous ?? null);
    },
    discard,
    pick,
    select: (selected: Face) => {
      if (current) setPair(choose(current, selected));
    },
  };
}

/** Fill missing samples from smaller crops before applying the clearest. */
function samples(faces: Face[]) {
  const best = faces.sort((a, b) => a.size - b.size).reduce(combined);
  return { size: best.size, colours: best.colours };
}

function combined(primary: Face, second: Face): Face {
  const [low, high] =
    primary.size >= second.size
      ? [second.colours, primary.colours]
      : [primary.colours, second.colours];
  const colours = { ...low, ...high };
  if (low.details && high.details)
    colours.details = {
      ...low.details,
      ...high.details,
      traits: { ...low.details.traits, ...high.details.traits },
    };
  return { ...second, size: Math.max(primary.size, second.size), colours };
}

/** Shape edits can change meaning when moving between a generated head
 * and a portrait. Retain them unless the user resets them in the same save. */
function MatchAction({
  person,
  action,
  disabled,
  saving,
  commit,
}: {
  person: FigurePerson;
  action: "apply" | "update" | "remove";
  disabled: boolean;
  saving: boolean;
  commit: (patch: FigureUserOverrides) => void;
}) {
  const edits = person.profileSubject?.overrides?.face;
  const shapeLocks =
    action !== "update" && edits
      ? FACE_TRAITS.filter((key) => isFaceShape(key) && edits[key] != null)
      : [];
  // A new profile or a different subject must never inherit a pending reset.
  const [resetFor, setResetFor] = useState<FigurePerson["profileSubject"]>();
  const reset = shapeLocks.length > 0 && resetFor === person.profileSubject;
  const removing = action === "remove";
  return (
    <>
      {shapeLocks.length > 0 && (
        <div className="w-full">
          <label className="flex min-h-9 cursor-pointer items-center gap-2.5 text-ink text-note touch:min-h-11">
            <Checkbox
              checked={reset}
              disabled={disabled}
              onCheckedChange={(checked) =>
                setResetFor(checked ? person.profileSubject : undefined)
              }
            />
            {removing ? "Reset shape edits on removal" : "Reset shape edits on apply"}
          </label>
          <p className={HELP}>
            {reset
              ? "Only your locked face shape settings will be cleared."
              : removing
                ? "Without the portrait, a locked shift can replace a generated feature’s original setting."
                : "Your locked shape settings will shift the features of the matched face."}
          </p>
        </div>
      )}
      <Button
        variant={removing ? "quiet" : "primary"}
        disabled={disabled}
        onClick={() =>
          commit(reset ? { face: Object.fromEntries(shapeLocks.map((key) => [key, null])) } : {})
        }
      >
        {saving
          ? "Saving…"
          : removing
            ? "Remove match"
            : action === "apply"
              ? "Apply face"
              : "Update face"}
      </Button>
    </>
  );
}

function Choose({
  characterId,
  version,
  person,
  faces,
  savedFaces,
  busy,
  saving,
  onApply,
  remove,
}: {
  person: FigurePerson;
  characterId: string;
  version: number | null;
  faces: Face[];
  savedFaces: SavedFaces;
  busy: boolean;
  saving: boolean;
  onApply: (match: Match, patch: FigureUserOverrides) => void;
  remove: ReactNode;
}) {
  const applied = savedFaces.get(person.id);
  const appliedKey = applied ? portraitFaceKey(applied.coefficients) : undefined;
  const taken = (face: Face) => isFaceTakenByOther(savedFaces, person.id, face.coefficients);
  const [selected, setSelected] = useState<Face | undefined>(() =>
    reconcileChosenFace(faces, undefined, savedFaces, person.id),
  );
  // Reconcile on every render and persist invalidation so a later release cannot resurrect a displaced crop.
  const primary = reconcileChosenFace(faces, selected, savedFaces, person.id);
  if (primary !== selected) setSelected(primary);
  const picker = useRef<HTMLInputElement>(null);
  const { pair, accepted, discard, undo, pick, select } = useReference(
    characterId,
    version,
    primary,
  );
  const viewCount = accepted.length + 1;
  const currentPhoto = ordinal[viewCount - (pair?.selected ? 1 : 0)] ?? "last";
  const latest = accepted.at(-1);
  // Prefer the largest available crop for each individual attribute.
  const chosen =
    primary && latest
      ? {
          ...latest,
          ...samples([primary, ...accepted]),
        }
      : primary;
  const pairing = !!pair && "stage" in pair.reply;
  const awaitingChoice = !!pair && !pair.selected;
  const [details, setDetails] = useState(applied ? !!applied.details : true);
  const [skin, setSkin] = useState(applied ? applied.skin !== undefined : true);
  const [hair, setHair] = useState(applied ? applied.hair !== undefined : true);
  const allowed = chosen && canMatch(person, chosen);
  const locked = person.profileSubject?.overrides?.skin;
  const chosenKey = chosen ? portraitFaceKey(chosen.coefficients) : undefined;
  const same =
    applied !== undefined &&
    chosen !== undefined &&
    allowed !== undefined &&
    chosenKey === appliedKey &&
    (!chosen.colours.details || !!applied.details === details) &&
    (allowed.skin && applied.skin !== undefined) === (allowed.skin && skin) &&
    (allowed.hair && applied.hair !== undefined) === (allowed.hair && hair);
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {faces.map((face, i) => (
          <button
            type="button"
            key={face.id}
            disabled={taken(face)}
            aria-pressed={face === primary}
            aria-label={`Face ${i + 1}${taken(face) ? ", already matched" : ""}`}
            className={cn(
              "aspect-square w-20 max-w-full rounded-lg border-2 border-transparent p-0.5 disabled:opacity-40 aria-pressed:border-ink",
              faces.length <= 2 && "w-[min(8rem,calc(50%-0.25rem))]",
            )}
            onClick={() => {
              if (face !== primary) discard();
              setSelected(face);
            }}
          >
            <Crop face={face} />
          </button>
        ))}
      </div>
      {chosen && allowed ? (
        <>
          {chosen.size < 135 && (
            <p className={HELP}>This face is small. Fine details may differ.</p>
          )}
          <div className="grid gap-1 border-rush border-y py-2">
            <input
              ref={picker}
              type="file"
              className="hidden"
              aria-hidden="true"
              tabIndex={-1}
              accept={PORTRAIT_MIME_TYPES.join(",")}
              onChange={(event) => {
                void pick(event.currentTarget.files?.[0]);
                event.currentTarget.value = "";
              }}
            />
            {pair && "faces" in pair.reply && (
              <>
                <span className={HELP}>
                  {pair.selected
                    ? viewCount === 2
                      ? "Using both views."
                      : `Using ${viewCount} views.`
                    : `Pick the same person in the ${currentPhoto} photo.`}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {pair.reply.faces.map((face, i) => (
                    <button
                      type="button"
                      key={face.id}
                      disabled={busy}
                      aria-pressed={face === pair.selected}
                      aria-label={`${currentPhoto.charAt(0).toUpperCase()}${currentPhoto.slice(1)} photo, face ${i + 1}`}
                      onClick={() => select(face)}
                      className="aspect-square w-16 max-w-full rounded-lg border-2 border-transparent p-0.5 aria-pressed:border-ink"
                    >
                      <Crop face={face} />
                    </button>
                  ))}
                </div>
              </>
            )}
            {pair && "stage" in pair.reply && (
              <p role="status" className={HELP}>
                {STAGE[pair.reply.stage]}
              </p>
            )}
            {pair && "failure" in pair.reply && (
              <p role="status" className={HELP}>
                {FAILURE[pair.reply.failure]}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {!pairing && viewCount < MAX_VIEWS && (
                <Button
                  variant="link"
                  size="inline"
                  disabled={busy || version === null}
                  onClick={() => picker.current?.click()}
                >
                  {pair && !pair.selected
                    ? "Choose another photo"
                    : `Add a ${ordinal[viewCount]} photo`}
                </Button>
              )}
              {pair && (pair.previous || pairing) && (
                <Button variant="quiet" size="inline" disabled={busy} onClick={undo}>
                  {pairing ? "Cancel" : pair.selected ? "Undo last photo" : "Dismiss"}
                </Button>
              )}
              {pair && !pairing && (
                <Button variant="quiet" size="inline" disabled={busy} onClick={discard}>
                  Use portrait only
                </Button>
              )}
            </div>
            {!pair && (
              <p className={HELP}>
                {applied?.primaryKey && applied.primaryKey !== appliedKey
                  ? "Saved from multiple views. Updating with the portrait alone replaces that fit."
                  : "Try a three-quarter view for depth. Add up to four photos. They stay on this device."}
              </p>
            )}
          </div>
          <div>
            {chosen.colours.details && (
              <label className="flex min-h-9 cursor-pointer items-center gap-2.5 text-ink text-note touch:min-h-11">
                <Checkbox checked={details} onCheckedChange={setDetails} />
                Match facial details
              </label>
            )}
            {allowed.skin && chosen.colours.skin && (
              <Sample
                label={locked?.tone !== undefined ? "Match skin undertone" : "Match skin tone"}
                colour={chosen.colours.skin.sample}
                checked={skin}
                onChange={setSkin}
              />
            )}
            {allowed.hair && chosen.colours.hair && (
              <Sample
                label="Match hair colour"
                colour={chosen.colours.hair.sample}
                checked={hair}
                onChange={setHair}
              />
            )}
            {(locked?.tone !== undefined || locked?.undertone !== undefined) && (
              <p className={HELP}>Your skin edits take priority.</p>
            )}
            {(!allowed.skin || !allowed.hair) && (
              <p className={HELP}>Colours without a match stay as set on the figure.</p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <MatchAction
              person={person}
              action={applied ? "update" : "apply"}
              disabled={busy || awaitingChoice || same || !primary || taken(primary)}
              saving={saving}
              commit={(patch) => onApply({ face: chosen, skin, hair, details }, patch)}
            />
            {remove}
          </div>
        </>
      ) : (
        <div className="grid gap-2">
          <p className={HELP}>Every face is already matched to someone else.</p>
          {remove}
        </div>
      )}
    </>
  );
}

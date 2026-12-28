import { type FigurePortraitFace, portraitFaceKey, type Rgb } from "@ephemera/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/cn";
import { clearOnPageHide } from "@/lib/pagehide.ts";
import { characterQuery } from "../characters/queries.ts";
import { GROUP_HEADING, HELP } from "../sheet/fields.ts";
import { useSignedIn } from "../signin/hooks.ts";
import type { DensePortrait } from "./body/dense.ts";
import { type Face, type Failure, type Reply, type Stage, THUMB } from "./body/prediction/types.ts";
import { canMatch, type Match, toPortraitFace } from "./match.ts";
import type { FigurePerson } from "./people.ts";
import { scanPortrait } from "./scan.ts";

const STAGE: Record<Stage, string> = {
  loading: "Loading portrait and models…",
  finding: "Looking for faces…",
  measuring: "Measuring facial features…",
  colours: "Sampling skin and hair…",
};
const FAILURE: Record<Failure, string> = {
  missing: "Could not load the portrait. Refresh to check if the card still has one.",
  changed: "The portrait has changed. Refresh to use the new one.",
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
  onApply: (personId: string, face: FigurePortraitFace) => Promise<string | null>;
  onRemove: (personId: string) => Promise<string | null>;
}

/** Whether `face` is already matched to a different subject in `savedFaces`. */
export function isFaceTakenByOther(
  savedFaces: SavedFaces,
  personId: string,
  coefficients: readonly number[],
): boolean {
  const key = portraitFaceKey(coefficients);
  for (const [id, saved] of savedFaces) {
    if (id !== personId && portraitFaceKey(saved.coefficients) === key) return true;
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
  const appliedKey = applied ? portraitFaceKey(applied.coefficients) : undefined;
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
        | { kind: "apply"; personId: string; face: FigurePortraitFace }
        | { kind: "remove"; personId: string },
    ) =>
      action.kind === "apply" ? onApply(action.personId, action.face) : onRemove(action.personId),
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
  const applyMatch = (target: FigurePerson, match: Match) => {
    if (isFaceTakenByOther(savedFaces, target.id, match.face.coefficients)) {
      setSaveError("This face is already matched to someone else.");
      return;
    }
    const nextFace = toPortraitFace(target, match, version ?? undefined, savedFaces.get(target.id));
    onStageHead(portraitFaceKey(nextFace.coefficients), match.face.portrait);
    save.mutate({ kind: "apply", personId: target.id, face: nextFace });
  };
  const removeMatch = (personId: string) => {
    save.mutate({ kind: "remove", personId });
  };
  const working = scan && "stage" in scan;
  const found = scan && "faces" in scan;
  const stale =
    scan && "failure" in scan && (scan.failure === "changed" || scan.failure === "missing");
  const savedKeys = new Set(
    Array.from(savedFaces.values(), (face) => portraitFaceKey(face.coefficients)),
  );
  const matchedInScan = found
    ? scan.faces.filter((face) => savedKeys.has(portraitFaceKey(face.coefficients))).length
    : 0;
  const hasCurrentSaved = person !== undefined && savedFaces.has(person.id);
  const busy = reading || saving;

  return (
    <section aria-label="Portrait match" className="grid gap-2 rounded-lg border border-rush p-3">
      <h3 className={GROUP_HEADING}>Face from portrait</h3>
      <p className={HELP}>
        {scan === null && savedFaces.size === 0
          ? "Find faces in full-body portraits. A scan downloads about 33 MB and saves the face with this character."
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
          {person && hasCurrentSaved && (
            <Button variant="quiet" disabled={busy} onClick={() => removeMatch(person.id)}>
              {saving ? "Saving…" : "Remove match"}
            </Button>
          )}
        </div>
      ) : (
        <>
          {person && (
            <Choose
              key={person.id}
              person={person}
              faces={scan.faces}
              savedFaces={savedFaces}
              busy={busy}
              saving={saving}
              onApply={(next) => applyMatch(person, next)}
              onRemove={() => removeMatch(person.id)}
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

function Choose({
  person,
  faces,
  savedFaces,
  busy,
  saving,
  onApply,
  onRemove,
}: {
  person: FigurePerson;
  faces: Face[];
  savedFaces: SavedFaces;
  busy: boolean;
  saving: boolean;
  onApply: (match: Match) => void;
  onRemove: () => void;
}) {
  const applied = savedFaces.get(person.id);
  const appliedKey = applied ? portraitFaceKey(applied.coefficients) : undefined;
  const taken = (face: Face) => isFaceTakenByOther(savedFaces, person.id, face.coefficients);
  const [selected, setSelected] = useState<Face | undefined>(() =>
    reconcileChosenFace(faces, undefined, savedFaces, person.id),
  );
  // Reconcile on every render and persist invalidation so a later release cannot resurrect a displaced crop.
  const chosen = reconcileChosenFace(faces, selected, savedFaces, person.id);
  if (chosen !== selected) setSelected(chosen);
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
            aria-pressed={face === chosen}
            aria-label={`Face ${i + 1}${taken(face) ? ", already matched" : ""}`}
            className={cn(
              "aspect-square w-20 max-w-full rounded-lg border-2 border-transparent p-0.5 disabled:opacity-40 aria-pressed:border-ink",
              faces.length <= 2 && "w-[min(8rem,calc(50%-0.25rem))]",
            )}
            onClick={() => setSelected(face)}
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
          <div>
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
            <Button
              variant="primary"
              disabled={busy || same || taken(chosen)}
              onClick={() => onApply({ face: chosen, skin, hair })}
            >
              {saving ? "Saving…" : applied ? "Update face" : "Apply face"}
            </Button>
            {applied && (
              <Button variant="quiet" disabled={busy} onClick={onRemove}>
                Remove match
              </Button>
            )}
          </div>
        </>
      ) : (
        <div className="grid gap-2">
          <p className={HELP}>Every face is already matched to someone else.</p>
          {applied && (
            <Button variant="quiet" disabled={busy} onClick={onRemove}>
              Remove match
            </Button>
          )}
        </div>
      )}
    </>
  );
}

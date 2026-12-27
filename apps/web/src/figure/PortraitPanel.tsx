import type { Rgb } from "@ephemera/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/cn";
import { characterQuery } from "../characters/queries.ts";
import { GROUP_HEADING, HELP } from "../sheet/fields.ts";
import { useSignedIn } from "../signin/hooks.ts";
import { type Face, type Failure, type Reply, type Stage, THUMB } from "./body/prediction/types.ts";
import { canMatch, type Match } from "./match.ts";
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

type Matches = ReadonlyMap<string, Match>;
interface Props {
  characterId: string;
  version: number;
  person: FigurePerson | undefined;
  available: boolean;
  matches: Matches;
  onChange: (id: string, match: Match | null) => void;
}

/** The scan belongs to this card version, even while choosing a different
 * person in a group. Only the user can pair a crop with a cast member. */
export function PortraitPanel({
  characterId,
  version,
  person,
  available,
  matches,
  onChange,
}: Props) {
  const life = useRef<AbortController | null>(null);
  const [scan, setScan] = useState<Reply | null>(null);
  const client = useQueryClient();
  const signedIn = useSignedIn();
  const refresh = useMutation({
    mutationFn: () =>
      client.refetchQueries(
        { queryKey: characterQuery(characterId).queryKey, exact: true },
        { throwOnError: true },
      ),
    // A changed version remounts this panel. If the read failure was
    // transient, offer another scan of the same version.
    onSuccess: () => setScan(null),
  });
  const cancel = () => {
    life.current?.abort();
    life.current = null;
    setScan(null);
  };
  useEffect(() => () => life.current?.abort(), []);
  const start = async () => {
    life.current?.abort();
    const next = new AbortController();
    life.current = next;
    setScan({ stage: "loading" });
    const result = await scanPortrait(characterId, version, next.signal, (stage) => {
      if (!next.signal.aborted) setScan({ stage });
    });
    if (!next.signal.aborted) {
      life.current = null;
      setScan(result);
    }
  };
  const working = scan && "stage" in scan;
  const found = scan && "faces" in scan;
  const stale =
    scan && "failure" in scan && (scan.failure === "changed" || scan.failure === "missing");
  return (
    <section aria-label="Portrait match" className="grid gap-2 rounded-lg border border-rush p-3">
      <h3 className={GROUP_HEADING}>Face from portrait</h3>
      <p className={HELP}>
        {scan === null
          ? "Find faces in full-body portraits. A scan downloads about 33 MB."
          : "The match lasts until you leave Figure."}{" "}
        No portrait upload.
      </p>
      <div role="status" className={cn(HELP, "empty:sr-only")}>
        {working && STAGE[scan.stage]}
        {scan &&
          "failure" in scan &&
          (stale && refresh.isError
            ? "Could not refresh the card. Try again."
            : FAILURE[scan.failure])}
        {found &&
          (person
            ? matches.has(person.id)
              ? "Face applied. The figure stays clothed."
              : "Check the crop before applying it."
            : matches.size === scan.faces.length
              ? "All faces are matched. Choose a person above to change or remove their match."
              : `${scan.faces.length === 1 ? "One face" : `${scan.faces.length} faces`} found. Choose a person above to match a face.`)}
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
        <Button variant="outline" disabled={!available || !signedIn} onClick={start}>
          {scan ? "Try again" : "Reconstruct face"}
        </Button>
      ) : (
        <>
          {person && (
            <Choose
              key={person.id}
              person={person}
              faces={scan.faces}
              matches={matches}
              onMatch={(next) => onChange(person.id, next)}
            />
          )}
          {scan.colourFailure && (
            <p className={HELP}>Colour sampling failed. You can still use the face shape.</p>
          )}
          {matches.size === 0 && (
            <Button variant="quiet" size="inline" onClick={cancel}>
              Discard crops
            </Button>
          )}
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
  matches,
  onMatch,
}: {
  person: FigurePerson;
  faces: Face[];
  matches: Matches;
  onMatch: (match: Match | null) => void;
}) {
  const applied = matches.get(person.id);
  const taken = (face: Face) =>
    Array.from(matches).some(([id, m]) => id !== person.id && m.face === face);
  const [chosen, setChosen] = useState(applied?.face ?? faces.find((face) => !taken(face)));
  const [skin, setSkin] = useState(applied?.skin ?? true);
  const [hair, setHair] = useState(applied?.hair ?? true);
  const allowed = chosen && canMatch(person, chosen);
  const locked = person.profileSubject?.overrides?.skin;
  const same = applied && applied.face === chosen && applied.skin === skin && applied.hair === hair;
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
            onClick={() => setChosen(face)}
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
              disabled={same}
              onClick={() => onMatch({ face: chosen, skin, hair })}
            >
              {applied ? "Update face" : "Apply face"}
            </Button>
            {applied && (
              <Button variant="quiet" onClick={() => onMatch(null)}>
                Remove match
              </Button>
            )}
          </div>
        </>
      ) : (
        <p className={HELP}>Every face is already matched to someone else.</p>
      )}
    </>
  );
}

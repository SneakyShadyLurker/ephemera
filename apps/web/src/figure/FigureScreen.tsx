import {
  cardHasFigures,
  castModelOf,
  castReasoningOf,
  type FigureProfileResponse,
  figureAppearanceHash,
} from "@ephemera/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EmptyState } from "@/app/EmptyState.tsx";
import { Button, buttonVariants } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { clearOnPageHide } from "@/lib/pagehide.ts";
import { isNotFound } from "../api.ts";
import { ReadFailure } from "../cast/CastSection.tsx";
import { castSheetQuery } from "../cast/queries.ts";
import { readCastSheet } from "../cast/read.ts";
import { characterQuery } from "../characters/queries.ts";
import { chatStore } from "../chat/session.ts";
import { boundedTracker } from "../chat/usage.ts";
import { currentSettings, settingsQuery } from "../settings/settings.ts";
import { HELP } from "../sheet/fields.ts";
import {
  type BackTarget,
  SHEET_QUERY_OPTIONS,
  SheetHeaderFrame,
  SheetLoading,
  SheetMissing,
  useLeavingSheet,
  useSheetState,
} from "../sheet/SheetFrame.tsx";
import { FigureEditor } from "./FigureEditor.tsx";
import { FigureFacts, type Girths } from "./FigureFacts.tsx";
import { FigurePlate } from "./FigurePlate.tsx";
import { type Match, matchSitter } from "./match.ts";
import { PortraitPanel } from "./PortraitPanel.tsx";
import { type FigurePerson, figurePeople } from "./people.ts";
import { analyzeFigureProfile, commitFigureProfile, figureProfileQuery } from "./queries.ts";

/*
 * A card's people as lifelike figures. Anatomical profiles are derived from the
 * card and its cast sheet, stored encrypted per character, and rendered in the
 * tab; meshes stay in memory only. The open chat survives the visit.
 */

const FRAME = "mx-auto box-content max-w-[110rem] px-4 tablet:px-6";
/** Shows everyone at once. */
const TOGETHER = "together";

/** The screen was opened from the chat, or (undefined) from the character's sheet. */
type FigureFrom = "chat" | undefined;

export function FigureScreen({ id, from }: { id: string; from?: FigureFrom }) {
  const character = useQuery({ ...characterQuery(id), ...SHEET_QUERY_OPTIONS });
  const cast = useQuery({ ...castSheetQuery(id), ...SHEET_QUERY_OPTIONS });
  const profile = useQuery({ ...figureProfileQuery(id), ...SHEET_QUERY_OPTIONS });
  const state = useSheetState(id, cast);
  const card = character.data?.card;
  const entries = cast.data?.sheet?.entries;
  const clientAppearanceHash = useMemo(
    () =>
      card !== undefined && entries !== undefined ? figureAppearanceHash(entries, card.tags) : null,
    [card, entries],
  );
  const people = useMemo(
    () => figurePeople(cast.data, profile.data, card?.tags),
    [cast.data, profile.data, card?.tags],
  );

  if ((character.isError && character.data === undefined) || state === "error") {
    const gone = isNotFound(character.error) || isNotFound(cast.error);
    return (
      <SheetMissing
        back={
          from === "chat" ? { to: "/", label: "Chat" } : { to: "/characters", label: "Characters" }
        }
        noun={gone ? "character" : "figure"}
        notFound={gone}
        onRetry={() => {
          void character.refetch();
          void cast.refetch();
          void profile.refetch();
        }}
      />
    );
  }
  if (
    state === "loading" ||
    cast.data === undefined ||
    character.data === undefined ||
    card === undefined
  ) {
    return <SheetLoading />;
  }
  const back: BackTarget =
    from === "chat" ? { to: "/", label: "Chat" } : { to: "/characters/$id", id, label: card.name };
  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col">
      <SheetHeaderFrame
        back={back}
        frame={FRAME}
        title="Figure"
        subtitle={card.name}
        titleProps={{ tabIndex: -1, "aria-label": "Figure" }}
      />
      {!cardHasFigures(card.tags) ? (
        <Without id={id} title="A scenario has no figure">
          It sets a world and leaves its people to play. Subject and Multiple Subjects cards have
          figures.
        </Without>
      ) : cast.data.sheet === null || !cast.data.current || people.length === 0 ? (
        <Unread
          id={id}
          name={card.name}
          why={cast.data.sheet === null ? "never" : cast.data.current ? "nobody" : "changed"}
        />
      ) : (
        // A new reading is another set of people: nothing of the last one stays.
        <Sitting
          key={`${id} ${cast.data.sheet.revision}`}
          characterId={id}
          portrait={character.data.portrait}
          people={people}
          profile={profile.data}
          loadingProfile={
            profile.isLoading ||
            (profile.isFetching && profile.data?.appearanceHash !== clientAppearanceHash)
          }
          clientAppearanceHash={clientAppearanceHash}
        />
      )}
    </main>
  );
}

/** What stands in for a figure, in a scroller of its own: a group can fill more than a low window. */
function Instead({
  title,
  actions,
  children,
}: {
  title: string;
  actions: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className={FRAME}>
        <EmptyState title={title} skipTarget actions={actions}>
          {children}
        </EmptyState>
      </div>
    </div>
  );
}

/** A card with nobody to draw: why, and the way to the card. */
function Without({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <Instead
      title={title}
      actions={
        <Link
          to="/characters/$id"
          params={{ id }}
          className={buttonVariants({ variant: "outline" })}
        >
          Open the card
        </Link>
      }
    >
      <div className="grid gap-4">{children}</div>
    </Instead>
  );
}

/** Why there is no record to build from: none was read, the card moved past it, or it names nobody. */
type NoRecord = "never" | "changed" | "nobody";
const NO_RECORD: Record<NoRecord, { title: string; action: string }> = {
  never: { title: "Read the card first", action: "Read the card" },
  changed: { title: "The card changed since it was read", action: "Read the card again" },
  nobody: { title: "The card names nobody to draw", action: "Read the card again" },
};

/**
 * Offers to read the card, with the settings as they are at the click. A
 * record the card has moved past asks to be read again first, since the card's
 * people or looks may have changed.
 */
function Unread({ id, name, why }: { id: string; name: string; why: NoRecord }) {
  const queryClient = useQueryClient();
  const read = useMutation({
    mutationFn: () => readCastSheet(queryClient, id, currentSettings(), why !== "never"),
  });
  const { title, action } = NO_RECORD[why];
  return (
    <Instead
      title={title}
      actions={
        <Button variant="outline" disabled={read.isPending} onClick={() => read.mutate()}>
          {read.isPending ? "Reading the card" : action}
        </Button>
      }
    >
      <div className="grid gap-3">
        <p>
          A figure is built from the record the cast model reads from {name}: age, height, weight,
          build and looks.
        </p>
        {read.data != null && !read.isPending && <ReadFailure reason={read.data} />}
      </div>
    </Instead>
  );
}

function Sitting({
  characterId,
  portrait,
  people,
  profile,
  loadingProfile,
  clientAppearanceHash,
}: {
  characterId: string;
  portrait: number | null;
  people: readonly FigurePerson[];
  profile: FigureProfileResponse | undefined;
  loadingProfile: boolean;
  clientAppearanceHash: string | null;
}) {
  const queryClient = useQueryClient();
  const leaving = useLeavingSheet();
  const [chosen, setChosen] = useState<string>(TOGETHER);
  const [available, setAvailable] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const [version, setVersion] = useState(portrait);
  const [matches, setMatches] = useState<ReadonlyMap<string, Match> | null>(() => new Map());
  // Only reset the scan and its studio when the portrait changes. An open
  // anatomy draft and any in-flight profile extraction belong to the cast.
  if (version !== portrait) {
    setVersion(portrait);
    setMatches(new Map());
    setAvailable(false);
  }
  useEffect(() => {
    if (portrait === null) return;
    // Drop even a hidden group member's fitted mesh and the canvas before
    // the browser freezes this page. Reopen on restore with no matches.
    const clear = clearOnPageHide(() => {
      setMatches(null);
      setAvailable(false);
    });
    const restore = () => setMatches((current) => current ?? new Map());
    window.addEventListener("pageshow", restore);
    return () => {
      clear();
      window.removeEventListener("pageshow", restore);
    };
  }, [portrait]);
  // On phones the controls sit below the canvas. Bring a matched face
  // back into view, but keep the crops in reach when choosing a new one.
  const reveal = () => scroller.current?.scrollTo({ top: 0, behavior: "instant" });
  const onMatchChange = (id: string, match: Match | null) => {
    const changed = new Map(matches);
    if (match) changed.set(id, match);
    else changed.delete(id);
    setMatches(changed);
    reveal();
  };
  const [girths, setGirths] = useState<Readonly<Record<string, Girths>>>({});
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const settings = useQuery({ ...settingsQuery, select: castModelOf });
  const [settled, setSettled] = useState<{ key: string; revision: number } | null>(null);

  const serverHash = profile?.appearanceHash ?? null;
  const canPersist = serverHash !== null && clientAppearanceHash === serverHash;
  const hasExtracted =
    profile?.profile !== null &&
    profile?.profile !== undefined &&
    profile.current &&
    profile.profile.subjects.length === people.length &&
    profile.profile.subjects.every((s) => s.extracted !== undefined);
  const needsExtraction = canPersist && !hasExtracted;
  const model = settings.data ?? null;
  const attemptKey =
    needsExtraction && model !== null ? `${characterId}:${serverHash}:${model}` : null;
  const start = attemptKey !== null && settled?.key !== attemptKey;
  // The cache notification can follow the mutation's own state update. Hold
  // the first build through both, even for an incomplete extraction.
  const profileRevision = profile?.profile?.revision ?? 0;
  const reading =
    loadingProfile ||
    (needsExtraction && settings.isLoading) ||
    start ||
    (settled?.key === attemptKey && profileRevision < settled.revision);

  // Only stable primitives drive this effect. A PATCH during analysis must
  // neither abort the existing listener nor start a second request.
  useEffect(() => {
    if (!start || attemptKey === null || model === null || serverHash === null) return;
    const reasoning = castReasoningOf(currentSettings());
    const life = new AbortController();
    const handle = chatStore.getState().trackUsage("figure.extract", model, null);
    const usage = boundedTracker(handle, life.signal, "figure_failed");
    void analyzeFigureProfile(
      characterId,
      { model, ...(reasoning === null ? {} : { reasoning }) },
      life.signal,
      usage.onReceipt,
    ).then((outcome) => {
      usage.finish(outcome);
      if (life.signal.aborted) return;
      const accepted = outcome.ok
        ? commitFigureProfile(queryClient, characterId, outcome.response, serverHash)
        : undefined;
      // A failure releases the local card once, with its saved user locks.
      setSettled({ key: attemptKey, revision: accepted?.profile?.revision ?? 0 });
    });
    return () => life.abort();
  }, [characterId, serverHash, start, attemptKey, model, queryClient]);

  const refresh = useMutation({
    mutationFn: async () => {
      const settings = currentSettings();
      const model = castModelOf(settings);
      const reasoning = castReasoningOf(settings);
      const submittedHash = serverHash;
      const controller = new AbortController();
      const handle =
        model === null ? undefined : chatStore.getState().trackUsage("figure.extract", model, null);
      const usage = boundedTracker(handle, controller.signal, "figure_failed");
      const outcome = await analyzeFigureProfile(
        characterId,
        {
          ...(model === null ? {} : { model }),
          ...(model !== null && reasoning !== null ? { reasoning } : {}),
          force: true,
        },
        controller.signal,
        usage.onReceipt,
      );
      usage.finish(outcome);
      return { outcome, submittedHash };
    },
    onSuccess: ({ outcome, submittedHash }) => {
      if (outcome.ok) {
        setRefreshError(null);
        commitFigureProfile(queryClient, characterId, outcome.response, submittedHash);
      } else {
        setRefreshError("Could not refresh anatomy from the card right now.");
      }
    },
  });

  const onBuilt = useCallback((sitter: string, measured: Girths) => {
    setGirths((known) =>
      known[sitter]?.specKey === measured.specKey &&
      known[sitter].chest === measured.chest &&
      known[sitter].underbust === measured.underbust &&
      known[sitter].waist === measured.waist &&
      known[sitter].hips === measured.hips
        ? known
        : { ...known, [sitter]: measured },
    );
  }, []);
  const alone = people.filter((person) => person.id === chosen);
  const shown = alone.length > 0 ? alone : people;
  const sitters = shown.map((person) => matchSitter(person, matches?.get(person.id)));
  const label =
    shown.length === 1
      ? `Figure of ${shown[0]?.name ?? ""}, standing`
      : `Figures of ${new Intl.ListFormat("en-GB").format(shown.map(({ name }) => name))}, standing side by side`;
  return (
    <div
      inert={leaving}
      ref={scroller}
      data-skip-target=""
      tabIndex={-1}
      className="min-h-0 flex-1 overflow-y-auto outline-none"
    >
      <div
        className={`${FRAME} grid grid-cols-[minmax(0,1fr)] gap-5 pt-4 pb-6 desktop:h-[calc(100%-3rem)] desktop:grid-rows-[minmax(0,1fr)] desktop:grid-cols-[minmax(0,1fr)_20rem] desktop:gap-8 desktop:pt-6`}
      >
        {matches !== null && (
          <FigurePlate
            key={portrait}
            sitters={sitters}
            reading={reading}
            startClothed={portrait !== null}
            onAvailable={setAvailable}
            label={label}
            onBuilt={onBuilt}
            className="h-[max(24rem,68dvh)] desktop:h-auto"
          />
        )}
        <aside className="grid min-h-0 content-start gap-5 desktop:overflow-y-auto desktop:pr-1">
          {people.length > 1 && (
            <ToggleGroup
              aria-label="Who is shown"
              value={[chosen]}
              onValueChange={(value) => {
                const next = value[0] ?? TOGETHER;
                setChosen(next);
                if (matches && (next === TOGETHER ? matches.size > 0 : matches.has(next))) reveal();
              }}
              className="flex w-fit max-w-full flex-wrap"
            >
              <ToggleGroupItem value={TOGETHER} labelled>
                Together
              </ToggleGroupItem>
              {people.map((person) => (
                <ToggleGroupItem key={person.id} value={person.id} labelled>
                  <span className="max-w-40 truncate">{person.name}</span>
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          )}
          {portrait !== null && matches !== null && (
            <PortraitPanel
              key={portrait}
              characterId={characterId}
              version={portrait}
              person={shown.length === 1 ? shown[0] : undefined}
              matches={matches}
              onChange={onMatchChange}
              available={available}
            />
          )}
          {shown.map((person, index) => (
            <div key={person.id} className="grid gap-1.5">
              <FigureFacts
                person={sitters[index] ?? person}
                girths={
                  girths[person.id]?.specKey === sitters[index]?.specKey
                    ? girths[person.id]
                    : undefined
                }
                heading={people.length > 1}
              />
              {canPersist && serverHash !== null && (
                <FigureEditor
                  characterId={characterId}
                  person={person}
                  revision={profileRevision}
                  appearanceHash={serverHash}
                />
              )}
            </div>
          ))}
          <div className="grid gap-2">
            <p className={HELP}>
              What the card leaves open is typical for the rest. Tattoos, scars and the card's own
              clothes are not drawn. Clothed figures wear plain training kit.
            </p>
            {canPersist && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="inline"
                  variant="quiet"
                  disabled={reading || refresh.isPending}
                  onClick={() => refresh.mutate()}
                >
                  {refresh.isPending ? "Refreshing anatomy" : "Refresh anatomy"}
                </Button>
                {refreshError !== null && (
                  <p role="alert" className={HELP}>
                    {refreshError}
                  </p>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

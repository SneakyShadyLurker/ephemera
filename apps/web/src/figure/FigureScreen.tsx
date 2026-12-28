import {
  cardHasFigures,
  castModelOf,
  castReasoningOf,
  type FigurePortraitFace,
  type FigureProfileResponse,
  figureAppearanceHash,
  portraitFaceKey,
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
import type { DensePortrait } from "./body/dense.ts";
import { FigureEditor } from "./FigureEditor.tsx";
import { FigureFacts, type Girths } from "./FigureFacts.tsx";
import { type FaceFocus, FigurePlate } from "./FigurePlate.tsx";
import { applyPortraitFace } from "./match.ts";
import { isFaceTakenByOther, PortraitPanel } from "./PortraitPanel.tsx";
import { type FigurePerson, figurePeople } from "./people.ts";
import {
  analyzeFigureProfile,
  commitFigureProfile,
  FIGURE_PROFILE_KEY,
  figureProfileQuery,
  patchFigureSubject,
} from "./queries.ts";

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

interface FailedFaceWrite {
  action: "save" | "remove";
  reloadFailed: boolean;
}

function failedWriteMessage(failed: FailedFaceWrite, withPanel: boolean): string {
  const base = `Could not ${failed.action} the reconstructed face because the character sheet changed`;
  if (failed.reloadFailed) return `${base} and could not be reloaded. Try again.`;
  if (!withPanel) return `${base}.`;
  return failed.action === "save"
    ? `${base}. Select the person and scan again.`
    : `${base}. Select the person and try again.`;
}

export function FigureScreen({ id, from }: { id: string; from?: FigureFrom }) {
  const character = useQuery({ ...characterQuery(id), ...SHEET_QUERY_OPTIONS });
  const cast = useQuery({ ...castSheetQuery(id), ...SHEET_QUERY_OPTIONS });
  const profile = useQuery({ ...figureProfileQuery(id), ...SHEET_QUERY_OPTIONS });
  const [failedWrite, setFailedWrite] = useState<(FailedFaceWrite & { id: string }) | null>(null);
  const [confirmedMissing, setConfirmedMissing] = useState<{
    id: string;
    charUpdatedAt: number;
    castUpdatedAt: number;
  } | null>(null);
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

  // Retain a confirmed 404 by character ID until fresh successful reads prove it exists again,
  // so a subsequent availability outage cannot restore stale cached controls.
  const sawNotFound = isNotFound(character.error) || isNotFound(cast.error);
  const latchedMissing =
    confirmedMissing !== null &&
    confirmedMissing.id === id &&
    !(
      character.status === "success" &&
      cast.status === "success" &&
      character.dataUpdatedAt > confirmedMissing.charUpdatedAt &&
      cast.dataUpdatedAt > confirmedMissing.castUpdatedAt
    );
  if (sawNotFound && !latchedMissing) {
    setConfirmedMissing({
      id,
      charUpdatedAt: character.dataUpdatedAt,
      castUpdatedAt: cast.dataUpdatedAt,
    });
  } else if (
    confirmedMissing !== null &&
    confirmedMissing.id === id &&
    !sawNotFound &&
    !latchedMissing
  ) {
    setConfirmedMissing(null);
  }
  const gone = sawNotFound || latchedMissing;
  if (gone || (character.isError && character.data === undefined) || state === "error") {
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
  const activeFailedWrite: FailedFaceWrite | null =
    failedWrite?.id === id
      ? { action: failedWrite.action, reloadFailed: failedWrite.reloadFailed }
      : null;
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
        <Without
          id={id}
          title="A scenario has no figure"
          notice={activeFailedWrite ? failedWriteMessage(activeFailedWrite, false) : null}
        >
          It sets a world and leaves its people to play. Subject and Multiple Subjects cards have
          figures.
        </Without>
      ) : cast.data.sheet === null || !cast.data.current || people.length === 0 ? (
        <Unread
          id={id}
          name={card.name}
          why={cast.data.sheet === null ? "never" : cast.data.current ? "nobody" : "changed"}
          notice={activeFailedWrite ? failedWriteMessage(activeFailedWrite, false) : null}
          onReadComplete={() => setFailedWrite(null)}
        />
      ) : (
        // A new reading is another set of people: nothing of the last one stays.
        <Sitting
          key={`${id} ${cast.data.sheet.revision}`}
          characterId={id}
          castRevision={cast.data.sheet.revision}
          portrait={character.data.portrait}
          people={people}
          profile={profile.data}
          loadingProfile={
            profile.isLoading ||
            (profile.isFetching && profile.data?.appearanceHash !== clientAppearanceHash)
          }
          clientAppearanceHash={clientAppearanceHash}
          failedWrite={activeFailedWrite}
          onFailedWrite={(next) => setFailedWrite(next === null ? null : { id, ...next })}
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
function Without({
  id,
  title,
  notice = null,
  children,
}: {
  id: string;
  title: string;
  notice?: string | null;
  children: ReactNode;
}) {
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
      <div className="grid gap-4">
        {notice !== null && (
          <p role="status" className={HELP}>
            {notice}
          </p>
        )}
        {children}
      </div>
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
function Unread({
  id,
  name,
  why,
  notice = null,
  onReadComplete,
}: {
  id: string;
  name: string;
  why: NoRecord;
  notice?: string | null;
  onReadComplete?: () => void;
}) {
  const queryClient = useQueryClient();
  const read = useMutation({
    mutationFn: () => readCastSheet(queryClient, id, currentSettings(), why !== "never"),
    onSuccess: (reason) => {
      if (reason === null) onReadComplete?.();
    },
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
        {notice !== null && (
          <p role="status" className={HELP}>
            {notice}
          </p>
        )}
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
  castRevision,
  portrait,
  people,
  profile,
  loadingProfile,
  clientAppearanceHash,
  failedWrite,
  onFailedWrite,
}: {
  characterId: string;
  castRevision: number;
  portrait: number | null;
  people: readonly FigurePerson[];
  profile: FigureProfileResponse | undefined;
  loadingProfile: boolean;
  clientAppearanceHash: string | null;
  failedWrite: FailedFaceWrite | null;
  onFailedWrite: (next: FailedFaceWrite | null) => void;
}) {
  const queryClient = useQueryClient();
  const leaving = useLeavingSheet();
  const [chosen, setChosen] = useState<string>(TOGETHER);
  const [available, setAvailable] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const nextFocusNonce = useRef(0);
  const [focusFace, setFocusFace] = useState<FaceFocus | null>(null);
  /** Set when this cast revision is rejected as missing/obsolete; retries reload the sheet instead of replaying 404s. */
  const [castStale, setCastStale] = useState(false);
  /** Precomputed head surfaces from scans run in this visit so applying a face skips fetching `head.gnm`. */
  const [precomputedHeads, setPrecomputedHeads] = useState<ReadonlyMap<string, DensePortrait>>(
    () => new Map(),
  );
  useEffect(() => {
    return clearOnPageHide(() => {
      setPrecomputedHeads(new Map());
    });
  }, []);
  // On phones the controls sit below the canvas. Bring a matched face
  // back into view, but keep the crops in reach when choosing a new one.
  const reveal = () => scroller.current?.scrollTo({ top: 0, behavior: "instant" });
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
  const savedFaces = useMemo(() => {
    const map = new Map<string, FigurePortraitFace>();
    if (!canPersist) return map;
    for (const person of people) {
      const saved = person.profileSubject?.portraitFace;
      if (saved !== undefined) map.set(person.id, saved);
    }
    return map;
  }, [people, canPersist]);

  const reloadProfileAfterConflict = async (conflictRevision: number): Promise<string> => {
    try {
      await queryClient.refetchQueries(
        { queryKey: FIGURE_PROFILE_KEY(characterId), exact: true },
        { throwOnError: true },
      );
      const cached = queryClient.getQueryData<FigureProfileResponse>(
        FIGURE_PROFILE_KEY(characterId),
      );
      const latestRevision = cached?.profile?.revision ?? 0;
      if (
        cached !== undefined &&
        latestRevision >= conflictRevision &&
        latestRevision !== profileRevision
      ) {
        return "Another edit saved first. Reloaded latest anatomy.";
      }
      return "Another edit saved first, and the latest anatomy could not be reloaded. Try again.";
    } catch {
      return "Another edit saved first, and the latest anatomy could not be reloaded. Try again.";
    }
  };

  const refreshAfterSheetChange = async (
    action: "save" | "remove",
    personId: string,
  ): Promise<string> => {
    const charKey = characterQuery(characterId).queryKey;
    const castKey = castSheetQuery(characterId).queryKey;
    const prevCharUpdatedAt = queryClient.getQueryState(charKey)?.dataUpdatedAt ?? 0;
    const prevCastUpdatedAt = queryClient.getQueryState(castKey)?.dataUpdatedAt ?? 0;
    // Persist above the revision-keyed Sitting before refetching so Unread/Without/remounted Sitting still show the failure.
    onFailedWrite({ action, reloadFailed: false });
    const [charOutcome, castOutcome] = await Promise.allSettled([
      queryClient.refetchQueries({ queryKey: charKey, exact: true }, { throwOnError: true }),
      queryClient.refetchQueries({ queryKey: castKey, exact: true }, { throwOnError: true }),
      queryClient.refetchQueries(
        { queryKey: FIGURE_PROFILE_KEY(characterId), exact: true },
        { throwOnError: true },
      ),
    ]);
    const charState = queryClient.getQueryState(charKey);
    const castState = queryClient.getQueryState(castKey);
    const castNow = castState?.data as
      | {
          sheet: { revision: number; entries: readonly { id: string }[] } | null;
          current: boolean;
        }
      | undefined;
    const castChanged =
      castNow !== undefined &&
      (castNow.sheet === null || !castNow.current || castNow.sheet.revision !== castRevision);
    const charRefreshed =
      charOutcome.status === "fulfilled" &&
      charState?.status === "success" &&
      charState.fetchStatus !== "paused" &&
      charState.dataUpdatedAt > prevCharUpdatedAt;
    const castRefreshed =
      castOutcome.status === "fulfilled" &&
      castState?.status === "success" &&
      castState.fetchStatus !== "paused" &&
      (castChanged || castState.dataUpdatedAt > prevCastUpdatedAt);
    const reloadFailed = !castChanged && (!charRefreshed || !castRefreshed);
    if (
      !reloadFailed &&
      !castChanged &&
      castNow?.current === true &&
      castNow.sheet?.entries.some((entry) => entry.id === personId) === true
    ) {
      setCastStale(false);
    }
    if (reloadFailed && !isNotFound(charState?.error) && !isNotFound(castState?.error)) {
      onFailedWrite({ action, reloadFailed: true });
    }
    return failedWriteMessage({ action, reloadFailed }, true);
  };

  const recoverUnreadyPersistence = async (
    action: "save" | "remove",
    personId: string,
  ): Promise<string> => {
    if (profile !== undefined) return refreshAfterSheetChange(action, personId);
    await queryClient.refetchQueries({
      queryKey: FIGURE_PROFILE_KEY(characterId),
      exact: true,
    });
    return `Could not ${action} the reconstructed face until the figure profile loads. Try again.`;
  };

  const onStageHead = useCallback((faceKey: string, head: DensePortrait) => {
    setPrecomputedHeads((current) => {
      const next = new Map(current);
      next.set(faceKey, head);
      return next;
    });
  }, []);

  const onApplyFace = async (
    personId: string,
    nextFace: FigurePortraitFace,
  ): Promise<string | null> => {
    if (castStale) {
      return refreshAfterSheetChange("save", personId);
    }
    if (!canPersist || serverHash === null) {
      return recoverUnreadyPersistence("save", personId);
    }
    if (isFaceTakenByOther(savedFaces, personId, nextFace.coefficients)) {
      return "This face is already matched to someone else.";
    }
    const nextKey = portraitFaceKey(nextFace.coefficients);
    const prevSaved = savedFaces.get(personId);
    const prevKey = prevSaved ? portraitFaceKey(prevSaved.coefficients) : null;
    const outcome = await patchFigureSubject(characterId, personId, {
      revision: profileRevision,
      patch: {},
      portraitFace: nextFace,
    });
    if (!outcome.ok) {
      if ("conflict" in outcome) return reloadProfileAfterConflict(outcome.conflict);
      if (outcome.error === "not_found" || outcome.error === "cast_missing") {
        setCastStale(true);
        return refreshAfterSheetChange("save", personId);
      }
      return "Could not save the reconstructed face.";
    }
    commitFigureProfile(queryClient, characterId, outcome.response, serverHash);
    onFailedWrite(null);
    if (prevKey !== nextKey) {
      nextFocusNonce.current += 1;
      setFocusFace({ personId, nonce: nextFocusNonce.current });
    }
    reveal();
    return null;
  };

  const onRemoveFace = async (personId: string): Promise<string | null> => {
    setFocusFace(null);
    if (castStale) {
      return refreshAfterSheetChange("remove", personId);
    }
    if (!canPersist || serverHash === null) {
      return recoverUnreadyPersistence("remove", personId);
    }
    const outcome = await patchFigureSubject(characterId, personId, {
      revision: profileRevision,
      patch: {},
      portraitFace: null,
    });
    if (!outcome.ok) {
      if ("conflict" in outcome) return reloadProfileAfterConflict(outcome.conflict);
      if (outcome.error === "not_found" || outcome.error === "cast_missing") {
        setCastStale(true);
        return refreshAfterSheetChange("remove", personId);
      }
      return "Could not remove the reconstructed face.";
    }
    commitFigureProfile(queryClient, characterId, outcome.response, serverHash);
    onFailedWrite(null);
    reveal();
    return null;
  };

  const alone = people.filter((person) => person.id === chosen);
  const shown = alone.length > 0 ? alone : people;
  const sitters = shown.map((person) => {
    const saved = savedFaces.get(person.id);
    const precomputed =
      saved === undefined ? undefined : precomputedHeads.get(portraitFaceKey(saved.coefficients));
    return applyPortraitFace(person, saved, precomputed);
  });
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
        <FigurePlate
          sitters={sitters}
          reading={reading}
          focusFace={focusFace}
          onAvailable={setAvailable}
          label={label}
          onBuilt={onBuilt}
          className="h-[max(24rem,68dvh)] desktop:h-auto"
        />
        <aside className="grid min-h-0 content-start gap-5 desktop:overflow-y-auto desktop:pr-1">
          {people.length > 1 && (
            <ToggleGroup
              aria-label="Who is shown"
              value={[chosen]}
              onValueChange={(value) => {
                const next = value[0] ?? TOGETHER;
                setChosen(next);
                setFocusFace(null);
                if (next === TOGETHER ? savedFaces.size > 0 : savedFaces.has(next)) reveal();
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
          {portrait !== null || savedFaces.size > 0 ? (
            <PortraitPanel
              key={portrait ?? "none"}
              characterId={characterId}
              version={portrait}
              people={people}
              person={shown.length === 1 ? shown[0] : undefined}
              savedFaces={savedFaces}
              notice={failedWrite ? failedWriteMessage(failedWrite, true) : null}
              onClearNotice={() => onFailedWrite(null)}
              onStageHead={onStageHead}
              onApply={onApplyFace}
              onRemove={onRemoveFace}
              available={available}
              reading={reading}
            />
          ) : (
            failedWrite !== null && (
              <p role="status" className={HELP}>
                {failedWriteMessage(failedWrite, false)}
              </p>
            )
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
              clothes are not drawn.
              {import.meta.env.DEV ? " Clothed figures wear plain training kit." : ""}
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

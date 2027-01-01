import {
  type CastSheetEntry,
  cardHasFigures,
  type FigurePortraitFace,
  type FigureProfileResponse,
  type FigureUserOverrides,
  figureAgeConflict,
  figureModelOf,
  figureReasoningOf,
  hasFigureExtraction,
  portraitFaceKey,
  readFigureAge,
} from "@ephemera/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EmptyState } from "@/app/EmptyState.tsx";
import { DraftLeaveGuard } from "@/components/draft-leave-guard.tsx";
import { Button, buttonVariants } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { clearOnPageHide } from "@/lib/pagehide.ts";
import { isNotFound } from "../api.ts";
import { ReadFailure } from "../cast/CastSection.tsx";
import { CAST_FIELD_LABELS } from "../cast/labels.ts";
import { castSheetQuery } from "../cast/queries.ts";
import { readCastSheet } from "../cast/read.ts";
import { characterQuery } from "../characters/queries.ts";
import { chatStore } from "../chat/session.ts";
import { boundedTracker } from "../chat/usage.ts";
import { currentSettings, settingsQuery } from "../settings/settings.ts";
import { WindowLink } from "../settings/window-link.tsx";
import { HELP } from "../sheet/fields.ts";
import {
  type BackTarget,
  SheetHeaderFrame,
  SheetLoading,
  SheetMissing,
  useLeavingSheet,
  useSheetState,
} from "../sheet/SheetFrame.tsx";
import type { DensePortrait } from "./body/dense.ts";
import { type EditStatus, FigureEditor } from "./FigureEditor.tsx";
import { FigureFacts, type Girths } from "./FigureFacts.tsx";
import { FigurePlate } from "./FigurePlate.tsx";
import type { DressingRoom, HairSession } from "./HairTools.tsx";
import { applyPortraitFace } from "./match.ts";
import { isFaceTakenByOther, PortraitPanel } from "./PortraitPanel.tsx";
import type { FigurePerson } from "./people.ts";
import {
  analyzeFigureProfile,
  commitFigureProfile,
  FIGURE_PROFILE_KEY,
  patchFigureSubject,
} from "./queries.ts";
import { TOGETHER, useFigureChoice } from "./use-figure-choice.ts";
import { type FigurePreview, type RefitFigure, useFigureReading } from "./use-reading.ts";
import type { FaceFocus } from "./use-studio.ts";

/*
 * A card's people as lifelike figures. Anatomical profiles are derived from the
 * card and its cast sheet, stored encrypted per character, and rendered in the
 * tab; meshes stay in memory only. The open chat survives the visit.
 */

const FRAME = "mx-auto box-content max-w-[110rem] px-4 tablet:px-6";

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
  const [preview, setPreview] = useState<FigurePreview | null>(null);
  const {
    character,
    cast,
    profile,
    card,
    entries,
    excluded,
    hasFigures,
    clientAppearanceHash,
    people,
    refit,
    projected,
  } = useFigureReading(id, { preview });
  const [failedWrite, setFailedWrite] = useState<(FailedFaceWrite & { id: string }) | null>(null);
  const [confirmedMissing, setConfirmedMissing] = useState<{
    id: string;
    charUpdatedAt: number;
    castUpdatedAt: number;
  } | null>(null);
  const state = useSheetState(id, cast);
  const fitState = useSheetState(`${id}:${cast.data?.sheet?.revision}`, profile);
  const pending =
    entries?.filter(
      (entry) => !excluded.includes(entry) && !people.some((person) => person.id === entry.id),
    ) ?? [];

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
  // Require a successful first profile read for this cast. A failed
  // background refresh must leave the open editor and its drafts intact.
  const missingFit = hasFigures && fitState === "error";
  if (
    gone ||
    (character.isError && character.data === undefined) ||
    state === "error" ||
    missingFit
  ) {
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
          if (hasFigures) void profile.refetch();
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
      ) : cast.data.sheet === null || !cast.data.current || cast.data.sheet.entries.length === 0 ? (
        <Unread
          id={id}
          name={card.name}
          why={cast.data.sheet === null ? "never" : cast.data.current ? "nobody" : "changed"}
          notice={activeFailedWrite ? failedWriteMessage(activeFailedWrite, false) : null}
          onReadComplete={() => setFailedWrite(null)}
        />
      ) : profile.data?.ageConflictRevision === cast.data.sheet.revision ? (
        <Without id={id} title="Conflicting age information">
          The card and cast reading disagree about an adult age. Check the card and read it again
          before opening the Studio.
        </Without>
      ) : !hasFigures ? (
        <Without
          id={id}
          title="No adult age confirmed"
          notice={activeFailedWrite ? failedWriteMessage(activeFailedWrite, false) : null}
        >
          <div data-figure="unavailable">
            <AgeNotice entries={excluded} />
          </div>
        </Without>
      ) : (
        // A new reading is another set of people: nothing of the last one stays.
        <Sitting
          key={`${id} ${cast.data.sheet.revision}`}
          fromChat={from === "chat"}
          characterId={id}
          castRevision={cast.data.sheet.revision}
          portrait={excluded.length + pending.length === 0 ? character.data.portrait : null}
          people={people}
          refit={refit}
          preview={preview}
          onPreview={setPreview}
          projected={projected}
          excluded={excluded}
          pending={pending}
          profile={profile.data}
          loadingProfile={
            profile.isPending ||
            (profile.isFetching && profile.data?.appearanceHash !== clientAppearanceHash)
          }
          clientAppearanceHash={clientAppearanceHash}
          hasDescription={card.description.trim() !== ""}
          failedWrite={activeFailedWrite}
          onFailedWrite={(next) => setFailedWrite(next === null ? null : { id, ...next })}
        />
      )}
    </main>
  );
}

/** Age estimates are text only. Never fit a body to show this notice. */
function AgeNotice({ entries }: { entries: readonly CastSheetEntry[] }) {
  return (
    <div className="grid gap-3 text-note text-reed">
      <p>
        The cast sheet needs an adult age and an adult appearance for each figure. Check the details
        below, then read the card again.
      </p>
      {entries.map((entry) => {
        const { id, anchor, known } = entry;
        const age = readFigureAge(anchor.age);
        const field = figureAgeConflict(entry);
        return (
          <section key={id} aria-label={anchor.name} className="[overflow-wrap:anywhere]">
            <h3 className="text-ink">{anchor.name}</h3>
            <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3">
              <span>Age on card</span>
              <span className="text-ink">{anchor.age.trim() || "Not stated"}</span>
              <span>Age in cast</span>
              <span className="text-ink">{known?.age?.trim() || "Not stated"}</span>
              {field && field !== "age" && (
                <>
                  <span>Check description</span>
                  <span className="text-ink">{CAST_FIELD_LABELS[field]}</span>
                </>
              )}
              {!age.stated && (
                <>
                  <span>Model age</span>
                  <span>{age.age} (estimated)</span>
                </>
              )}
            </div>
          </section>
        );
      })}
    </div>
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
          Read the cast sheet first. Figure uses it and the card for {name} to work out age, height,
          weight, build and looks.
        </p>
        {read.data != null && !read.isPending && <ReadFailure reason={read.data} />}
      </div>
    </Instead>
  );
}

function Sitting({
  fromChat,
  characterId,
  castRevision,
  portrait,
  people,
  refit,
  projected,
  preview,
  onPreview,
  excluded,
  pending,
  profile,
  loadingProfile,
  clientAppearanceHash,
  hasDescription,
  failedWrite,
  onFailedWrite,
}: {
  fromChat: boolean;
  characterId: string;
  castRevision: number;
  portrait: number | null;
  people: readonly FigurePerson[];
  refit: RefitFigure;
  projected: ReadonlyMap<string, FigurePerson> | undefined;
  preview: FigurePreview | null;
  onPreview: (value: FigurePreview | null) => void;
  excluded: readonly CastSheetEntry[];
  pending: readonly CastSheetEntry[];
  profile: FigureProfileResponse | undefined;
  loadingProfile: boolean;
  clientAppearanceHash: string | null;
  hasDescription: boolean;
  failedWrite: FailedFaceWrite | null;
  onFailedWrite: (next: FailedFaceWrite | null) => void;
}) {
  const queryClient = useQueryClient();
  const leaving = useLeavingSheet();
  const [available, setAvailable] = useState<boolean | null>(null);
  // Keep the editor (including a pending save) mounted when another person
  // is chosen. Only the people on stage need facts and a rendered figure.
  const [edits, setEdits] = useState<ReadonlyMap<string, EditStatus>>(() => new Map());
  const onStatus = useCallback((id: string, status: EditStatus | null) => {
    setEdits((current) => {
      const next = new Map(current);
      if (status === null) next.delete(id);
      else next.set(id, status);
      return next;
    });
  }, []);
  const hasEdits = () => edits.size > 0;
  const statuses = Array.from(edits.values());
  const needsReview = statuses.includes("review");
  const scroller = useRef<HTMLDivElement>(null);
  const [styling, setStyling] = useState<{
    session: HairSession;
    prior: FigurePreview | null;
  } | null>(null);
  const previewOrigin = useRef<{ fromEnd: number; trigger: HTMLElement } | null>(null);
  const onAvailable = useCallback(
    (open: boolean | null) => {
      setAvailable(open);
      if (open !== false) return;
      // The editor already owns every staged stroke. Retire the broken
      // preview so retry cannot restore the snapshot from entry into styling.
      setStyling(null);
      previewOrigin.current = null;
      onPreview(null);
    },
    [onPreview],
  );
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
  const settings = useQuery({ ...settingsQuery, select: figureModelOf });
  // Read both opening choices once. A late settings retry must not change
  // the motion or camera while someone is already using the viewer.
  const [{ figureMotion, figureView }] = useState(currentSettings);
  const [one, setChosen] = useFigureChoice(fromChat ? characterId : null, people, figureMotion);
  const [settled, setSettled] = useState<{ key: string; revision: number } | null>(null);

  const serverHash = profile?.appearanceHash ?? null;
  const canPersist = serverHash !== null && clientAppearanceHash === serverHash;
  const canAnalyze = canPersist && excluded.length === 0;
  const stored = profile?.current ? profile.profile : null;
  const hasFit =
    pending.length === 0 && stored !== null && stored.subjects.length === people.length;
  const hasExtracted = hasFit && stored.subjects.every(hasFigureExtraction);
  const needsExtraction = canAnalyze && hasDescription && !hasExtracted;
  const model = settings.data ?? null;
  const extractWith = needsExtraction ? model : null;
  // Save a local reading once, including a version upgrade returned by GET. Keep
  // pending ages on the model-only path and don't overwrite a fit during a reload.
  const saveLocal = canAnalyze && pending.length === 0 && (!hasFit || profile?.needsSave);
  const attemptKey =
    !loadingProfile &&
    (extractWith !== null || (saveLocal && (!needsExtraction || settings.isSuccess)))
      ? `${characterId}:${serverHash}:${extractWith === null ? "local" : `model:${extractWith}`}`
      : null;
  const start = attemptKey !== null && settled?.key !== attemptKey;
  // The cache notification can follow the mutation's own state update. Hold
  // the first build through both, even for an incomplete extraction.
  const profileRevision = profile?.profile?.revision ?? 0;
  const reading =
    loadingProfile ||
    (needsExtraction && settings.isLoading) ||
    start ||
    (settled?.key === attemptKey && profileRevision < settled.revision);

  // An age conflict must unmount the Studio instead of releasing the local
  // fallback. A response for an earlier reading cannot veto a newer one.
  const withholdReading = useCallback(() => {
    const sheet = queryClient.getQueryData(castSheetQuery(characterId).queryKey)?.sheet;
    if (sheet?.revision !== castRevision) return;
    queryClient.setQueryData<FigureProfileResponse>(FIGURE_PROFILE_KEY(characterId), {
      profile: null,
      current: false,
      appearanceHash: null,
      ageConflictRevision: castRevision,
    });
  }, [characterId, castRevision, queryClient]);

  // Only stable primitives drive this effect. A PATCH during analysis must
  // neither abort the existing listener nor start a second request.
  useEffect(() => {
    if (!start || attemptKey === null || serverHash === null) return;
    const reasoning = figureReasoningOf(currentSettings());
    const life = new AbortController();
    const handle =
      extractWith === null
        ? undefined
        : chatStore.getState().trackUsage("figure.extract", extractWith, null);
    const usage = boundedTracker(handle, life.signal, "figure_failed");
    void analyzeFigureProfile(
      characterId,
      extractWith === null
        ? {}
        : { model: extractWith, ...(reasoning === null ? {} : { reasoning }) },
      life.signal,
      usage.onReceipt,
    ).then((outcome) => {
      usage.finish(outcome);
      if (life.signal.aborted) return;
      if (!outcome.ok && outcome.reason === "figure_age_conflict") return withholdReading();
      const accepted = outcome.ok
        ? commitFigureProfile(queryClient, characterId, outcome.response, serverHash)
        : undefined;
      // A failure releases the local card once, with its saved user locks.
      setSettled({ key: attemptKey, revision: accepted?.profile?.revision ?? 0 });
    });
    return () => life.abort();
  }, [characterId, serverHash, start, attemptKey, extractWith, queryClient, withholdReading]);

  const refresh = useMutation({
    mutationFn: async () => {
      const settings = currentSettings();
      const model = figureModelOf(settings);
      const reasoning = figureReasoningOf(settings);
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
          force: pending.length === 0,
        },
        controller.signal,
        usage.onReceipt,
      );
      usage.finish(outcome);
      return { outcome, submittedHash };
    },
    onSuccess: ({ outcome, submittedHash }) => {
      if (!outcome.ok && outcome.reason === "figure_age_conflict") return withholdReading();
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
    patch: FigureUserOverrides,
  ): Promise<string | null> => {
    if (castStale) {
      return refreshAfterSheetChange("save", personId);
    }
    if (!canPersist || serverHash === null) {
      return recoverUnreadyPersistence("save", personId);
    }
    if (isFaceTakenByOther(savedFaces, personId, nextFace.coefficients, nextFace.primaryKey)) {
      return "This face is already matched to someone else.";
    }
    const nextKey = portraitFaceKey(nextFace.coefficients);
    const prevSaved = savedFaces.get(personId);
    const prevKey = prevSaved ? portraitFaceKey(prevSaved.coefficients) : null;
    const outcome = await patchFigureSubject(characterId, personId, {
      revision: profileRevision,
      patch,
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

  const onRemoveFace = async (
    personId: string,
    patch: FigureUserOverrides,
  ): Promise<string | null> => {
    setFocusFace(null);
    if (castStale) {
      return refreshAfterSheetChange("remove", personId);
    }
    if (!canPersist || serverHash === null) {
      return recoverUnreadyPersistence("remove", personId);
    }
    const outcome = await patchFigureSubject(characterId, personId, {
      revision: profileRevision,
      patch,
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

  const pendingNotice =
    pending.length > 0 && !reading ? (
      <div className="grid gap-2 text-note text-reed [overflow-wrap:anywhere]">
        <p>
          {new Intl.ListFormat("en-GB").format(pending.map(({ anchor }) => anchor.name))}
          {pending.length === 1 ? " needs" : " need"} a separate apparent age. A repeated age or an
          older estimate cannot supply it.
        </p>
        <p>
          {!canAnalyze ? (
            "Complete the cast before measuring the group."
          ) : model === null ? (
            <>
              Choose a figure extraction model in{" "}
              <WindowLink model={null} section="3d">
                3D settings
              </WindowLink>{" "}
              to read the card.
            </>
          ) : (
            "Check the apparent age in the card, then retry the reading."
          )}
        </p>
      </div>
    ) : null;
  const refreshControl = canAnalyze && (pending.length === 0 || model !== null) && (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size="inline"
        variant="quiet"
        disabled={reading || refresh.isPending}
        onClick={() => refresh.mutate()}
      >
        {pending.length > 0
          ? refresh.isPending
            ? "Reading the card"
            : "Retry reading"
          : refresh.isPending
            ? "Refreshing anatomy"
            : "Refresh anatomy"}
      </Button>
      {refreshError !== null && (
        <p role="alert" className={HELP}>
          {refreshError}
        </p>
      )}
    </div>
  );
  if (people.length === 0) {
    if (reading) {
      return (
        <div className={`${FRAME} self-center py-6`} role="status">
          <p className={HELP}>Reading measurements from the card…</p>
        </div>
      );
    }
    return (
      <Without id={characterId} title="Apparent age needed">
        <div data-figure="unavailable" className="grid gap-3">
          {pendingNotice}
          {excluded.length > 0 && <AgeNotice entries={excluded} />}
          {refreshControl}
        </div>
      </Without>
    );
  }
  const shown = one ? [one] : people;
  const sitters = shown.map((person) => {
    const saved = savedFaces.get(person.id);
    const precomputed =
      saved === undefined ? undefined : precomputedHeads.get(portraitFaceKey(saved.coefficients));
    return applyPortraitFace(projected?.get(person.id) ?? person, saved, precomputed);
  });
  // Keep the editors mounted, including unsaved edits on other members of
  // a cast. The close-up and its tools belong only to the selected person.
  const session = styling?.session;
  const stylingHair =
    session && available && shown.includes(session.person) && preview?.person === session.person;
  const room: DressingRoom | null = stylingHair
    ? {
        session,
        preview: (edits) => {
          // The anatomy draft owns unsaved changes and protects them
          // from navigation even while its panel is hidden.
          session.stage(edits);
          onPreview({ person: session.person, patch: session.patch(edits) ?? {} });
        },
        close: (edits) => {
          if (!edits) session.stage(session.initial);
          const next = edits && session.patch(edits);
          onPreview(
            edits ? (next ? { person: session.person, patch: next } : null) : styling.prior,
          );
          setStyling(null);
          requestAnimationFrame(() => {
            session.trigger.focus({ preventScroll: true });
            session.trigger.scrollIntoView({ block: "center", behavior: "instant" });
            const panel = scroller.current;
            if (next && panel)
              previewOrigin.current = {
                trigger: session.trigger,
                fromEnd: panel.scrollHeight - panel.scrollTop,
              };
          });
        },
      }
    : null;
  const viewing = stylingHair ? sitters.filter(({ id }) => id === session.person.id) : sitters;
  const label =
    viewing.length === 1
      ? `Figure of ${viewing[0]?.name ?? ""}, standing`
      : `Figures of ${new Intl.ListFormat("en-GB").format(viewing.map(({ name }) => name))}, standing side by side`;
  return (
    <div
      inert={leaving}
      ref={scroller}
      data-skip-target=""
      tabIndex={-1}
      className="min-h-0 flex-1 scroll-pb-28 overflow-y-auto outline-none"
    >
      <DraftLeaveGuard
        saving={statuses.includes("saving")}
        unsettled={hasEdits()}
        guarded={hasEdits}
        shouldBlock={hasEdits}
        savingTitle="Saving adjustments"
        savingDescription="Wait for your adjustments to save before leaving."
        leaveTitle={
          needsReview ? "Review the latest changes?" : "Leave without applying adjustments?"
        }
        leaveDescription={
          needsReview
            ? "A figure update needs your attention. Stay to check it. Leaving discards any unapplied changes."
            : "Any unapplied changes to the figures on this card will be lost."
        }
      />
      <div
        className={`${FRAME} grid grid-cols-[minmax(0,1fr)] gap-5 pt-4 pb-6 desktop:h-[calc(100%-3rem)] desktop:grid-rows-[minmax(0,1fr)] ${stylingHair ? "" : "desktop:grid-cols-[minmax(0,1fr)_20rem]"} desktop:gap-8 desktop:pt-6`}
      >
        <FigurePlate
          sitters={viewing}
          room={room}
          reading={reading}
          defaultMotion={figureMotion}
          defaultView={figureView}
          focusFace={focusFace}
          onAvailable={onAvailable}
          label={label}
          onBuilt={onBuilt}
          className={
            stylingHair
              ? "h-[max(18rem,calc(100dvh-6rem))] desktop:h-auto"
              : "h-[max(24rem,68dvh)] desktop:h-auto short:touch:h-[max(12rem,75dvh)]"
          }
        />
        <aside
          className={
            stylingHair
              ? "hidden"
              : "grid min-h-0 scroll-pb-28 content-start gap-5 desktop:overflow-y-auto desktop:pr-1"
          }
        >
          {preview && shown.includes(preview.person) && (
            <div className="flex items-center justify-between gap-2 text-note desktop:hidden">
              <span className="truncate text-dusk">Previewing {preview.person.name}</span>
              <Button
                size="text"
                variant="outline"
                className="shrink-0"
                onClick={() => {
                  const origin = previewOrigin.current;
                  const panel = scroller.current;
                  if (!origin || !panel) return;
                  origin.trigger.focus({ preventScroll: true });
                  panel.scrollTo({ top: panel.scrollHeight - origin.fromEnd, behavior: "instant" });
                }}
              >
                Back to edits
              </Button>
            </div>
          )}
          {people.length > 1 && (
            <ToggleGroup
              aria-label="Who is shown"
              value={[one?.id ?? TOGETHER]}
              onValueChange={(value) => {
                const next = value[0] ?? TOGETHER;
                onPreview(null);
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
                <ToggleGroupItem
                  key={person.id}
                  value={person.id}
                  labelled
                  className="relative"
                  aria-description={
                    edits.get(person.id) === "review"
                      ? "Check latest changes"
                      : edits.has(person.id)
                        ? "Unapplied adjustments"
                        : undefined
                  }
                >
                  <span className="max-w-40 truncate">{person.name}</span>
                  {edits.has(person.id) && (
                    <span
                      aria-hidden="true"
                      className="absolute top-1 right-1 size-1.5 rounded-full bg-dusk"
                    />
                  )}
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
              available={available === true}
              reading={reading}
            />
          ) : (
            failedWrite !== null && (
              <p role="status" className={HELP}>
                {failedWriteMessage(failedWrite, false)}
              </p>
            )
          )}
          {people.map((person) => {
            const sitter = sitters.find(({ id }) => id === person.id);
            if (!sitter && !edits.has(person.id)) return null;
            return (
              <div key={person.id} hidden={!sitter} className={sitter ? "grid gap-1.5" : undefined}>
                {sitter && (
                  <FigureFacts
                    person={sitter}
                    onEdit={
                      canPersist
                        ? (feature) => {
                            if (preview && preview.person.id !== person.id) onPreview(null);
                            if (one?.id !== person.id) setChosen(person.id);
                            setFocusFace({
                              personId: person.id,
                              feature,
                              nonce: ++nextFocusNonce.current,
                            });
                          }
                        : undefined
                    }
                    unavailable={available === false}
                    girths={
                      girths[person.id]?.specKey === sitter.specKey ? girths[person.id] : undefined
                    }
                    heading={people.length > 1 || excluded.length + pending.length > 0}
                  />
                )}
                {(canPersist || edits.has(person.id)) && (
                  <FigureEditor
                    characterId={characterId}
                    onStatus={onStatus}
                    person={person}
                    shortcut={focusFace?.personId === person.id ? focusFace : null}
                    refit={refit}
                    previewing={preview?.person === person}
                    onStyle={(session) => {
                      setStyling({ session, prior: preview });
                      onPreview({ person, patch: session.patch(session.initial) ?? {} });
                      reveal();
                    }}
                    onPreview={
                      available
                        ? (patch, trigger) => {
                            setStyling(null);
                            const panel = scroller.current;
                            // The facts above the editor change height as the preview loads.
                            previewOrigin.current =
                              patch && trigger && panel
                                ? { fromEnd: panel.scrollHeight - panel.scrollTop, trigger }
                                : null;
                            onPreview(patch ? { person, patch } : null);
                            if (patch && trigger) reveal();
                          }
                        : undefined
                    }
                    revision={profileRevision}
                    appearanceHash={canPersist ? serverHash : null}
                  />
                )}
              </div>
            );
          })}
          {pendingNotice}
          {excluded.length > 0 && (
            <div className="grid gap-2">
              <AgeNotice entries={excluded} />
              <p className={HELP}>
                You can edit the figures shown. Reading measurements from the whole card needs a
                complete cast.
              </p>
            </div>
          )}
          <div className="grid gap-2">
            <p className={HELP}>
              Unspecified features vary by character. Tattoos and the card's own clothes are not
              drawn.
              {import.meta.env.DEV ? " Clothed figures wear plain training kit." : ""}
            </p>
            {refreshControl}
          </div>
        </aside>
      </div>
    </div>
  );
}

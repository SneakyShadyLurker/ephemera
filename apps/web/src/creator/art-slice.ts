import {
  type ArtLookId,
  type ArtStreamEvent,
  CREATOR_ART,
  type CreatorArtComposition,
  type CreatorArtRequest,
  type CreatorArtStatus,
  type CreatorErrorCode,
  type CreatorKind,
  DEFAULT_SETTINGS,
  effortFor,
  imagePromptModelOf,
  type ModelInfo,
  type PortraitOrigin,
  type ReasoningEffort,
} from "@ephemera/core";
import type { StoreApi } from "zustand/vanilla";
import { SignedOut } from "../signin/signin.ts";

/*
 * One art session, whoever hosts it (the creator's showcase, a saved
 * character's sheet): the owner's choices for the next batch, the run that
 * paints it and the batch on show, all creation drafts in tab memory. The
 * host owns the epoch and drops the session; a run reads the epoch to drop
 * its late results, and registers its request so the host's drop aborts it.
 */

export type StreamArt = (
  request: CreatorArtRequest,
  signal: AbortSignal,
) => Promise<AsyncIterable<ArtStreamEvent>>;

/**
 * Where a run stands: checking that ComfyUI is ready, the server's phases
 * (the image prompt, the queue, loading the models, sampling), and an image
 * just arrived (`value` of `max` images so far).
 */
export type ArtPhase =
  "status" | "preparing" | Extract<ArtStreamEvent, { type: "progress" }>["phase"] | "receiving";

/**
 * The latest request for portraits: not asked for (with the status that said
 * so), being made, waiting for a sign-in, stopped by the owner, failed, or
 * complete. Each image reaches `images` as it arrives: the first of a run
 * replaces the batch on show, which stays until then, and `arrived` counts
 * them, absent while there is none. A run stopped or failed keeps what
 * arrived. `empty` and `no_model` fail a run before any request: nothing to
 * paint from, or no model to write the image prompt.
 */
export type ArtRun =
  | { status: "skipped"; reason: Exclude<CreatorArtStatus["state"], "ready"> | "unknown" }
  | {
      status: "running";
      phase: ArtPhase;
      value: number;
      max: number;
      /** While ComfyUI is busy: the run's place in its waiting list, 1 being next. */
      position?: number;
      /** For a one-picture workflow, which picture of the batch its current run paints. */
      picture?: ArtPicture;
      /** When the run started and when the last word from it arrived, on the page's clock. */
      started: number;
      heard: number;
      arrived?: number;
      /** No batch was on show when the run started: its first image opens one. */
      first?: true;
    }
  | { status: "waiting" }
  | { status: "stopped"; arrived?: number }
  | {
      status: "failed";
      code: CreatorErrorCode | "stream" | "empty" | "no_model";
      arrived?: number;
    }
  | { status: "complete" };

/** Which of the batch's pictures a run of a one-picture workflow paints. */
type ArtPicture = NonNullable<Extract<ArtStreamEvent, { type: "progress" }>["picture"]>;

/** A candidate portrait: PNG bytes in memory, never a URL. */
export type ArtImage = Uint8Array<ArrayBuffer>;

/** How many images of the latest run are in the batch on show; 0 while it is an earlier run's. */
export const arrivedOf = (art: ArtRun | null): number =>
  art !== null && "arrived" in art ? (art.arrived ?? 0) : 0;

/** Portraits are on their way: being made, or waiting for the sign-in. */
export const artInFlight = (art: ArtRun | null): boolean =>
  art?.status === "running" || art?.status === "waiting";

/** What a host paints from, read when New art is pressed. */
interface ArtSubject {
  kind: CreatorKind;
  /** Empty: nothing to paint from (the run fails with `empty`). */
  source: string;
  /** Defaults when none is chosen in the session; null: no model (the run fails with `no_model`). */
  model: string | null;
  reasoning: ReasoningEffort;
}

/** The look for the next batch: one from the catalogue, or auto to let the model choose. */
export type ArtLookChoice = ArtLookId | "auto";

/** The slice's own keys; `pending` is not among them, so any host's `pending` may coexist. */
export interface ArtSliceState {
  /** Owned by the host; the slice reads it to drop late results. */
  epoch: number;
  /** The model chosen under New art to write the image prompt; null follows the host's. */
  artModel: string | null;
  /** The image prompt's effort chosen under New art; null follows the host's. */
  artReasoning: ReasoningEffort | null;
  /** The owner's direction for the next batch, read when it starts; dropped with the session. */
  artDirection: string;
  /** Subject composition for the next batch, kept only in this session. */
  artComposition: CreatorArtComposition;
  /** Look for the next batch, kept only in this session; auto lets the model choose. */
  artLook: ArtLookChoice;
  art: ArtRun | null;
  /**
   * The batch on show, a place for each of its images, null while one has
   * not arrived; empty until the first image of any run arrives.
   */
  images: readonly (ArtImage | null)[];
  /** Counts the batches shown in this tab, so one keeps its identity as its images arrive. */
  batch: number;
  /** What the batch on show was painted with, as the server said; null while there is none. */
  painted: PortraitOrigin | null;
  /** The chosen portrait's place in the batch. */
  selected: number;
  /** A run the sign-in refused before it answered; one renewal resends it. */
  artPending: boolean;
  setArtModel: (model: string) => void;
  setArtReasoning: (reasoning: ReasoningEffort) => void;
  setArtDirection: (direction: string) => void;
  setArtComposition: (composition: CreatorArtComposition) => void;
  setArtLook: (look: ArtLookChoice) => void;
  /** Asks for a batch of portraits; the batch on show stays until the first new image. */
  requestArt: () => void;
  /** Ends a run that is `running` or `waiting`; the images on show and the choice stay. */
  stopArt: () => void;
  /** Chooses the portrait at a place whose image has arrived. */
  select: (index: number) => void;
  /** Sends the run a sign-in interrupted once more, if it still waits. */
  resumeArt: () => void;
}

export interface ArtSliceDeps {
  streamArt: StreamArt;
  /** The portrait status when a run starts; art is asked for only when it is ready. */
  artStatus: (workflow: string, signal: AbortSignal) => Promise<CreatorArtStatus>;
  /** The workflow this tab shows, read when art starts; the default without one. */
  workflow?: () => string;
  /** Settings' image prompt model, read when art starts; none without this (`imagePromptModelOf`). */
  imagePromptModel?: () => string | null;
  /** One catalog entry for both effort and portrait support. A sign-in refusal waits for renewal. */
  modelInfo?: (model: string, signal: AbortSignal) => Promise<ModelInfo | undefined>;
  /** False while the Authelia session is gone. */
  signedIn?: () => boolean;
  /** The host's subject when New art is pressed; null refuses the run silently (nothing bound). */
  subject: () => ArtSubject | null;
  /** The sheet decides whether to send its current portrait to the prompt model. */
  reference?: (info: ModelInfo | undefined) => { characterId: string } | undefined;
  /** The host forbids art now (the creator while Keep saves; the sheet while held). */
  locked: () => boolean;
  /** Every in-flight controller, so the host's drop aborts it; returns its release. */
  register: (controller: AbortController) => () => void;
  /** Mirrors `artPending` into a host field that must stay in step (the creator's `pending`). */
  onArtPending?: (pending: boolean) => void;
}

/** A session's art before anything is chosen or painted. */
export const ART_EMPTY: Pick<
  ArtSliceState,
  | "artModel"
  | "artReasoning"
  | "artDirection"
  | "artComposition"
  | "artLook"
  | "art"
  | "images"
  | "batch"
  | "painted"
  | "selected"
  | "artPending"
> = {
  artModel: null,
  artReasoning: null,
  artDirection: "",
  artComposition: "regular",
  artLook: "auto",
  art: null,
  images: [],
  batch: 0,
  painted: null,
  selected: 0,
  artPending: false,
};

/** What dropping the subject empties: its art and direction; the model choices stay. */
export const ART_DROPPED: Pick<
  ArtSliceState,
  | "art"
  | "artDirection"
  | "artComposition"
  | "artLook"
  | "images"
  | "batch"
  | "painted"
  | "selected"
  | "artPending"
> = {
  art: null,
  artDirection: "",
  artComposition: "regular",
  artLook: "auto",
  images: [],
  batch: 0,
  painted: null,
  selected: 0,
  artPending: false,
};

/** An effort as requests carry it: none for the model default. */
export const effortOf = ({ reasoning }: { reasoning: ReasoningEffort }) =>
  reasoning === "provider-default" ? {} : { reasoning };

/** The last batch's number, across the tab's art sessions. */
let batches = 0;

/**
 * The art actions over a host's store. `set` and `get` are the host's own:
 * a host whose state extends `ArtSliceState` passes them as they are.
 */
export function createArtSlice(
  set: StoreApi<ArtSliceState>["setState"],
  get: StoreApi<ArtSliceState>["getState"],
  deps: ArtSliceDeps,
): Pick<
  ArtSliceState,
  | "setArtModel"
  | "setArtReasoning"
  | "setArtDirection"
  | "setArtComposition"
  | "setArtLook"
  | "requestArt"
  | "stopArt"
  | "select"
  | "resumeArt"
> {
  const signedIn = deps.signedIn ?? (() => true);
  let request: AbortController | undefined;
  let affinity: { epoch: number; key: string } | undefined;

  const setPending = (pending: boolean) => {
    set({ artPending: pending });
    deps.onArtPending?.(pending);
  };

  const runArt = async (retried = false) => {
    const subject = deps.subject();
    if (subject === null || deps.locked()) return;
    const { epoch } = get();
    // The batch on show and its choice stay until the first new image.
    setPending(false);
    const model = imagePromptModelOf(
      get().artModel,
      deps.imagePromptModel?.() ?? null,
      subject.model,
    );
    if (model === null) {
      set({ art: { status: "failed", code: "no_model" } });
      return;
    }
    if (subject.source === "") {
      set({ art: { status: "failed", code: "empty" } });
      return;
    }
    const controller = new AbortController();
    const release = deps.register(controller);
    request = controller;
    const current = () => get().epoch === epoch && !controller.signal.aborted;
    const started = performance.now();
    const first = get().images.length === 0 ? ({ first: true } as const) : {};
    const indices = new Set<number>();
    let origin: PortraitOrigin | null = null;
    const arrived = () => (indices.size === 0 ? {} : { arrived: indices.size });
    const running = (
      phase: ArtPhase,
      value: number,
      max: number,
      { position, picture }: { position?: number; picture?: ArtPicture } = {},
    ): ArtRun => ({
      status: "running",
      phase,
      value,
      max,
      ...(position === undefined ? {} : { position }),
      ...(picture === undefined ? {} : { picture }),
      started,
      heard: performance.now(),
      ...arrived(),
      ...first,
    });
    const progress = (...step: Parameters<typeof running>) => set({ art: running(...step) });
    const failed = (code: Extract<ArtRun, { status: "failed" }>["code"]) =>
      set({ art: { status: "failed", code, ...arrived() } });
    /**
     * An image goes to its own place whatever order they come in. The first
     * replaces the batch on show and is chosen; a later one moves no choice.
     */
    const receive = (index: number, png: ArtImage) => {
      const opens = indices.size === 0;
      indices.add(index);
      const images = Array.from({ length: CREATOR_ART.count }, (_, place) =>
        place === index ? png : opens ? null : (get().images[place] ?? null),
      );
      set({
        art: running("receiving", indices.size, CREATOR_ART.count),
        images,
        ...(opens ? { batch: ++batches, painted: origin, selected: index } : {}),
      });
    };
    progress("status", 0, 1);
    try {
      // An unknown status skips the art; a sign-in refusal waits for the renewal below.
      const workflow = deps.workflow?.() ?? DEFAULT_SETTINGS.comfyuiWorkflow;
      const chosen = get().artReasoning ?? subject.reasoning;
      const direction = get().artDirection.trim();
      const composition = get().artComposition;
      const look = get().artLook;
      const status = await deps.artStatus(workflow, controller.signal).catch((error: unknown) => {
        if (error instanceof SignedOut) throw error;
        return undefined;
      });
      if (!current()) return;
      if (status?.state !== "ready") {
        set({ art: { status: "skipped", reason: status?.state ?? "unknown" } });
        return;
      }
      // Only the server knows when the model starts writing.
      progress("preparing", 0, 1);
      const info = await deps.modelInfo?.(model, controller.signal);
      if (!current()) return;
      const reasoning = effortFor(info, chosen);
      const reference = deps.reference?.(info);
      if (affinity?.epoch !== epoch) affinity = { epoch, key: crypto.randomUUID() };
      const events = await deps.streamArt(
        {
          cacheKey: affinity.key,
          kind: subject.kind,
          ...(subject.kind === "subject" ? { composition } : {}),
          ...(subject.kind !== "scenario" && look !== "auto" ? { look } : {}),
          model,
          ...effortOf({ reasoning }),
          source: subject.source,
          ...(direction === "" ? {} : { direction }),
          workflow,
          ...(reference === undefined ? {} : { reference }),
        },
        controller.signal,
      );
      for await (const event of events) {
        if (!current()) return;
        if (event.type === "progress") {
          progress(event.phase, event.value, event.max, event);
        } else if (event.type === "origin") {
          origin = event.origin;
        } else if (event.type === "image") {
          // A place painted twice breaks the stream's format.
          if (indices.has(event.index)) {
            failed("stream");
            return;
          }
          receive(event.index, event.png);
        } else if (event.type === "error") {
          failed(event.code);
          return;
        } else {
          if (indices.size === CREATOR_ART.count) set({ art: { status: "complete" } });
          else failed("stream");
          return;
        }
      }
      if (current()) failed("stream");
    } catch (error) {
      if (!current()) return;
      if (error instanceof SignedOut) {
        // It waits for the renewal, or goes again now for a stale refusal.
        set({ art: { status: "waiting" } });
        setPending(true);
        if (error.stale && signedIn() && !retried) get().resumeArt();
      } else {
        failed("stream");
      }
    } finally {
      release();
      if (request === controller) request = undefined;
    }
  };

  return {
    setArtModel: (artModel) => set({ artModel }),
    setArtReasoning: (artReasoning) => set({ artReasoning }),
    setArtDirection: (artDirection) => set({ artDirection }),
    setArtComposition: (artComposition) => {
      if (!deps.locked()) set({ artComposition });
    },
    setArtLook: (artLook) => {
      if (!deps.locked()) set({ artLook });
    },

    requestArt: () => {
      if (deps.locked() || artInFlight(get().art)) return;
      void runArt();
    },

    stopArt: () => {
      const { art } = get();
      if (!artInFlight(art)) return;
      const arrived = arrivedOf(art);
      request?.abort();
      setPending(false);
      set({ art: { status: "stopped", ...(arrived === 0 ? {} : { arrived }) } });
    },

    select: (index) => {
      const { images } = get();
      if (!deps.locked() && images[index]) set({ selected: index });
    },

    resumeArt: () => {
      if (get().artPending && get().art?.status === "waiting") void runArt(true);
    },
  };
}

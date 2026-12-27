import {
  ALBUM_LIMITS,
  type ArtStreamEvent,
  type CallAccounting,
  type CharacterCard,
  type ChatTurn,
  type CreatorErrorCode,
  type CreatorKind,
  imagePromptModelOf,
  type SceneRequest,
  type SceneWorkflow,
  savedCardKind,
  sceneExcerpt,
  sceneSource,
} from "@ephemera/core";
import type { StoreApi } from "zustand/vanilla";
import type { ArtImage, ArtPhase, ArtRun } from "../creator/art-slice.ts";
import { SignedOut } from "../signin/signin.ts";
import type { ScenePhoto } from "./photo-offer.ts";
import type { UsageHandle } from "./usage.ts";

/*
 * Picture this scene (PRINCIPLES.md 1): one picture of the chat's current
 * moment, of a passage the owner chose or of someone of the cast, per press, shown in the thread after the message it follows. The
 * turns it was asked from, the source written from them and the picture's
 * PNG bytes are held in tab memory on the item and nowhere else: no URL, no
 * Blob, no storage. The server keeps a finished picture in the character's
 * album while that is on (apps/server/src/album.ts), under the id the run
 * chose for it; which turn it follows never leaves the tab. The items live beside `messages`, never
 * in them, so no generation, preview, inspector or memory request can carry
 * them. Clear, Stop, `pagehide` and deleting the message they follow end
 * them; nothing late lands in a chat that moved on.
 */

export type StreamScene = (
  request: SceneRequest,
  signal: AbortSignal,
  onAccounting?: (accounting: CallAccounting) => void,
) => Promise<AsyncIterable<ArtStreamEvent>>;

/** What a scene is written from besides the turns: the chat character's card and the persona. */
export interface SceneSubject {
  card: CharacterCard;
  /** The persona the chat is with; null for none, which the excerpt calls "You". */
  persona: string | null;
  /** Optional persona description for {{user}}'s visible traits. */
  personaDescription?: string | null;
}

/** A picture's workflow as the tab knows it when asked for. */
export interface PictureWorkflow {
  /**
   * The owner's choice beside the portrait of that version; without one, or once the portrait
   * changed, the portrait's own goes first.
   */
  chosen?: { workflow: string; portrait: number };
  /** The workflow Settings chose, when nothing close to the portrait's can paint. */
  fallback: string;
}

export interface SceneDeps {
  streamScene: StreamScene;
  /** The workflow that paints and its status when a picture starts; painted only when ready. */
  prepare: (
    characterId: string,
    workflow: PictureWorkflow,
    signal: AbortSignal,
  ) => Promise<Pick<SceneWorkflow, "workflow" | "status">>;
  /** Whether the browser can draw a picture; asked before a portrait takes the one before it away. */
  readable: (png: ArtImage) => Promise<boolean>;
  /** What the character's pictures are painted with, read when the button is pressed. */
  workflow: (characterId: string) => PictureWorkflow;
  /** Settings' image prompt model, read when the button is pressed; null uses the chat's. */
  imagePromptModel: () => string | null;
  /** The card and persona, loaded when a picture first starts; null when the character is gone. */
  subject: (characterId: string, personaId: string | null) => Promise<SceneSubject | null>;
  /** A run that may have brought a picture ended: the character's album may hold one more. */
  painted: (characterId: string) => void;
  /**
   * Files a finished picture under the memory that tells its turn, where the album has it.
   * False when the server never said: it is asked again.
   */
  file: (characterId: string, pictureId: string, memoryId: string) => Promise<boolean>;
}

/**
 * What an item is asked from, taken when the button is pressed and kept for
 * Paint it again: the chat's shown turns then, and once the card is read, the
 * source written from them. Chat content.
 */
interface SceneSnapshot {
  generation?: string | null;
  characterId: string;
  personaId: string | null;
  model: string;
  workflow: PictureWorkflow;
  turns: ChatTurn[];
  /** The people present then, as the cast register had them (`castPeopleNotes`); "" for none. */
  people?: string;
  /** The photo the chat talks about, asked for instead of the moment. */
  photo?: ScenePhoto;
  /** The passage of `turns`' last one to picture, instead of its end. */
  passage?: string;
  /** Who of the cast this is a portrait of, by the register's id. */
  person?: { entryId: string; name: string };
  /** Built on the first run from the card and `turns`; every later run sends it as it is. */
  written?: { kind: CreatorKind; source: string; withoutCast?: string; name: string };
}

/** A passage chosen in a reply: the message and the alternate it shows, and the words. */
export interface ScenePassage {
  messageId: string;
  replyId: string;
  text: string;
}

/** Someone of the cast to portray: `notes` is what the player knows of them (`castPersonNotes`). */
export interface ScenePerson {
  entryId: string;
  name: string;
  notes: string;
}

/**
 * Where an item stands, in the art run's words: not asked for, being
 * painted, waiting for a sign-in, stopped, failed, or complete with its PNG.
 */
export type SceneRun = ArtRun;

export interface SceneItem {
  id: string;
  /** The message it follows; null for a portrait of someone, which stands in the cast. */
  anchorId: string | null;
  /** The alternate it shows, whose text it was painted from; null after a line of the owner's. */
  replyId: string | null;
  run: SceneRun;
  request: SceneSnapshot;
  /** The one picture, once whole; never a partial one. */
  png?: ArtImage;
  /** The finished picture's id in the character's album, where it is unless the album was off. */
  picture?: string;
  /** Its run was heard to the end: an album read since has it by now, or never will. */
  ended?: true;
}

export interface SceneSliceState {
  /** Beside `messages`, never in them. */
  scenes: SceneItem[];
  /**
   * Pictures the moment after the newest message, or the `photo` its exchange talks about;
   * refused while a reply or a picture is on its way.
   */
  pictureScene: (photo?: ScenePhoto) => void;
  /** Pictures a passage of a reply as it is shown, from the story up to that reply. */
  picturePassage: (passage: ScenePassage) => void;
  /** Paints someone of the cast; the portrait of them before it goes once this one is there. */
  picturePerson: (person: ScenePerson) => void;
  /** Paints a failed, stopped or skipped item again in place, from its snapshot. */
  retryScene: (id: string) => void;
  /** Ends the picture on its way, if any; the item stays, stopped. */
  stopScene: () => void;
  /** Removes an item that is not on its way. */
  hideScene: (id: string) => void;
  /** Sends the picture a sign-in interrupted once more, if it still waits, and files any left unfiled. */
  resumeScene: () => void;
}

/** What the chat store lends the slice. */
interface SceneHost {
  /** The chat's character, persona and model now. */
  chosen: () => { characterId: string | null; personaId: string | null; model: string | null };
  /**
   * The turns the chat shows after its folded ones, the newest message's id, the people present;
   * with `upTo`, as the chat stood at that message.
   */
  moment: (upTo?: string) => {
    turns: ChatTurn[];
    anchorId: string | undefined;
    /** The shown alternate of that message, when it is a reply. */
    replyId: string | null;
    people: string;
    generation?: string | null;
  };
  trackUsage?: (model: string, generation: string | null) => UsageHandle;
  castEnabled: () => boolean;
  /** The memory that tells the turn an item follows, on the alternate it shows; undefined while none does. */
  memoryOf: (item: Pick<SceneItem, "anchorId" | "replyId">) => string | undefined;
  generating: () => boolean;
  signedIn: () => boolean;
  /** Registers a controller with the store's in-flight set; returns its release. */
  register: (controller: AbortController) => () => void;
}

/**
 * A run the album may have a picture of, whatever the thread shows: one whose picture broke off on
 * its way here, or was hidden or asked for anew, is still filed with the turn it was painted in.
 * Once the chat is gone (`close`), what is left is a picture and its memory, until the album
 * answered for them.
 */
interface Filing extends Pick<SceneItem, "anchorId" | "replyId"> {
  picture: string;
  characterId: string;
  /** Its picture is here, or its run broke off: until then the album has nothing to file. */
  over: boolean;
  /** The memory the album has it under, or files it under as it takes it. */
  filed: string | undefined;
  /** The memory it belongs to, once the chat that said so is gone. */
  last?: string;
  /** A request of its own is under way. */
  asking: boolean;
  /** How often one was not answered. */
  tries: number;
}

/** When a filing the server did not answer for is asked again by itself; then only with the next occasion. */
export const FILING_RETRY_MS = [5_000, 15_000, 60_000] as const;

type SceneStore = SceneSliceState & { epoch: number };

/** A run that is on its way: being painted or waiting for a sign-in. */
export const onItsWay = (run: SceneRun) => run.status === "running" || run.status === "waiting";

const failed = (code: CreatorErrorCode | "stream"): SceneRun => ({ status: "failed", code });

export function createSceneSlice(
  set: StoreApi<SceneStore>["setState"],
  get: StoreApi<SceneStore>["getState"],
  deps: SceneDeps | undefined,
  host: SceneHost,
) {
  /** The item on its way and its request; one at a time. */
  let active: { id: string; controller: AbortController } | undefined;
  /** The item a sign-in refused waits for one renewal. */
  let pending = false;
  /** This chat's, in the order they were painted. */
  let filings: Filing[] = [];

  const find = (id: string) => get().scenes.find((item) => item.id === id);
  const update = (id: string, patch: Partial<SceneItem>) =>
    set((state) => ({
      scenes: state.scenes.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    }));
  const busy = () => host.generating() || get().scenes.some((item) => onItsWay(item.run));

  /** The item's state is written before its request is aborted, so no aborted write decides it. */
  const settle = (keep: (item: SceneItem) => boolean, ended: SceneRun | null) => {
    const ending = active;
    const items = get().scenes;
    const touched = items.filter((item) => !keep(item));
    if (touched.length === 0) return;
    if (touched.some((item) => item.run.status === "waiting")) pending = false;
    set({
      scenes:
        ended === null
          ? items.filter(keep)
          : items.map((item) => (keep(item) ? item : { ...item, run: ended })),
    });
    if (ending !== undefined && touched.some((item) => item.id === ending.id)) {
      active = undefined;
      ending.controller.abort();
    }
  };

  const runScene = async (id: string, retried = false) => {
    const item = find(id);
    if (deps === undefined || item === undefined) return;
    const { epoch } = get();
    pending = false;
    const controller = new AbortController();
    const release = host.register(controller);
    active = { id, controller };
    const current = () =>
      get().epoch === epoch && !controller.signal.aborted && find(id) !== undefined;
    const started = performance.now();
    const progress = (phase: ArtPhase, value: number, max: number, position?: number) =>
      update(id, {
        run: {
          status: "running",
          phase,
          value,
          max,
          ...(position === undefined ? {} : { position }),
          started,
          heard: performance.now(),
        },
      });
    progress("status", 0, 1);
    let accounting: UsageHandle | undefined;
    let received = false;
    let signedOut = false;
    let promptComplete = false;
    /** The picture is whole in the tab: nothing after it takes that back, and it cannot be stopped. */
    let finished = false;
    /** Its id in the album: a new one each run, so a run whose picture was lost never takes its place. */
    const picture = crypto.randomUUID();
    let ended = false;
    /** From the request on, until the server says that it painted none. */
    let filing: Filing | undefined;
    const unpainted = () => {
      filings = filings.filter((own) => own !== filing);
      filing = undefined;
    };
    try {
      let { request } = item;
      let { written } = request;
      if (written === undefined) {
        const subject = await deps.subject(request.characterId, request.personaId);
        if (!current()) return;
        if (subject === null) {
          update(id, { run: failed("not_found") });
          return;
        }
        const { card } = subject;
        const names = { user: subject.persona ?? "You", char: card.name };
        const kind = savedCardKind(card.tags);
        const scene = {
          kind,
          card,
          excerpt: sceneExcerpt(request.turns, names),
          names,
          ...(subject.personaDescription ? { persona: subject.personaDescription } : {}),
          ...(request.passage === undefined ? {} : { passage: request.passage }),
        };
        written = {
          kind,
          name: card.name,
          source: sceneSource({ ...scene, people: request.people ?? "" }),
          // A retry after switching off must still use the card and turns at the press.
          ...(request.people ? { withoutCast: sceneSource(scene) } : {}),
        };
        request = { ...request, written };
        update(id, { request });
      }
      // An unknown status skips the picture; a sign-in refusal waits for the renewal below.
      const ready = await deps
        .prepare(request.characterId, request.workflow, controller.signal)
        .catch((error: unknown) => {
          if (error instanceof SignedOut) throw error;
          return undefined;
        });
      if (!current()) return;
      if (ready?.status.state !== "ready") {
        update(id, { run: { status: "skipped", reason: ready?.status.state ?? "unknown" } });
        return;
      }
      // The cast was switched off meanwhile: what it knows of someone goes nowhere.
      if (request.person !== undefined && !host.castEnabled()) {
        update(id, { run: { status: "stopped" } });
        return;
      }
      // ComfyUI answered; the server writes the image prompt first.
      progress("prompt", 0, 1);
      accounting = host.trackUsage?.(request.model, request.generation ?? null);
      const { anchorId, replyId } = item;
      const { characterId } = request;
      const memoryId = host.memoryOf(item);
      const filed = memoryId;
      filing = {
        picture,
        characterId,
        anchorId,
        replyId,
        over: false,
        filed,
        asking: false,
        tries: 0,
      };
      filings.push(filing);
      const events = await deps.streamScene(
        {
          model: request.model,
          workflow: ready.workflow,
          characterId: request.characterId,
          picture,
          ...(memoryId === undefined ? {} : { memoryId }),
          kind: written.kind,
          ...(request.photo === undefined ? {} : { photo: request.photo.kind }),
          ...(request.passage === undefined ? {} : { focus: "passage" }),
          ...(request.person === undefined ? {} : { focus: "person", person: request.person.name }),
          source: host.castEnabled() ? written.source : (written.withoutCast ?? written.source),
        },
        controller.signal,
        (receipt) => {
          received = true;
          accounting?.receive(receipt);
        },
      );
      // One image, index 0, finishes the picture; the album has taken it by `done`.
      for await (const event of events) {
        if (!current()) return;
        if (event.type === "done") {
          ended = finished;
          if (!finished) update(id, { run: failed("stream") });
          return;
        }
        if (finished) continue;
        if (event.type === "error") unpainted();
        if (event.type === "progress") {
          if (event.phase === "prompt" && event.value === event.max) promptComplete = true;
          progress(event.phase, event.value, event.max, event.position);
        } else if (event.type === "image" && event.index === 0) {
          const { png } = event;
          if (request.person !== undefined) {
            progress("receiving", 1, 1);
            // The portrait before it stays until this one can be drawn.
            const readable = await deps.readable(png);
            if (!current()) return;
            if (!readable) {
              update(id, { run: failed("comfyui") });
              return;
            }
            replaceFace(id, request.person);
          }
          finished = true;
          // Another picture can be asked for while the album takes this one.
          if (active?.controller === controller) active = undefined;
          update(id, { run: { status: "complete" }, png, picture });
          // At once: a chat cleared now has said where it belongs, though the album is taking it still.
          filing.over = true;
          filePictures();
        } else {
          update(id, { run: failed(event.type === "error" ? event.code : "stream") });
          return;
        }
      }
      if (finished) return;
      if (current()) update(id, { run: failed("stream") });
    } catch (error) {
      // A connection lost after the picture arrived takes nothing back.
      if (finished || !current()) return;
      if (error instanceof SignedOut) {
        unpainted();
        signedOut = true;
        // It waits for the renewal, or goes again now for a stale refusal.
        update(id, { run: { status: "waiting" } });
        pending = true;
        if (error.stale && host.signedIn() && !retried) get().resumeScene();
      } else {
        update(id, { run: failed("stream") });
      }
    } finally {
      accounting?.finish(
        received || signedOut
          ? undefined
          : controller.signal.aborted
            ? "aborted"
            : promptComplete
              ? "completed"
              : "failed",
      );
      release();
      if (active?.controller === controller) active = undefined;
      if (filing !== undefined) {
        filing.over = true;
        // Also when the picture broke off on its way here: the album may hold one more.
        deps.painted(item.request.characterId);
      }
      // After the album is asked anew: a read from before this says nothing of the picture.
      if (ended) update(id, { ended: true });
      filePictures();
    }
  };

  /**
   * Files the pictures whose turn a memory tells by now, unless they are under it already. One the
   * server did not answer for is asked again after a while, with the next picture or memory, once
   * signed in again and once back online.
   */
  const filePictures = () => {
    for (const own of filings) {
      const memoryId = own.last ?? host.memoryOf(own);
      if (deps === undefined || memoryId === undefined || !own.over) continue;
      if (memoryId === own.filed || own.asking) continue;
      own.asking = true;
      void deps.file(own.characterId, own.picture, memoryId).then((answered) => {
        own.asking = false;
        if (!answered) {
          const wait = FILING_RETRY_MS[own.tries];
          own.tries += 1;
          if (wait !== undefined) setTimeout(filePictures, wait);
          return;
        }
        own.filed = memoryId;
        if (own.last !== undefined) filings = filings.filter((other) => other !== own);
        // Its memory may have been forgotten, and written anew, meanwhile.
        filePictures();
      });
    }
  };

  /** Someone has one portrait at a time: the one before leaves as the new one arrives. */
  const replaceFace = (id: string, person: NonNullable<SceneSnapshot["person"]>) =>
    set((state) => ({
      scenes: state.scenes.filter(
        (item) => item.id === id || item.request.person?.entryId !== person.entryId,
      ),
    }));

  /** Asks for one picture where nothing else is on its way, in the place `anchorId` and `replyId` name. */
  const ask = (
    place: Pick<SceneItem, "anchorId" | "replyId">,
    of: Omit<SceneSnapshot, "characterId" | "personaId" | "model" | "workflow">,
  ) => {
    if (deps === undefined || busy()) return;
    const chosen = host.chosen();
    const { characterId, personaId } = chosen;
    const model = imagePromptModelOf(null, deps.imagePromptModel(), chosen.model);
    if (characterId === null || model === null) return;
    const now = performance.now();
    const item: SceneItem = {
      id: crypto.randomUUID(),
      ...place,
      run: { status: "running", phase: "status", value: 0, max: 1, started: now, heard: now },
      request: { characterId, personaId, model, workflow: deps.workflow(characterId), ...of },
    };
    // Asking again takes the place of a try that brought no picture there.
    const spent = (scene: SceneItem) =>
      scene.png === undefined &&
      scene.anchorId === place.anchorId &&
      scene.replyId === place.replyId &&
      scene.request.person?.entryId === of.person?.entryId;
    set((state) => ({ scenes: [...state.scenes.filter((scene) => !spent(scene)), item] }));
    void runScene(item.id);
  };

  /** Asks for a picture of the story as it stands. */
  const askMoment = (photo: ScenePhoto | undefined) => {
    const { anchorId, replyId, ...moment } = host.moment();
    if (anchorId === undefined || moment.turns.length === 0) return;
    ask({ anchorId, replyId }, { ...moment, ...(photo === undefined ? {} : { photo }) });
  };

  const actions: SceneSliceState = {
    scenes: [],

    pictureScene: askMoment,

    picturePassage: ({ messageId, replyId: from, text }) => {
      const passage = text.trim();
      const { anchorId, replyId, ...moment } = host.moment(messageId);
      // Only words of a turn the story is told from, on the alternate they were chosen in: a
      // failed or filtered reply is none, and nothing else takes its place.
      if (passage === "" || anchorId !== messageId || replyId !== from) return;
      ask({ anchorId, replyId }, { ...moment, passage });
    },

    picturePerson: ({ entryId, name, notes }) => {
      if (notes === "") return;
      ask(
        { anchorId: null, replyId: null },
        {
          turns: [],
          person: { entryId, name },
          written: { kind: "subject", source: notes, name },
        },
      );
    },

    retryScene: (id) => {
      const item = find(id);
      if (item === undefined || busy()) return;
      const { status } = item.run;
      if (status === "failed" || status === "stopped" || status === "skipped") void runScene(id);
    },

    stopScene: () => settle((item) => !onItsWay(item.run), { status: "stopped" }),

    hideScene: (id) => {
      const item = find(id);
      if (item === undefined || onItsWay(item.run)) return;
      set((state) => ({ scenes: state.scenes.filter((scene) => scene.id !== id) }));
    },

    resumeScene: () => {
      const waiting = get().scenes.find((item) => item.run.status === "waiting");
      if (pending && waiting !== undefined) void runScene(waiting.id, true);
      filePictures();
    },
  };

  return {
    actions,
    /** Drops the items `gone` names; one on its way is aborted after. */
    drop: (gone: (item: SceneItem) => boolean) => settle((item) => !gone(item), null),
    /**
     * The chat ends, and everything of it goes. What only it knew, the memory a picture belongs
     * to, is told to the album first, of those still on their way too: the server may have one
     * whole that never gets here.
     */
    close: () => {
      filings = filings.filter((own) => {
        const last = own.last ?? host.memoryOf(own);
        if (last === undefined || last === own.filed) return false;
        Object.assign(own, { last, over: true, anchorId: null, replyId: null });
        return true;
      });
      filePictures();
      settle(() => false, null);
    },
    /**
     * Takes the items of one alternate, deleted or replaced on its own: one on
     * its way is aborted, and the finished ones are returned for Undo.
     */
    takeReply: (replyId: string): SceneItem[] => {
      const taken = get().scenes.filter(
        (item) => item.replyId === replyId && item.png !== undefined,
      );
      settle((item) => item.replyId !== replyId, null);
      return taken;
    },
    /**
     * The pictures of the turns a memory call takes, on the alternates it tells, by their album
     * ids; those past what one call files are filed after it.
     */
    paintedIn: (told: (item: Pick<SceneItem, "anchorId" | "replyId">) => boolean): string[] =>
      filings
        .filter((own) => own.over && told(own))
        .map((own) => own.picture)
        .slice(0, ALBUM_LIMITS.filed),
    /** A memory was written: `taken` went with it, and the others it tells are filed now. */
    remembered: (memoryId: string, taken: readonly string[]) => {
      for (const own of filings) if (taken.includes(own.picture)) own.filed = memoryId;
      filePictures();
    },
    /** Puts back what `takeReply` took, after the pictures asked for since. */
    restore: (items: readonly SceneItem[]) => {
      if (items.length > 0) set((state) => ({ scenes: [...state.scenes, ...items] }));
    },
  };
}

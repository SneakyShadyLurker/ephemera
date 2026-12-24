import {
  type ArtStreamEvent,
  type CallAccounting,
  type CharacterCard,
  type ChatTurn,
  type CreatorArtStatus,
  type CreatorErrorCode,
  type CreatorKind,
  imagePromptModelOf,
  type SceneRequest,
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
 * PNG bytes are chat content, held in tab memory on the item and nowhere
 * else: no URL, no Blob, no storage. The items live beside `messages`, never
 * in them, so no generation, preview, inspector or memory request can carry
 * them. Clear, Stop, `pagehide` and deleting the message they follow end
 * them; nothing late lands in a chat that moved on.
 */

export type StreamScene = (
  request: SceneRequest,
  signal: AbortSignal,
  onAccounting?: (accounting: CallAccounting) => void,
) => Promise<AsyncIterable<ArtStreamEvent>>;

/** What a scene is written from besides the turns: the chat character's card and the persona's name. */
export interface SceneSubject {
  card: CharacterCard;
  /** The persona the chat is with; null for none, which the excerpt calls "You". */
  persona: string | null;
}

export interface SceneDeps {
  streamScene: StreamScene;
  /** The portrait status when a picture starts; it is asked for only when ready. */
  artStatus: (workflow: string) => Promise<CreatorArtStatus>;
  /** Whether the browser can draw a picture; asked before a portrait takes the one before it away. */
  readable: (png: ArtImage) => Promise<boolean>;
  /** The workflow Settings chose, read when the button is pressed. */
  workflow: () => string;
  /** Settings' image prompt model, read when the button is pressed; null uses the chat's. */
  imagePromptModel: () => string | null;
  /** The card and persona, loaded when a picture first starts; null when the character is gone. */
  subject: (characterId: string, personaId: string | null) => Promise<SceneSubject | null>;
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
  workflow: string;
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
  /** Sends the picture a sign-in interrupted once more, if it still waits. */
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
  generating: () => boolean;
  signedIn: () => boolean;
  /** Registers a controller with the store's in-flight set; returns its release. */
  register: (controller: AbortController) => () => void;
}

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
      const status = await deps.artStatus(request.workflow).catch((error: unknown) => {
        if (error instanceof SignedOut) throw error;
        return undefined;
      });
      if (!current()) return;
      if (status?.state !== "ready") {
        update(id, { run: { status: "skipped", reason: status?.state ?? "unknown" } });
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
      const events = await deps.streamScene(
        {
          model: request.model,
          workflow: request.workflow,
          characterId: request.characterId,
          kind: written.kind,
          ...(request.photo === undefined ? {} : { photo: request.photo.kind }),
          ...(request.passage === undefined ? {} : { focus: "passage" }),
          ...(request.person === undefined ? {} : { focus: "person" }),
          source: host.castEnabled() ? written.source : (written.withoutCast ?? written.source),
        },
        controller.signal,
        (receipt) => {
          received = true;
          accounting?.receive(receipt);
        },
      );
      // Exactly one image, index 0, then done: anything else fails the item and drops the bytes.
      let png: ArtImage | undefined;
      for await (const event of events) {
        if (!current()) return;
        if (event.type === "progress") {
          if (event.phase === "prompt" && event.value === event.max) promptComplete = true;
          progress(event.phase, event.value, event.max, event.position);
        } else if (event.type === "image") {
          if (png !== undefined || event.index !== 0) {
            update(id, { run: failed("stream") });
            return;
          }
          png = event.png;
          progress("receiving", 1, 1);
        } else if (event.type === "error") {
          update(id, { run: failed(event.code) });
          return;
        } else {
          if (png !== undefined && request.person !== undefined) {
            // The portrait before it stays until this one can be drawn.
            const readable = await deps.readable(png);
            if (!current()) return;
            if (!readable) {
              update(id, { run: failed("comfyui") });
              return;
            }
            replaceFace(id, request.person);
          }
          update(
            id,
            png === undefined ? { run: failed("stream") } : { run: { status: "complete" }, png },
          );
          return;
        }
      }
      if (current()) update(id, { run: failed("stream") });
    } catch (error) {
      if (!current()) return;
      if (error instanceof SignedOut) {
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
      request: { characterId, personaId, model, workflow: deps.workflow(), ...of },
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
    },
  };

  return {
    actions,
    /** Drops the items `gone` names; one on its way is aborted after. */
    drop: (gone: (item: SceneItem) => boolean) => settle((item) => !gone(item), null),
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
    /** Puts back what `takeReply` took, after the pictures asked for since. */
    restore: (items: readonly SceneItem[]) => {
      if (items.length > 0) set((state) => ({ scenes: [...state.scenes, ...items] }));
    },
  };
}

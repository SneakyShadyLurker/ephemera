/** What the chat store's tests share; no app module imports it. */
import type { GenerateRequest, InspectedPrompt, PreviewRequest } from "@ephemera/core";
import { tick } from "../testing.ts";
import {
  type ChatDeps,
  type ChatState,
  createChatStore,
  type Selection,
  type StreamReply,
  shownReply,
} from "./store.ts";
import type { PreviewResult, ReplyUpdate } from "./transport.ts";

export const CLOCK = { now: Date.UTC(2026, 8, 29, 19, 42), timeZone: "Europe/Berlin" };

/** A prompt as the server reports it, with `change` on top. */
export const promptOf = (change: Partial<InspectedPrompt> = {}): InspectedPrompt => ({
  model: "model-a",
  mode: "reply",
  processing: "none",
  messages: [{ role: "user", content: "x", tokens: 5, source: { kind: "history", index: 0 } }],
  settings: {},
  reasoningNotOffered: null,
  window: { tokens: 1_000, source: "catalog", model: 1_000, limit: null },
  reserve: 100,
  estimate: 5,
  history: { sent: 1, total: 1 },
  examples: { sent: 0, total: 0 },
  trimming: "exact",
  lorebook: null,
  lorebookState: null,
  ...change,
});

/** A stream the test writes: `push` an event, `finish` it, or fail it with an error. */
export function handStream<Event>() {
  const queue: Event[] = [];
  let done: { error?: Error } | undefined;
  let wake = () => {};
  return {
    push: (event: Event) => {
      queue.push(event);
      wake();
    },
    finish: (error?: Error) => {
      done = error === undefined ? {} : { error };
      wake();
    },
    stream: (async function* () {
      for (;;) {
        const next = queue.shift();
        if (next !== undefined) yield next;
        else if (done?.error !== undefined) throw done.error;
        else if (done !== undefined) return;
        else {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      }
    })(),
  };
}

/** What the transport throws when the sign-in redirect answered instead of Ephemera. */
export const signedOut = () => Object.assign(new Error("signed out"), { reason: "signed_out" });

/**
 * A chat store whose replies and previews the test answers by hand. The saved
 * `selection` and the `session` change in place; `deps` replace the defaults.
 */
export function testChat(chosen: Partial<Selection> = {}, deps: Partial<ChatDeps> = {}) {
  const selection: Selection = {
    model: "model-a",
    samplerPresetId: null,
    promptPresetId: null,
    characterId: null,
    personaId: null,
    reasoning: null,
    reasoningEffort: null,
    ...chosen,
  };
  const session = { signedIn: true, resumable: true };
  const replies: {
    request: GenerateRequest;
    signal: AbortSignal;
    reconnecting: (lost: boolean) => void;
    push: (update: string | ReplyUpdate) => void;
    finish: (error?: Error) => void;
  }[] = [];
  const previews: {
    request: PreviewRequest;
    signal: AbortSignal;
    answer: (result: PreviewResult) => void;
  }[] = [];
  const streamReply: StreamReply = (request, signal, onReconnecting) => {
    const { stream, push, finish } = handStream<ReplyUpdate>();
    replies.push({
      request,
      signal,
      reconnecting: (lost) => onReconnecting?.(lost),
      push: (update) => push(typeof update === "string" ? { text: update } : update),
      finish,
    });
    return stream;
  };
  let seed = 0;
  const store = createChatStore(streamReply, () => selection, {
    clock: () => CLOCK,
    pickSeed: () => ++seed,
    cacheKey: () => `key-${seed}`,
    fetchPreview: (request, signal) =>
      new Promise((answer) => previews.push({ request, signal, answer })),
    signedIn: () => session.signedIn,
    resumable: () => session.resumable,
    ...deps,
  });
  const state = store.getState;
  const sent = () => {
    const latest = replies.at(-1);
    if (latest === undefined) throw new Error("nothing was sent");
    return latest;
  };
  /** Answers the generation `action` starts with `update`, then ends it, or fails it with `error`. */
  const answer = async (action: Promise<unknown>, update: string | ReplyUpdate, error?: Error) => {
    await tick();
    sent().push(update);
    sent().finish(error);
    await action;
  };
  return {
    store,
    state,
    selection,
    session,
    replies,
    previews,
    /** The latest generation. */
    sent,
    answer,
    /** Sends `text` and answers it. */
    say: (text: string, update: string | ReplyUpdate, error?: Error) => {
      state().setDraft(text);
      return answer(state().send(), update, error);
    },
    /** Asks for the preview and returns its request. */
    preview: async () => {
      void state().requestPreview();
      await tick();
      const latest = previews.at(-1);
      if (latest === undefined) throw new Error("no preview was asked for");
      return latest;
    },
  };
}

/** Each message as the thread shows it. */
export const texts = ({ messages }: ChatState) =>
  messages.map((message) => (message.role === "user" ? message.text : shownReply(message).text));

/** The last message, a reply. */
export function assistant({ messages }: ChatState) {
  const message = messages.at(-1);
  if (message?.role !== "assistant") throw new Error("no reply");
  return message;
}

/** The last reply's shown alternate. */
export const shown = (state: ChatState) => shownReply(assistant(state));

export const messageId = ({ messages }: ChatState, index: number) => messages.at(index)?.id ?? "";

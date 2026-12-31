import {
  type ArtStreamEvent,
  blankCard,
  defaultPromptPreset,
  type EventsState,
  emptyCastAnchor,
  emptyCastState,
  type ForgetEpisodeRequest,
  type LorebookState,
  MAX_CHAT_TURNS,
  MEMORY_GREETING,
  type MemoryState,
  type RememberRequest,
} from "@ephemera/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { RememberOutcome } from "../memory/queries.ts";
import { tick } from "../testing.ts";
import { FILING_RETRY_MS, type SceneDeps } from "./scene-slice.ts";
import {
  type ChatDeps,
  type ChatMessage,
  endingToRemember,
  latestMemory,
  lockedBefore,
  NO_MEMORY,
  promptFoldedTurns,
  type SubjectResult,
} from "./store.ts";
import { messageId, promptOf, shown, signedOut, testChat, texts } from "./store-testing.ts";

const CHARACTER = "5a1e2b3c-4d5e-4f60-8a1b-2c3d4e5f6a7b";
const E1 = "6b2f3c4d-5e6f-4a71-8b2c-3d4e5f6a7b8c";
const E2 = "7c3a4d5e-6f7a-4b82-9c3d-4e5f6a7b8c9d";
const EVENT = "8e1c3d2f-5a4b-4c6d-9e7f-1b2c3d4e5f60";

/** Text of 25 estimated tokens for each letter: four turns of it reach the span of 100. */
const long = (letters: string) => [...letters].map((letter) => letter.repeat(100));

const words = (situation: string) => ({
  notebook: { situation, relationships: [], facts: [], threads: [], cast: [] },
  opening: "",
});
/** The server's answer to a memory call: the memory `id`, what the notebook says now and said before. */
const wrote = (id: string, left = "", before?: string): RememberOutcome => ({
  ok: true,
  response: {
    episode: {
      id,
      characterId: CHARACTER,
      seq: 0,
      kind: "episode",
      title: "A memory",
      summary: "What happened.",
      cues: [],
      pinned: false,
      turns: 4,
      chapterId: null,
      revision: 0,
      createdAt: 0,
      updatedAt: 0,
    },
    notebook: { enabled: true, ...words(left), revision: 1, updatedAt: 0 } satisfies MemoryState,
    recap: [],
    ...(before === undefined ? {} : { before: words(before) }),
  },
});
const LOST: RememberOutcome = { ok: false, reason: "unreachable", lost: true };
const REFUSED: RememberOutcome = { ok: false, reason: "memory_failed", lost: false };

/** A chat whose character remembers: spans of 100 tokens, the newest `keepTurns` messages kept out. */
function memoryChat({ keepTurns = 2, ...deps }: { keepTurns?: number } & Partial<ChatDeps> = {}) {
  const calls: {
    request: RememberRequest;
    signal: AbortSignal;
    answer: (outcome: RememberOutcome) => void;
  }[] = [];
  const forgets: {
    id: string;
    undo: ForgetEpisodeRequest["undo"];
    answer: (forgot: boolean) => void;
  }[] = [];
  const memory = { enabled: true };
  const chat = testChat(
    { characterId: CHARACTER },
    {
      memory: {
        enabled: () => memory.enabled,
        settings: () => ({ spanTokens: 100, keepTurns, memoryModel: null, reasoning: null }),
        remember: (request, signal) =>
          new Promise((answer) => calls.push({ request, signal, answer })),
        forget: (id, undo) =>
          new Promise((resolve) =>
            forgets.push({
              id,
              undo,
              answer: (forgot) => resolve(forgot ? { state: null, restored: false } : null),
            }),
          ),
      },
      ...deps,
    },
  );
  const { state } = chat;
  return {
    ...chat,
    calls,
    forgets,
    memory,
    /** One exchange of long turns for each pair of letters. */
    exchange: async (letters: string) => {
      for (const pair of letters.match(/../g) ?? []) {
        const [user = "", reply = ""] = long(pair);
        await chat.say(user, reply);
      }
    },
    /** Answers the latest memory call. */
    remembered: async (outcome: RememberOutcome) => {
      calls.at(-1)?.answer(outcome);
      await tick();
    },
    /** The turns the latest memory call carried. */
    told: () => calls.at(-1)?.request.turns.map((turn) => turn.content),
    /** The seam's Forget of the latest memory, answered. */
    forget: async (forgot = true) => {
      const forgetting = state().forgetLatest(latestMemory(state().memory)?.id ?? "");
      forgets.at(-1)?.answer(forgot);
      return await forgetting;
    },
    /** Sends "next"; the server's prompt folds the first held memory, four turns. */
    folding: (states: Parameters<typeof promptOf>[0] = {}) =>
      chat.say("next", {
        text: "reply",
        prompt: promptOf({ memoryFold: { spans: 1, turns: 4 }, ...states }),
      }),
  };
}

/** The first four messages remembered as E1 and held, two more after them. */
async function heldChat() {
  const chat = memoryChat();
  await chat.exchange("abcdef");
  await chat.remembered(wrote(E1));
  return chat;
}

/** Nine turns that memory, off until now, never saw, the tenth kept out. */
async function backlog() {
  const chat = memoryChat({ keepTurns: 1 });
  chat.memory.enabled = false;
  await chat.exchange("aabbccddee");
  chat.memory.enabled = true;
  return chat;
}

const subject = async (): Promise<SubjectResult> => ({
  ok: true,
  subject: { character: null, persona: null, preset: defaultPromptPreset() },
});

describe("remembering by itself", () => {
  it("starts once enough turns wait, the newest kept out, one call at a time", async () => {
    const chat = memoryChat();
    await chat.exchange("abcd");
    expect(chat.calls).toHaveLength(0);
    await chat.exchange("ef");
    expect(chat.calls[0]?.request).toEqual({
      characterId: CHARACTER,
      model: "model-a",
      turns: long("abcd").map((content, at) => ({
        role: at % 2 === 0 ? "user" : "assistant",
        content,
      })),
      episodes: [],
      held: [],
      attempt: expect.any(String),
    });
    await chat.exchange("gh");
    void chat.state().rememberNow();
    expect(chat.calls).toHaveLength(1);
  });

  it("holds the remembered turns: still sent, read-only, and the next span starts after them", async () => {
    const chat = await heldChat();
    const { state } = chat;
    expect(state().memory).toMatchObject({ horizon: 0, held: [{ id: E1, from: 0, to: 4 }] });
    state().edit(messageId(state(), 0), "changed");
    state().startEdit(messageId(state(), 1));
    state().removeFrom(messageId(state(), 2));
    expect(state().editing).toBeNull();
    expect(texts(state())).toEqual(long("abcdef"));
    await chat.exchange("gh");
    expect(chat.sent().request.memoryState).toEqual({
      recap: [],
      folded: 0,
      foldedUsers: 0,
      held: [{ id: E1, turns: 4 }],
      continued: false,
    });
    expect(chat.sent().request.messages).toHaveLength(7);
    await chat.exchange("ij");
    expect(chat.calls[1]?.request.held).toEqual([E1]);
    expect(chat.told()).toEqual(long("efgh"));
  });

  it("asks again after a refusal once more was said, and not at all when it would repeat", async () => {
    const chat = memoryChat();
    await chat.exchange("abcdef");
    await chat.remembered(REFUSED);
    await chat.exchange("gh");
    await chat.remembered(REFUSED);
    await chat.say("Hm.", "Yes.");
    await chat.say("Hm.", "Yes.");
    await chat.remembered({ ok: false, reason: "context_window_unknown", lost: false });
    const { length } = chat.calls;
    expect(new Set(chat.calls.map((call) => call.request.attempt)).size).toBe(length);
    await chat.exchange("ijkl");
    expect(chat.calls).toHaveLength(length);
  });

  it.each([
    ["saved", "saveEdit", "Corrected."],
    ["cancelled", "cancelEdit", "a".repeat(100)],
  ] as const)("waits for an open edit of its turns to be %s", async (_, close, first) => {
    const chat = memoryChat();
    await chat.exchange("abcd");
    chat.state().startEdit(messageId(chat.state(), 0));
    chat.state().setEditText("Corrected.");
    await chat.exchange("efgh");
    expect(await chat.state().rememberEnding()).toEqual({ status: "editing" });
    expect(chat.calls).toHaveLength(0);
    chat.state()[close]();
    await tick();
    expect(chat.calls).toHaveLength(1);
    expect(chat.told()).toEqual([first, ...long("bcdef")]);
  });

  it("tells the cast only as it was known at the end of the span", async () => {
    const chat = memoryChat();
    await chat.exchange("abcd");
    const [early = "", late = ""] = chat
      .state()
      .messages.flatMap((message) =>
        message.role === "assistant" ? message.replies.map((reply) => reply.id) : [],
      );
    const noor = {
      id: E1,
      role: "minor" as const,
      aka: [],
      anchor: { ...emptyCastAnchor("Noor", "female"), hair: "long black hair" },
      state: emptyCastState(true),
    };
    const shorn = { ...noor, developments: { hair: "cut short" } };
    chat.store.setState((state) => ({
      cast: {
        ...state.cast,
        snapshots: {
          [early]: { register: { entries: [noor] }, usage: null, at: 1 },
          [late]: { register: { entries: [shorn] }, usage: null, at: 2 },
        },
      },
    }));
    void chat.state().rememberNow();
    expect(chat.calls[0]?.request.castContext).toEqual([
      { anchor: { name: "Noor", gender: "female", hair: "long black hair" } },
    ]);
  });
});

describe("a memory call whose answer was lost", () => {
  it("keeps its turns as they were sent and goes again with the same attempt, until refused", async () => {
    const chat = memoryChat();
    const { state } = chat;
    await chat.exchange("abcdef");
    await chat.remembered(LOST);
    state().edit(messageId(state(), 0), "changed");
    state().remove(messageId(state(), 1));
    expect(texts(state())).toEqual(long("abcdef"));
    await chat.exchange("gh");
    expect(chat.calls[1]?.request).toEqual(chat.calls[0]?.request);
    await chat.remembered(REFUSED);
    state().edit(messageId(state(), 0), "changed");
    expect(texts(state())[0]).toBe("changed");
  });

  it("survives a fold, and takes over the turns of a memory deleted before it", async () => {
    const chat = await heldChat();
    await chat.exchange("ghij");
    await chat.remembered(LOST);
    const attempt = chat.calls[1]?.request.attempt;
    await chat.folding();
    expect(chat.calls[2]?.request).toMatchObject({ attempt, episodes: [E1], held: [] });
    await chat.remembered(LOST);
    chat.state().episodeGone(E1);
    void chat.state().rememberNow();
    expect(chat.calls[3]?.request.attempt).toBe(attempt);
    expect(chat.told()).toEqual(long("abcdefgh"));
    await chat.remembered(wrote(E2));
    expect(chat.state().memory.held).toMatchObject([{ id: E2, from: 0, to: 8 }]);
  });
});

describe("Remember now", () => {
  it("takes a backlog part by part, down to one turn, without those sent meanwhile", async () => {
    const chat = await backlog();
    const now = chat.state().rememberNow();
    expect(chat.told()).toEqual(long("aabbccdd"));
    await chat.say("Meanwhile.", "Yes.");
    await chat.remembered(wrote(E1));
    expect(chat.told()).toEqual(long("e"));
    await chat.remembered(wrote(E2));
    await now;
    expect(chat.calls).toHaveLength(2);
  });

  it("asks for half as much while the memory model's window is too small, then says so", async () => {
    const chat = await backlog();
    const now = chat.state().rememberNow();
    for (const turns of [8, 4, 2, 1]) {
      expect(chat.told()).toHaveLength(turns);
      expect(chat.state().memory.status).toBe("remembering");
      await chat.remembered({ ok: false, reason: "prompt_too_long", lost: false });
    }
    await now;
    expect(chat.calls).toHaveLength(4);
    expect(chat.state().memory).toMatchObject({ status: "failed", failure: "prompt_too_long" });
  });
});

describe("remembering the ending", () => {
  it("waits for the reply and the call under way, then takes every turn left", async () => {
    const chat = memoryChat();
    await chat.exchange("abcd");
    chat.state().setDraft("e".repeat(100));
    const sending = chat.state().send();
    const ending = chat.state().rememberEnding();
    expect(chat.calls).toHaveLength(0);
    await chat.answer(sending, "The tide turned.");
    await tick();
    expect(chat.told()).toEqual(long("abcd"));
    await chat.remembered(wrote(E1));
    expect(chat.told()).toEqual([...long("e"), "The tide turned."]);
    await chat.remembered(wrote(E2));
    expect(await ending).toEqual({ status: "done", episodeId: E2 });
    expect(endingToRemember(chat.state())).toBe(false);
  });

  it("a failure or a Clear says so, and the failed chat stays as it was", async () => {
    const chat = memoryChat();
    await chat.exchange("ab");
    expect(endingToRemember(chat.state())).toBe(true);
    const failed = chat.state().rememberEnding();
    await chat.remembered(REFUSED);
    expect(await failed).toEqual({ status: "failed", reason: "memory_failed" });
    expect(texts(chat.state())).toEqual(long("ab"));

    const cleared = chat.state().rememberEnding();
    chat.state().clear();
    expect(chat.calls[1]?.signal.aborted).toBe(true);
    await chat.remembered(wrote(E1));
    expect(await cleared).toEqual({ status: "cancelled" });
    expect(chat.state().memory).toEqual(NO_MEMORY);
  });

  it("an action on the reply it took, still loading what it needs, changes nothing", async () => {
    let gate = Promise.resolve();
    const chat = memoryChat({ subject: () => gate.then(subject) });
    await chat.exchange("ab");
    const loading = Promise.withResolvers<void>();
    gate = loading.promise;
    const replacing = chat.state().regenerate();
    void chat.state().rememberEnding();
    loading.resolve();
    await replacing;
    expect(chat.replies).toHaveLength(1);
    expect(texts(chat.state())).toEqual(long("ab"));
  });

  it("a Replace waiting for a sign-in goes by itself once the memory lets go of its reply", async () => {
    const chat = memoryChat({ subject });
    await chat.exchange("ab");
    const replacing = chat.state().regenerate();
    await tick();
    chat.session.signedIn = false;
    chat.sent().finish(signedOut());
    await replacing;
    chat.session.signedIn = true;
    void chat.state().rememberEnding();
    expect(lockedBefore(chat.state())).toBe(2);
    expect(await chat.state().resume()).toBe(false);
    expect(chat.replies).toHaveLength(2);
    await chat.remembered(REFUSED);
    await tick();
    expect(chat.replies).toHaveLength(3);
    await chat.answer(Promise.resolve(), "More.");
    await tick();
    expect(shown(chat.state())).toMatchObject({ text: "More.", status: "complete" });
  });
});

describe("folding held memories", () => {
  const states = (start: number, folded: { foldedReplies?: number } = {}) => ({
    lorebookState: {
      characterId: CHARACTER,
      effects: [{ index: 1, digest: "bb", start }],
    } satisfies LorebookState,
    eventsState: {
      characterId: CHARACTER,
      fired: [{ id: EVENT, start, ...folded }],
    } satisfies EventsState,
  });

  it("follows what a sent prompt left out: the turns stay in the tab, their memory in the recap", async () => {
    const chat = await heldChat();
    // The event fired on the second message, one folded reply before the end of the fold.
    const returned = states(-3, { foldedReplies: 1 });
    await chat.folding(returned);
    expect(chat.state()).toMatchObject({
      memory: { horizon: 4, held: [], recap: [E1] },
      ...returned,
    });
    await chat.say("again", "reply");
    expect(chat.sent().request.memoryState).toMatchObject({
      recap: [E1],
      folded: 4,
      foldedUsers: 2,
      held: [],
    });
    expect(chat.sent().request.messages.map((turn) => turn.content)).toEqual([
      ...long("ef"),
      "next",
      "reply",
      "again",
    ]);
  });

  it("a Forget brings the folded turns back, the states counted from the chat's start", async () => {
    const chat = await heldChat();
    await chat.folding(states(-3, { foldedReplies: 1 }));
    expect(await chat.forget()).toBe(true);
    expect(chat.state()).toMatchObject({
      memory: { horizon: 0, recap: [], foldedLatest: null },
      ...states(1),
    });
    expect((await chat.preview()).request.messages).toHaveLength(8);
  });

  it("a preview's fold is not applied, nor a sent one after a Forget meanwhile", async () => {
    const chat = await heldChat();
    const memoryFold = { spans: 1, turns: 4 };
    chat.state().setDraft("draft");
    (await chat.preview()).answer({ ok: true, prompt: promptOf({ memoryFold }) });
    await tick();
    expect(chat.state().preview.draftIndex).toBe(2);
    expect(promptFoldedTurns(chat.state())).toBe(4);
    expect(chat.state().memory).toMatchObject({ horizon: 0, held: [{ id: E1 }] });

    const sending = chat.state().send();
    await chat.forget();
    await chat.answer(sending, { text: "reply", prompt: promptOf({ memoryFold, ...states(1) }) });
    expect(chat.state()).toMatchObject({
      memory: { horizon: 0, held: [], recap: [] },
      ...states(5),
    });
  });

  it("happens in the tab when a request would pass the server's bound", async () => {
    const chat = memoryChat();
    chat.store.setState({
      messages: Array.from(
        { length: MAX_CHAT_TURNS + 3 },
        (_, index): ChatMessage => ({
          id: `m${index}`,
          role: "user",
          text: "x",
          personaId: null,
          sentAt: 0,
        }),
      ),
      memory: {
        ...NO_MEMORY,
        held: [
          { id: E1, title: "One", from: 0, to: 4 },
          { id: E2, title: "Two", from: 4, to: 8 },
        ],
      },
    });
    const { request } = await chat.preview();
    expect(request.messages).toHaveLength(MAX_CHAT_TURNS - 1);
    expect(request.memoryState).toMatchObject({ recap: [E1], held: [{ id: E2, turns: 4 }] });
  });

  it("ends with memory: off, the chat is whole again and says nothing of it", async () => {
    const chat = await heldChat();
    await chat.folding();
    chat.memory.enabled = false;
    chat.state().memoryReset();
    expect(chat.state().memory).toEqual(NO_MEMORY);
    await chat.say("again", "reply");
    expect(chat.sent().request).not.toHaveProperty("memoryState");
    expect(chat.sent().request.messages).toHaveLength(9);
  });
});

it("Forget undoes the latest memory only, sending the words its edits replaced and left", async () => {
  const chat = memoryChat();
  await chat.exchange("abcdef");
  await chat.remembered(wrote(E1, "After one.", "Before both."));
  await chat.exchange("ghij");
  await chat.remembered(wrote(E2, "After two.", "After one."));
  expect(await chat.state().forgetLatest(E1)).toBe(false);
  expect(await chat.forget(false)).toBe(false);
  expect(chat.state().memory.held).toHaveLength(2);
  expect(await chat.forget()).toBe(true);
  expect(chat.forgets.at(-1)).toMatchObject({
    id: E2,
    undo: { before: words("After one."), left: words("After two.") },
  });
  expect(chat.state().memory.held).toMatchObject([{ id: E1 }]);
});

it("a held memory deleted elsewhere leaves its turns to the next one; none left unfolds the chat", async () => {
  const chat = await heldChat();
  await chat.exchange("ghij");
  await chat.remembered(wrote(E2));
  chat.state().episodeGone(E1);
  expect(chat.state().memory.held).toMatchObject([{ id: E2, from: 0, to: 8 }]);
  chat.state().memoriesGone();
  expect(chat.state().memory).toEqual(NO_MEMORY);
});

it("a request says whether the chat goes on from the memory's opening", async () => {
  const chat = memoryChat();
  chat.state().setGreetingChoices(() => [
    { content: "Mira waits.", key: MEMORY_GREETING },
    { content: "Hello.", key: "card:0" },
  ]);
  const continued = async () => (await chat.preview()).request.memoryState?.continued;
  expect(await continued()).toBe(true);
  void chat.state().swipe(1);
  expect(await continued()).toBe(false);
});

describe("pictures of remembered turns", () => {
  /** Pictures that are whole at once; the album answers a filing with `album.answers`. */
  function pictures() {
    const ids: string[] = [];
    const filed: string[][] = [];
    const album = { answers: true };
    const scene: SceneDeps = {
      streamScene: async ({ picture }) => {
        ids.push(picture);
        return (async function* (): AsyncGenerator<ArtStreamEvent> {
          yield { type: "image", index: 0, png: new Uint8Array([1]) };
          yield { type: "done" };
        })();
      },
      prepare: async (_, { fallback }) => ({ workflow: fallback, status: { state: "ready" } }),
      readable: async () => true,
      workflow: () => ({ fallback: "w" }),
      imagePromptModel: () => null,
      subject: async () => ({ card: blankCard("Mira"), persona: null }),
      painted: () => {},
      file: async (_, picture, memory) => {
        filed.push([picture, memory]);
        return album.answers;
      },
    };
    return { ids, filed, album, scene };
  }
  /** Pictures the first reply, whatever came after it. */
  const passage = async ({ state }: ReturnType<typeof memoryChat>) => {
    const [, reply] = state().messages;
    if (reply?.role !== "assistant") throw new Error("no reply");
    state().picturePassage({ messageId: reply.id, replyId: reply.replies[0]?.id ?? "", text: "b" });
    await tick();
  };

  it("go with the memory that tells their turns; one finished meanwhile is filed after it", async () => {
    const { ids, filed, scene } = pictures();
    const chat = memoryChat({ scene });
    await chat.exchange("ab");
    chat.state().pictureScene();
    await tick();
    await chat.exchange("cdef");
    expect(chat.calls[0]?.request.pictures).toEqual([ids[0]]);
    await passage(chat);
    expect(filed).toEqual([]);
    await chat.remembered(wrote(E1));
    expect(filed).toEqual([[ids[1], E1]]);
  });

  it("are filed again until the album answers, though the chat is cleared", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const { ids, filed, album, scene } = pictures();
    const chat = memoryChat({ scene });
    await chat.exchange("abcdef");
    await passage(chat);
    album.answers = false;
    await chat.remembered(wrote(E1));
    chat.state().clear();
    await tick();
    const { length } = filed;
    album.answers = true;
    await vi.advanceTimersByTimeAsync(Math.max(...FILING_RETRY_MS));
    expect(filed.slice(length)).toEqual([[ids[0], E1]]);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(filed).toHaveLength(length + 1);
  });
});

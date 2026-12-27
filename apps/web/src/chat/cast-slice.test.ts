import {
  blankCard,
  CAST_LIMITS,
  type CallAccounting,
  type CastChanges,
  type CastSheet,
  type CastUpdateRequest,
  type CharacterMemory,
  castAnchorsText,
  castPeopleNotes,
  castRegisterSchema,
  castStateText,
  effectiveCastAnchor,
  emptyNotebook,
  type GenerateRequest,
  type PreviewRequest,
  type ReasoningEffort,
  type RememberRequest,
  type SceneRequest,
} from "@ephemera/core";
import { describe, expect, it, vi } from "vitest";
import type { CastFailure, CastSheetOutcome, CastUpdateOutcome } from "../cast/queries.ts";
import { tick } from "../testing.ts";
import {
  castBehindAt,
  currentRegister,
  keeperTargetUncovered,
  memoryContextAt,
  recordedHidden,
  stale,
} from "./cast-slice.ts";
import { discoveredRegister } from "./cast-ui.ts";
import type { StreamScene } from "./scene-slice.ts";
import {
  type AssistantMessage,
  type ChatState,
  createChatStore,
  type MemoryDeps,
  type Selection,
  type StreamReply,
  shownReply,
} from "./store.ts";

const CLOCK = { now: Date.UTC(2026, 9, 25, 20, 0), timeZone: "Europe/Berlin" };
const CHARACTER = "6f0c1b8e-2d4f-4c1a-9b3e-5a7d8c9e0f12";
const OTHER_CHARACTER = "7a1d2c9f-3e5a-4d2b-8c4f-6b8e9d0a1f23";
const FINGERPRINT = "f".repeat(64);
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** The keeper's answer naming `name` present, with these state fields. */
const upsert = (name: string, state: Record<string, string> = {}): CastChanges => ({
  cast: { [name]: { gender: "female", role: "principal", anchor: { age: "30" }, state } },
  absent: [],
});

const names = (state: ChatState) => currentRegister(state).entries.map((e) => e.anchor.name);
const entry = (state: ChatState, name: string) =>
  currentRegister(state).entries.find((e) => e.anchor.name === name);
const replyMessage = (state: ChatState, nth: number) =>
  state.messages.filter((m): m is AssistantMessage => m.role === "assistant")[nth];
const shownId = (state: ChatState, nth: number) => {
  const message = replyMessage(state, nth);
  return message === undefined ? undefined : shownReply(message).id;
};

/** A chat with a character whose replies, keeper calls and sheet requests the test answers. */
function castChat(
  loadMemory?: (characterId: string) => Promise<CharacterMemory | undefined>,
  replyStream?: StreamReply,
  sceneStream?: StreamScene,
  remember?: MemoryDeps["remember"],
) {
  const selection: Selection = {
    model: "model-a",
    samplerPresetId: null,
    promptPresetId: null,
    characterId: CHARACTER,
    personaId: null,
    reasoning: null,
    reasoningEffort: null,
  };
  /** How the next replies end; "complete" when the script is empty. */
  const script: ("complete" | "stop" | "fail")[] = [];
  const generated: GenerateRequest[] = [];
  const previews: PreviewRequest[] = [];
  const keeper: {
    request: CastUpdateRequest;
    signal: AbortSignal;
    settle: (outcome: CastUpdateOutcome) => void;
    receive?: (accounting: CallAccounting) => void;
  }[] = [];
  const sheets: {
    characterId: string;
    signal: AbortSignal;
    settle: (outcome: CastSheetOutcome) => void;
  }[] = [];
  const scenes: SceneRequest[] = [];
  const castSettings = {
    frequency: "every" as "every" | "paired" | "off",
    model: "cast-model" as string | null,
    reasoning: null as ReasoningEffort | null,
    windowKnown: true,
  };
  let replies = 0;
  let ids = 100;
  const streamReply: StreamReply = (request, signal) => {
    generated.push(request);
    if (replyStream !== undefined) return replyStream(request, signal);
    const end = script.shift() ?? "complete";
    replies += 1;
    const text = `reply ${replies}`;
    return (async function* () {
      if (end === "fail") throw new Error("upstream");
      yield { text };
      if (end === "stop") store.getState().stop();
    })();
  };
  const store = createChatStore(streamReply, () => selection, {
    clock: () => CLOCK,
    pickSeed: () => 1,
    cacheKey: () => uuid(1),
    fetchPreview: async (request) => {
      previews.push(request);
      return { ok: false, error: "unavailable" };
    },
    ...(remember === undefined
      ? {}
      : {
          memory: {
            enabled: () => true,
            // Nothing is remembered before the chat's end asks for it.
            settings: () => ({
              spanTokens: 1_000_000,
              keepTurns: 1,
              memoryModel: null,
              reasoning: null,
            }),
            remember,
            forget: async () => ({ state: null, restored: false }),
          },
        }),
    cast: {
      ...(loadMemory === undefined ? {} : { memory: loadMemory }),
      update: (request, signal, receive) => {
        const answer = deferred<CastUpdateOutcome>();
        keeper.push({
          request,
          signal,
          settle: answer.resolve,
          ...(receive === undefined ? {} : { receive }),
        });
        return answer.promise;
      },
      sheet: (characterId, _request, signal) => {
        const answer = deferred<CastSheetOutcome>();
        sheets.push({ characterId, signal, settle: answer.resolve });
        return answer.promise;
      },
      settings: () => castSettings,
      newId: () => uuid(ids++),
      player: () => "Rowan",
    },
    scene: {
      streamScene: async (request, signal) => {
        scenes.push(request);
        if (sceneStream !== undefined) return sceneStream(request, signal);
        throw new Error("comfyui");
      },
      prepare: async (_, { fallback }) => ({ workflow: fallback, status: { state: "ready" } }),
      readable: async () => true,
      workflow: () => ({ fallback: "w" }),
      imagePromptModel: () => null,
      subject: async () => ({ card: blankCard("Ava"), persona: "Rowan" }),
      painted: () => {},
      file: async () => true,
    },
  });
  const state = () => store.getState();
  return {
    store,
    state,
    selection,
    script,
    generated,
    previews,
    keeper,
    sheets,
    scenes,
    castSettings,
    say: async (text: string) => {
      state().setDraft(text);
      await state().send();
      await tick();
    },
    answer: async (changes: CastChanges, at = -1) => {
      keeper.at(at)?.settle({
        ok: true,
        response: { changes, usage: { inputTokens: 40, cachedTokens: 30, outputTokens: 6 } },
      });
      await tick();
    },
    refuse: async (reason: CastFailure, at = -1) => {
      keeper.at(at)?.settle({ ok: false, reason });
      await tick();
    },
    sheet: async (entries: CastSheet["entries"], at = -1, current = true) => {
      sheets.at(at)?.settle({
        ok: true,
        current,
        sheet: {
          characterId: CHARACTER,
          fingerprint: FINGERPRINT,
          entries,
          revision: 0,
          updatedAt: 0,
        },
      });
      await tick();
    },
  };
}

const SHEET_ENTRY = {
  id: uuid(1),
  role: "principal" as const,
  aka: [],
  anchor: {
    name: "Ava Lind",
    gender: "female" as const,
    age: "29",
    ethnicity: "",
    skin: "",
    face: "",
    experience: "",
    relationship: "",
    height: "",
    weight: "",
    build: "",
    hair: "copper",
    eyes: "",
    breasts: "",
    genitals: "",
    ass: "",
    personality: "",
    fetishes: "",
    taboos: "",
  },
};

describe("cast frequency", () => {
  it("releases a paused generation and ignores stale notebook seeds on resume", async () => {
    const held = deferred<CharacterMemory>();
    let loads = 0;
    const chat = castChat(() =>
      ++loads === 1 ? held.promise : Promise.resolve(remembered([], 2)),
    );
    const sending = chat.say("One");
    await tick();
    expect(chat.generated).toHaveLength(0);
    chat.castSettings.frequency = "off";
    chat.state().syncCastFrequency();
    await sending;
    expect(chat.generated[0]?.cast).toBeUndefined();
    chat.state().receiveCastMemory(CHARACTER, remembered([NPC_LINE]));
    chat.castSettings.frequency = "every";
    chat.state().syncCastFrequency();
    held.resolve(remembered([NPC_LINE]));
    await tick();
    expect(names(chat.state())).toEqual([]);
    expect(chat.state().cast.memory?.revision).toBe(2);
    expect(chat.keeper).toHaveLength(0);
  });

  it.each(["continue", "swipe"])("reads a %s immediately when paired", async (action) => {
    const chat = castChat();
    chat.castSettings.frequency = "paired";
    chat.state().syncCastFrequency();
    await chat.say("One");
    await chat.answer(upsert("Ilse"));
    await chat.say("Two");
    if (action === "continue") await chat.state().continueReply();
    else await chat.state().swipe(1);
    await tick();
    expect(chat.keeper).toHaveLength(2);
    expect(chat.keeper.at(-1)?.request.turns.at(-1)?.content).toContain("reply 3");
  });
  it("keeps the greeting and first reply, then reads pairs without claiming the deferred reply", async () => {
    const chat = castChat();
    chat.castSettings.frequency = "paired";
    chat.state().syncCastFrequency();
    chat.state().setGreetings(["Ava Lind waves."]);
    await chat.sheet([SHEET_ENTRY]);
    await chat.answer(upsert("Ava Lind"));
    await chat.say("One");
    expect(chat.keeper).toHaveLength(2);
    await chat.answer(upsert("Ava Lind"));
    await chat.say("Two");
    expect(chat.keeper).toHaveLength(2);
    expect(castBehindAt(chat.state(), chat.state().messages.length)).toBe(true);
    await chat.say("Three");
    expect(chat.generated.at(-1)?.castBehind).toBe(true);
    expect(chat.keeper[2]?.request.turns.map((turn) => turn.content)).toEqual([
      "Two",
      "reply 2",
      "Three",
      "reply 3",
    ]);
    await chat.refuse("unreachable");
    chat.state().retryCast();
    chat.state().retryCast();
    await tick();
    expect(chat.keeper).toHaveLength(4);
    expect(chat.keeper[3]?.request.turns).toEqual(chat.keeper[2]?.request.turns);
    await chat.answer(upsert("Ava Lind"));
    chat.state().correctCast(SHEET_ENTRY.id, { state: { mood: "calm" } });
    await chat.say("Four");
    expect(chat.keeper).toHaveLength(5);
  });

  it("pauses all automatic casting and omits the register until the next enabled update", async () => {
    const chat = castChat();
    await chat.say("One");
    await chat.answer(upsert("Ilse", { outfit: "red dress" }));
    chat.state().correctCast(uuid(100), { anchor: { hair: "black" } });
    chat.state().pictureScene();
    await tick();
    expect(chat.scenes[0]?.source).toContain("<people>");
    await chat.say("Two");
    chat.castSettings.frequency = "off";
    chat.state().syncCastFrequency();
    expect(chat.sheets[0]?.signal.aborted).toBe(true);
    expect(chat.keeper[1]?.signal.aborted).toBe(true);
    await chat.answer(upsert("Late"));
    await chat.sheet([SHEET_ENTRY]);
    chat.state().retryCast();
    await chat.say("Three");
    await chat.state().requestPreview();
    expect(chat.generated.at(-1)?.cast).toBeUndefined();
    expect(chat.previews.at(-1)?.cast).toBeUndefined();
    expect(memoryContextAt(chat.state(), 6)).toBeUndefined();
    expect(names(chat.state())).toEqual([]);
    chat.state().retryScene(chat.state().scenes[0]?.id ?? "");
    await tick();
    expect(chat.scenes[1]?.source).toBeDefined();
    expect(chat.scenes[1]?.source).not.toContain("<people>");
    expect(chat.keeper).toHaveLength(2);
    expect(chat.sheets).toHaveLength(1);
    chat.castSettings.frequency = "paired";
    chat.state().syncCastFrequency();
    expect(chat.sheets).toHaveLength(2);
    expect(names(chat.state())).toEqual(["Ilse"]);
    expect(entry(chat.state(), "Ilse")?.anchor.hair).toBe("black");
    await chat.say("Four");
    expect(chat.keeper[2]?.request.turns.map((turn) => turn.content)).toEqual([
      "Two",
      "reply 2",
      "Three",
      "reply 3",
      "Four",
      "reply 4",
    ]);
  });

  it("starts the chosen sheet and an uncovered greeting only once after Off, including after Clear", async () => {
    const chat = castChat();
    chat.castSettings.frequency = "off";
    chat.state().syncCastFrequency();
    chat.state().clear();
    chat.selection.characterId = OTHER_CHARACTER;
    chat.state().setGreetings(["Ava Lind waves."]);
    chat.state().retryCast();
    expect(chat.sheets).toHaveLength(0);
    expect(chat.keeper).toHaveLength(0);
    chat.castSettings.frequency = "every";
    chat.state().syncCastFrequency();
    chat.state().syncCastFrequency();
    expect(chat.sheets.map((sheet) => sheet.characterId)).toEqual([OTHER_CHARACTER]);
    await chat.sheet([SHEET_ENTRY]);
    expect(chat.keeper).toHaveLength(1);
    expect(chat.keeper[0]?.request.turns[0]?.content).toBe("Ava Lind waves.");
  });
});

describe("cast keeper calls", () => {
  it.each(["length", "content-filter"] as const)(
    "invalidates a completed reply's old snapshot only if a partial %s Continue changed it",
    async (finishReason) => {
      let call = 0;
      const chat = castChat(undefined, async function* () {
        call++;
        yield call === 1 ? { text: "Complete story" } : { text: "Added story", finishReason };
      });
      await chat.say("Hi");
      await chat.answer(upsert("Ilse"));
      expect(stale(chat.state())).toBe(false);
      await chat.state().continueReply();
      await tick();
      expect(chat.keeper).toHaveLength(1);
      expect(stale(chat.state())).toBe(finishReason === "length");
    },
  );

  it("keeps a late keeper receipt attached to its scheduled generation", async () => {
    const chat = castChat();
    await chat.say("First");
    const first = chat.keeper[0];
    const generation = chat
      .state()
      .usage.running.find((call) => call.purpose === "cast.update")?.generation;
    expect(generation).toBeTruthy();
    await chat.say("Second");
    first?.receive?.({
      calls: [
        {
          id: uuid(999),
          purpose: "cast.update",
          model: "cast-model",
          status: "completed",
          usage: { inputTokens: 40 },
        },
      ],
      truncated: false,
    });
    first?.settle({ ok: true, response: { changes: upsert("Ilse"), usage: { inputTokens: 40 } } });
    await tick();
    expect(chat.state().usage.calls.find((call) => call.record.id === uuid(999))?.generation).toBe(
      generation,
    );
    expect(
      chat.state().usage.calls.find((call) => call.record.id === uuid(999))?.generation,
    ).not.toBe(
      chat.state().usage.calls.findLast((call) => call.purpose === "narration")?.generation,
    );
  });
  it.each(["length", "content-filter"] as const)(
    "waits to catch up a %s ending until a later complete reply",
    async (finishReason) => {
      let call = 0;
      const chat = castChat(undefined, async function* () {
        call++;
        yield call <= 2 ? { text: "Partial story", finishReason } : { text: "Finished story" };
      });
      await chat.say("Hi");
      expect(chat.keeper).toHaveLength(0);
      const partial = replyMessage(chat.state(), 0);
      expect(partial && shownReply(partial)).toMatchObject({ status: "complete", finishReason });
      await chat.state().continueReply();
      await tick();
      expect(chat.keeper).toHaveLength(0);
      if (finishReason === "content-filter") {
        expect(call).toBe(1);
        await chat.say("Another");
        await chat.say("Next");
        expect(chat.keeper).toHaveLength(1);
        expect(chat.keeper[0]?.request.turns.map((turn) => turn.content)).toEqual([
          "Hi",
          "Another",
          "Next",
          "Finished story",
        ]);
        return;
      }
      expect(call).toBe(2);
      await chat.state().continueReply();
      await tick();
      expect(chat.keeper).toHaveLength(1);
      expect(chat.keeper[0]?.request.turns.map((turn) => turn.content)).toContain(
        "Partial story Finished story",
      );
    },
  );
  it("read each complete reply from the last good snapshot, and none after a stopped one", async () => {
    const chat = castChat();
    await chat.say("Hi");
    expect(chat.keeper).toHaveLength(1);
    expect(chat.keeper[0]?.request).toMatchObject({
      characterId: CHARACTER,
      model: "cast-model",
      mode: "update",
      sheetFingerprint: null,
      register: { entries: [] },
      turns: [
        { role: "user", content: "Hi" },
        { role: "assistant", content: "reply 1" },
      ],
    });
    expect(chat.state().cast.status).toBe("updating");
    await chat.answer(upsert("Ilse Brandt", { outfit: "red dress" }));
    expect(names(chat.state())).toEqual(["Ilse Brandt"]);
    expect(chat.state().cast.lastCall).toMatchObject({
      model: "cast-model",
      usage: { inputTokens: 40, cachedTokens: 30, outputTokens: 6 },
    });

    // The base carries the owner's corrections over the previous snapshot.
    chat.state().correctCast(uuid(100), { anchor: { hair: "black" } });
    await chat.say("Next");
    expect(chat.keeper[1]?.request.register.entries[0]?.anchor).toMatchObject({
      name: "Ilse Brandt",
      hair: "black",
    });
    expect(chat.keeper[1]?.request.turns.map((turn) => turn.content)).toEqual(["Next", "reply 2"]);

    // A failed call leaves no snapshot: the next one catches up from the last good one.
    await chat.refuse("cast_failed");
    expect(chat.state().cast).toMatchObject({
      status: "failed",
      failure: "cast_failed",
      failures: 1,
    });
    expect(stale(chat.state())).toBe(true);
    await chat.say("Third");
    expect(chat.keeper[2]?.request.turns.map((turn) => turn.content)).toEqual([
      "Next",
      "reply 2",
      "Third",
      "reply 3",
    ]);

    chat.script.push("stop");
    await chat.say("Fourth");
    expect(chat.keeper).toHaveLength(3);
  });

  it.each(["upstream_busy", "upstream_signed_out"] as const)(
    "names a %s refusal and counts its unreported call as failed",
    async (reason) => {
      const chat = castChat();
      await chat.say("Hi");
      await chat.refuse(reason);
      expect(chat.state().cast).toMatchObject({ status: "failed", failure: reason, failures: 1 });
      expect(
        chat.state().usage.calls.findLast((call) => call.purpose === "cast.update")?.record.status,
      ).toBe("failed");
    },
  );

  it("joins active retries, preserves covered snapshots and fences late answers after Clear", async () => {
    const chat = castChat();
    await chat.say("Hi");
    chat.state().retryCast();
    chat.state().retryCast();
    expect(chat.keeper).toHaveLength(1);
    expect(chat.keeper[0]?.signal.aborted).toBe(false);
    await chat.answer(upsert("Noor"));
    const snapshot = chat.state().cast.snapshots[shownId(chat.state(), 0) ?? ""];
    expect(names(chat.state())).toEqual(["Noor"]);
    expect(chat.state().cast.status).toBe("idle");
    chat.state().retryCast();
    chat.state().retryCast();
    await tick();
    expect(chat.keeper).toHaveLength(1);
    expect(chat.state().cast.snapshots[shownId(chat.state(), 0) ?? ""]).toBe(snapshot);
    await chat.say("Next");
    chat.state().retryCast();
    chat.state().clear();
    expect(chat.keeper[1]?.signal.aborted).toBe(true);
    await chat.answer(upsert("Late"), 1);
    expect(chat.state().cast.snapshots).toEqual({});
    expect(chat.state().cast.activeCall).toBeNull();
  });

  it("shrinks the oldest prefix repeatedly, then processes every remaining turn", async () => {
    const chat = castChat();
    await chat.say("One");
    await chat.refuse("cast_failed");
    await chat.say("Two");
    expect(chat.keeper[1]?.request.turns).toHaveLength(4);
    await chat.refuse("prompt_too_long");
    expect(chat.keeper[2]?.request.turns.map((turn) => turn.content)).toEqual(["One", "reply 1"]);
    await chat.refuse("prompt_too_long");
    expect(chat.keeper[3]?.request.turns.map((turn) => turn.content)).toEqual(["One"]);
    for (const texts of [["One"], ["reply 1", "Two", "reply 2"]]) {
      expect(chat.keeper.at(-1)?.request.turns.map((turn) => turn.content)).toEqual(texts);
      expect(chat.state().cast.snapshots).toEqual({});
      await chat.answer(upsert("Noor", { injuries: "broken leg" }));
    }
    expect(chat.state().cast.status).toBe("idle");
    expect(entry(chat.state(), "Noor")?.state.injuries).toBe("broken leg");
    expect(chat.state().cast.snapshots[shownId(chat.state(), 1) ?? ""]).toBeDefined();

    await chat.say("Third");
    await chat.refuse("prompt_too_long");
    await chat.refuse("prompt_too_long");
    expect(chat.state().cast).toMatchObject({ status: "failed", failure: "prompt_too_long" });
  });

  it("go out with the generate and preview requests only once the register has entries", async () => {
    const chat = castChat();
    await chat.say("Hi");
    expect(chat.generated[0]).not.toHaveProperty("cast");
    await chat.state().requestPreview();
    expect(chat.previews.at(-1)).not.toHaveProperty("cast");
    await chat.answer(upsert("Ilse"));
    await chat.state().requestPreview();
    expect(chat.previews.at(-1)?.cast?.entries.map((e) => e.anchor.name)).toEqual(["Ilse"]);
    await chat.say("Next");
    expect(chat.generated[1]?.cast?.entries.map((e) => e.anchor.name)).toEqual(["Ilse"]);
  });

  it("say when the register was read before the newest reply, and stop once the keeper caught up", async () => {
    const chat = castChat();
    await chat.say("Hi");
    await chat.answer(upsert("Ilse"));
    // The first reply has its snapshot: the register is current.
    await chat.say("Next");
    expect(chat.generated[1]).not.toHaveProperty("castBehind");
    // The second reply has none yet: the same register goes out, marked as behind.
    await chat.state().requestPreview();
    expect(chat.previews.at(-1)).toMatchObject({ castBehind: true });
    await chat.say("Third");
    expect(chat.generated[2]?.cast?.entries.map((e) => e.anchor.name)).toEqual(["Ilse"]);
    expect(chat.generated[2]).toMatchObject({ castBehind: true });
    // The keeper reads up to the newest reply, one call per reply left open: current again.
    await chat.answer(upsert("Ilse", { mood: "wry" }));
    await chat.answer({ cast: {}, absent: [] });
    expect(chat.state().cast.snapshots[shownId(chat.state(), 2) ?? ""]).toBeDefined();
    await chat.state().requestPreview();
    expect(chat.previews.at(-1)).not.toHaveProperty("castBehind");
  });
});

describe("chronological cast catch-up", () => {
  it.each([
    ["correction", "failed"],
    ["sheet", "failed"],
    ["correction", "streaming"],
    ["sheet", "streaming"],
  ] as const)("recovers B under new %s context behind empty %s C", async (context, ending) => {
    const finish = deferred<void>();
    let count = 0;
    let hold = false;
    const chat = castChat(undefined, async function* () {
      if (hold) {
        if (ending === "streaming") await finish.promise;
        throw new Error("upstream");
      }
      yield { text: `reply ${++count}` };
    });
    await chat.say("Base");
    await chat.answer(upsert("Noor"));
    chat.castSettings.model = null;
    for (let i = 0; i < 7; i++) await chat.say(`Missed ${i}`);
    const target = shownId(chat.state(), 7) ?? "";
    const generation = chat
      .state()
      .usage.calls.findLast((call) => call.purpose === "narration")?.generation;
    chat.castSettings.model = "cast-model";
    chat.state().retryCast();
    await tick();
    await chat.answer(upsert("Private output"));
    const oldCall = chat.keeper.length - 1;
    hold = true;
    const sending = chat.say("Empty C");
    await tick();
    const empty = shownId(chat.state(), 8) ?? "";
    if (context === "correction")
      chat.state().correctCast(uuid(100), { state: { outfit: "coat" } });
    else await chat.sheet([SHEET_ENTRY]);
    await tick();
    expect(chat.keeper[oldCall]?.signal.aborted).toBe(true);
    expect(chat.keeper).toHaveLength(oldCall + 2);
    if (context === "sheet") expect(chat.keeper.at(-1)?.request.sheetFingerprint).toBe(FINGERPRINT);
    else expect(chat.keeper.at(-1)?.request.register.entries[0]?.state.outfit).toBe("coat");
    expect(
      chat.state().usage.running.find((call) => call.purpose === "cast.update")?.generation,
    ).toBe(generation);
    // C changes object identity after the replacement reservation. B owns only its prefix.
    finish.resolve();
    await sending;
    await chat.answer(upsert("Late output"), oldCall);
    await chat.answer({ cast: {}, absent: [] });
    await chat.answer({ cast: {}, absent: [] });
    expect(chat.keeper).toHaveLength(oldCall + 3);
    expect(chat.state().cast.snapshots[target]).toBeDefined();
    expect(chat.state().cast.snapshots[empty]).toBeUndefined();
    expect(
      chat.keeper
        .slice(oldCall + 1)
        .flatMap((call) => call.request.turns.map((turn) => turn.content)),
    ).toEqual(Array.from({ length: 7 }, (_, i) => [`Missed ${i}`, `reply ${i + 2}`]).flat());
    expect(names(chat.state())).not.toContain("Late output");
  });

  it("coalesces C completing before a context handoff dispatch into one latest target", async () => {
    const finish = deferred<void>();
    let count = 0;
    let hold = false;
    const chat = castChat(undefined, async function* () {
      if (hold) await finish.promise;
      yield { text: `reply ${++count}` };
    });
    await chat.say("Base");
    await chat.answer(upsert("Noor"));
    chat.castSettings.model = null;
    for (let i = 0; i < 7; i++) await chat.say(`Missed ${i}`);
    const older = shownId(chat.state(), 7) ?? "";
    chat.castSettings.model = "cast-model";
    chat.state().retryCast();
    await tick();
    hold = true;
    const sending = chat.say("C");
    await tick();
    // endReply publishes C before invoking cast.replied. A context change in that gap
    // must leave exactly one latest-target dispatch to the completion callback.
    let corrected = false;
    const unsubscribe = chat.store.subscribe((state) => {
      const newest = replyMessage(state, 8);
      if (corrected || newest === undefined || shownReply(newest).status !== "complete") return;
      corrected = true;
      state.correctCast(uuid(100), { state: { outfit: "coat" } });
    });
    finish.resolve();
    await sending;
    unsubscribe();
    expect(corrected).toBe(true);
    const newest = shownId(chat.state(), 8) ?? "";
    expect(chat.keeper).toHaveLength(3);
    expect(chat.keeper[1]?.signal.aborted).toBe(true);
    await chat.answer({ cast: {}, absent: [] });
    await chat.answer({ cast: {}, absent: [] });
    expect(chat.keeper).toHaveLength(4);
    expect(chat.state().cast.snapshots[older]).toBeUndefined();
    expect(chat.state().cast.snapshots[newest]).toBeDefined();
    expect(
      chat.keeper.slice(2).flatMap((call) => call.request.turns.map((turn) => turn.content)),
    ).toEqual([
      ...Array.from({ length: 7 }, (_, i) => [`Missed ${i}`, `reply ${i + 2}`]).flat(),
      "C",
      "reply 9",
    ]);
  });

  it("drains queued B even when later C fails empty", async () => {
    const chat = castChat();
    await chat.say("A");
    await chat.say("B");
    const target = shownId(chat.state(), 1) ?? "";
    chat.script.push("fail");
    await chat.say("C");
    await chat.answer(upsert("Noor"), 0);
    expect(chat.keeper).toHaveLength(2);
    expect(chat.keeper[1]?.request.turns.map((turn) => turn.content)).toEqual(["B", "reply 2"]);
    await chat.answer({ cast: {}, absent: [] });
    expect(chat.state().cast.snapshots[target]).toBeDefined();
    expect(chat.keeper).toHaveLength(2);
  });

  it.each(["unchanged", "model", "effort"] as const)(
    "joins queued B on repeated retry with %s context",
    async (context) => {
      const chat = castChat();
      await chat.say("Running A");
      await chat.say("Queued B");
      const target = shownId(chat.state(), 1) ?? "";
      if (context === "model") chat.castSettings.model = "other-model";
      else if (context === "effort") chat.castSettings.reasoning = "high";
      chat.state().retryCast();
      chat.state().retryCast();
      await tick();
      expect(chat.keeper[0]?.signal.aborted).toBe(context !== "unchanged");
      expect(chat.keeper).toHaveLength(context === "unchanged" ? 1 : 2);
      await chat.answer(upsert("Noor"), 0);
      expect(chat.keeper).toHaveLength(2);
      expect(chat.keeper[1]?.request.turns.map((turn) => turn.content)).toEqual(
        context === "unchanged"
          ? ["Queued B", "reply 2"]
          : ["Running A", "reply 1", "Queued B", "reply 2"],
      );
      expect(chat.keeper[1]?.request).toMatchObject({
        model: context === "model" ? "other-model" : "cast-model",
        ...(context === "effort" ? { reasoning: "high" } : {}),
      });
      await chat.answer(upsert("Current"));
      expect(chat.keeper).toHaveLength(2);
      expect(chat.state().cast.snapshots[target]).toBeDefined();
      expect(names(chat.state())).toContain("Current");
      if (context !== "unchanged") expect(names(chat.state())).not.toContain("Noor");
    },
  );

  it.each(["length", "content-filter"] as const)(
    "never admits partial %s C on explicit retry",
    async (finishReason) => {
      let count = 0;
      const chat = castChat(undefined, async function* () {
        yield ++count === 1 ? { text: "Complete B" } : { text: "Partial C", finishReason };
      });
      await chat.say("B");
      await chat.refuse("cast_failed");
      const target = shownId(chat.state(), 0) ?? "";
      await chat.say("C");
      chat.state().retryCast();
      await tick();
      expect(chat.keeper).toHaveLength(2);
      expect(chat.keeper[1]?.request.turns.map((turn) => turn.content)).toEqual([
        "B",
        "Complete B",
      ]);
      await chat.answer(upsert("Noor"));
      expect(Object.keys(chat.state().cast.snapshots)).toEqual([target]);
      expect(stale(chat.state())).toBe(true);
    },
  );

  it.each(["retry", "regenerate", "continue"] as const)(
    "preserves older B behind empty failed C on %s",
    async (action) => {
      const chat = castChat();
      await chat.say("B");
      const target = shownId(chat.state(), 0) ?? "";
      await chat.refuse("cast_failed");
      chat.script.push("fail");
      await chat.say("C");
      chat.state().retryCast();
      await tick();
      expect(chat.keeper[1]?.request.turns.map((turn) => turn.content)).toEqual(["B", "reply 1"]);
      await chat.answer(upsert("Noor"));
      const snapshot = chat.state().cast.snapshots[target];
      expect(snapshot).toBeDefined();
      if (action === "retry") return;
      if (action === "regenerate") {
        chat.script.push("fail");
        await chat.state().regenerate();
      } else await chat.state().continueReply();
      await tick();
      expect(chat.state().cast.snapshots[target]).toBe(snapshot);
      expect(names(chat.state())).toEqual(["Noor"]);
      expect(chat.keeper).toHaveLength(2);
    },
  );

  it.each(["correction", "sheet"] as const)(
    "hands a newly split call to the queued target before dispatching under stale %s context",
    async (context) => {
      const chat = castChat();
      await chat.say("Base");
      await chat.answer(upsert("Noor"));
      await chat.say("Running A");
      const older = shownId(chat.state(), 1) ?? "";
      await chat.say("Queued B");
      const newest = shownId(chat.state(), 2) ?? "";
      expect(chat.keeper).toHaveLength(2);
      if (context === "correction")
        chat.state().correctCast(uuid(100), { state: { outfit: "blue robe" } });
      else await chat.sheet([SHEET_ENTRY]);
      expect(chat.keeper[1]?.signal.aborted).toBe(false);
      await chat.refuse("prompt_too_long", 1);
      expect(chat.keeper).toHaveLength(3);
      expect(chat.keeper[2]?.request.turns.map((turn) => turn.content)).toEqual([
        "Running A",
        "reply 2",
        "Queued B",
        "reply 3",
      ]);
      if (context === "correction")
        expect(chat.keeper[2]?.request.register.entries[0]?.state.outfit).toBe("blue robe");
      else {
        expect(chat.keeper[2]?.request.sheetFingerprint).toBe(FINGERPRINT);
        expect(
          chat.keeper[2]?.request.register.entries.map((person) => person.anchor.name),
        ).toEqual(["Noor", "Ava Lind"]);
      }
      expect(
        chat.state().usage.running.find((call) => call.purpose === "cast.update")?.generation,
      ).toBe(chat.state().usage.calls.findLast((call) => call.purpose === "narration")?.generation);
      await chat.answer({ cast: {}, absent: [] });
      expect(chat.state().cast.snapshots[older]).toBeUndefined();
      expect(chat.state().cast.snapshots[newest]).toBeDefined();
      expect(chat.keeper).toHaveLength(3);
      expect(chat.state().cast.status).toBe("idle");
    },
  );

  it.each(["model", "effort"] as const)(
    "hands a running single call's queued target to the current %s exactly once",
    async (context) => {
      const chat = castChat();
      await chat.say("Running A");
      await chat.say("Queued B");
      const newest = shownId(chat.state(), 1) ?? "";
      if (context === "model") chat.castSettings.model = "other-model";
      else chat.castSettings.reasoning = "high";
      await chat.answer(upsert("Stale output"), 0);
      expect(chat.keeper).toHaveLength(2);
      expect(chat.keeper[1]?.request).toMatchObject({
        model: context === "model" ? "other-model" : "cast-model",
        ...(context === "effort" ? { reasoning: "high" } : {}),
      });
      expect(chat.keeper[1]?.request.turns).toHaveLength(4);
      expect(chat.state().cast.snapshots).toEqual({});
      await chat.refuse("cast_failed");
      await tick();
      expect(chat.keeper).toHaveLength(2);
      expect(chat.state().cast).toMatchObject({ status: "failed", failures: 1 });
      chat.state().retryCast();
      await tick();
      await chat.answer(upsert("Current output"));
      expect(Object.keys(chat.state().cast.snapshots)).toEqual([newest]);
      expect(chat.state().cast).toMatchObject({ status: "idle", failure: null, failures: 0 });
    },
  );

  it("waits for a Try again's new sheet before rebuilding its failed private prefix", async () => {
    const chat = castChat();
    await chat.say("Base");
    await chat.answer(upsert("Noor"));
    chat.castSettings.model = null;
    for (let i = 0; i < 7; i++) await chat.say(`Missed ${i}`);
    const newest = shownId(chat.state(), 7) ?? "";
    chat.castSettings.model = "cast-model";
    chat.state().retryCast();
    await tick();
    await chat.answer(upsert("Private output"));
    chat.sheets[0]?.settle({ ok: false, reason: "cast_failed" });
    await chat.refuse("timeout");
    // Both operations failed. Reserve the keeper without spending on the old canon.
    chat.state().retryCast();
    await tick();
    expect(chat.sheets).toHaveLength(2);
    expect(chat.keeper).toHaveLength(3);
    await chat.sheet([SHEET_ENTRY]);
    expect(chat.keeper).toHaveLength(4);
    expect(chat.keeper[3]?.request.sheetFingerprint).toBe(FINGERPRINT);
    expect(chat.keeper[3]?.request.turns).toHaveLength(CAST_LIMITS.turns);
    await chat.answer({ cast: {}, absent: [] });
    expect(chat.keeper[4]?.request.turns).toHaveLength(2);
    await chat.answer({ cast: {}, absent: [] });
    expect(chat.keeper).toHaveLength(5);
    expect(chat.state().cast.snapshots[newest]).toBeDefined();
    expect(names(chat.state())).toEqual(["Noor", "Ava Lind"]);
    expect(chat.state().cast.status).toBe("idle");
  });

  it.each(["correction", "sheet", "memory"] as const)(
    "preserves an unfittable failed continuation's Try again state after %s without starting work",
    async (context) => {
      const chat = castChat();
      await chat.say("Base");
      await chat.answer(upsert("Noor"));
      chat.castSettings.model = null;
      for (let i = 0; i < 7; i++) await chat.say(`Missed ${i}`);
      chat.castSettings.model = "cast-model";
      chat.state().retryCast();
      await tick();
      await chat.answer(upsert("Private output"));
      await chat.refuse("prompt_too_long");
      expect(chat.keeper.at(-1)?.request.turns).toHaveLength(1);
      await chat.refuse("prompt_too_long");
      const failed = chat.state().cast;
      const calls = chat.keeper.length;
      if (context === "correction")
        chat.state().correctCast(uuid(100), { state: { outfit: "coat" } });
      else if (context === "sheet") await chat.sheet([SHEET_ENTRY]);
      else chat.state().receiveCastMemory(CHARACTER, remembered([NPC_LINE]));
      await tick();
      expect(chat.keeper).toHaveLength(calls);
      expect(chat.state().cast).toMatchObject({
        status: "failed",
        failure: failed.failure,
        failures: failed.failures,
        activeCall: null,
      });
      expect(stale(chat.state())).toBe(true);
      chat.state().retryCast();
      await tick();
      expect(chat.keeper.at(-1)?.request.turns[0]?.content).toBe("Missed 0");
      expect(chat.keeper.at(-1)?.request.turns).toHaveLength(CAST_LIMITS.turns);
      expect(
        chat.keeper.at(-1)?.request.register.entries.map((person) => person.anchor.name),
      ).not.toContain("Private output");
    },
  );

  it.each(["retry", "append"] as const)(
    "repacks small suffixes after a large turn and a failed batch on %s",
    async (extension) => {
      const chat = castChat();
      const large = "Oversized early turn. ".repeat(500);
      await chat.say(large);
      await chat.refuse("cast_failed");
      chat.castSettings.model = null;
      for (let i = 0; i < 3; i++) await chat.say(`Small ${i}`);
      chat.castSettings.model = "cast-model";
      chat.state().retryCast();
      await tick();
      for (const size of [8, 4, 2]) {
        expect(chat.keeper.at(-1)?.request.turns).toHaveLength(size);
        await chat.refuse("prompt_too_long");
      }
      expect(chat.keeper.at(-1)?.request.turns.map((turn) => turn.content)).toEqual([large]);
      const successful = [chat.keeper.at(-1)?.request];
      await chat.answer(upsert("Noor", { injuries: "broken leg" }));
      expect(chat.keeper.at(-1)?.request.turns).toHaveLength(7);
      await chat.refuse("timeout");
      if (extension === "append") await chat.say("Extended after failure");
      else {
        chat.state().retryCast();
        await tick();
      }
      expect(chat.keeper.at(-1)?.request.turns).toHaveLength(extension === "append" ? 9 : 7);
      expect(chat.keeper.at(-1)?.request.register.entries[0]?.state.injuries).toBe("broken leg");
      successful.push(chat.keeper.at(-1)?.request);
      await chat.answer({ cast: {}, absent: [] });
      expect(successful.flatMap((request) => request?.turns.map((turn) => turn.content))).toEqual(
        chat
          .state()
          .messages.map((message) =>
            message.role === "user" ? message.text : shownReply(message).text,
          ),
      );
      expect(chat.state().cast.status).toBe("idle");
      expect(stale(chat.state())).toBe(false);
    },
  );

  it("carries departure and injury through more than twelve missed turns and an intermediate failure", async () => {
    const chat = castChat();
    await chat.say("Noor arrives");
    await chat.answer(upsert("Noor"));
    const before = chat.state().cast.snapshots;
    chat.castSettings.model = null;
    for (let i = 0; i < 8; i++)
      await chat.say(i === 0 ? "Noor breaks her leg and leaves" : `Later ${i}`);
    chat.castSettings.model = "cast-model";
    chat.state().retryCast();
    await tick();
    const prefix = chat.keeper.at(-1)?.request.turns;
    expect(prefix).toHaveLength(CAST_LIMITS.turns);
    expect(prefix?.[0]?.content).toBe("Noor breaks her leg and leaves");
    const departed: CastChanges = {
      ...upsert("Noor", { injuries: "broken leg" }),
      absent: ["Noor"],
    };
    await chat.answer(departed);
    expect(chat.state().cast.snapshots).toEqual(before);
    expect(chat.state().cast.status).toBe("updating");
    expect(chat.keeper.at(-1)?.request.turns).toHaveLength(4);
    expect(chat.keeper.at(-1)?.request.register.entries[0]?.state).toMatchObject({
      present: false,
      injuries: "broken leg",
    });
    await chat.refuse("unreachable");
    expect(chat.state().cast.snapshots).toEqual(before);
    expect(stale(chat.state())).toBe(true);

    chat.state().retryCast();
    await tick();
    expect(chat.keeper.at(-1)?.request.turns.map((turn) => turn.content)).toEqual([
      "Later 6",
      "reply 8",
      "Later 7",
      "reply 9",
    ]);
    expect(chat.keeper).toHaveLength(4);
    expect(chat.keeper.at(-1)?.request.register.entries[0]?.state).toMatchObject({
      present: false,
      injuries: "broken leg",
    });
    await chat.answer({ cast: {}, absent: [] });
    expect(entry(chat.state(), "Noor")?.state).toMatchObject({
      present: false,
      injuries: "broken leg",
    });
    expect(stale(chat.state())).toBe(false);
  });

  it("finishes an earlier gap while appends coalesce, then covers the newest target without rereading", async () => {
    const chat = castChat();
    await chat.say("Base");
    await chat.answer(upsert("Noor"));
    chat.castSettings.model = null;
    for (let i = 0; i < 8; i++) await chat.say(`Missed ${i}`);
    const target = shownId(chat.state(), 8) ?? "";
    chat.castSettings.model = "cast-model";
    chat.state().retryCast();
    await tick();
    await chat.say("Appended during batch one");
    expect(chat.keeper).toHaveLength(2);
    expect(chat.keeper[1]?.signal.aborted).toBe(false);
    await chat.answer(upsert("Noor", { injuries: "broken leg" }));
    expect(chat.keeper).toHaveLength(3);
    await chat.say("Appended during batch two");
    await chat.say("Newest target");
    const newest = shownId(chat.state(), 11) ?? "";
    expect(chat.keeper).toHaveLength(3);
    expect(chat.keeper[2]?.signal.aborted).toBe(false);
    expect(chat.state().cast.snapshots[target]).toBeUndefined();
    await chat.answer({ cast: {}, absent: [] });
    expect(chat.state().cast.snapshots[target]).toBeDefined();
    expect(chat.state().cast.snapshots[newest]).toBeUndefined();
    expect(chat.keeper).toHaveLength(4);
    expect(chat.keeper[3]?.request.turns).toHaveLength(6);
    expect(chat.keeper[3]?.request.register.entries[0]?.state.injuries).toBe("broken leg");
    const actual = chat.keeper
      .slice(1)
      .flatMap((call) => call.request.turns.map((turn) => turn.content));
    expect(actual).toEqual(
      chat
        .state()
        .messages.slice(2)
        .map((message) => (message.role === "user" ? message.text : shownReply(message).text)),
    );
    await chat.answer({ cast: {}, absent: [] });
    expect(chat.state().cast.snapshots[newest]).toBeDefined();
    expect(chat.state().cast.status).toBe("idle");
    expect(stale(chat.state())).toBe(false);
  });

  it("extends a failed batch continuation on a later append and keeps private identities and bookkeeping", async () => {
    const chat = castChat();
    await chat.say("Base");
    await chat.answer(upsert("Noor"));
    chat.state().correctCast(uuid(100), { state: { outfit: "grey coat" } });
    chat.castSettings.model = null;
    for (let i = 0; i < 8; i++) await chat.say(`Missed ${i}`);
    chat.castSettings.model = "cast-model";
    chat.state().retryCast();
    await tick();
    await chat.answer({
      cast: { Noor: { state: { outfit: "towel" } }, Wren: { gender: "female" } },
      absent: [],
    });
    const wren = chat.keeper
      .at(-1)
      ?.request.register.entries.find((person) => person.anchor.name === "Wren");
    expect(wren?.id).toBeDefined();
    expect(names(chat.state())).toEqual(["Noor"]);
    await chat.refuse("timeout");
    await chat.say("Extended target");
    expect(chat.keeper).toHaveLength(4);
    expect(chat.keeper.at(-1)?.request.turns.map((turn) => turn.content)).toEqual([
      "Missed 6",
      "reply 8",
      "Missed 7",
      "reply 9",
      "Extended target",
      "reply 10",
    ]);
    expect(
      chat.keeper.at(-1)?.request.register.entries.find((person) => person.anchor.name === "Wren")
        ?.id,
    ).toBe(wren?.id);
    await chat.answer({ cast: {}, absent: [] });
    expect(entry(chat.state(), "Wren")?.id).toBe(wren?.id);
    expect(entry(chat.state(), "Noor")?.state.outfit).toBe("towel");
    expect(chat.state().cast.corrections[uuid(100)]?.state).toBeUndefined();
  });

  it.each([
    "user edit",
    "assistant edit",
    "user deletion",
    "assistant deletion",
    "Undo",
    "Clear",
    "character",
    "persona",
    "model",
    "effort",
    "sheet",
    "memory",
    "correction",
    "revert",
    "removal",
    "restore",
  ] as const)("discards a completed private prefix on %s", async (fence) => {
    const chat = castChat();
    await chat.say("Base");
    await chat.answer(upsert("Noor", { outfit: "red dress" }));
    if (fence === "revert") chat.state().correctCast(uuid(100), { state: { outfit: "grey coat" } });
    if (fence === "restore") chat.state().removeCast(uuid(100));
    chat.castSettings.model = null;
    for (let i = 0; i < 8; i++) await chat.say(`Missed ${i}`);
    if (fence === "Undo") chat.state().remove(chat.state().messages[2]?.id ?? "");
    chat.castSettings.model = "cast-model";
    chat.state().retryCast();
    await tick();
    await chat.answer(upsert("Private person"));
    const pending = chat.keeper.length - 1;
    const target = shownId(chat.state(), 8) ?? "";
    // Undo must remain available, so its fence is exercised without another send.
    if (fence !== "Undo") await chat.say("Queued newest");
    const queued = shownId(chat.state(), 9) ?? "";
    if (fence === "user edit" || fence === "assistant edit")
      chat
        .state()
        .edit(chat.state().messages[fence === "user edit" ? 2 : 3]?.id ?? "", "Edited source");
    else if (fence === "user deletion" || fence === "assistant deletion")
      chat.state().remove(chat.state().messages[fence === "user deletion" ? 2 : 3]?.id ?? "");
    else if (fence === "Undo") chat.state().undoDelete();
    else if (fence === "Clear") chat.state().clear();
    else if (fence === "character") chat.selection.characterId = OTHER_CHARACTER;
    else if (fence === "persona") chat.selection.personaId = uuid(5);
    else if (fence === "model") chat.castSettings.model = "other-model";
    else if (fence === "effort") chat.castSettings.reasoning = "high";
    else if (fence === "sheet") await chat.sheet([SHEET_ENTRY]);
    else if (fence === "memory") chat.state().receiveCastMemory(CHARACTER, remembered([NPC_LINE]));
    else if (fence === "correction")
      chat.state().correctCast(uuid(100), { state: { outfit: "blue robe" } });
    else if (fence === "revert") chat.state().revertCast(uuid(100), "outfit");
    else if (fence === "removal") chat.state().removeCast(uuid(100));
    else chat.state().restoreCast(uuid(100));
    await chat.answer(upsert("Late output"), pending);
    expect(chat.state().cast.snapshots[target]).toBeUndefined();
    expect(chat.state().cast.snapshots[queued]).toBeUndefined();
    expect(names(chat.state())).not.toContain("Private person");
    expect(names(chat.state())).not.toContain("Late output");
    // Context changes hand the authorized target to a fresh prefix.
    const restarts = [
      "model",
      "effort",
      "sheet",
      "memory",
      "correction",
      "revert",
      "removal",
      "restore",
    ].includes(fence);
    if (!restarts) {
      expect(chat.keeper).toHaveLength(pending + 1);
      expect(chat.state().cast.activeCall).toBeNull();
      chat.state().retryCast();
      await tick();
    }
    if (fence === "Clear") expect(chat.keeper).toHaveLength(pending + 1);
    else {
      expect(chat.keeper).toHaveLength(pending + 2);
      const request = chat.keeper.at(-1)?.request;
      expect(request?.turns).toHaveLength(CAST_LIMITS.turns);
      expect(request?.turns[0]?.content).toBe(
        fence === "user edit"
          ? "Edited source"
          : fence === "user deletion"
            ? "reply 2"
            : "Missed 0",
      );
      expect(request?.register.entries.map((person) => person.anchor.name)).not.toContain(
        "Private person",
      );
      if (["correction", "revert", "removal", "restore"].includes(fence))
        expect(chat.keeper[pending]?.signal.aborted).toBe(true);
    }
  });

  it("restarts a queued newest reply after corrections without committing an old private prefix", async () => {
    const chat = castChat();
    await chat.say("Base");
    await chat.answer(upsert("Noor", { outfit: "red dress" }));
    chat.castSettings.model = null;
    for (let i = 0; i < 8; i++) await chat.say(`Missed ${i}`);
    const oldTarget = shownId(chat.state(), 8) ?? "";
    chat.castSettings.model = "cast-model";
    chat.state().retryCast();
    await tick();
    await chat.answer(upsert("Private person"));
    const oldCall = chat.keeper.length - 1;
    await chat.say("Queued newest");
    const newest = shownId(chat.state(), 9) ?? "";
    chat.state().correctCast(uuid(100), { anchor: { hair: "silver" } });
    chat.state().correctCast(uuid(100), { state: { outfit: "blue robe" } });
    chat.state().revertCast(uuid(100), "hair");
    expect(chat.keeper[oldCall]?.signal.aborted).toBe(true);
    await tick();
    expect(chat.keeper).toHaveLength(oldCall + 2);
    expect(chat.keeper.at(-1)?.request.turns[0]?.content).toBe("Missed 0");
    expect(chat.keeper.at(-1)?.request.register.entries).toHaveLength(1);
    expect(chat.keeper.at(-1)?.request.register.entries[0]).toMatchObject({
      anchor: { name: "Noor", hair: "" },
      state: { outfit: "blue robe" },
    });
    await chat.answer(upsert("Late output"), oldCall);
    expect(chat.state().cast.snapshots[oldTarget]).toBeUndefined();
    expect(chat.state().cast.snapshots[newest]).toBeUndefined();
    await chat.answer({ cast: { Noor: { state: { outfit: "coat" } } }, absent: [] });
    expect(chat.keeper.at(-1)?.request.turns).toHaveLength(6);
    await chat.answer({ cast: {}, absent: [] });
    expect(chat.keeper).toHaveLength(oldCall + 3);
    expect(chat.state().cast.snapshots[oldTarget]).toBeUndefined();
    expect(chat.state().cast.snapshots[newest]).toBeDefined();
    expect(names(chat.state())).toEqual(["Noor"]);
    expect(entry(chat.state(), "Noor")?.state.outfit).toBe("coat");
    expect(stale(chat.state())).toBe(false);
  });

  it.each([
    "Clear",
    "source",
    "deletion",
    "character",
    "persona",
    "model null",
    "model",
    "effort",
    "sheet",
    "memory",
  ])(
    "checks current source, identity and context for a correction's scheduled restart on %s",
    async (fence) => {
      const chat = castChat();
      await chat.say("Base");
      await chat.answer(upsert("Noor"));
      chat.castSettings.model = null;
      for (let i = 0; i < 7; i++) await chat.say(`Missed ${i}`);
      chat.castSettings.model = "cast-model";
      chat.state().retryCast();
      await tick();
      await chat.say("Queued newest");
      // Let the sheet completion land between the correction and its restart microtask.
      if (fence === "sheet") {
        chat.sheets[0]?.settle({
          ok: true,
          current: true,
          sheet: {
            characterId: CHARACTER,
            fingerprint: FINGERPRINT,
            entries: [SHEET_ENTRY],
            revision: 0,
            updatedAt: 0,
          },
        });
        await Promise.resolve();
      }
      chat.state().correctCast(uuid(100), { state: { outfit: "coat" } });
      if (fence === "Clear") chat.state().clear();
      else if (fence === "source") chat.state().edit(chat.state().messages[2]?.id ?? "", "Edited");
      else if (fence === "deletion") chat.state().remove(chat.state().messages[2]?.id ?? "");
      else if (fence === "character") chat.selection.characterId = OTHER_CHARACTER;
      else if (fence === "persona") chat.selection.personaId = uuid(5);
      else if (fence === "model null") chat.castSettings.model = null;
      else if (fence === "model") chat.castSettings.model = "other-model";
      else if (fence === "effort") chat.castSettings.reasoning = "high";
      else if (fence === "memory")
        chat.state().receiveCastMemory(CHARACTER, remembered([NPC_LINE]));
      await chat.answer(upsert("Late output"), 1);
      const restarts = ["model", "effort", "sheet", "memory"].includes(fence);
      expect(chat.keeper).toHaveLength(restarts ? 3 : 2);
      expect(chat.keeper[1]?.signal.aborted).toBe(true);
      if (restarts) {
        expect(chat.state().cast.activeCall).not.toBeNull();
        expect(chat.keeper[2]?.request.model).toBe(
          fence === "model" ? "other-model" : "cast-model",
        );
        if (fence === "effort") expect(chat.keeper[2]?.request.reasoning).toBe("high");
        if (fence === "sheet") expect(chat.keeper[2]?.request.sheetFingerprint).toBe(FINGERPRINT);
        if (fence === "memory") expect(chat.keeper[2]?.request.register.entries).toHaveLength(2);
      } else expect(chat.state().cast.activeCall).toBeNull();
      expect(names(chat.state())).not.toContain("Late output");
      expect(Object.keys(chat.state().cast.snapshots)).toHaveLength(fence === "Clear" ? 0 : 1);
    },
  );

  it("restarts the active multibatch target after corrections without a queued new reply", async () => {
    const chat = castChat();
    await chat.say("Base");
    await chat.answer(upsert("Noor"));
    chat.castSettings.model = null;
    for (let i = 0; i < 7; i++) await chat.say(`Missed ${i}`);
    chat.castSettings.model = "cast-model";
    chat.state().retryCast();
    await tick();
    await chat.answer(upsert("Private output"));
    const newest = shownId(chat.state(), 7) ?? "";
    const oldCall = chat.keeper.length - 1;
    chat.state().correctCast(uuid(100), { state: { outfit: "coat" } });
    await chat.answer(upsert("Late output"), oldCall);
    expect(chat.keeper).toHaveLength(oldCall + 2);
    expect(chat.keeper[oldCall]?.signal.aborted).toBe(true);
    expect(chat.keeper.at(-1)?.request.turns[0]?.content).toBe("Missed 0");
    expect(chat.keeper.at(-1)?.request.register.entries[0]?.state.outfit).toBe("coat");
    await chat.answer({ cast: {}, absent: [] });
    await chat.answer({ cast: {}, absent: [] });
    expect(
      chat.keeper
        .slice(oldCall + 1)
        .flatMap((call) => call.request.turns.map((turn) => turn.content)),
    ).toEqual(
      chat
        .state()
        .messages.slice(2)
        .map((message) => (message.role === "user" ? message.text : shownReply(message).text)),
    );
    expect(Object.keys(chat.state().cast.snapshots)).toEqual([shownId(chat.state(), 0), newest]);
    expect(chat.keeper).toHaveLength(oldCall + 3);
    expect(names(chat.state())).toEqual(["Noor"]);
    expect(stale(chat.state())).toBe(false);
  });

  it.each(["Clear", "character", "persona"])("fences partial batches on %s", async (fence) => {
    const chat = castChat();
    await chat.say("First turn");
    await chat.refuse("cast_failed");
    chat.castSettings.model = null;
    for (let i = 0; i < 6; i++) await chat.say(`Turn ${i}`);
    chat.castSettings.model = "cast-model";
    chat.state().retryCast();
    await tick();
    await chat.answer(upsert("Partial"));
    expect(chat.keeper).toHaveLength(3);
    expect(chat.state().cast.snapshots).toEqual({});
    if (fence === "Clear") chat.state().clear();
    else if (fence === "character") chat.selection.characterId = OTHER_CHARACTER;
    else chat.selection.personaId = uuid(5);
    await chat.answer(upsert("Late"));
    expect(chat.state().cast.snapshots).toEqual({});
    expect(chat.state().cast.activeCall).toBeNull();
    expect(chat.state().cast.status).toBe("idle");
  });
});

describe("cast source mutations", () => {
  it("cancels a reserved keeper start when an older user source changes before readiness", async () => {
    const memory = deferred<CharacterMemory | undefined>();
    let loads = 0;
    const chat = castChat(() => (++loads === 1 ? Promise.resolve(undefined) : memory.promise));
    await chat.say("Original source");
    await chat.refuse("cast_failed");
    chat.state().retryCast();
    chat.state().retryCast();
    expect(loads).toBe(2);
    chat.state().edit(chat.state().messages[0]?.id ?? "", "Changed before ready");
    memory.resolve(undefined);
    await tick();
    expect(chat.keeper).toHaveLength(1);
    expect(chat.state().cast.snapshots).toEqual({});
    expect(chat.state().cast.activeCall).toBeNull();
    chat.state().retryCast();
    await tick();
    expect(chat.keeper.at(-1)?.request.turns[0]?.content).toBe("Changed before ready");
    await chat.answer(upsert("Noor"));
    expect(names(chat.state())).toEqual(["Noor"]);
  });

  for (const role of ["user", "assistant"] as const) {
    it(`invalidates an older ${role} turn and its dependents, rebuilding from the preceding snapshot`, async () => {
      const chat = castChat();
      await chat.say("Base");
      await chat.answer({
        cast: { Noor: { gender: "female" }, Wren: { gender: "female" } },
        absent: [],
      });
      const base = shownId(chat.state(), 0) ?? "";
      chat.state().correctCast(uuid(100), { anchor: { hair: "silver" } });
      chat.state().removeCast(uuid(101));
      await chat.say("Mara arrives");
      await chat.answer(upsert("Mara"));
      await chat.say("Later");
      await chat.answer({ cast: {}, absent: [] });
      const source = chat.state().messages[role === "user" ? 2 : 3];
      chat.state().edit(source?.id ?? "", "Mara arrives, corrected");
      expect(Object.keys(chat.state().cast.snapshots)).toEqual([base]);
      expect(stale(chat.state())).toBe(true);
      chat.state().retryCast();
      await tick();
      const request = chat.keeper.at(-1)?.request;
      expect(request?.turns).toHaveLength(4);
      expect(request?.turns[role === "user" ? 0 : 1]?.content).toBe("Mara arrives, corrected");
      expect(request?.register.entries.map((entry) => entry.anchor.name)).toEqual(["Noor", "Mara"]);
      expect(request?.register.entries[0]?.anchor.hair).toBe("silver");
      await chat.answer({ cast: { Mara: { state: { mood: "calm" } }, Wren: {} }, absent: [] });
      expect(entry(chat.state(), "Mara")?.id).toBe(uuid(102));
      expect(entry(chat.state(), "Noor")?.anchor.hair).toBe("silver");
      expect(names(chat.state())).not.toContain("Wren");
    });

    it(`restores dependent snapshots and fences pending work when an older ${role} is deleted and undone`, async () => {
      const chat = castChat();
      await chat.say("Base");
      await chat.answer(upsert("Base"));
      await chat.say("Older");
      await chat.answer(upsert("Noor"));
      await chat.say("Newest");
      await chat.answer(upsert("Wren"));
      const before = chat.state().cast.snapshots;
      await chat.say("Uncovered");
      chat.state().retryCast();
      await tick();
      const oldCall = chat.keeper.length - 1;
      chat.state().remove(chat.state().messages[role === "user" ? 2 : 3]?.id ?? "");
      expect(chat.keeper[oldCall]?.signal.aborted).toBe(true);
      expect(Object.keys(chat.state().cast.snapshots)).toEqual([shownId(chat.state(), 0)]);
      chat.state().retryCast();
      await tick();
      const deletedCall = chat.keeper.length - 1;
      chat.state().undoDelete();
      expect(chat.keeper[deletedCall]?.signal.aborted).toBe(true);
      expect(chat.state().cast.snapshots).toEqual(before);
      await chat.answer(upsert("Late deletion"), deletedCall);
      await chat.answer(upsert("Late original"), oldCall);
      expect(chat.state().cast.snapshots).toEqual(before);
    });

    it(`aborts and fences a pending keeper when its older ${role} source changes`, async () => {
      const chat = castChat();
      await chat.say("Older");
      await chat.answer(upsert("Noor"));
      await chat.say("Newest");
      const pending = chat.keeper.length - 1;
      chat.state().edit(chat.state().messages[role === "user" ? 0 : 1]?.id ?? "", "Changed source");
      expect(chat.keeper[pending]?.signal.aborted).toBe(true);
      expect(chat.state().cast.activeCall).toBeNull();
      await chat.answer(upsert("Stale"), pending);
      expect(chat.state().cast.snapshots).toEqual({});
      chat.state().retryCast();
      await tick();
      expect(chat.keeper.at(-1)?.request.turns[role === "user" ? 0 : 1]?.content).toBe(
        "Changed source",
      );
      await chat.answer(upsert("Noor"));
      expect(names(chat.state())).toEqual(["Noor"]);
    });
  }

  it("restores dependent recovery metadata when deletion of an older user turn is undone", async () => {
    const chat = castChat();
    await chat.say("Noor arrives");
    await chat.answer(upsert("Noor"));
    chat.state().correctCast(uuid(100), { anchor: { name: "Nora" }, state: { outfit: "coat" } });
    chat.state().edit(replyMessage(chat.state(), 0)?.id ?? "", "Edited arrival");
    const user = chat.state().messages[0]?.id ?? "";
    chat.state().remove(user);
    chat.state().undoDelete();
    chat.state().retryCast();
    await tick();
    expect(chat.keeper.at(-1)?.request.register.entries[0]).toMatchObject({
      id: uuid(100),
      anchor: { name: "Nora" },
      state: { outfit: "coat", present: false },
    });
    await chat.answer({ cast: { Nora: { state: { mood: "calm" } } }, absent: [] });
    expect(entry(chat.state(), "Nora")?.id).toBe(uuid(100));
  });
});

describe("cast snapshots", () => {
  it("follow the shown alternate; one without a snapshot reads stale", async () => {
    const chat = castChat();
    await chat.say("Hi");
    await chat.answer(upsert("First"));
    await chat.state().swipe(1);
    await chat.answer(upsert("Second"));
    expect(names(chat.state())).toEqual(["Second"]);
    await chat.state().swipe(-1);
    expect(names(chat.state())).toEqual(["First"]);
    expect(stale(chat.state())).toBe(false);
    await chat.state().swipe(1);
    await chat.state().swipe(1);
    await chat.refuse("cast_failed");
    expect(names(chat.state())).toEqual([]);
    expect(stale(chat.state())).toBe(true);
  });

  it("keep a replaced alternate's snapshot until the Regenerate completes, and put it back when it fails", async () => {
    const chat = castChat();
    await chat.say("Hi");
    await chat.answer(upsert("First"));
    const first = shownId(chat.state(), 0) ?? "";
    chat.script.push("fail");
    await chat.state().regenerate();
    expect(shownId(chat.state(), 0)).toBe(first);
    expect(names(chat.state())).toEqual(["First"]);
    await chat.state().regenerate();
    expect(chat.state().cast.snapshots[first]).toBeUndefined();
    await chat.answer(upsert("Again"));
    expect(names(chat.state())).toEqual(["Again"]);
  });

  it("are replaced by a Continue, which reads the whole continued reply", async () => {
    const chat = castChat();
    await chat.say("Hi");
    await chat.answer(upsert("First"));
    await chat.state().continueReply();
    await tick();
    expect(chat.keeper[1]?.request.register.entries).toEqual([]);
    expect(chat.keeper[1]?.request.turns.at(-1)?.content).toBe("reply 1 reply 2");
    // The previous snapshot shows while the call runs.
    expect(names(chat.state())).toEqual(["First"]);
    await chat.answer(upsert("Continued"));
    expect(names(chat.state())).toEqual(["Continued"]);
  });

  it.each(["retry", "append"])(
    "replays the whole Continue after keeper failure on %s",
    async (action) => {
      const chat = castChat();
      await chat.say("Hi");
      await chat.answer(upsert("First"));
      await chat.state().continueReply();
      await tick();
      await chat.refuse("cast_failed");
      expect(keeperTargetUncovered(chat.state())).toBe(true);
      expect(stale(chat.state())).toBe(true);
      expect(castBehindAt(chat.state(), 2)).toBe(true);
      if (action === "retry") chat.state().retryCast();
      else await chat.say("Next");
      await tick();
      expect(chat.keeper[2]?.request.turns.map((turn) => turn.content)).toEqual([
        "Hi",
        "reply 1 reply 2",
        ...(action === "append" ? ["Next", "reply 3"] : []),
      ]);
      expect(chat.keeper[2]?.request.register.entries).toEqual([]);
      await chat.answer(upsert("Continued"));
      expect(names(chat.state())).toEqual(["Continued"]);
      expect(stale(chat.state())).toBe(false);
    },
  );

  it("drops a retry snapshot built during deletion when Undo restores uncovered history", async () => {
    const chat = castChat();
    await chat.say("I told Ava");
    chat.sheets.at(-1)?.settle({ ok: false, reason: "cast_failed" });
    await chat.refuse("cast_failed");
    chat.state().remove(chat.state().messages[0]?.id ?? "");
    chat.state().retryCast();
    await chat.sheet([]);
    await chat.answer(upsert("Wrong"));
    expect(names(chat.state())).toEqual(["Wrong"]);
    chat.state().undoDelete();
    expect(names(chat.state())).toEqual([]);
    expect(stale(chat.state())).toBe(true);
    await chat.say("Next");
    expect(chat.keeper.at(-1)?.request.turns[0]?.content).toBe("I told Ava");
  });

  it("go when the newest reply is edited, and a late answer for its old text is dropped", async () => {
    const chat = castChat();
    await chat.say("Hi");
    await chat.answer(upsert("First"));
    await chat.say("Next");
    const second = replyMessage(chat.state(), 1)?.id ?? "";
    chat.state().edit(second, "edited");
    await chat.answer(upsert("Late"));
    expect(names(chat.state())).toEqual(["First"]);
    expect(stale(chat.state())).toBe(true);

    // Editing an earlier reply also invalidates snapshots derived from it.
    await chat.state().retryCast();
    await chat.answer(upsert("Second"));
    chat.state().edit(replyMessage(chat.state(), 0)?.id ?? "", "earlier edit");
    expect(chat.state().cast.snapshots).toEqual({});
    expect(names(chat.state())).toEqual([]);
  });

  it("move with a deleted tail and come back with Undo", async () => {
    const chat = castChat();
    await chat.say("Hi");
    await chat.answer(upsert("First"));
    await chat.say("Next");
    await chat.answer(upsert("Second"));
    const second = shownId(chat.state(), 1) ?? "";
    chat.state().removeFrom(chat.state().messages[2]?.id ?? "");
    expect(chat.state().cast.snapshots[second]).toBeUndefined();
    expect(names(chat.state())).toEqual(["First"]);
    chat.state().undoDelete();
    expect(names(chat.state())).toEqual(["First", "Second"]);

    // Deleting an earlier reply invalidates its dependent snapshots; Undo restores them.
    chat.state().remove(chat.state().messages[1]?.id ?? "");
    expect(chat.state().cast.snapshots[second]).toBeUndefined();
    chat.state().undoDelete();
    expect(chat.state().cast.snapshots[second]).toBeDefined();
  });

  it("seed from the greeting once the sheet lands, and again after a refill", async () => {
    const chat = castChat();
    chat.state().setGreetings(["Hello there"]);
    expect(chat.sheets).toHaveLength(1);
    expect(chat.state().cast.sheetStatus).toBe("loading");
    await chat.sheet([SHEET_ENTRY]);
    expect(chat.keeper[0]?.request).toMatchObject({
      mode: "seed",
      sheetFingerprint: FINGERPRINT,
      turns: [{ role: "assistant", content: "Hello there" }],
    });
    expect(chat.keeper[0]?.request.register.entries.map((e) => e.anchor.name)).toEqual([
      "Ava Lind",
    ]);
    await chat.answer(upsert("Ava Lind", { outfit: "coat" }));
    const greeting = shownId(chat.state(), 0) ?? "";
    expect(chat.state().cast.snapshots[greeting]).toBeDefined();

    chat.state().setGreetings(["Hello again"]);
    expect(chat.sheets).toHaveLength(1);
    expect(chat.state().cast.snapshots[greeting]).toBeUndefined();
    expect(chat.keeper).toHaveLength(2);
    expect(chat.keeper[1]?.request.turns).toEqual([{ role: "assistant", content: "Hello again" }]);
  });

  it("name the card's greeting they show, so the server can answer with its stored reading", async () => {
    const chat = castChat();
    chat.state().setGreetings(["Hello there", "Good evening"]);
    await chat.sheet([SHEET_ENTRY]);
    expect(chat.keeper[0]?.request.greeting).toEqual({ at: 0, sheetRevision: 0 });
    chat.state().pickGreeting(1);
    expect(chat.keeper.at(-1)?.request).toMatchObject({
      mode: "seed",
      greeting: { at: 1, sheetRevision: 0 },
    });
    await chat.answer(upsert("Ava Lind"));
    await chat.say("Hi");
    expect(chat.keeper.at(-1)?.request).not.toHaveProperty("greeting");
  });

  it("leave the memory's opening and a corrected cast to a call of the chat's own", async () => {
    const memory = castChat();
    memory.state().setGreetingChoices(() => [{ content: "You are back.", key: "memory" }]);
    await memory.sheet([SHEET_ENTRY]);
    expect(memory.keeper[0]?.request.mode).toBe("seed");
    expect(memory.keeper[0]?.request).not.toHaveProperty("greeting");

    const corrected = castChat();
    corrected.state().setGreetings(["Hello there"]);
    await corrected.sheet([SHEET_ENTRY]);
    await corrected.refuse("unreachable");
    corrected.state().correctCast(SHEET_ENTRY.id, { state: { mood: "calm" } });
    corrected.state().retryCast();
    await tick();
    expect(corrected.keeper).toHaveLength(2);
    expect(corrected.keeper[1]?.request).not.toHaveProperty("greeting");
  });

  it("start the record with what the player knows, under the persona's name, and nothing hidden", async () => {
    const chat = castChat();
    chat.selection.personaId = uuid(50);
    const sheeted = {
      ...SHEET_ENTRY,
      anchor: {
        ...SHEET_ENTRY.anchor,
        personality: "warm; envious of {{user}} underneath",
        relationship: "married to {{user}}'s brother",
      },
      met: true,
      known: { hair: "copper", personality: "warm", relationship: "{{user}}'s sister-in-law" },
    };
    chat.state().setGreetings(["The house is quiet."]);
    await chat.sheet([sheeted]);
    // Known to the player, so listed before any answer, away until a scene has her.
    const record = () => discoveredRegister(chat.state()).entries[0];
    expect(record()).toMatchObject({
      introduced: true,
      state: { present: false },
      anchor: {
        hair: "copper",
        personality: "warm",
        relationship: "Rowan's sister-in-law",
        age: "",
      },
    });
    // The narrator reads the card's truth, the persona named there too.
    await chat.answer({ cast: {}, absent: [] });
    await chat.say("Hello?");
    expect(chat.generated[0]?.cast?.entries[0]?.anchor).toMatchObject({
      personality: "warm; envious of Rowan underneath",
      relationship: "married to Rowan's brother",
    });
    // The story finds more: the discovery takes the place of what was known.
    await chat.answer({
      cast: {
        "Ava Lind": {
          discovered: { personality: { value: "envious", basis: "told", evidence: "reply 1" } },
        },
      },
      absent: [],
    });
    expect(record()?.anchor).toMatchObject({ hair: "copper", personality: "envious" });
  });

  it("show a stranger's looks only once a scene has her in it", async () => {
    const chat = castChat();
    chat.state().setGreetings(["They say Ava Lind is in town."]);
    await chat.sheet([{ ...SHEET_ENTRY, known: { hair: "copper" } }]);
    await chat.answer({ cast: {}, absent: [] });
    const record = () => discoveredRegister(chat.state()).entries[0];
    expect(record()).toMatchObject({ introduced: true, anchor: { hair: "" } });
    await chat.say("I wait.");
    await chat.answer({ cast: { "Ava Lind": { state: { position: "at the door" } } }, absent: [] });
    expect(record()?.anchor.hair).toBe("copper");
  });

  it("lists a card's two subjects once the greeting names them, whatever the keeper leaves out", async () => {
    const chat = castChat();
    const lena = {
      ...SHEET_ENTRY,
      id: uuid(2),
      anchor: { ...SHEET_ENTRY.anchor, name: "Lena Voss", gender: "other" as const },
    };
    const listed = () =>
      currentRegister(chat.state())
        .entries.filter((e) => e.introduced === true && e.anchor.gender === "female")
        .map((e) => e.anchor.name);
    chat.state().setGreetings([':rose["Ava, get the door."] Lena waves you in.']);
    await chat.sheet([SHEET_ENTRY, lena]);
    expect(listed()).toEqual([]);
    // The keeper sets the scene and says the gender the card left open, with no introduction.
    await chat.answer({
      cast: {
        "Ava Lind": { state: { activity: "opening the door" } },
        "Lena Voss": { gender: "female", state: { activity: "waving" } },
      },
      absent: [],
    });
    expect(listed()).toEqual(["Ava Lind", "Lena Voss"]);
    // Both hold through later answers that say nothing of them.
    await chat.say("Hello");
    await chat.answer({ cast: {}, absent: [] });
    expect(listed()).toEqual(["Ava Lind", "Lena Voss"]);
  });

  it("seeds and keeps a Scenario with no sheet people after notebook readiness", async () => {
    const chat = castChat(async () => undefined);
    const greeting = "Ilse Brandt sets a glass on the bar.";
    chat.state().setGreetings([greeting]);
    await chat.sheet([]);
    expect(chat.keeper).toHaveLength(1);
    expect(chat.keeper[0]?.request).toMatchObject({
      mode: "seed",
      sheetFingerprint: FINGERPRINT,
      register: { entries: [] },
      turns: [{ role: "assistant", content: greeting }],
    });
    await chat.answer({
      cast: {
        "Ilse Brandt": {
          gender: "female",
          role: "minor",
          introduce: { evidence: greeting },
          state: { present: true, activity: "serving a drink" },
        },
      },
      absent: [],
    });
    expect(entry(chat.state(), "Ilse Brandt")?.introduced).toBe(true);
    await chat.say("Hello Ilse");
    expect(chat.generated[0]?.cast?.entries[0]?.anchor.name).toBe("Ilse Brandt");
    expect(chat.keeper).toHaveLength(2);
    expect(chat.keeper[1]?.request.mode).toBe("update");
    await chat.answer({ cast: {}, absent: [] });
    expect(chat.state().cast).toMatchObject({ status: "idle", failure: null });
    expect(names(chat.state())).toEqual(["Ilse Brandt"]);
  });

  it("retire an away minor for a newcomer to a full register, never the sheet's own", async () => {
    const chat = castChat();
    chat.state().setGreetings(["Hello there"]);
    // The sheet's person is a minor here, away and first in the register: the first to go, were she not the card's.
    await chat.sheet([{ ...SHEET_ENTRY, role: "minor" }]);
    const guests = Array.from({ length: CAST_LIMITS.entries - 1 }, (_, n) => `Guest ${n}`);
    await chat.answer({
      cast: Object.fromEntries(
        guests.map((name) => [name, { gender: "male" as const, state: { present: false } }]),
      ),
      absent: [],
    });
    expect(names(chat.state())).toEqual(["Ava Lind", ...guests]);
    await chat.say("Who is at the door?");
    expect(chat.keeper.at(-1)?.request.register.entries).toHaveLength(CAST_LIMITS.entries);
    await chat.answer({
      cast: { "Tilda Marek": { gender: "female", state: { position: "in the doorway" } } },
      absent: [],
    });
    expect(names(chat.state())).toEqual(["Ava Lind", ...guests.slice(1), "Tilda Marek"]);
    // Retired, not forgotten: named again, he is the entry he was.
    const guest = chat.keeper.at(-1)?.request.register.entries[1]?.id;
    await chat.say("And Guest 0?");
    await chat.answer({ cast: { "Guest 0": { state: { position: "outside" } } }, absent: [] });
    expect(entry(chat.state(), "Guest 0")?.id).toBe(guest);
    expect(names(chat.state())).toHaveLength(CAST_LIMITS.entries);
    expect(names(chat.state())).not.toContain("Guest 1");
  });

  it("retire a removed person before any away minor, and keep her removed after", async () => {
    const chat = castChat();
    const guests = Array.from({ length: CAST_LIMITS.entries }, (_, n) => `Guest ${n}`);
    await chat.say("Hi");
    await chat.answer({
      cast: Object.fromEntries(
        guests.map((name) => [name, { gender: "male" as const, state: { present: false } }]),
      ),
      absent: [],
    });
    const removed = entry(chat.state(), "Guest 7")?.id ?? "";
    chat.state().removeCast(removed);
    const others = guests.filter((name) => name !== "Guest 7");
    await chat.say("Who is at the door?");
    // The keeper is not shown her, and is not told the register is full: her place is free.
    expect(chat.keeper.at(-1)?.request.register.entries).toHaveLength(CAST_LIMITS.entries - 1);
    await chat.answer({
      cast: { "Tilda Marek": { gender: "female", state: { position: "in the doorway" } } },
      absent: [],
    });
    // Guest 0 was away longest and stays: the removed one made room.
    expect(names(chat.state())).toEqual([...others, "Tilda Marek"]);
    // Named by the story again, she is not added back, and no one leaves for her.
    await chat.say("And Guest 7?");
    await chat.answer({
      cast: { "Guest 7": { gender: "male", state: { position: "outside" } } },
      absent: [],
    });
    expect(names(chat.state())).toEqual([...others, "Tilda Marek"]);
    // Restored, he is the entry he was once the story brings him in.
    chat.state().restoreCast(removed);
    await chat.say("Guest 7, come in.");
    await chat.answer({
      cast: { "Guest 7": { state: { position: "in the hall" } } },
      absent: [],
    });
    expect(entry(chat.state(), "Guest 7")?.id).toBe(removed);
    expect(names(chat.state())).toHaveLength(CAST_LIMITS.entries);
  });

  it("keep a renamed, removed person removed under either name once a newcomer took her place", async () => {
    const chat = castChat();
    const guests = Array.from({ length: CAST_LIMITS.entries }, (_, n) => `Guest ${n}`);
    await chat.say("Hi");
    await chat.answer({
      cast: Object.fromEntries(
        guests.map((name) => [name, { gender: "female" as const, state: { present: false } }]),
      ),
      absent: [],
    });
    const removed = entry(chat.state(), "Guest 7")?.id ?? "";
    chat.state().correctCast(removed, { anchor: { name: "Odette Marsh" } });
    chat.state().removeCast(removed);
    const others = guests.filter((name) => name !== "Guest 7");
    await chat.say("Who is at the door?");
    await chat.answer({
      cast: { "Tilda Marek": { gender: "female", state: { position: "in the doorway" } } },
      absent: [],
    });
    expect(names(chat.state())).toEqual([...others, "Tilda Marek"]);
    // The story may use the name she had or the one the owner gave her: neither adds her back.
    for (const name of ["Guest 7", "Odette Marsh"]) {
      await chat.say(`And ${name}?`);
      await chat.answer({
        cast: { [name]: { gender: "female", state: { position: "outside" } } },
        absent: [],
      });
      expect(names(chat.state())).toEqual([...others, "Tilda Marek"]);
    }
    // Restored, she is the entry she was, under the owner's name for her.
    chat.state().restoreCast(removed);
    await chat.say("Guest 7, come in.");
    await chat.answer({ cast: { "Guest 7": { state: { position: "in the hall" } } }, absent: [] });
    expect(entry(chat.state(), "Odette Marsh")?.id).toBe(removed);
  });

  it("spare the person of a sheet that lands while the keeper's call runs", async () => {
    const chat = castChat();
    await chat.say("Hi");
    // No sheet yet: the keeper lists the card's person itself, as an away minor, first of a full register.
    const guests = Array.from({ length: CAST_LIMITS.entries - 1 }, (_, n) => `Guest ${n}`);
    await chat.answer({
      cast: Object.fromEntries(
        ["Ava Lind", ...guests].map((name) => [
          name,
          { gender: "female" as const, state: { present: false } },
        ]),
      ),
      absent: [],
    });
    expect(names(chat.state())).toEqual(["Ava Lind", ...guests]);
    await chat.say("Who is at the door?");
    const calls = chat.keeper.length;
    await chat.sheet([{ ...SHEET_ENTRY, role: "minor" }]);
    expect(chat.keeper).toHaveLength(calls);
    expect(chat.keeper.at(-1)?.signal.aborted).toBe(false);
    await chat.answer({
      cast: { "Tilda Marek": { gender: "female", state: { position: "in the doorway" } } },
      absent: [],
    });
    expect(names(chat.state())).toEqual(["Ava Lind", ...guests.slice(1), "Tilda Marek"]);
  });

  it("keep someone a catch-up added and retired within one run known to the chat", async () => {
    const chat = castChat();
    const guests = Array.from({ length: CAST_LIMITS.entries }, (_, n) => `Guest ${n}`);
    await chat.say("Hi");
    await chat.answer({
      cast: Object.fromEntries(
        guests.map((name) => [name, { gender: "male" as const, state: { present: true } }]),
      ),
      absent: [],
    });
    await chat.say("Everyone leaves");
    await chat.answer({ cast: {}, absent: guests });
    // The next gap is read in two batches. The first speaks of Tilda, who retires Guest 0; the
    // second brings Bruno in, who retires Tilda: never in a scene, she is the first to go.
    await chat.say("A");
    await chat.refuse("prompt_too_long");
    await chat.answer({ cast: { "Tilda Marek": { gender: "female" } }, absent: [] });
    const tilda = chat.keeper
      .at(-1)
      ?.request.register.entries.find((item) => item.anchor.name === "Tilda Marek")?.id;
    expect(tilda).toBeDefined();
    await chat.answer({
      cast: { "Bruno Castell": { gender: "male", state: { position: "at the bar" } } },
      absent: [],
    });
    expect(names(chat.state())).toEqual([...guests.slice(1), "Bruno Castell"]);
    // Named again in a later run, she is who she was.
    await chat.say("B");
    await chat.answer({ cast: { "Tilda Marek": { state: { position: "outside" } } }, absent: [] });
    expect(entry(chat.state(), "Tilda Marek")?.id).toBe(tilda);
  });

  it("keep the greeting's snapshot through a refill to the same text (the chat shown again)", async () => {
    const chat = castChat();
    chat.state().setGreetings(["Hello there"]);
    await chat.sheet([SHEET_ENTRY]);
    await chat.answer(upsert("Ava Lind", { outfit: "coat" }));
    const greeting = shownId(chat.state(), 0) ?? "";

    chat.state().setGreetings(["Hello there"]);
    expect(chat.state().cast.snapshots[greeting]).toBeDefined();
    expect(chat.keeper).toHaveLength(1);
    expect(entry(chat.state(), "Ava Lind")?.state.outfit).toBe("coat");
  });
});

describe("cast corrections", () => {
  async function withIlse() {
    const chat = castChat();
    await chat.say("Hi");
    await chat.answer(upsert("Ilse", { outfit: "red dress" }));
    return chat;
  }

  it.each([
    ["anchor", "correction"],
    ["state", "correction"],
    ["anchor", "revert"],
    ["state", "revert"],
  ] as const)("keeps a queued newest reply through a single-call %s %s", async (kind, action) => {
    const chat = await withIlse();
    const patch =
      kind === "anchor" ? { anchor: { hair: "silver" } } : { state: { outfit: "coat" } };
    const field = kind === "anchor" ? "hair" : "outfit";
    if (action === "revert") chat.state().correctCast(uuid(100), patch);
    await tick();
    expect(chat.keeper).toHaveLength(1);
    await chat.say("A");
    const earlier = shownId(chat.state(), 1) ?? "";
    await chat.say("B");
    const newest = shownId(chat.state(), 2) ?? "";
    expect(chat.keeper).toHaveLength(2);
    if (action === "correction") chat.state().correctCast(uuid(100), patch);
    else chat.state().revertCast(uuid(100), field);
    expect(chat.keeper[1]?.signal.aborted).toBe(false);
    await chat.answer({ cast: { Ilse: { state: { mood: "calm" } } }, absent: [] }, 1);
    expect(chat.state().cast.snapshots[earlier]).toBeDefined();
    expect(chat.state().cast.snapshots[newest]).toBeUndefined();
    expect(chat.keeper).toHaveLength(3);
    const expected =
      action === "correction"
        ? kind === "anchor"
          ? "silver"
          : "coat"
        : kind === "anchor"
          ? ""
          : "red dress";
    const current = entry(chat.state(), "Ilse");
    const sent = chat.keeper[2]?.request.register.entries[0];
    expect(kind === "anchor" ? current?.anchor.hair : current?.state.outfit).toBe(expected);
    expect(kind === "anchor" ? sent?.anchor.hair : sent?.state.outfit).toBe(expected);
    expect(chat.keeper[2]?.request.turns.map((turn) => turn.content)).toEqual(["B", "reply 3"]);
    await chat.answer({ cast: { Ilse: { state: { outfit: "towel" } } }, absent: [] });
    expect(chat.state().cast.snapshots[newest]).toBeDefined();
    expect(chat.keeper).toHaveLength(3);
    expect(entry(chat.state(), "Ilse")?.state.outfit).toBe("towel");
    if (kind === "anchor") expect(entry(chat.state(), "Ilse")?.anchor.hair).toBe(expected);
    expect(stale(chat.state())).toBe(false);
  });

  it("hold for anchors; a state correction yields to the next snapshot", async () => {
    const chat = await withIlse();
    chat.state().correctCast(uuid(100), { anchor: { age: "41", eyes: "green" } });
    chat.state().correctCast(uuid(100), { state: { outfit: "grey coat" } });
    expect(entry(chat.state(), "Ilse")?.anchor).toMatchObject({ age: "41", eyes: "green" });
    await chat.say("Next");
    expect(chat.keeper[1]?.request.register.entries[0]?.state.outfit).toBe("grey coat");
    await chat.answer({
      cast: { Ilse: { anchor: { age: "20" }, state: { outfit: "nothing" } } },
      absent: [],
    });
    expect(entry(chat.state(), "Ilse")?.anchor.age).toBe("41");
    expect(entry(chat.state(), "Ilse")?.state.outfit).toBe("nothing");
    expect(chat.state().cast.corrections[uuid(100)]?.state).toEqual({});
  });

  it("on anchors stay out of later snapshots: a Revert shows the recorded value again", async () => {
    const chat = await withIlse();
    chat.state().correctCast(uuid(100), { anchor: { age: "41", name: "Ilse Brandt" } });
    await chat.say("Next");
    expect(chat.keeper[1]?.request.register.entries[0]?.anchor).toMatchObject({
      name: "Ilse Brandt",
      age: "41",
    });
    await chat.answer({
      cast: { "Ilse Brandt": { anchor: { age: "20", hair: "black" }, state: { mood: "calm" } } },
      absent: [],
    });
    expect(entry(chat.state(), "Ilse Brandt")?.anchor).toMatchObject({ age: "41", hair: "black" });
    const snapshot = chat.state().cast.snapshots[shownId(chat.state(), 1) ?? ""];
    expect(snapshot?.register.entries[0]?.anchor).toMatchObject({ name: "Ilse", age: "30" });
    chat.state().revertCast(uuid(100), "age");
    chat.state().revertCast(uuid(100), "name");
    expect(entry(chat.state(), "Ilse")?.anchor).toMatchObject({ age: "30", hair: "black" });
    expect(entry(chat.state(), "Ilse")?.state.mood).toBe("calm");
  });

  it("made while a call runs survive it and go into the next base", async () => {
    const chat = await withIlse();
    await chat.say("Next");
    chat.state().correctCast(uuid(100), { state: { outfit: "grey coat" } });
    await chat.answer({ cast: { Ilse: { state: { outfit: "towel" } } }, absent: [] });
    expect(entry(chat.state(), "Ilse")?.state.outfit).toBe("grey coat");
    await chat.say("Third");
    expect(chat.keeper[2]?.request.register.entries[0]?.state.outfit).toBe("grey coat");
  });

  it("are taken back by revertCast", async () => {
    const chat = await withIlse();
    chat.state().correctCast(uuid(100), { anchor: { age: "41" }, state: { outfit: "coat" } });
    chat.state().revertCast(uuid(100), "age");
    expect(entry(chat.state(), "Ilse")?.anchor.age).toBe("30");
    expect(entry(chat.state(), "Ilse")?.state.outfit).toBe("coat");
    chat.state().revertCast(uuid(100), "outfit");
    expect(entry(chat.state(), "Ilse")?.state.outfit).toBe("red dress");
    expect(chat.state().cast.corrections).toEqual({});
  });

  /** Ilse with a concealed mood and injury, recorded by the second reply's keeper call. */
  async function withHidden() {
    const chat = await withIlse();
    await chat.say("Next");
    await chat.answer({
      cast: {
        Ilse: {
          state: { mood: "smiling" },
          hidden: {
            mood: { value: "furious behind the smile", evidence: "reply 2" },
            injuries: { value: "cut palm in her pocket", evidence: "reply 2" },
          },
        },
      },
      absent: [],
    });
    return chat;
  }
  const HELD = { mood: "furious behind the smile", injuries: "cut palm in her pocket" };
  const quiet = (state: Record<string, string> = { outfit: "towel" }): CastChanges => ({
    cast: { Ilse: { state } },
    absent: [],
  });

  it("end a hidden field for the narrator and the keeper, and yield to the next snapshot", async () => {
    const chat = await withHidden();
    expect(entry(chat.state(), "Ilse")?.hidden).toEqual(HELD);
    expect(castStateText(currentRegister(chat.state()))).toContain(
      "Ilse hidden from the player: mood: furious behind the smile; injuries: cut palm in her pocket",
    );
    chat.state().endCastHidden(uuid(100), "mood");
    expect(entry(chat.state(), "Ilse")?.hidden).toEqual({ injuries: HELD.injuries });
    expect(castStateText(currentRegister(chat.state()))).not.toContain("furious");
    expect(chat.state().cast.corrections[uuid(100)]).toEqual({
      anchor: {},
      state: {},
      hidden: { mood: { version: 1 } },
    });
    // The record still knows what was recorded, so the ending can be taken back; the panel's
    // public projection never carries any of it.
    expect(recordedHidden(chat.state(), uuid(100))).toEqual(HELD);
    expect(JSON.stringify(discoveredRegister(chat.state()))).not.toContain("cut palm");
    // Ending what is not held, or already ended, changes nothing.
    chat.state().endCastHidden(uuid(100), "mood");
    chat.state().endCastHidden(uuid(100), "arousal");
    chat.state().endCastHidden(uuid(999), "mood");
    expect(chat.state().cast.correctionVersion).toBe(1);

    await chat.say("Third");
    expect(chat.keeper[2]?.request.register.entries[0]?.hidden).toEqual({
      injuries: HELD.injuries,
    });
    await chat.answer(quiet());
    expect(entry(chat.state(), "Ilse")?.hidden).toEqual({ injuries: HELD.injuries });
    expect(recordedHidden(chat.state(), uuid(100))).toEqual({ injuries: HELD.injuries });
    expect(chat.state().cast.corrections).toEqual({});
    // The last one ended leaves the entry without hidden state at all.
    chat.state().endCastHidden(uuid(100), "injuries");
    expect(entry(chat.state(), "Ilse")).not.toHaveProperty("hidden");
    await chat.say("Fourth");
    expect(chat.keeper[3]?.request.register.entries[0]).not.toHaveProperty("hidden");
    await chat.answer(quiet());
    const snapshot = chat.state().cast.snapshots[shownId(chat.state(), 3) ?? ""];
    expect(snapshot?.register.entries[0]).not.toHaveProperty("hidden");
    expect(castRegisterSchema.safeParse(snapshot?.register).success).toBe(true);
  });

  it("take a hidden field's ending back, also while the call that read it runs", async () => {
    const chat = await withHidden();
    chat.state().endCastHidden(uuid(100), "mood");
    chat.state().endCastHidden(uuid(100), "injuries");
    chat.state().restoreCastHidden(uuid(100), "mood");
    expect(entry(chat.state(), "Ilse")?.hidden).toEqual({ mood: HELD.mood });
    expect(chat.state().cast.corrections[uuid(100)]?.hidden).toEqual({ injuries: { version: 2 } });
    chat.state().restoreCastHidden(uuid(100), "injuries");
    chat.state().restoreCastHidden(uuid(100), "injuries");
    expect(entry(chat.state(), "Ilse")?.hidden).toEqual(HELD);
    expect(chat.state().cast.corrections).toEqual({});

    // The call read the register without the mood; taken back meanwhile, the mood stands as it
    // was recorded, and the injury's ending yields to the snapshot.
    chat.state().endCastHidden(uuid(100), "mood");
    chat.state().endCastHidden(uuid(100), "injuries");
    await chat.say("Third");
    expect(chat.keeper[2]?.request.register.entries[0]).not.toHaveProperty("hidden");
    chat.state().restoreCastHidden(uuid(100), "mood");
    expect(chat.keeper[2]?.signal.aborted).toBe(false);
    await chat.answer(quiet());
    expect(entry(chat.state(), "Ilse")?.hidden).toEqual({ mood: HELD.mood });
    expect(chat.state().cast.corrections).toEqual({});
  });

  it("let the keeper end or write anew a hidden field the owner ended", async () => {
    const ended = await withHidden();
    ended.state().endCastHidden(uuid(100), "mood");
    await ended.say("Third");
    ended.state().restoreCastHidden(uuid(100), "mood");
    // Taken back, but the same batch brought the feeling into the open: the keeper's word stands.
    await ended.answer({
      cast: { Ilse: { state: { mood: "shouting" }, hidden: { mood: "" } } },
      absent: [],
    });
    expect(entry(ended.state(), "Ilse")?.hidden).toEqual({ injuries: HELD.injuries });

    const anew = await withHidden();
    anew.state().endCastHidden(uuid(100), "mood");
    await anew.say("Third");
    await anew.answer({
      cast: {
        Ilse: { hidden: { mood: { value: "afraid of being found out", evidence: "reply 3" } } },
      },
      absent: [],
    });
    // What the turns establish again is recorded again.
    expect(entry(anew.state(), "Ilse")?.hidden).toEqual({
      mood: "afraid of being found out",
      injuries: HELD.injuries,
    });
    expect(anew.state().cast.corrections).toEqual({});

    // Also in the very words it had: the keeper never read the ended value, so the same text is
    // its own fresh record, not the old one left standing.
    const same = await withHidden();
    same.state().endCastHidden(uuid(100), "mood");
    same.state().endCastHidden(uuid(100), "injuries");
    await same.say("Third");
    expect(same.keeper[2]?.request.register.entries[0]).not.toHaveProperty("hidden");
    await same.answer({
      cast: { Ilse: { hidden: { mood: { value: HELD.mood, evidence: "reply 3" } } } },
      absent: [],
    });
    expect(entry(same.state(), "Ilse")?.hidden).toEqual({ mood: HELD.mood });
    expect(recordedHidden(same.state(), uuid(100))).toEqual({ mood: HELD.mood });
    expect(same.state().cast.corrections).toEqual({});
    // An ungrounded one sets nothing, so the ending takes the field as before.
    const loose = await withHidden();
    loose.state().endCastHidden(uuid(100), "mood");
    await loose.say("Third");
    await loose.answer({
      cast: { Ilse: { hidden: { mood: { value: HELD.mood, evidence: "never written" } } } },
      absent: [],
    });
    expect(entry(loose.state(), "Ilse")?.hidden).toEqual({ injuries: HELD.injuries });
    expect(loose.state().cast.corrections).toEqual({});
  });

  it("know a hidden field's rewrite by the entry it was applied to, not by the answer's names", async () => {
    // A full-name entry rewritten under her first name, before the same answer adds someone who
    // shares it: read again afterwards, the first name would mean no one.
    const chat = castChat();
    await chat.say("Hi");
    const mood = { value: "furious behind the smile", evidence: "reply 1" };
    await chat.answer({
      cast: {
        "Ilse Brandt": { gender: "female", state: { mood: "smiling" }, hidden: { mood } },
      },
      absent: [],
    });
    chat.state().endCastHidden(uuid(100), "mood");
    await chat.say("Next");
    await chat.answer({
      cast: {
        Ilse: { hidden: { mood: { ...mood, evidence: "reply 2" } } },
        "Ilse Berg": { gender: "female", state: { position: "in the doorway" } },
      },
      absent: [],
    });
    expect(names(chat.state())).toEqual(["Ilse Brandt", "Ilse Berg"]);
    expect(entry(chat.state(), "Ilse Brandt")?.hidden).toEqual({ mood: mood.value });
    expect(chat.state().cast.corrections).toEqual({});
  });

  it("end a hidden field of an entry removed while the call runs, whatever the answer says of her", async () => {
    const chat = await withHidden();
    chat.state().endCastHidden(uuid(100), "mood");
    await chat.say("Third");
    chat.state().removeCast(uuid(100));
    // The answer is not applied to a removed entry, so it wrote nothing: the ending takes the
    // field, and a restore shows her without it.
    await chat.answer({
      cast: { Ilse: { hidden: { mood: { value: "afraid", evidence: "reply 3" } } } },
      absent: [],
    });
    expect(chat.state().cast.corrections).toEqual({
      [uuid(100)]: { anchor: {}, state: {}, removed: true },
    });
    chat.state().restoreCast(uuid(100));
    expect(entry(chat.state(), "Ilse")?.hidden).toEqual({ injuries: HELD.injuries });
    expect(recordedHidden(chat.state(), uuid(100))).toEqual({ injuries: HELD.injuries });
  });

  it("keep a hidden field's ending made while a call runs, until a call built after it", async () => {
    const chat = await withHidden();
    await chat.say("Third");
    expect(chat.keeper[2]?.request.register.entries[0]?.hidden).toEqual(HELD);
    chat.state().endCastHidden(uuid(100), "mood");
    await chat.answer(quiet());
    expect(entry(chat.state(), "Ilse")?.hidden).toEqual({ injuries: HELD.injuries });
    expect(chat.state().cast.corrections[uuid(100)]?.hidden).toEqual({ mood: { version: 1 } });
    expect(recordedHidden(chat.state(), uuid(100))).toEqual(HELD);
    await chat.say("Fourth");
    expect(chat.keeper[3]?.request.register.entries[0]?.hidden).toEqual({
      injuries: HELD.injuries,
    });
    await chat.answer(quiet({ outfit: "robe" }));
    expect(entry(chat.state(), "Ilse")?.hidden).toEqual({ injuries: HELD.injuries });
    expect(chat.state().cast.corrections).toEqual({});
  });

  it("tell the keeper which anchor fields the owner set to empty", async () => {
    const chat = await withIlse();
    expect(chat.keeper[0]?.request).not.toHaveProperty("cleared");
    chat.state().correctCast(uuid(100), { anchor: { hair: "", fetishes: "", eyes: "green" } });
    await chat.say("Next");
    expect(chat.keeper[1]?.request.cleared).toEqual({ [uuid(100)]: ["hair", "fetishes"] });
    expect(chat.keeper[1]?.request.register.entries[0]?.anchor).toMatchObject({
      hair: "",
      eyes: "green",
    });
    await chat.answer(quiet());
    // A field filled in again, or taken back, is asked for as before; a removed entry is not sent.
    chat.state().correctCast(uuid(100), { anchor: { hair: "black" } });
    chat.state().revertCast(uuid(100), "fetishes");
    await chat.say("Third");
    expect(chat.keeper[2]?.request).not.toHaveProperty("cleared");
    await chat.answer(quiet());
    chat.state().correctCast(uuid(100), { anchor: { skin: "" } });
    chat.state().removeCast(uuid(100));
    await chat.say("Fourth");
    expect(chat.keeper[3]?.request).not.toHaveProperty("cleared");
  });

  it("remove an entry from requests and the keeper's base; a re-mention does not add it again, and restore brings it back", async () => {
    const chat = castChat();
    await chat.say("Hi");
    await chat.answer({
      cast: {
        "Ilse Brandt": { gender: "female", state: { position: "by the door" } },
        Mara: { gender: "female" },
      },
      absent: [],
    });
    chat.state().removeCast(uuid(100));
    expect(names(chat.state())).toEqual(["Mara"]);
    await chat.state().requestPreview();
    expect(chat.previews.at(-1)?.cast?.entries.map((e) => e.anchor.name)).toEqual(["Mara"]);
    await chat.say("Next");
    expect(chat.generated[1]?.cast?.entries.map((e) => e.anchor.name)).toEqual(["Mara"]);
    expect(chat.keeper[1]?.request.register.entries.map((e) => e.anchor.name)).toEqual(["Mara"]);
    await chat.answer({ cast: { Ilse: { state: { outfit: "coat" } } }, absent: [] });
    expect(names(chat.state())).toEqual(["Mara"]);
    const snapshot = chat.state().cast.snapshots[shownId(chat.state(), 1) ?? ""];
    expect(snapshot?.register.entries.filter((e) => e.anchor.name.startsWith("Ilse"))).toHaveLength(
      1,
    );
    chat.state().restoreCast(uuid(100));
    expect(names(chat.state())).toEqual(["Ilse Brandt", "Mara"]);
    expect(entry(chat.state(), "Ilse Brandt")?.state.present).toBe(true);
  });
});

describe("cast sheet", () => {
  it.each(["before", "after"])(
    "keeps a removed person out of alternates when the sheet arrives %s the keeper",
    async (when) => {
      const chat = castChat(async () => undefined);
      await chat.say("Ava Lind joins us.");
      if (when === "before") await chat.sheet([SHEET_ENTRY]);
      await chat.answer(upsert("Ava Lind"));
      if (when === "after") await chat.sheet([SHEET_ENTRY]);
      const ava = discoveredRegister(chat.state()).entries[0];
      expect(ava?.anchor.name).toBe("Ava Lind");
      chat.state().removeCast(ava?.id ?? "");
      await chat.state().swipe(1);
      await tick();
      expect(chat.generated).toHaveLength(2);
      expect(chat.generated[1]?.cast?.entries ?? []).toEqual([]);
      expect(chat.keeper[1]?.request.register.entries).toEqual([]);
      await chat.answer(upsert("Ava Lind"));
      expect(names(chat.state())).toEqual([]);
    },
  );

  it("seeds a changed greeting while the previous greeting's keeper is running", async () => {
    const chat = castChat(async () => undefined);
    chat.state().setGreetings(["Hello", "Other hello"]);
    await chat.sheet([SHEET_ENTRY]);
    chat.state().pickGreeting(1);
    await tick();
    expect(chat.keeper[0]?.signal.aborted).toBe(true);
    expect(chat.keeper[1]?.request.turns.at(-1)?.content).toBe("Other hello");
    await chat.answer(upsert("Wrong"), 0);
    await chat.answer(upsert("Chosen"), 1);
    expect(names(chat.state())).toEqual(["Ava Lind", "Chosen"]);
    expect(stale(chat.state())).toBe(false);
  });
  it("landing after a send overlays the register without a seed; the next call names its fingerprint", async () => {
    const chat = castChat();
    chat.state().setGreetings(["Hello"]);
    await chat.say("Hi");
    expect(chat.keeper[0]?.request.sheetFingerprint).toBeNull();
    await chat.sheet([SHEET_ENTRY]);
    expect(chat.keeper).toHaveLength(1);
    // The overlay applies at once, while the keeper call runs.
    expect(names(chat.state())).toEqual(["Ava Lind"]);
    await chat.answer(upsert("Ilse"));
    expect(names(chat.state())).toEqual(["Ilse", "Ava Lind"]);
    await chat.say("Next");
    expect(chat.generated[1]?.cast?.entries.map((e) => e.anchor.name)).toEqual([
      "Ilse",
      "Ava Lind",
    ]);
    expect(chat.keeper[1]?.request.sheetFingerprint).toBe(FINGERPRINT);
  });

  it("landing while the first reply streams still seeds the card's greeting, and the reply is read over it", async () => {
    const streamed = deferred<void>();
    const chat = castChat(undefined, () =>
      (async function* () {
        yield { text: "reply" };
        await streamed.promise;
      })(),
    );
    chat.state().setGreetings(["Hello"]);
    const sending = chat.say("Hi");
    await tick();
    expect(chat.keeper).toHaveLength(0);
    await chat.sheet([SHEET_ENTRY]);
    expect(chat.keeper).toHaveLength(1);
    expect(chat.keeper[0]?.request).toMatchObject({
      mode: "seed",
      greeting: { at: 0, sheetRevision: 0 },
      turns: [{ role: "assistant", content: "Hello" }],
    });
    // The reply may end first: its own call waits for the greeting's and starts from it.
    streamed.resolve();
    await sending;
    await tick();
    expect(chat.keeper).toHaveLength(1);
    await chat.answer(upsert("Ilse"));
    expect(chat.keeper).toHaveLength(2);
    expect(chat.keeper[1]?.request.mode).toBe("update");
    expect(chat.keeper[1]?.request.turns.map((turn) => turn.content)).toEqual(["Hi", "reply"]);
    expect(chat.keeper[1]?.request.register.entries.map((e) => e.anchor.name)).toContain("Ilse");
  });

  it("landing while a reply streams leaves the memory's opening to be read with that reply", async () => {
    const streamed = deferred<void>();
    const chat = castChat(undefined, () =>
      (async function* () {
        yield { text: "reply" };
        await streamed.promise;
      })(),
    );
    chat.state().setGreetingChoices(() => [{ content: "You are back.", key: "memory" }]);
    const sending = chat.say("Hi");
    await tick();
    await chat.sheet([SHEET_ENTRY]);
    expect(chat.keeper).toHaveLength(0);
    streamed.resolve();
    await sending;
    await tick();
    expect(chat.keeper.map(({ request }) => request.turns.length)).toEqual([3]);
  });

  it("is dropped after Clear or a character change, and a failed one names no fingerprint", async () => {
    const chat = castChat();
    chat.state().setGreetings(["Hello"]);
    chat.state().clear();
    expect(chat.sheets[0]?.signal.aborted).toBe(true);
    await chat.sheet([SHEET_ENTRY], 0);
    expect(chat.state().cast.sheet).toBeNull();

    chat.state().setGreetings(["Hello"]);
    chat.selection.characterId = OTHER_CHARACTER;
    await chat.sheet([SHEET_ENTRY], 1);
    expect(chat.state().cast.sheet).toBeNull();

    chat.selection.characterId = CHARACTER;
    chat.state().clear();
    chat.state().setGreetings(["Hello"]);
    chat.sheets.at(-1)?.settle({ ok: false, reason: "cast_failed" });
    await tick();
    expect(chat.state().cast.sheetStatus).toBe("failed");
    await chat.say("Hi");
    expect(chat.keeper.at(-1)?.request.sheetFingerprint).toBeNull();
  });
});

describe("cast sheet and the chat's character", () => {
  it("is asked for when a chat starts with a character without greetings; the first reply is read", async () => {
    const chat = castChat();
    chat.state().setGreetings([]);
    expect(chat.sheets.map((sheet) => sheet.characterId)).toEqual([CHARACTER]);
    await chat.sheet([SHEET_ENTRY]);
    expect(chat.keeper).toHaveLength(0);
    await chat.say("Hi");
    expect(chat.generated[0]?.cast?.entries.map((e) => e.anchor.name)).toEqual(["Ava Lind"]);
    expect(chat.keeper[0]?.request).toMatchObject({
      mode: "update",
      sheetFingerprint: FINGERPRINT,
    });
  });

  it("follows a character changed in a chat under way", async () => {
    const chat = castChat();
    chat.state().setGreetings([]);
    await chat.sheet([SHEET_ENTRY]);
    await chat.say("Hi");
    await chat.answer(upsert("Ilse"));
    chat.selection.characterId = OTHER_CHARACTER;
    await chat.say("Next");
    expect(chat.sheets.map((sheet) => sheet.characterId)).toEqual([CHARACTER, OTHER_CHARACTER]);
    expect(chat.generated[1]?.cast?.entries.map((e) => e.anchor.name)).toEqual([
      "Ava Lind",
      "Ilse",
    ]);
    expect(chat.keeper[1]?.request).toMatchObject({
      characterId: OTHER_CHARACTER,
      sheetFingerprint: null,
    });
    expect(chat.state().cast).toMatchObject({ sheet: null, sheetStatus: "loading" });
    const other = {
      ...SHEET_ENTRY,
      id: uuid(2),
      anchor: { ...SHEET_ENTRY.anchor, name: "Noor Haddad" },
    };
    await chat.sheet([other]);
    expect(names(chat.state())).toEqual(["Ava Lind", "Ilse", "Noor Haddad"]);
  });
});

describe("cast people in a scene", () => {
  it("go with the scene as they were at the press, its retry included", async () => {
    const chat = castChat();
    await chat.say("Hi");
    await chat.answer(upsert("Ilse", { outfit: "red dress" }));
    chat.state().pictureScene();
    await tick();
    expect(chat.scenes[0]?.source).toContain("<people>");
    expect(chat.scenes[0]?.source).toContain("red dress");
    chat.state().correctCast(uuid(100), { state: { outfit: "grey coat" } });
    chat.state().retryScene(chat.state().scenes[0]?.id ?? "");
    await tick();
    expect(chat.scenes[1]?.source).toBe(chat.scenes[0]?.source);
  });
});

describe("cast fixes", () => {
  it("keep the ids a Continue's reply gave, with their corrections and removal", async () => {
    const chat = castChat();
    await chat.say("Hi");
    await chat.answer({
      cast: { Noor: { gender: "female", anchor: { age: "30" } }, Wren: { gender: "female" } },
      absent: [],
    });
    chat.state().correctCast(uuid(100), { anchor: { hair: "silver" } });
    chat.state().removeCast(uuid(101));
    await chat.state().continueReply();
    await tick();
    await chat.answer({ cast: { Noor: { state: { mood: "calm" } }, Wren: {} }, absent: [] });
    expect(currentRegister(chat.state()).entries.map((e) => [e.id, e.anchor.name])).toEqual([
      [uuid(100), "Noor"],
    ]);
    expect(entry(chat.state(), "Noor")?.anchor.hair).toBe("silver");
    expect(entry(chat.state(), "Noor")?.state.mood).toBe("calm");
  });

  it("keep the ids an edited newest reply gave when it is read again", async () => {
    const chat = castChat();
    await chat.say("Hi");
    await chat.answer(upsert("Noor"));
    chat.state().correctCast(uuid(100), { anchor: { hair: "silver" } });
    chat.state().edit(replyMessage(chat.state(), 0)?.id ?? "", "edited");
    expect(stale(chat.state())).toBe(true);
    chat.state().retryCast();
    await chat.answer(upsert("Noor", { mood: "calm" }));
    expect(currentRegister(chat.state()).entries.map((e) => e.id)).toEqual([uuid(100)]);
    expect(entry(chat.state(), "Noor")?.anchor.hair).toBe("silver");
  });

  it("leave a state correction reverted while the call ran out of its snapshot", async () => {
    const chat = castChat();
    await chat.say("Hi");
    await chat.answer(upsert("Ilse", { outfit: "red dress" }));
    chat.state().correctCast(uuid(100), { state: { outfit: "grey coat" } });
    await chat.say("Next");
    expect(chat.keeper[1]?.request.register.entries[0]?.state.outfit).toBe("grey coat");
    chat.state().revertCast(uuid(100), "outfit");
    await chat.answer({ cast: { Ilse: { state: { mood: "calm" } } }, absent: [] });
    expect(entry(chat.state(), "Ilse")?.state).toMatchObject({ outfit: "red dress", mood: "calm" });
  });

  it("cut a correction to the register's bounds, so the next request stays valid", async () => {
    const chat = castChat();
    await chat.say("Hi");
    await chat.answer(upsert("Ilse"));
    chat.state().correctCast(uuid(100), {
      anchor: { hair: "long ".repeat(100) },
      state: { outfit: "x".repeat(CAST_LIMITS.field + 50) },
    });
    chat.state().correctCast(uuid(100), { anchor: { name: " " } });
    expect(castRegisterSchema.safeParse(currentRegister(chat.state())).success).toBe(true);
    expect(entry(chat.state(), "Ilse")?.anchor.hair.length).toBeLessThanOrEqual(CAST_LIMITS.field);
  });

  it("acknowledge no sheet read from the card as it was", async () => {
    const chat = castChat();
    chat.state().setGreetings(["Hello"]);
    await chat.sheet([SHEET_ENTRY], -1, false);
    expect(chat.state().cast).toMatchObject({ sheet: null, sheetStatus: "failed" });
    expect(chat.keeper).toHaveLength(0);
  });

  it("let a Continue stopped after adding text read stale, for the next call to catch up", async () => {
    const chat = castChat();
    await chat.say("Hi");
    await chat.answer(upsert("Ilse"));
    chat.script.push("stop");
    await chat.state().continueReply();
    await tick();
    expect(chat.keeper).toHaveLength(1);
    expect(stale(chat.state())).toBe(true);
    await chat.say("Next");
    expect(chat.keeper[1]?.request.turns.map((turn) => turn.content)).toEqual([
      "Hi",
      "reply 1 reply 2",
      "Next",
      "reply 3",
    ]);
  });

  it("schedule a preview when a snapshot or a sheet lands and on every correction", async () => {
    const chat = castChat();
    chat.state().setGreetings([]);
    await chat.say("Hi");
    const scheduled = vi.fn();
    chat.store.setState({ schedulePreview: scheduled });
    const schedules = async (act: () => unknown) => {
      scheduled.mockClear();
      await act();
      return scheduled.mock.calls.length > 0;
    };
    expect(await schedules(() => chat.sheet([SHEET_ENTRY]))).toBe(true);
    expect(await schedules(() => chat.answer(upsert("Ilse")))).toBe(true);
    const correct = () => chat.state().correctCast(uuid(100), { anchor: { hair: "red" } });
    expect(await schedules(correct)).toBe(true);
    expect(await schedules(() => chat.state().revertCast(uuid(100), "hair"))).toBe(true);
    expect(await schedules(() => chat.state().removeCast(uuid(100)))).toBe(true);
    expect(await schedules(() => chat.state().restoreCast(uuid(100)))).toBe(true);
  });
});

describe("identities across a catch-up", () => {
  /** Noor and Wren introduced by the newest reply; Noor corrected, Wren removed. */
  async function introduced() {
    const chat = castChat();
    await chat.say("Hi");
    await chat.answer({
      cast: {
        Noor: { gender: "female", state: { outfit: "red dress" } },
        Wren: { gender: "female" },
      },
      absent: [],
    });
    chat.state().correctCast(uuid(100), { anchor: { hair: "silver" } });
    chat.state().removeCast(uuid(101));
    return chat;
  }
  const catchUp = { cast: { Noor: { state: { mood: "calm" } }, Wren: {} }, absent: [] };
  const expectKept = (chat: ReturnType<typeof castChat>) => {
    const snapshot = chat.state().cast.snapshots[shownId(chat.state(), 1) ?? ""];
    expect(snapshot?.register.entries.map((e) => e.id)).toEqual([uuid(100), uuid(101)]);
    expect(currentRegister(chat.state()).entries.map((e) => e.id)).toEqual([uuid(100)]);
    expect(entry(chat.state(), "Noor")?.anchor.hair).toBe("silver");
    expect(entry(chat.state(), "Noor")?.state.mood).toBe("calm");
  };

  it("survive an edit of the newest reply and the next message", async () => {
    const chat = await introduced();
    chat.state().edit(replyMessage(chat.state(), 0)?.id ?? "", "Noor and Wren, edited");
    await chat.say("Next");
    expect(chat.keeper[1]?.request.turns).toHaveLength(4);
    await chat.answer(catchUp);
    expectKept(chat);
  });

  it("survive a Continue stopped after adding text and the next message", async () => {
    const chat = await introduced();
    chat.script.push("stop");
    await chat.state().continueReply();
    await tick();
    await chat.say("Next");
    expect(chat.keeper[1]?.request.turns).toHaveLength(4);
    await chat.answer(catchUp);
    expectKept(chat);
  });

  it("survive an edit, a deletion of that reply and its Undo", async () => {
    const chat = await introduced();
    const reply = replyMessage(chat.state(), 0)?.id ?? "";
    chat.state().edit(reply, "Noor and Wren, edited");
    chat.state().remove(reply);
    chat.state().undoDelete();
    expect(stale(chat.state())).toBe(true);
    await chat.say("Next");
    await chat.answer(catchUp);
    expectKept(chat);
  });

  it("keep a state correction on an entry the re-read reply introduced", async () => {
    const chat = await introduced();
    chat.state().correctCast(uuid(100), { state: { outfit: "grey coat" } });
    chat.state().edit(replyMessage(chat.state(), 0)?.id ?? "", "Noor and Wren, edited");
    await chat.say("Next");
    expect(chat.keeper[1]?.request.register.entries[0]).toMatchObject({
      id: uuid(100),
      anchor: { hair: "silver" },
      state: { present: false, outfit: "grey coat", injuries: "" },
    });
    await chat.answer(catchUp);
    expect(entry(chat.state(), "Noor")?.state).toMatchObject({ outfit: "grey coat", mood: "calm" });
  });

  it("lets the catch-up supersede the corrected field it sent", async () => {
    const chat = await introduced();
    chat.state().correctCast(uuid(100), { state: { outfit: "grey coat" } });
    chat.state().edit(replyMessage(chat.state(), 0)?.id ?? "", "Noor and Wren, edited");
    await chat.say("Next");
    expect(chat.keeper[1]?.request.register.entries[0]?.state.outfit).toBe("grey coat");
    await chat.answer({ cast: { Noor: { state: { outfit: "towel" } } }, absent: [] });
    const snapshot = () => chat.state().cast.snapshots[shownId(chat.state(), 1) ?? ""];
    expect(snapshot()?.register.entries[0]).toMatchObject({
      id: uuid(100),
      state: { outfit: "towel" },
    });
    expect(entry(chat.state(), "Noor")?.state.outfit).toBe("towel");
    expect(chat.state().cast.corrections[uuid(100)]?.state).toEqual({});

    await chat.say("Third");
    expect(chat.keeper[2]?.request.register.entries[0]?.state.outfit).toBe("towel");
    await chat.answer({ cast: { Noor: { state: { outfit: "nothing" } } }, absent: [] });
    expect(chat.state().cast.corrections[uuid(100)]?.state).toEqual({});
    expect(entry(chat.state(), "Noor")?.state.outfit).toBe("nothing");
  });
});

describe("the chat's identity index", () => {
  /** Noor and Wren introduced by the newest reply; Noor corrected, Wren removed. */
  async function introduced() {
    const chat = castChat();
    await chat.say("Hi");
    await chat.answer({
      cast: { Noor: { gender: "female" }, Wren: { gender: "female" } },
      absent: [],
    });
    chat.state().correctCast(uuid(100), { anchor: { hair: "silver" } });
    chat.state().removeCast(uuid(101));
    return chat;
  }
  const ids = (chat: ReturnType<typeof castChat>) =>
    Object.values(chat.state().cast.snapshots).flatMap((snapshot) =>
      snapshot.register.entries.map((e) => e.id),
    );

  it("keeps a removed person removed after a catch-up that left her out", async () => {
    const chat = await introduced();
    chat.script.push("stop");
    await chat.state().continueReply();
    await tick();
    await chat.say("Next");
    await chat.answer({ cast: { Noor: { state: { mood: "calm" } } }, absent: [] });
    await chat.say("Third");
    await chat.answer({ cast: { Wren: { state: { mood: "back" } } }, absent: [] });
    expect(names(chat.state())).toEqual(["Noor"]);
    expect(new Set(ids(chat))).toEqual(new Set([uuid(100), uuid(101)]));
    expect(entry(chat.state(), "Noor")?.anchor.hair).toBe("silver");
  });

  it("keeps a person's id after the reply that caught her up is deleted", async () => {
    const chat = await introduced();
    chat.state().edit(replyMessage(chat.state(), 0)?.id ?? "", "Noor, edited");
    await chat.say("Next");
    await chat.answer({ cast: { Noor: { state: { mood: "calm" } } }, absent: [] });
    // The catch-up's reply goes; the edited one has no snapshot either now.
    chat.state().removeFrom(chat.state().messages[2]?.id ?? "");
    expect(Object.keys(chat.state().cast.snapshots)).toEqual([]);
    await chat.say("Again");
    await chat.answer({ cast: { Noor: { state: { mood: "warm" } } }, absent: [] });
    expect(currentRegister(chat.state()).entries.map((e) => e.id)).toEqual([uuid(100)]);
    expect(entry(chat.state(), "Noor")?.anchor.hair).toBe("silver");
  });

  it("forgets every identity on Clear", async () => {
    const chat = await introduced();
    chat.state().clear();
    await chat.say("Hi");
    await chat.answer({ cast: { Noor: { gender: "female" } }, absent: [] });
    expect(currentRegister(chat.state()).entries.map((e) => e.id)).toEqual([uuid(102)]);
  });
});

describe("a sheet that could not be read", () => {
  it.each(["failed", "null", "identical"] as const)(
    "queues reselected B1 behind A's paid prefix until its explicit sheet reload is %s",
    async (reload) => {
      const chat = castChat();
      chat.store.setState({
        cast: {
          ...chat.state().cast,
          sheet: { fingerprint: FINGERPRINT, revision: 0, entries: [] },
        },
      });
      await chat.say("A");
      const a = shownId(chat.state(), 0) ?? "";
      await chat.refuse("prompt_too_long");
      await chat.answer(upsert("Noor", { mood: "paid prefix" }));
      const active = chat.keeper[2];
      await chat.say("B");
      const b1 = shownId(chat.state(), 1) ?? "";
      await chat.state().swipe(1);
      const b2 = shownId(chat.state(), 1) ?? "";
      await chat.state().swipe(-1);
      expect(shownId(chat.state(), 1)).toBe(b1);
      chat.sheets[0]?.settle({ ok: false, reason: "cast_failed" });
      await tick();
      chat.state().retryCast();
      chat.state().retryCast();
      await tick();
      expect(chat.sheets).toHaveLength(2);
      expect(chat.keeper).toHaveLength(3);
      expect(active?.signal.aborted).toBe(false);
      expect(chat.state().cast.snapshots).toEqual({});

      // A can finish while the new target's explicit sheet barrier is still held.
      await chat.answer({ cast: {}, absent: [] }, 2);
      expect(chat.state().cast.snapshots[a]).toBeDefined();
      expect(chat.keeper).toHaveLength(3);
      if (reload === "failed") chat.sheets[1]?.settle({ ok: false, reason: "timeout" });
      else if (reload === "null") chat.sheets[1]?.settle({ ok: true, current: true, sheet: null });
      else await chat.sheet([]);
      await tick();
      expect(chat.keeper).toHaveLength(4);
      expect(chat.keeper[3]?.request.turns.map((turn) => turn.content)).toEqual(["B", "reply 2"]);
      expect(chat.keeper[3]?.request.register.entries[0]?.state.mood).toBe("paid prefix");
      await chat.answer({ cast: {}, absent: [] });
      expect(Object.keys(chat.state().cast.snapshots)).toEqual([a, b1]);
      expect(chat.state().cast.snapshots[b2]).toBeUndefined();
      expect(chat.keeper).toHaveLength(4);
      expect(active?.signal.aborted).toBe(false);
    },
  );

  it.each(
    (["model", "effort"] as const).flatMap((context) =>
      (["failed", "null", "identical", "changed"] as const).map(
        (reload) => [context, reload] as const,
      ),
    ),
  )(
    "waits for the %s replacement's explicit sheet reload to settle as %s",
    async (context, reload) => {
      const chat = castChat();
      chat.store.setState({
        cast: {
          ...chat.state().cast,
          sheet: { fingerprint: FINGERPRINT, revision: 0, entries: [] },
        },
      });
      await chat.say("A");
      const target = shownId(chat.state(), 0) ?? "";
      chat.sheets[0]?.settle({ ok: false, reason: "cast_failed" });
      await tick();
      if (context === "model") chat.castSettings.model = "other-model";
      else chat.castSettings.reasoning = "high";
      chat.state().retryCast();
      chat.state().retryCast();
      await tick();
      expect(chat.sheets).toHaveLength(2);
      expect(chat.keeper[0]?.signal.aborted).toBe(true);
      expect(chat.keeper).toHaveLength(1);
      // Both late old-model output and repeated clicks must leave the barrier intact.
      await chat.answer(upsert("Late output"), 0);
      chat.state().retryCast();
      expect(chat.keeper).toHaveLength(1);
      chat.castSettings.model = "current-model";
      if (reload === "failed") chat.sheets[1]?.settle({ ok: false, reason: "timeout" });
      else if (reload === "null") chat.sheets[1]?.settle({ ok: true, current: true, sheet: null });
      else await chat.sheet(reload === "identical" ? [] : [SHEET_ENTRY]);
      await tick();
      expect(chat.keeper).toHaveLength(2);
      expect(chat.keeper[1]?.request).toMatchObject({
        model: "current-model",
        sheetFingerprint: reload === "null" ? null : FINGERPRINT,
        ...(context === "effort" ? { reasoning: "high" } : {}),
      });
      expect(chat.keeper[1]?.request.register.entries.map((entry) => entry.anchor.name)).toEqual(
        reload === "changed" ? ["Ava Lind"] : [],
      );
      await chat.answer(upsert("Noor"));
      expect(Object.keys(chat.state().cast.snapshots)).toEqual([target]);
      expect(names(chat.state())).not.toContain("Late output");
      expect(chat.keeper).toHaveLength(2);
    },
  );

  it.each(["pending", "active"] as const)(
    "reloads a failed sheet after a persona switch invalidates the %s keeper without a memory overlay",
    async (phase) => {
      const memory = deferred<CharacterMemory | undefined>();
      const disabled = remembered([], 1, false);
      let loads = 0;
      const chat = castChat(() =>
        phase === "pending"
          ? ++loads === 1
            ? Promise.resolve(undefined)
            : memory.promise
          : Promise.resolve(disabled),
      );
      await chat.say("First");
      const target = shownId(chat.state(), 0) ?? "";
      if (phase === "pending") {
        await chat.refuse("cast_failed");
        chat.state().retryCast();
        await tick();
        expect(loads).toBe(2);
      }
      chat.sheets[0]?.settle({ ok: false, reason: "cast_failed" });
      await tick();
      expect(chat.state().cast.memory).toBeNull();
      expect(chat.state().cast.sheetStatus).toBe("failed");
      expect(chat.keeper).toHaveLength(1);

      chat.selection.personaId = uuid(5);
      await chat.state().requestPreview();
      chat.state().retryCast();
      chat.state().retryCast();
      expect(chat.sheets).toHaveLength(2);
      expect(chat.keeper).toHaveLength(1);
      if (phase === "pending") memory.resolve(disabled);
      else {
        expect(chat.keeper[0]?.signal.aborted).toBe(true);
        await chat.answer(upsert("Old persona output"), 0);
      }
      await tick();
      expect(chat.state().cast.memory).toBeNull();
      expect(chat.state().cast.snapshots).toEqual({});
      expect(chat.keeper).toHaveLength(1);

      await chat.sheet([]);
      expect(chat.keeper).toHaveLength(2);
      expect(chat.keeper[1]?.request).toMatchObject({
        personaId: uuid(5),
        sheetFingerprint: FINGERPRINT,
        turns: [
          { role: "user", content: "First" },
          { role: "assistant", content: "reply 1" },
        ],
      });
      chat.state().retryCast();
      chat.state().retryCast();
      await tick();
      expect(chat.keeper).toHaveLength(2);
      expect(chat.keeper[1]?.signal.aborted).toBe(false);
      await chat.answer(upsert("Current persona output"));
      expect(Object.keys(chat.state().cast.snapshots)).toEqual([target]);
      expect(names(chat.state())).toEqual(["Current persona output"]);
      expect(stale(chat.state())).toBe(false);
      expect(chat.keeper).toHaveLength(2);
      expect(chat.sheets).toHaveLength(2);
    },
  );

  it("attaches a joined retry's sheet barrier while the prefix awaits notebook readiness", async () => {
    const memory = deferred<CharacterMemory | undefined>();
    let loads = 0;
    const chat = castChat(() => (++loads === 1 ? Promise.resolve(remembered([])) : memory.promise));
    await chat.say("A");
    await chat.refuse("cast_failed");
    chat.state().receiveCastMemory(CHARACTER, undefined);
    // The first click reserves A while its notebook reload holds keeper readiness.
    chat.state().retryCast();
    await tick();
    chat.sheets[0]?.settle({ ok: false, reason: "cast_failed" });
    await tick();
    chat.state().retryCast();
    chat.state().retryCast();
    expect(chat.sheets).toHaveLength(2);
    memory.resolve(undefined);
    await tick();
    expect(chat.keeper).toHaveLength(1);
    await chat.sheet([]);
    expect(chat.keeper).toHaveLength(2);
    await chat.answer({ cast: {}, absent: [] });
    expect(chat.keeper).toHaveLength(2);
  });

  it("lets a pending older prefix become ready while its queued retry waits for the sheet", async () => {
    const memory = deferred<CharacterMemory | undefined>();
    const completion = deferred<void>();
    let loads = 0;
    let replies = 0;
    const chat = castChat(
      () => (++loads === 1 ? Promise.resolve(remembered([])) : memory.promise),
      async function* () {
        replies += 1;
        yield { text: `reply ${replies}` };
        if (replies === 2) await completion.promise;
      },
    );
    await chat.say("A");
    await chat.refuse("cast_failed");
    const sending = chat.say("B");
    await tick();
    chat.state().receiveCastMemory(CHARACTER, undefined);
    chat.state().retryCast();
    completion.resolve();
    await sending;
    chat.sheets[0]?.settle({ ok: false, reason: "cast_failed" });
    await tick();
    chat.state().retryCast();
    chat.state().retryCast();
    expect(chat.sheets).toHaveLength(2);
    memory.resolve(undefined);
    await tick();
    expect(chat.keeper).toHaveLength(2);
    expect(chat.keeper[1]?.request.turns.map((turn) => turn.content)).toEqual(["A", "reply 1"]);
    await chat.answer(upsert("Noor"));
    expect(chat.keeper).toHaveLength(2);
    await chat.sheet([]);
    expect(chat.keeper).toHaveLength(3);
    expect(chat.keeper[2]?.request.turns.map((turn) => turn.content)).toEqual(["B", "reply 2"]);
    expect(chat.keeper[2]?.request.register.entries.map((entry) => entry.anchor.name)).toEqual([
      "Noor",
    ]);
    await chat.answer({ cast: {}, absent: [] });
    expect(chat.keeper).toHaveLength(3);
  });

  it("drops a joined invalid-context replacement if its source changes during the explicit sheet wait", async () => {
    const chat = castChat();
    await chat.say("A");
    chat.sheets[0]?.settle({ ok: false, reason: "cast_failed" });
    await tick();
    chat.castSettings.model = "other-model";
    chat.state().retryCast();
    await tick();
    expect(chat.keeper).toHaveLength(1);
    chat.state().edit(chat.state().messages[0]?.id ?? "", "Changed A");
    await chat.sheet([SHEET_ENTRY]);
    await chat.answer(upsert("Late output"), 0);
    expect(chat.keeper).toHaveLength(1);
    expect(chat.state().cast.snapshots).toEqual({});
    expect(chat.state().cast.activeCall).toBeNull();
    expect(names(chat.state())).not.toContain("Late output");
  });

  it.each([
    [null, "failed"],
    [null, "null"],
    [null, "changed entries"],
    ["sheet", "failed"],
    ["sheet", "identical"],
    ["sheet", "changed entries"],
    ["sheet", "changed fingerprint"],
  ] as const)(
    "joins the first keeper's paid prefix with prior %s and reload %s",
    async (prior, reload) => {
      const chat = castChat();
      if (prior !== null)
        chat.store.setState({
          cast: {
            ...chat.state().cast,
            sheet: { fingerprint: FINGERPRINT, revision: 0, entries: [SHEET_ENTRY] },
          },
        });
      await chat.say("Noor arrives");
      const target = shownId(chat.state(), 0) ?? "";
      await chat.refuse("prompt_too_long");
      expect(chat.keeper[1]?.request.turns).toHaveLength(1);
      await chat.answer(upsert("Noor", { mood: "private prefix" }));
      expect(chat.keeper).toHaveLength(3);
      const pending = chat.keeper[2];
      const acknowledged = chat.state().cast.sheet;
      const before = names(chat.state());
      expect(before).not.toContain("Noor");
      chat.sheets[0]?.settle({ ok: false, reason: "cast_failed" });
      await tick();
      chat.state().retryCast();
      chat.state().retryCast();
      await tick();
      expect(chat.sheets).toHaveLength(2);
      expect(chat.keeper).toHaveLength(3);
      expect(pending?.signal.aborted).toBe(false);
      expect(chat.state().cast.sheet).toBe(acknowledged);
      expect(chat.state().cast.snapshots[target]).toBeUndefined();
      if (reload === "failed") chat.sheets[1]?.settle({ ok: false, reason: "timeout" });
      else if (reload === "null") chat.sheets[1]?.settle({ ok: true, current: true, sheet: null });
      else {
        chat.sheets[1]?.settle({
          ok: true,
          current: true,
          sheet: {
            characterId: CHARACTER,
            fingerprint: reload === "changed fingerprint" ? "a".repeat(64) : FINGERPRINT,
            entries: [
              {
                ...SHEET_ENTRY,
                anchor: {
                  ...SHEET_ENTRY.anchor,
                  hair: reload === "changed entries" ? "silver" : SHEET_ENTRY.anchor.hair,
                },
              },
            ],
            revision: 5,
            updatedAt: 5,
          },
        });
      }
      await tick();
      if (reload.startsWith("changed")) {
        expect(pending?.signal.aborted).toBe(true);
        expect(chat.keeper).toHaveLength(4);
        expect(chat.keeper[3]?.request.turns.map((turn) => turn.content)).toEqual([
          "Noor arrives",
          "reply 1",
        ]);
        expect(
          chat.keeper[3]?.request.register.entries.map((entry) => entry.anchor.name),
        ).not.toContain("Noor");
        chat.state().retryCast();
        await chat.answer(upsert("Late output"), 2);
        expect(chat.state().cast.snapshots[target]).toBeUndefined();
        await chat.answer(upsert("Noor", { mood: "current canon" }));
        expect(chat.keeper).toHaveLength(4);
        expect(entry(chat.state(), "Noor")?.state.mood).toBe("current canon");
        expect(names(chat.state())).not.toContain("Late output");
      } else {
        expect(pending?.signal.aborted).toBe(false);
        expect(chat.keeper).toHaveLength(3);
        expect(chat.state().cast.sheet).toBe(acknowledged);
        await chat.answer({ cast: {}, absent: [] });
        expect(chat.keeper).toHaveLength(3);
        expect(entry(chat.state(), "Noor")?.state.mood).toBe("private prefix");
      }
      expect(chat.state().cast.snapshots[target]).toBeDefined();
    },
  );

  it.each(["failed", "null", "changed"] as const)(
    "leaves the active first single keeper running while its sheet reload is %s",
    async (reload) => {
      const chat = castChat();
      await chat.say("First");
      chat.sheets[0]?.settle({ ok: false, reason: "cast_failed" });
      await tick();
      chat.state().retryCast();
      chat.state().retryCast();
      expect(chat.sheets).toHaveLength(2);
      expect(chat.keeper).toHaveLength(1);
      expect(chat.keeper[0]?.signal.aborted).toBe(false);
      if (reload === "failed") chat.sheets[1]?.settle({ ok: false, reason: "timeout" });
      else if (reload === "null") chat.sheets[1]?.settle({ ok: true, current: true, sheet: null });
      else await chat.sheet([SHEET_ENTRY]);
      await tick();
      expect(chat.keeper[0]?.signal.aborted).toBe(false);
      await chat.answer(upsert("Noor"));
      expect(chat.keeper).toHaveLength(1);
      expect(names(chat.state())).toEqual(reload === "changed" ? ["Noor", "Ava Lind"] : ["Noor"]);
    },
  );

  it.each([
    "length",
    "content-filter",
    "stopped",
    "empty failed",
    "streaming",
    "Continue",
  ] as const)("does not redo covered B when failed C1 is hidden by %s", async (ending) => {
    const finish = deferred<void>();
    let count = 0;
    const chat = castChat(undefined, async function* () {
      count += 1;
      if (count <= 2) {
        yield { text: `reply ${count}` };
        return;
      }
      if (ending === "empty failed") throw new Error("upstream");
      yield {
        text: "unfinished",
        ...(["length", "content-filter"].includes(ending)
          ? { finishReason: ending as "length" | "content-filter" }
          : {}),
      };
      if (ending === "stopped") chat.state().stop();
      if (ending === "streaming" || ending === "Continue") {
        await finish.promise;
        throw new Error("upstream");
      }
    });
    await chat.say("B");
    await chat.answer(upsert("Noor"));
    const target = shownId(chat.state(), 0) ?? "";
    const snapshot = chat.state().cast.snapshots[target];
    await chat.say("C1");
    const failedReply = shownId(chat.state(), 1);
    await chat.refuse("upstream_busy");
    const sending = ending === "Continue" ? chat.state().continueReply() : chat.state().swipe(1);
    await tick();
    const failure = { status: "failed", failure: "upstream_busy", failures: 1 };
    expect(chat.state().cast).toMatchObject(failure);
    chat.state().retryCast();
    chat.state().retryCast();
    await tick();
    expect(chat.keeper).toHaveLength(2);
    expect(chat.state().cast.snapshots[target]).toBe(snapshot);
    expect(names(chat.state())).toEqual(["Noor"]);
    expect(chat.state().cast).toMatchObject(failure);
    chat.sheets[0]?.settle({ ok: false, reason: "cast_failed" });
    await tick();
    chat.state().retryCast();
    chat.state().retryCast();
    expect(chat.sheets).toHaveLength(2);
    expect(chat.keeper).toHaveLength(2);
    chat.sheets[1]?.settle({ ok: true, current: true, sheet: null });
    await tick();
    expect(chat.keeper).toHaveLength(2);
    expect(chat.state().cast.snapshots[target]).toBe(snapshot);
    expect(chat.state().cast).toMatchObject(failure);
    finish.resolve();
    await sending;
    if (ending !== "Continue") {
      await chat.state().swipe(-1);
      expect(shownId(chat.state(), 1)).toBe(failedReply);
      expect(chat.state().cast).toMatchObject(failure);
      chat.state().retryCast();
      await tick();
      expect(chat.keeper).toHaveLength(3);
      expect(chat.keeper[2]?.request.turns.map((turn) => turn.content)).toEqual(["C1", "reply 2"]);
    }
    expect(chat.state().cast.snapshots[target]).toBe(snapshot);
  });

  it.each(["loaded", "failed"] as const)(
    "recovers idle stale B behind empty C with one Try again when the sheet %s",
    async (outcome) => {
      const chat = castChat();
      await chat.say("B source");
      const target = shownId(chat.state(), 0) ?? "";
      chat.script.push("fail");
      await chat.say("Empty C");
      // Invalidate the first, still-uncommitted keeper without creating a failed checkpoint.
      chat.state().edit(chat.state().messages[0]?.id ?? "", "Edited B source");
      chat.sheets[0]?.settle({ ok: false, reason: "cast_failed" });
      await tick();
      expect(chat.state().cast).toMatchObject({
        status: "idle",
        sheetStatus: "failed",
        snapshots: {},
      });
      expect(stale(chat.state())).toBe(true);
      chat.state().retryCast();
      chat.state().retryCast();
      await tick();
      expect(chat.sheets).toHaveLength(2);
      expect(chat.keeper).toHaveLength(1);
      if (outcome === "loaded") await chat.sheet([SHEET_ENTRY]);
      else {
        chat.sheets[1]?.settle({ ok: false, reason: "cast_failed" });
        await tick();
      }
      expect(chat.keeper).toHaveLength(2);
      expect(chat.keeper[1]?.request.turns.map((turn) => turn.content)).toEqual([
        "Edited B source",
        "reply 1",
      ]);
      expect(chat.keeper[1]?.request.sheetFingerprint).toBe(
        outcome === "loaded" ? FINGERPRINT : null,
      );
      expect(chat.keeper[1]?.request.register.entries.map((person) => person.anchor.name)).toEqual(
        outcome === "loaded" ? ["Ava Lind"] : [],
      );
      const generation = chat
        .state()
        .usage.calls.find((call) => call.purpose === "narration")?.generation;
      expect(
        chat.state().usage.running.find((call) => call.purpose === "cast.update")?.generation,
      ).toBe(generation);
      await chat.answer(upsert("Late output"), 0);
      await chat.answer({ cast: {}, absent: [] });
      await tick();
      expect(chat.state().cast.snapshots[target]).toBeDefined();
      expect(stale(chat.state())).toBe(false);
      expect(chat.sheets).toHaveLength(2);
      expect(chat.keeper).toHaveLength(2);
      expect(names(chat.state())).not.toContain("Late output");
    },
  );

  it("reloads a failed sheet without redoing current B behind empty failed C", async () => {
    const chat = castChat();
    await chat.say("B");
    await chat.answer(upsert("Noor"));
    const target = shownId(chat.state(), 0) ?? "";
    const snapshot = chat.state().cast.snapshots[target];
    chat.script.push("fail");
    await chat.say("C");
    chat.sheets[0]?.settle({ ok: false, reason: "cast_failed" });
    await tick();
    chat.state().retryCast();
    await tick();
    expect(chat.sheets).toHaveLength(2);
    expect(chat.keeper).toHaveLength(1);
    await chat.sheet([SHEET_ENTRY]);
    expect(chat.keeper).toHaveLength(1);
    expect(chat.state().cast.snapshots[target]).toEqual(snapshot);
    expect(names(chat.state())).toEqual(["Noor", "Ava Lind"]);
  });

  it.each(["Clear", "source", "deletion", "Undo", "character", "persona", "model null"] as const)(
    "rejects explicit keeper intent invalidated by %s while its sheet reload waits",
    async (fence) => {
      const chat = castChat();
      await chat.say("B");
      chat.state().edit(chat.state().messages[0]?.id ?? "", "Edited B");
      if (fence === "Undo") chat.state().remove(chat.state().messages[0]?.id ?? "");
      chat.sheets[0]?.settle({ ok: false, reason: "cast_failed" });
      await tick();
      chat.state().retryCast();
      await tick();
      expect(chat.sheets).toHaveLength(2);
      expect(chat.keeper).toHaveLength(1);
      if (fence === "Clear") chat.state().clear();
      else if (fence === "source")
        chat.state().edit(chat.state().messages[0]?.id ?? "", "Changed again");
      else if (fence === "deletion") chat.state().remove(replyMessage(chat.state(), 0)?.id ?? "");
      else if (fence === "Undo") chat.state().undoDelete();
      else if (fence === "character") chat.selection.characterId = OTHER_CHARACTER;
      else if (fence === "persona") chat.selection.personaId = uuid(5);
      else chat.castSettings.model = null;
      await chat.sheet([SHEET_ENTRY]);
      await chat.answer(upsert("Late output"), 0);
      expect(chat.state().cast.snapshots).toEqual({});
      expect(chat.state().cast.activeCall).toBeNull();
      expect(chat.keeper).toHaveLength(1);
      expect(chat.sheets).toHaveLength(2);
    },
  );

  it("keeps a coalesced newer completion waiting for the explicitly reloaded sheet", async () => {
    const chat = castChat();
    await chat.say("B");
    await chat.refuse("cast_failed");
    chat.sheets[0]?.settle({ ok: false, reason: "cast_failed" });
    await tick();
    chat.state().retryCast();
    await chat.say("C");
    const target = shownId(chat.state(), 1) ?? "";
    // A notebook context handoff transfers both target and the explicit sheet barrier.
    chat.state().receiveCastMemory(CHARACTER, remembered([NPC_LINE]));
    await tick();
    expect(chat.keeper).toHaveLength(1);
    await chat.sheet([SHEET_ENTRY]);
    expect(chat.keeper).toHaveLength(2);
    expect(chat.keeper[1]?.request.sheetFingerprint).toBe(FINGERPRINT);
    expect(chat.keeper[1]?.request.turns.map((turn) => turn.content)).toEqual([
      "B",
      "reply 1",
      "C",
      "reply 2",
    ]);
    await chat.answer({ cast: {}, absent: [] });
    expect(Object.keys(chat.state().cast.snapshots)).toEqual([target]);
    expect(chat.keeper).toHaveLength(2);
  });

  it("is asked for again by the next trigger after it came back stale, and then acknowledged", async () => {
    const chat = castChat();
    chat.state().setGreetings(["Hello"]);
    await chat.sheet([SHEET_ENTRY], -1, false);
    expect(chat.state().cast.sheetStatus).toBe("failed");
    await chat.say("Hi");
    expect(chat.sheets).toHaveLength(2);
    await chat.sheet([SHEET_ENTRY]);
    expect(chat.state().cast).toMatchObject({
      sheetStatus: "idle",
      sheet: { fingerprint: FINGERPRINT },
    });
    expect(names(chat.state())).toEqual(["Ava Lind"]);
  });

  it("is read again by Try again, without a keeper call", async () => {
    const chat = castChat();
    chat.state().setGreetings([]);
    chat.sheets.at(-1)?.settle({ ok: false, reason: "cast_failed" });
    await tick();
    expect(chat.state().cast.sheetStatus).toBe("failed");
    chat.state().retryCast();
    expect(chat.sheets).toHaveLength(2);
    expect(chat.keeper).toHaveLength(0);
    await chat.sheet([SHEET_ENTRY]);
    expect(chat.state().cast.sheetStatus).toBe("idle");
  });
});

describe("what the identity index lends", () => {
  it("lends no state to an alternate whose base lacks her", async () => {
    const chat = castChat();
    await chat.say("Hi");
    await chat.answer(upsert("Noor", { outfit: "red dress", injuries: "broken arm" }));
    await chat.state().swipe(1);
    expect(chat.keeper[1]?.request.register.entries).toEqual([]);
    await chat.answer({ cast: { Noor: { state: { mood: "calm" } } }, absent: [] });
    expect(currentRegister(chat.state()).entries.map((e) => e.id)).toEqual([uuid(100)]);
    expect(entry(chat.state(), "Noor")?.state).toMatchObject({
      outfit: "",
      injuries: "",
      mood: "calm",
    });
  });

  it("bakes no correction the request did not carry: Revert shows the recorded value", async () => {
    const chat = castChat();
    await chat.say("Hi");
    await chat.answer(upsert("Noor", { outfit: "red dress" }));
    chat.state().correctCast(uuid(100), { state: { outfit: "grey coat" } });
    await chat.state().swipe(1);
    await chat.answer({ cast: { Noor: { state: { mood: "calm" } } }, absent: [] });
    expect(entry(chat.state(), "Noor")?.state.outfit).toBe("grey coat");
    chat.state().revertCast(uuid(100), "outfit");
    expect(entry(chat.state(), "Noor")?.state).toMatchObject({ outfit: "", mood: "calm" });
  });

  it("keeps one id when an alternate's base knows her by an earlier name", async () => {
    const chat = castChat();
    await chat.say("Hi");
    await chat.answer({ cast: { Ilse: { gender: "female" } }, absent: [] });
    await chat.say("Next");
    await chat.answer({ cast: { Maren: { was: "Ilse" } }, absent: [] });
    // Another alternate of the second reply: its base still has her as Ilse.
    await chat.state().swipe(1);
    await chat.answer({ cast: { Maren: {} }, absent: [] });
    expect(currentRegister(chat.state()).entries.map((e) => [e.id, e.anchor.name, e.aka])).toEqual([
      [uuid(100), "Maren", ["Ilse"]],
    ]);
    await chat.say("Third");
    await chat.answer({ cast: { Maren: { state: { mood: "calm" } } }, absent: [] });
    const ids = Object.values(chat.state().cast.snapshots).flatMap((snapshot) =>
      snapshot.register.entries.map((e) => e.id),
    );
    expect(new Set(ids)).toEqual(new Set([uuid(100)]));
  });

  it("leaves no sheet failure once no character is chosen", async () => {
    const chat = castChat();
    chat.state().setGreetings([]);
    chat.sheets.at(-1)?.settle({ ok: false, reason: "cast_failed" });
    await tick();
    expect(chat.state().cast.sheetStatus).toBe("failed");
    chat.selection.characterId = null;
    await chat.say("Hi");
    expect(chat.state().cast).toMatchObject({ sheet: null, sheetStatus: "idle" });
    expect(chat.sheets).toHaveLength(1);
  });
});

describe("development ownership", () => {
  const transition: CastChanges = {
    cast: {
      Noor: {
        developments: {
          hair: { value: "short black hair", evidence: "cut her hair short" },
          age: { value: "31", evidence: "turned 31" },
        },
        continuity: { voice: { value: "calls Rowan captain", evidence: "Captain, come home." } },
      },
    },
    absent: [],
  };
  const establish = async () => {
    const chat = castChat();
    await chat.say("First meeting");
    await chat.answer({
      cast: { Noor: { gender: "female", anchor: { age: "30", hair: "long black hair" } } },
      absent: [],
    });
    const baseline = castAnchorsText(currentRegister(chat.state()));
    await chat.say("Noor cut her hair short and turned 31. Captain, come home.");
    await chat.answer(transition);
    return { chat, baseline };
  };
  const hair = (chat: ReturnType<typeof castChat>) => {
    const found = entry(chat.state(), "Noor");
    return found === undefined ? undefined : effectiveCastAnchor(found).hair;
  };

  it("preserves baseline bytes and makes correction reset reveal recorded developments", async () => {
    const { chat, baseline } = await establish();
    expect(castAnchorsText(currentRegister(chat.state()))).toBe(baseline);
    expect(hair(chat)).toBe("short black hair");
    chat.state().correctCast(uuid(100), { anchor: { hair: "", age: "44", skin: "" } });
    expect(hair(chat)).toBe("");
    await chat.say("Noor cut her hair short and turned 31. Captain, come home.");
    await chat.answer({
      cast: { Noor: { ...transition.cast.Noor, anchor: { skin: "invented fill" } } },
      absent: [],
    });
    expect(hair(chat)).toBe("");
    chat.state().revertCast(uuid(100), "hair");
    chat.state().revertCast(uuid(100), "age");
    chat.state().revertCast(uuid(100), "skin");
    expect(hair(chat)).toBe("short black hair");
    const found = entry(chat.state(), "Noor");
    expect(found === undefined ? undefined : effectiveCastAnchor(found).age).toBe("31");
    expect(found?.anchor.skin).toBe("");
    expect(castAnchorsText(currentRegister(chat.state()))).toBe(baseline);
  });

  it("does not bake a corrected development into a call when Revert happens while it runs", async () => {
    const { chat } = await establish();
    chat.state().correctCast(uuid(100), { anchor: { hair: "silver" } });
    await chat.say("Noor cut her hair short.");
    chat.state().revertCast(uuid(100), "hair");
    await chat.answer({ cast: {}, absent: [] });
    expect(hair(chat)).toBe("short black hair");
  });

  it("restores exact developments and continuity on deletion Undo and cast-removal Undo", async () => {
    const { chat } = await establish();
    chat.state().remove(replyMessage(chat.state(), 1)?.id ?? "");
    expect(hair(chat)).toBe("long black hair");
    chat.state().undoDelete();
    expect(hair(chat)).toBe("short black hair");
    expect(entry(chat.state(), "Noor")?.continuity?.voice).toBe("calls Rowan captain");
    chat.state().removeCast(uuid(100));
    expect(entry(chat.state(), "Noor")).toBeUndefined();
    chat.state().restoreCast(uuid(100));
    expect(hair(chat)).toBe("short black hair");
  });

  for (const invalidation of ["edit", "stopped Continue", "alternate"] as const) {
    it(`recovers identity without future developments after ${invalidation}`, async () => {
      const { chat } = await establish();
      chat.state().correctCast(uuid(100), { anchor: { relationship: "owner's bond" } });
      if (invalidation === "edit") {
        chat.state().edit(replyMessage(chat.state(), 0)?.id ?? "", "Revised beginning");
        await chat.say("Next");
      } else if (invalidation === "stopped Continue") {
        // Invalidate the initial baseline too, so all-chat identity recovery is exercised.
        chat.state().edit(replyMessage(chat.state(), 0)?.id ?? "", "Revised beginning");
        chat.script.push("stop");
        await chat.state().continueReply();
        await chat.say("Next");
      } else {
        chat.state().remove(replyMessage(chat.state(), 0)?.id ?? "");
        await chat.state().swipe(1);
      }
      const sent = chat.keeper
        .at(-1)
        ?.request.register.entries.find((entry) => entry.id === uuid(100));
      expect(sent?.developments).toBeUndefined();
      expect(sent?.continuity).toBeUndefined();
      await chat.answer({ cast: { Noor: {} }, absent: [] });
      expect(entry(chat.state(), "Noor")?.id).toBe(uuid(100));
      expect(hair(chat)).toBe("long black hair");
      expect(entry(chat.state(), "Noor")?.continuity).toBeUndefined();
      expect(entry(chat.state(), "Noor")?.anchor.relationship).toBe("owner's bond");
    });
  }

  it("keeps hidden state and the knowledge list for the narrator, and hidden state from every other reader", async () => {
    const chat = castChat();
    await chat.say(
      "Noor hides the cut on her wrist under her cuff and says the ferry leaves at nine.",
    );
    await chat.answer({
      cast: {
        Noor: {
          gender: "female",
          state: { mood: "bright" },
          introduce: { evidence: "Noor hides the cut" },
          continuity: {
            knowledge: [
              { value: "knows the ferry leaves at nine", evidence: "the ferry leaves at nine" },
            ],
          },
          hidden: {
            injuries: {
              value: "cut on her wrist under her cuff",
              evidence: "hides the cut on her wrist",
            },
          },
        },
      },
      absent: [],
    });
    const register = currentRegister(chat.state());
    expect(entry(chat.state(), "Noor")?.hidden).toEqual({
      injuries: "cut on her wrist under her cuff",
    });
    const narrator = castStateText(register);
    expect(narrator).toContain(
      "Noor hidden from the player: injuries: cut on her wrist under her cuff",
    );
    expect(narrator).toContain("Noor continuity: knowledge: knows the ferry leaves at nine");
    const panel = discoveredRegister(chat.state());
    expect(panel.entries.map((item) => item.anchor.name)).toEqual(["Noor"]);
    expect(JSON.stringify(panel)).not.toContain("cut on her wrist");
    expect(castPeopleNotes(register)).not.toContain("cut on her wrist");
    const context = memoryContextAt(chat.state(), 2);
    expect(context?.[0]?.continuity?.knowledge).toEqual(["knows the ferry leaves at nine"]);
    expect(JSON.stringify(context)).not.toContain("cut on her wrist");
  });

  it("archival context uses the newest shown snapshot at/before the boundary and owner precedence", async () => {
    const { chat } = await establish();
    const atBaseline = memoryContextAt(chat.state(), 2);
    expect(atBaseline?.[0]?.anchor.hair).toBe("long black hair");
    expect(atBaseline?.[0]?.continuity).toBeUndefined();
    expect(memoryContextAt(chat.state(), 0)).toBeUndefined();
    chat.state().correctCast(uuid(100), { anchor: { hair: "owner silver" } });
    const context = memoryContextAt(chat.state(), 4);
    expect(context?.[0]?.anchor.hair).toBe("owner silver");
    expect(context?.[0]?.continuity?.voice).toBe("calls Rowan captain");
    expect(JSON.stringify(context)).not.toContain(uuid(100));
    expect(JSON.stringify(context)).not.toContain('"state"');
    chat.state().removeCast(uuid(100));
    expect(memoryContextAt(chat.state(), 4)).toBeUndefined();
  });
});

describe("a removal undone while the keeper reads", () => {
  it("applies the answer to her as named, not as a removed placeholder", async () => {
    const chat = castChat();
    await chat.say("Hi");
    await chat.answer(upsert("Noor", { outfit: "red dress" }));
    chat.state().removeCast(uuid(100));
    await chat.state().continueReply();
    await tick();
    expect(chat.keeper[1]?.request.register.entries).toEqual([]);
    chat.state().restoreCast(uuid(100));
    await chat.answer({ cast: { Noor: { state: { outfit: "coat", mood: "calm" } } }, absent: [] });
    expect(currentRegister(chat.state()).entries.map((e) => e.id)).toEqual([uuid(100)]);
    expect(entry(chat.state(), "Noor")?.state).toMatchObject({
      present: true,
      outfit: "coat",
      mood: "calm",
    });
  });
});

describe("corrected catch-up inputs", () => {
  for (const discarded of ["alternate", "deleted reply"] as const) {
    for (const invalidation of ["edit", "stopped Continue"] as const) {
      it(`recovers only the ${invalidation} snapshot, excluding a discarded ${discarded} at capacity`, async () => {
        const chat = castChat();
        await chat.say("First branch");
        await chat.answer(upsert("Discarded A"));
        if (discarded === "alternate") await chat.state().swipe(1);
        else {
          chat.state().remove(replyMessage(chat.state(), 0)?.id ?? "");
          await chat.say("Current branch");
        }
        const changes: CastChanges = { cast: {}, absent: [] };
        for (let i = 0; i < 39; i++) changes.cast[`Current ${i}`] = { gender: "female" };
        changes.cast["Current B"] = { gender: "female", state: { outfit: "old dress" } };
        await chat.answer(changes);
        const b = entry(chat.state(), "Current B");
        expect(b).toBeDefined();
        chat
          .state()
          .correctCast(b?.id ?? "", { anchor: { name: "Corrected B" }, state: { outfit: "coat" } });
        const message = replyMessage(chat.state(), 0);
        if (invalidation === "edit") {
          chat.state().edit(message?.id ?? "", "Edited once");
          chat.state().edit(message?.id ?? "", "Edited twice");
        } else {
          chat.script.push("stop");
          await chat.state().continueReply();
        }
        // Deleting an invalidated reply hides its membership; Undo restores it, not a snapshot.
        chat.state().remove(message?.id ?? "");
        chat.state().undoDelete();
        await chat.say("Next");
        const sent = chat.keeper.at(-1)?.request.register.entries ?? [];
        expect(sent).toHaveLength(40);
        expect(sent.some((entry) => entry.anchor.name === "Discarded A")).toBe(false);
        expect(sent.find((entry) => entry.id === b?.id)).toMatchObject({
          anchor: { name: "Corrected B" },
          state: { present: false, outfit: "coat" },
        });
        await chat.answer({ cast: { "Corrected B": { state: { outfit: "robe" } } }, absent: [] });
        expect(entry(chat.state(), "Corrected B")).toMatchObject({
          id: b?.id,
          state: { outfit: "robe" },
        });
        // The successful snapshot consumed the gap. Deleting it cannot revive its old candidates.
        chat.state().remove(replyMessage(chat.state(), 1)?.id ?? "");
        await chat.say("After deletion");
        expect(chat.keeper.at(-1)?.request.register.entries).toEqual([]);
      });
    }
  }

  it("plain deletion never supplies catch-up identities and Clear drops pending recovery", async () => {
    const chat = castChat();
    await chat.say("First");
    await chat.answer(upsert("Deleted A"));
    chat.state().remove(replyMessage(chat.state(), 0)?.id ?? "");
    await chat.say("Second");
    expect(chat.keeper.at(-1)?.request.register.entries).toEqual([]);
    await chat.answer(upsert("Current B"));
    chat.state().edit(replyMessage(chat.state(), 0)?.id ?? "", "Edited");
    chat.state().remove(replyMessage(chat.state(), 0)?.id ?? "");
    await chat.say("Without Undo");
    expect(chat.keeper.at(-1)?.request.register.entries).toEqual([]);
    chat.state().clear();
    await chat.say("New chat");
    expect(chat.keeper.at(-1)?.request.register.entries).toEqual([]);
  });

  for (const kind of ["edit", "stopped Continue"] as const) {
    it(`sends the corrected field after ${kind}, then accepts a keeper change to it`, async () => {
      const chat = castChat();
      await chat.say("Hi");
      await chat.answer(upsert("Noor", { outfit: "red dress", injuries: "old wound" }));
      chat.state().correctCast(uuid(100), {
        state: { outfit: "grey coat" },
        anchor: { hair: "silver", name: "Noor Haddad" },
      });
      if (kind === "edit") chat.state().edit(replyMessage(chat.state(), 0)?.id ?? "", "edited");
      else {
        chat.script.push("stop");
        await chat.state().continueReply();
      }
      await chat.say("Next");
      expect(chat.keeper[1]?.request.register.entries[0]).toMatchObject({
        id: uuid(100),
        anchor: { name: "Noor Haddad", hair: "silver" },
        state: { present: false, outfit: "grey coat", injuries: "" },
      });
      await chat.answer({ cast: { "Noor Haddad": { state: { outfit: "towel" } } }, absent: [] });
      expect(entry(chat.state(), "Noor Haddad")?.state.outfit).toBe("towel");
      expect(chat.state().cast.corrections[uuid(100)]?.state).toEqual({});
      chat.state().revertCast(uuid(100), "hair");
      expect(entry(chat.state(), "Noor Haddad")?.anchor.hair).toBe("");
    });

    it(`keeps a newer correction made during the ${kind} catch-up`, async () => {
      const chat = castChat();
      await chat.say("Hi");
      await chat.answer(upsert("Noor", { outfit: "red dress" }));
      chat.state().correctCast(uuid(100), { state: { outfit: "grey coat" } });
      if (kind === "edit") chat.state().edit(replyMessage(chat.state(), 0)?.id ?? "", "edited");
      else {
        chat.script.push("stop");
        await chat.state().continueReply();
      }
      await chat.say("Next");
      expect(chat.keeper[1]?.request.register.entries[0]?.state.outfit).toBe("grey coat");
      chat.state().correctCast(uuid(100), { state: { outfit: "blue robe" } });
      await chat.answer({ cast: { Noor: { state: { outfit: "towel" } } }, absent: [] });
      expect(entry(chat.state(), "Noor")?.state.outfit).toBe("blue robe");
      await chat.say("Third");
      expect(chat.keeper[2]?.request.register.entries[0]?.state.outfit).toBe("blue robe");
      await chat.answer({ cast: { Noor: { state: { outfit: "nothing" } } }, absent: [] });
      expect(entry(chat.state(), "Noor")?.state.outfit).toBe("nothing");
    });
  }
});

const remembered = (
  lines: string[],
  revision = 1,
  enabled = true,
  situation = "",
): CharacterMemory => ({
  state: {
    enabled,
    notebook: { ...emptyNotebook(), situation, cast: lines },
    opening: "",
    revision,
    updatedAt: revision,
  },
  episodes: [],
});
const NPC_LINE = JSON.stringify({ name: "Ilse Brandt", gender: "female", hair: "black bob" });

describe("remembered cast seeds", () => {
  it("keeps a remembered person introduced once a turn names her, though the keeper says nothing of her", async () => {
    const chat = castChat(async () => remembered([NPC_LINE]));
    chat.state().setGreetings(["Ilse Brandt sets a glass on the bar."]);
    await chat.sheet([]);
    expect(entry(chat.state(), "Ilse Brandt")?.introduced).toBeUndefined();
    await chat.answer({ cast: {}, absent: [] });
    const introduced = entry(chat.state(), "Ilse Brandt");
    expect(introduced?.introduced).toBe(true);
    // The story placed her: she is this chat's now, whatever the notebook holds later.
    chat.state().receiveCastMemory(CHARACTER, remembered([], 2));
    expect(entry(chat.state(), "Ilse Brandt")).toMatchObject({
      id: introduced?.id,
      introduced: true,
    });
    await chat.say("Hello");
    await chat.answer({ cast: {}, absent: [] });
    expect(entry(chat.state(), "Ilse Brandt")?.introduced).toBe(true);
  });

  for (const greeting of [false, true]) {
    it(`replaces an interrupted ${greeting ? "greeting" : "reply"} keeper once with the latest overlay`, async () => {
      const chat = castChat(async () => remembered([]));
      chat.state().setGreetings(greeting ? ["Hello"] : []);
      await chat.sheet([]);
      if (!greeting) await chat.say("Hi");
      const replyId = shownId(chat.state(), 0) ?? "";
      expect(chat.keeper).toHaveLength(1);
      chat.state().receiveCastMemory(CHARACTER, remembered([NPC_LINE], 2));
      chat
        .state()
        .receiveCastMemory(
          CHARACTER,
          remembered([JSON.stringify({ name: "Wren", gender: "female" })], 3),
        );
      expect(chat.keeper[0]?.signal.aborted).toBe(true);
      await chat.answer(upsert("Stale person"), 0);
      expect(chat.keeper).toHaveLength(2);
      expect(chat.keeper[1]?.signal.aborted).toBe(false);
      expect(chat.keeper[1]?.request.register.entries.map((person) => person.anchor.name)).toEqual([
        "Wren",
      ]);
      expect(chat.state().cast.snapshots[replyId]).toBeUndefined();
      await chat.answer(upsert("Wren", { outfit: "coat" }));
      expect(chat.state().cast.snapshots[replyId]).toBeDefined();
      expect(entry(chat.state(), "Wren")?.state.outfit).toBe("coat");
      expect(names(chat.state())).not.toContain("Stale person");
      expect(chat.keeper).toHaveLength(2);
    });
  }

  for (const fence of ["Clear", "character", "edit", "newer reply", "stopped reply"] as const) {
    it(`handles an overlay replacement with ${fence}`, async () => {
      const chat = castChat(async () => remembered([]));
      await chat.say("Hi");
      const oldReply = shownId(chat.state(), 0) ?? "";
      chat.state().receiveCastMemory(CHARACTER, remembered([NPC_LINE], 2));
      if (fence === "Clear") chat.state().clear();
      else if (fence === "character") chat.selection.characterId = OTHER_CHARACTER;
      else if (fence === "edit")
        chat.state().edit(replyMessage(chat.state(), 0)?.id ?? "", "Edited reply");
      else {
        if (fence === "stopped reply") chat.script.push("stop");
        await chat.say("Next");
      }
      await chat.answer(upsert("Stale person"), 0);
      expect(chat.state().cast.snapshots[oldReply]).toBeUndefined();
      expect(names(chat.state())).not.toContain("Stale person");
      if (fence === "newer reply" || fence === "stopped reply") {
        // The replacement owns B's prefix while C streams. Later eligible C queues
        // normally; a stopped C stays visibly stale without cancelling B's authority.
        expect(chat.keeper).toHaveLength(2);
        expect(chat.keeper[1]?.request.turns.at(-1)?.content).toBe("reply 1");
        await chat.answer(upsert("B person"));
        expect(chat.state().cast.snapshots[oldReply]).toBeDefined();
        if (fence === "newer reply") {
          expect(chat.keeper).toHaveLength(3);
          expect(chat.keeper[2]?.request.turns.at(-1)?.content).toBe("reply 2");
          await chat.answer(upsert("New person"));
          expect(chat.state().cast.snapshots[shownId(chat.state(), 1) ?? ""]).toBeDefined();
        } else {
          expect(chat.keeper).toHaveLength(2);
          expect(chat.state().cast.snapshots[shownId(chat.state(), 1) ?? ""]).toBeUndefined();
          expect(stale(chat.state())).toBe(true);
        }
      } else expect(chat.keeper).toHaveLength(1);
    });
  }

  for (const greeting of [false, true]) {
    it(`leaves an interrupted ${greeting ? "greeting" : "reply"} keeper's failed replacement for explicit Try again`, async () => {
      const chat = castChat(async () => remembered([]));
      chat.state().setGreetings(greeting ? ["Hello"] : []);
      await chat.sheet([]);
      if (!greeting) await chat.say("Hi");
      chat.state().receiveCastMemory(CHARACTER, remembered([NPC_LINE], 2));
      await tick();
      expect(chat.keeper).toHaveLength(2);
      await chat.refuse("cast_failed");
      chat.state().receiveCastMemory(CHARACTER, remembered([], 3));
      await tick();
      expect(chat.keeper).toHaveLength(2);
      expect(chat.state().cast.status).toBe("failed");
      chat.state().retryCast();
      await tick();
      expect(chat.keeper).toHaveLength(3);
    });
  }

  it("does not replace an old character's keeper when the new character's notebook arrives", async () => {
    const chat = castChat(async () => remembered([]));
    await chat.say("Hi");
    chat.selection.characterId = OTHER_CHARACTER;
    chat.state().receiveCastMemory(OTHER_CHARACTER, remembered([NPC_LINE]));
    await tick();
    expect(chat.keeper).toHaveLength(1);
    expect(chat.keeper[0]?.signal.aborted).toBe(true);
    await chat.answer(upsert("Stale person"), 0);
    expect(chat.state().cast.snapshots).toEqual({});
  });

  it("reserves one greeting keeper when sheet and notebook complete in the same tick", async () => {
    const memory = deferred<CharacterMemory | undefined>();
    const chat = castChat(() => memory.promise);
    chat.state().setGreetings(["Hello"]);
    const sheet = chat.sheet([SHEET_ENTRY]);
    memory.resolve(remembered([NPC_LINE]));
    await sheet;
    await tick();
    expect(chat.keeper).toHaveLength(1);
    expect(chat.keeper[0]?.signal.aborted).toBe(false);
    expect(chat.keeper[0]?.request.register.entries.map((person) => person.anchor.name)).toEqual([
      "Ava Lind",
      "Ilse Brandt",
    ]);
    await chat.answer(upsert("Ava Lind"));
    expect(chat.keeper).toHaveLength(1);
  });

  it("supersedes a pending greeting start with its refilled text", async () => {
    const chat = castChat(async () => remembered([NPC_LINE]));
    chat.state().setGreetings(["Hello"]);
    await chat.sheet([SHEET_ENTRY]);
    await chat.answer({ cast: {}, absent: [] });
    chat.state().setGreetings(["Hello again"]);
    expect(chat.keeper).toHaveLength(1);
    chat.state().setGreetings(["Newest hello"]);
    await tick();
    expect(chat.keeper).toHaveLength(2);
    expect(chat.keeper[1]?.request.turns).toEqual([{ role: "assistant", content: "Newest hello" }]);
  });

  it("drops a reserved greeting start on Clear", async () => {
    const chat = castChat(async () => remembered([NPC_LINE]));
    chat.state().setGreetings(["Hello"]);
    await chat.sheet([SHEET_ENTRY]);
    await chat.answer({ cast: {}, absent: [] });
    chat.state().setGreetings(["Hello again"]);
    chat.state().clear();
    await tick();
    expect(chat.keeper).toHaveLength(1);
    expect(chat.state().cast.snapshots).toEqual({});
  });

  it("recovers all nine established identities before admitting 32 unused notebook seeds", async () => {
    const chat = castChat(async () => remembered([]));
    chat.state().setGreetings([]);
    await chat.sheet([]);
    await chat.say("First");
    const people = Array.from({ length: 9 }, (_, i) => `Known ${i}`);
    await chat.answer({
      cast: Object.fromEntries(people.map((name) => [name, { gender: "female" }])),
      absent: [],
    });
    const ids = currentRegister(chat.state()).entries.map((person) => person.id);
    const ninth = ids[8] ?? "";
    chat.state().receiveCastMemory(
      CHARACTER,
      remembered(
        Array.from({ length: 32 }, (_, i) =>
          JSON.stringify({ name: `Remembered ${i}`, gender: "female" }),
        ),
        2,
      ),
    );
    chat.state().correctCast(ninth, { state: { outfit: "coat" } });
    chat.state().edit(replyMessage(chat.state(), 0)?.id ?? "", "Edited first reply");
    await chat.say("Catch up");
    const sent = chat.keeper.at(-1)?.request.register.entries ?? [];
    expect(sent).toHaveLength(40);
    expect(sent.slice(0, 9).map((person) => person.id)).toEqual(ids);
    expect(sent[8]).toMatchObject({ id: ninth, state: { outfit: "coat", present: false } });
    expect(sent.at(-1)?.anchor.name).toBe("Remembered 30");
    await chat.answer({ cast: { "Known 8": { state: { outfit: "robe" } } }, absent: [] });
    expect(entry(chat.state(), "Known 8")).toMatchObject({ id: ninth, state: { outfit: "robe" } });
    expect(chat.state().cast.corrections[ninth]).toBeUndefined();
  });

  it("recomposes unused seeds around a delayed eight-person sheet and an established live NPC", async () => {
    const chat = castChat(async () =>
      remembered(
        Array.from({ length: 32 }, (_, i) =>
          JSON.stringify({ name: `Remembered ${i}`, gender: "female" }),
        ),
      ),
    );
    await chat.say("First");
    await chat.answer(upsert("Live NPC", { outfit: "dress" }));
    const live = entry(chat.state(), "Live NPC")?.id ?? "";
    chat.state().correctCast(live, { anchor: { hair: "silver" }, state: { outfit: "coat" } });
    const sheet = Array.from({ length: 8 }, (_, i) => ({
      ...SHEET_ENTRY,
      id: uuid(i + 1),
      anchor: { ...SHEET_ENTRY.anchor, name: `Card ${i}` },
    }));
    await chat.sheet(sheet);
    const expected = [
      "Live NPC",
      ...sheet.map((person) => person.anchor.name),
      ...Array.from({ length: 31 }, (_, i) => `Remembered ${i}`),
    ];
    expect(names(chat.state())).toEqual(expected);
    expect(entry(chat.state(), "Live NPC")).toMatchObject({
      id: live,
      anchor: { hair: "silver" },
      state: { outfit: "coat" },
    });
    chat.state().removeCast(live);
    expect(names(chat.state())).toEqual(expected.slice(1));
    chat.state().restoreCast(live);
    await chat.say("Next");
    expect(chat.keeper[1]?.request.register.entries.map((person) => person.anchor.name)).toEqual(
      expected,
    );
    await chat.answer({ cast: {}, absent: [] });
    expect(names(chat.state())).toEqual(expected);
    expect(entry(chat.state(), "Live NPC")).toMatchObject({ id: live, state: { outfit: "coat" } });
    chat.state().revertCast(live, "hair");
    expect(entry(chat.state(), "Live NPC")?.anchor.hair).toBe("");
  });

  it.each(["edit", "off", "Forget"])("retains card adoption after %s", async (change) => {
    const chat = castChat(async () =>
      remembered([NPC_LINE, JSON.stringify({ name: "Unused", gender: "female" })]),
    );
    await chat.say("First");
    await chat.answer({ cast: {}, absent: [] });
    const id = entry(chat.state(), "Ilse Brandt")?.id ?? "";
    await chat.sheet([{ ...SHEET_ENTRY, anchor: { ...SHEET_ENTRY.anchor, name: "Ilse Brandt" } }]);
    chat.state().removeFrom(chat.state().messages[0]?.id ?? "");
    chat.state().undoDelete();
    expect(entry(chat.state(), "Ilse Brandt")?.id).toBe(id);
    chat.state().correctCast(id, { anchor: { hair: "silver" }, state: { outfit: "coat" } });
    const corrected = { id, anchor: { hair: "silver" }, state: { outfit: "coat" } };
    expect(entry(chat.state(), "Ilse Brandt")).toMatchObject(corrected);
    chat.state().removeCast(id);
    await chat.say("Next");
    await chat.answer({ cast: {}, absent: [] });
    const lines = change === "edit" ? ['{"name":"Wren","gender":"female"}'] : [];
    chat.state().receiveCastMemory(CHARACTER, remembered(lines, 2, change !== "off"));
    expect(names(chat.state())).not.toContain("Ilse Brandt");
    expect(names(chat.state())).not.toContain("Unused");
    chat.state().removeFrom(chat.state().messages[2]?.id ?? "");
    chat.state().undoDelete();
    expect(names(chat.state())).not.toContain("Ilse Brandt");
    chat.state().restoreCast(id);
    expect(entry(chat.state(), "Ilse Brandt")).toMatchObject(corrected);
    await chat.say("Restored");
    await chat.answer({ cast: {}, absent: [] });
    expect(names(chat.state()).filter((name) => name === "Ilse Brandt")).toHaveLength(1);
    expect(entry(chat.state(), "Ilse Brandt")).toMatchObject({ id, state: { outfit: "coat" } });
    chat.state().revertCast(id, "hair");
    expect(entry(chat.state(), "Ilse Brandt")?.anchor.hair).toBe("copper");
  });

  it.each(["edit", "off", "Forget"])("keeps affirmed state after %s", async (change) => {
    const chat = castChat(async () => remembered([NPC_LINE]));
    await chat.say("First");
    await chat.answer({ cast: {}, absent: [] });
    await chat.sheet([]);
    const id = entry(chat.state(), "Ilse Brandt")?.id ?? "";
    chat.state().correctCast(id, { state: { outfit: "coat" } });
    for (const text of ["Next", "Again"]) {
      await chat.say(text);
      expect(chat.keeper.at(-1)?.request.register.entries).toMatchObject([
        { id, state: { outfit: "coat" } },
      ]);
      await chat.answer({ cast: {}, absent: [] });
      expect(chat.state().cast.corrections[id]).toBeUndefined();
      expect(entry(chat.state(), "Ilse Brandt")).toMatchObject({ id, state: { outfit: "coat" } });
    }
    const lines = change === "edit" ? ['{"name":"Wren","gender":"female"}'] : [];
    chat.state().receiveCastMemory(CHARACTER, remembered(lines, 2, change !== "off"));
    expect(entry(chat.state(), "Ilse Brandt")).toMatchObject({ id, state: { outfit: "coat" } });
    chat.state().removeFrom(chat.state().messages[2]?.id ?? "");
    chat.state().undoDelete();
    expect(entry(chat.state(), "Ilse Brandt")).toMatchObject({ id, state: { outfit: "coat" } });
  });

  it.each(["refill", "swipe", "new"])("seeds a %s after failure", async (change) => {
    const chat = castChat(async () => remembered([NPC_LINE]));
    chat.state().setGreetings(["Hello", "Other hello"]);
    await chat.sheet([]);
    await chat.refuse("cast_failed");
    chat.state().setGreetings(["Hello", "Other hello"]);
    await tick();
    expect(chat.keeper).toHaveLength(1);
    if (change === "swipe") chat.state().pickGreeting(1);
    else {
      if (change === "new") chat.state().setGreetings([]);
      chat.state().setGreetings(["Changed hello"]);
    }
    await tick();
    expect(chat.keeper).toHaveLength(2);
    expect(chat.keeper[1]?.request.turns.at(-1)?.content).toBe(
      change === "swipe" ? "Other hello" : "Changed hello",
    );
    await chat.refuse("cast_failed");
    if (change === "swipe") chat.state().pickGreeting(0);
    else chat.state().setGreetings(["Changed hello"]);
    await tick();
    expect(chat.keeper).toHaveLength(2);
    chat.state().retryCast();
    await tick();
    expect(chat.keeper).toHaveLength(3);
  });

  for (const lines of [[], [NPC_LINE]]) {
    it(`waits for a model with ${lines.length} remembered people, then reads the card once one is chosen`, async () => {
      const chat = castChat(async () => remembered(lines));
      chat.castSettings.model = null;
      chat.state().setGreetings(["Hello"]);
      await tick();
      expect(chat.sheets).toHaveLength(0);
      expect(chat.keeper).toHaveLength(0);
      // Nothing was asked, so nothing failed: no Try again, only a wait.
      expect(chat.state().cast.sheetStatus).toBe("waiting");
      await tick();
      expect(chat.keeper).toHaveLength(0);
      chat.castSettings.model = "cast-model";
      chat.state().castModelReady();
      expect(chat.sheets).toHaveLength(1);
      expect(chat.state().cast.sheetStatus).toBe("loading");
      await chat.sheet([]);
      expect(chat.keeper).toHaveLength(1);
      // Once asked, a second readiness signal asks nothing more.
      chat.state().castModelReady();
      expect(chat.sheets).toHaveLength(1);
    });

    it(`waits for a known window with ${lines.length} remembered people, without failing`, async () => {
      const chat = castChat(async () => remembered(lines));
      chat.castSettings.windowKnown = false;
      chat.state().setGreetings(["Hello"]);
      await tick();
      expect(chat.sheets).toHaveLength(0);
      expect(chat.state().cast.sheetStatus).toBe("waiting");
      chat.castSettings.windowKnown = true;
      chat.state().castModelReady();
      expect(chat.sheets).toHaveLength(1);
      await chat.sheet([]);
      expect(chat.keeper).toHaveLength(1);
    });
  }

  it("does not let a failed sheet completion retry itself through the greeting", async () => {
    const chat = castChat(async () => remembered([]));
    chat.state().setGreetings(["Hello"]);
    await tick();
    chat.sheets[0]?.settle({ ok: false, reason: "cast_failed" });
    await tick();
    expect(chat.sheets).toHaveLength(1);
    expect(chat.keeper).toHaveLength(1);
    await chat.refuse("cast_failed");
    await tick();
    expect(chat.sheets).toHaveLength(1);
    expect(chat.keeper).toHaveLength(1);
    chat.state().retryCast();
    expect(chat.sheets).toHaveLength(2);
  });

  it("keeps a failed keeper's retry usable after a notebook change", async () => {
    const chat = castChat(async () => remembered([]));
    await chat.say("Hi");
    await chat.refuse("cast_failed");
    chat.state().receiveCastMemory(CHARACTER, remembered([NPC_LINE], 2));
    expect(chat.state().cast).toMatchObject({
      status: "failed",
      failure: "cast_failed",
      failures: 1,
    });
    chat.state().retryCast();
    await tick();
    expect(chat.keeper).toHaveLength(2);
    await chat.answer({ cast: {}, absent: [] });
    expect(chat.state().cast.status).toBe("idle");
  });

  for (const change of ["edit", "off", "Forget"] as const) {
    it(`retains a renamed established seed after notebook ${change} and preserves anchor Revert`, async () => {
      const chat = castChat(async () => remembered([NPC_LINE]));
      await chat.say("Hi");
      const id = entry(chat.state(), "Ilse Brandt")?.id ?? "";
      chat.state().correctCast(id, { anchor: { name: "Noor Haddad", hair: "silver" } });
      // The first call did not read the correction. Run one that does.
      await chat.answer({ cast: {}, absent: [] });
      await chat.say("Next");
      await chat.answer({ cast: { "Noor Haddad": { state: { outfit: "coat" } } }, absent: [] });
      chat
        .state()
        .receiveCastMemory(
          CHARACTER,
          remembered(
            change === "edit" ? [JSON.stringify({ name: "Wren", gender: "female" })] : [],
            2,
            change !== "off",
          ),
        );
      expect(entry(chat.state(), "Noor Haddad")).toMatchObject({
        id,
        anchor: { hair: "silver" },
        state: { outfit: "coat" },
      });
      chat.state().revertCast(id, "name");
      chat.state().revertCast(id, "hair");
      expect(entry(chat.state(), "Ilse Brandt")).toMatchObject({
        id,
        anchor: { hair: "black bob" },
        state: { outfit: "coat" },
      });
    });
  }

  it("preserves an active scene paint when the notebook cast changes", async () => {
    const finish = deferred<void>();
    let painting: AbortSignal | undefined;
    const chat = castChat(
      async () => remembered([]),
      undefined,
      async (_request, signal) => {
        painting = signal;
        return (async function* () {
          await finish.promise;
          yield { type: "done" as const };
        })();
      },
    );
    await chat.say("Hi");
    await chat.answer({ cast: {}, absent: [] });
    chat.state().pictureScene();
    await tick();
    expect(painting).toBeDefined();
    chat.state().receiveCastMemory(CHARACTER, remembered([NPC_LINE], 2));
    expect(painting?.aborted).toBe(false);
    expect(chat.state().scenes[0]?.run.status).toBe("running");
    finish.resolve();
    await tick();
    expect(painting?.aborted).toBe(false);
  });
  for (const populated of [false, true]) {
    const lines = populated ? [NPC_LINE] : [];
    // Reordered JSON fields and whitespace describe the same normalized seed.
    const unchangedLines = populated
      ? ['{ "hair": "black bob", "gender": "female", "name": "Ilse Brandt" }']
      : [];

    it(`keeps an in-flight keeper and snapshots when only the ${populated ? "populated" : "empty"} notebook cast's revision advances`, async () => {
      const chat = castChat(async () => remembered(lines));
      chat.state().setGreetings([]);
      await chat.sheet([]);
      await chat.say("Hi");
      await chat.answer(upsert("Noor", { outfit: "coat" }));
      await chat.say("Next");
      const before = chat.state().cast;
      const updated = remembered(unchangedLines, 2);
      if (updated.state !== null) {
        updated.state.notebook.situation = "The next morning";
        updated.state.notebook.relationships = ["Noor trusts Rowan"];
        updated.state.opening = "A new day begins";
      }
      chat.state().receiveCastMemory(CHARACTER, updated);
      expect(chat.state().cast.memory).toMatchObject({ revision: 2 });
      expect(chat.state().cast.memory?.entries).toBe(before.memory?.entries);
      expect(chat.state().cast.snapshots).toBe(before.snapshots);
      expect(chat.state().cast.activeCall).toBe(before.activeCall);
      expect(chat.state().cast.status).toBe("updating");
      expect(chat.keeper[1]?.signal.aborted).toBe(false);
      await chat.answer(upsert("Noor", { outfit: "robe" }));
      expect(entry(chat.state(), "Noor")?.state.outfit).toBe("robe");
      expect(chat.state().cast.activeCall).toBeNull();
      expect(chat.state().cast.snapshots[shownId(chat.state(), 1) ?? ""]).toBeDefined();
    });

    for (const changed of [false, true]) {
      it(`preserves a streaming generation when the ${populated ? "populated" : "empty"} cast ${changed ? "changes" : "only advances its notebook revision"}`, async () => {
        const finish = deferred<void>();
        const signals: AbortSignal[] = [];
        const chat = castChat(
          async () => remembered(lines),
          (_request, signal) => {
            signals.push(signal);
            return (async function* () {
              yield { text: "In progress" };
              await finish.promise;
              if (signal.aborted) return;
              yield { text: "The completed reply" };
            })();
          },
        );
        chat.state().setGreetings([]);
        await chat.sheet([]);
        const sending = chat.say("Hi");
        await tick();
        expect(chat.state().generating).toBe(true);
        expect(replyMessage(chat.state(), 0)?.replies[0]).toMatchObject({
          text: "In progress",
          status: "streaming",
        });
        const before = chat.state().cast;
        chat
          .state()
          .receiveCastMemory(
            CHARACTER,
            remembered(
              changed ? [JSON.stringify({ name: "Wren", gender: "female" })] : unchangedLines,
              2,
            ),
          );
        expect(chat.state().cast.memory?.revision).toBe(2);
        expect(signals[0]?.aborted).toBe(false);
        expect(chat.state().generating).toBe(true);
        if (!changed) {
          expect(chat.state().generating).toBe(true);
          expect(chat.state().cast.snapshots).toBe(before.snapshots);
          expect(chat.state().cast.memory?.entries).toBe(before.memory?.entries);
        }
        finish.resolve();
        await sending;
        expect(chat.state().generating).toBe(false);
        expect(replyMessage(chat.state(), 0)?.replies[0]).toMatchObject({
          text: "The completed reply",
          status: "complete",
        });
        expect(chat.keeper).toHaveLength(1);
        expect(chat.keeper[0]?.request.register.entries.map((entry) => entry.anchor.name)).toEqual(
          changed ? ["Wren"] : populated ? ["Ilse Brandt"] : [],
        );
      });
    }
  }

  it("sends a bounded full register without evicting established people for notebook seeds", async () => {
    const chat = castChat(async () => remembered([]));
    chat.state().setGreetings([]);
    await chat.sheet([]);
    await chat.say("Hi");
    const namesBefore = Array.from({ length: CAST_LIMITS.entries }, (_, i) => `Known ${i}`);
    await chat.answer({
      cast: Object.fromEntries(namesBefore.map((name) => [name, { gender: "female" }])),
      absent: [],
    });
    chat.state().receiveCastMemory(
      CHARACTER,
      remembered(
        Array.from({ length: 32 }, (_, i) =>
          JSON.stringify({ name: `Remembered ${i}`, gender: "female" }),
        ),
        2,
      ),
    );
    expect(names(chat.state())).toEqual(namesBefore);
    await chat.say("Next");
    expect(chat.generated[1]?.cast?.entries.map((entry) => entry.anchor.name)).toEqual(namesBefore);
    expect(chat.keeper[1]?.request.register.entries).toHaveLength(40);
  });
  it("locks a generation waiting for the notebook and honors Stop before any upstream request", async () => {
    const memory = deferred<CharacterMemory | undefined>();
    const chat = castChat(() => memory.promise);
    const sending = chat.say("Hi");
    await tick();
    expect(chat.state().generating).toBe(true);
    await chat.say("Duplicate");
    expect(chat.generated).toHaveLength(0);
    chat.state().stop();
    await sending;
    expect(chat.generated).toHaveLength(0);
    expect(chat.state().generating).toBe(false);
    expect(chat.sheets[0]?.signal.aborted).toBe(false);
    chat.state().setDraft("Can interact");
    expect(chat.state().draft).toBe("Can interact");
    const next = chat.state().send();
    await tick();
    expect(chat.state().generating).toBe(true);
    chat.state().stop();
    await next;
    chat.state().clear();
    memory.resolve(remembered([NPC_LINE]));
    await tick();
    expect(chat.generated).toHaveLength(0);
    expect(chat.state().messages).toEqual([]);
    expect(names(chat.state())).toEqual([]);
  });
  for (const first of ["sheet", "memory"] as const) {
    it(`waits for both sources when ${first} lands first and seeds only once`, async () => {
      const memory = deferred<CharacterMemory | undefined>();
      const load = vi.fn(() => memory.promise);
      const chat = castChat(load);
      chat.state().setGreetings(["Hello"]);
      if (first === "sheet") await chat.sheet([SHEET_ENTRY]);
      else {
        memory.resolve(remembered([NPC_LINE]));
        await tick();
      }
      expect(chat.keeper).toHaveLength(0);
      if (first === "sheet") memory.resolve(remembered([NPC_LINE]));
      else await chat.sheet([SHEET_ENTRY]);
      await tick();
      expect(chat.keeper).toHaveLength(1);
      expect(
        chat.keeper[0]?.request.register.entries.map((entry) => [
          entry.anchor.name,
          entry.role,
          entry.state.present,
        ]),
      ).toEqual([
        ["Ava Lind", "principal", false],
        ["Ilse Brandt", "minor", false],
      ]);
      await chat.answer({ cast: {}, absent: [] });
      await chat.say("Hi");
      expect(load).toHaveBeenCalledTimes(1);
      expect(chat.generated[0]?.cast?.entries[1]?.anchor.hair).toBe("black bob");
    });
  }

  it("waits for the notebook before the first generation even when the sheet is ready", async () => {
    const memory = deferred<CharacterMemory | undefined>();
    const chat = castChat(() => memory.promise);
    const sending = chat.say("Hi");
    await chat.sheet([SHEET_ENTRY]);
    expect(chat.generated).toHaveLength(0);
    memory.resolve(
      remembered([
        JSON.stringify({ name: "Ava Lind", gender: "female", hair: "black" }),
        NPC_LINE,
        "invalid {",
      ]),
    );
    await sending;
    expect(
      chat.generated[0]?.cast?.entries.map((entry) => [entry.anchor.name, entry.anchor.hair]),
    ).toEqual([
      ["Ava Lind", "copper"],
      ["Ilse Brandt", "black bob"],
    ]);
  });

  it("sends remembered anchors while the sheet is pending, then overlays it without duplicate identities", async () => {
    const chat = castChat(async () =>
      remembered([JSON.stringify({ name: "Ava Lind", gender: "female", hair: "black" }), NPC_LINE]),
    );
    chat.state().setGreetings(["Hello"]);
    await tick();
    expect(chat.state().cast.sheetStatus).toBe("loading");
    expect(chat.keeper).toHaveLength(0);

    await chat.say("Hi");
    expect(chat.generated).toHaveLength(1);
    expect(
      chat.generated[0]?.cast?.entries.map((entry) => [entry.anchor.name, entry.anchor.hair]),
    ).toEqual([
      ["Ava Lind", "black"],
      ["Ilse Brandt", "black bob"],
    ]);
    expect(chat.keeper).toHaveLength(1);
    expect(chat.keeper[0]?.request).toMatchObject({ mode: "update", sheetFingerprint: null });
    await chat.answer(upsert("Ava Lind", { outfit: "coat" }));
    const avaId = entry(chat.state(), "Ava Lind")?.id;
    const ilseId = entry(chat.state(), "Ilse Brandt")?.id;
    expect(avaId).toBeDefined();
    expect(ilseId).toBeDefined();
    expect(chat.sheets[0]?.signal.aborted).toBe(false);

    await chat.sheet([SHEET_ENTRY]);
    expect(names(chat.state())).toEqual(["Ava Lind", "Ilse Brandt"]);
    expect(entry(chat.state(), "Ava Lind")).toMatchObject({
      id: avaId,
      anchor: { hair: "copper" },
      state: { outfit: "coat", present: true },
    });
    expect(entry(chat.state(), "Ilse Brandt")?.id).toBe(ilseId);
    expect(chat.keeper).toHaveLength(1);

    await chat.say("Next");
    const entries = chat.generated[1]?.cast?.entries ?? [];
    expect(entries.map((entry) => entry.id)).toEqual([avaId, ilseId]);
    expect(new Set(entries.map((entry) => entry.id)).size).toBe(2);
    expect(chat.keeper[1]?.request.sheetFingerprint).toBe(FINGERPRINT);
  });

  it("keeps card-only failure usable and retries memory without changing admitted ids", async () => {
    const load = vi
      .fn<NonNullable<Parameters<typeof castChat>[0]>>()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue(remembered([NPC_LINE]));
    const chat = castChat(load);
    chat.state().setGreetings(["Hello"]);
    await chat.sheet([SHEET_ENTRY]);
    await tick();
    expect(chat.keeper[0]?.request.register.entries.map((entry) => entry.anchor.name)).toEqual([
      "Ava Lind",
    ]);
    await chat.answer({ cast: {}, absent: [] });
    await chat.say("Hi");
    expect(names(chat.state())).toEqual(["Ava Lind", "Ilse Brandt"]);
    const id = entry(chat.state(), "Ilse Brandt")?.id;
    await chat.answer({ cast: {}, absent: [] });
    await chat.say("Again");
    expect(entry(chat.state(), "Ilse Brandt")?.id).toBe(id);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("ignores disabled memory and never seeds the player", async () => {
    const chat = castChat(async () => remembered([NPC_LINE], 1, false));
    chat.state().setGreetings([]);
    await chat.sheet([]);
    await chat.say("Hi");
    expect(names(chat.state())).toEqual([]);
    chat.selection.personaId = uuid(8);
    chat
      .state()
      .receiveCastMemory(
        CHARACTER,
        remembered(
          [
            JSON.stringify({ name: "Rowan", gender: "other" }),
            JSON.stringify({ name: "{{user}}", gender: "other" }),
            NPC_LINE,
          ],
          2,
        ),
      );
    expect(names(chat.state())).toEqual(["Ilse Brandt"]);
  });

  it("refilters remembered people when the selected persona becomes known", async () => {
    const load = vi.fn(async () =>
      remembered([JSON.stringify({ name: "Rowan", gender: "other" }), NPC_LINE]),
    );
    const chat = castChat(load);
    chat.state().setGreetings([]);
    await chat.sheet([]);
    await tick();
    expect(names(chat.state())).toEqual(["Rowan", "Ilse Brandt"]);
    chat.selection.personaId = uuid(8);
    await chat.say("Hi");
    expect(chat.generated[0]?.cast?.entries.map((entry) => entry.anchor.name)).toEqual([
      "Ilse Brandt",
    ]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("fences Clear and character switches and gives the next chat fresh seed ids", async () => {
    const loads: ReturnType<typeof deferred<CharacterMemory | undefined>>[] = [];
    const chat = castChat(async () => {
      const load = deferred<CharacterMemory | undefined>();
      loads.push(load);
      return load.promise;
    });
    chat.state().setGreetings([]);
    chat.state().clear();
    loads[0]?.resolve(remembered([NPC_LINE]));
    await chat.sheet([]);
    expect(names(chat.state())).toEqual([]);
    chat.state().setGreetings([]);
    loads[1]?.resolve(remembered([NPC_LINE]));
    await chat.sheet([]);
    await tick();
    const first = entry(chat.state(), "Ilse Brandt")?.id;
    expect(first).toBeDefined();
    chat.state().clear();
    chat.state().setGreetings([]);
    chat.selection.characterId = OTHER_CHARACTER;
    loads[2]?.resolve(remembered([NPC_LINE]));
    await chat.sheet([]);
    expect(names(chat.state())).toEqual([]);
    chat.selection.characterId = CHARACTER;
    chat.state().clear();
    chat.state().setGreetings([]);
    loads[3]?.resolve(remembered([NPC_LINE]));
    await chat.sheet([]);
    await tick();
    expect(entry(chat.state(), "Ilse Brandt")?.id).not.toBe(first);
  });

  it("replaces edited seed-only people, fences old keeper answers, and keeps established people on Forget", async () => {
    const chat = castChat(async () =>
      remembered([NPC_LINE, JSON.stringify({ name: "Wren", gender: "female" })]),
    );
    chat.state().setGreetings(["Hello"]);
    await chat.sheet([]);
    await tick();
    chat.state().receiveCastMemory(CHARACTER, remembered([NPC_LINE], 2));
    expect(chat.keeper[0]?.signal.aborted).toBe(true);
    await chat.answer({ cast: { Wren: {} }, absent: [] }, 0);
    expect(names(chat.state())).toEqual(["Ilse Brandt"]);
    chat.state().retryCast();
    await tick();
    await chat.answer({ cast: { "Ilse Brandt": { state: { outfit: "coat" } } }, absent: [] });
    const id = entry(chat.state(), "Ilse Brandt")?.id;
    chat.state().receiveCastMemory(CHARACTER, remembered([], 3));
    expect(entry(chat.state(), "Ilse Brandt")).toMatchObject({ id, state: { outfit: "coat" } });
    await chat.say("Next");
    expect(chat.keeper.at(-1)?.request.register.entries.map((entry) => entry.anchor.name)).toEqual([
      "Ilse Brandt",
    ]);
  });

  it("does not restore seed-only people from snapshots after disable or a pending older load", async () => {
    const pending = deferred<CharacterMemory | undefined>();
    const chat = castChat(() => pending.promise);
    chat.state().setGreetings([]);
    chat.state().receiveCastMemory(CHARACTER, remembered([], 2, false));
    pending.resolve(remembered([NPC_LINE], 1));
    await chat.sheet([]);
    await tick();
    expect(names(chat.state())).toEqual([]);
    chat.state().receiveCastMemory(CHARACTER, remembered([NPC_LINE], 3));
    await chat.say("Hi");
    await chat.answer({ cast: {}, absent: [] });
    chat.state().receiveCastMemory(CHARACTER, remembered([NPC_LINE], 4, false));
    expect(names(chat.state())).toEqual([]);
    await chat.say("Again");
    await chat.answer({ cast: {}, absent: [] });
    expect(names(chat.state())).toEqual([]);
  });

  it("Undo cannot restore a deleted seed-only overlay from a removed reply's saved snapshot", async () => {
    const chat = castChat(async () => remembered([NPC_LINE]));
    chat.state().setGreetings([]);
    await chat.sheet([]);
    await chat.say("Hi");
    await chat.answer({ cast: {}, absent: [] });
    chat.state().remove(replyMessage(chat.state(), 0)?.id ?? "");
    chat.state().receiveCastMemory(CHARACTER, remembered([], 2));
    chat.state().undoDelete();
    expect(names(chat.state())).toEqual([]);
  });
});

describe("what the player learned, between chats", () => {
  const RUTH = "Ruth Amsel";
  const knownLine = (known: Record<string, string | true>) =>
    JSON.stringify({ name: RUTH, gender: "female", age: "51", hair: "grey crop", known });
  const discovers = (hair: string): CastChanges => ({
    cast: {
      [RUTH]: {
        state: { present: true },
        discovered: { hair: { value: hair, basis: "seen", evidence: "Ruth Amsel" } },
      },
    },
    absent: [],
  });
  const shown = (state: ChatState) =>
    discoveredRegister(state).entries.find((entry) => entry.anchor.name === RUTH)?.anchor;

  it("shows it once the story brings them in, and lets it go with the notebook's line", async () => {
    const lines = [knownLine({ hair: true, relationship: "{{user}}'s lover" })];
    const chat = castChat(() => Promise.resolve(remembered(lines)));
    chat.state().setGreetings(["The bar is empty."]);
    await tick();
    expect(shown(chat.state())).toBeUndefined();
    await chat.say("Ruth Amsel, are you there?");
    await chat.answer(discovers("grey crop, wet from the rain"));
    expect(shown(chat.state())).toMatchObject({
      hair: "grey crop, wet from the rain",
      relationship: "User's lover",
      // The line holds it, and nothing says the player knows.
      age: "",
    });
    // The keeper reads what is known already, so it does not spend an answer on it.
    await chat.say("Two");
    const sent = chat.keeper.at(-1)?.request.register.entries.find((e) => e.anchor.name === RUTH);
    expect(sent?.recalled?.relationship).toBe("User's lover");
    // Forgotten in the notebook: she stays in the chat, with what this chat itself found out.
    chat.state().receiveCastMemory(CHARACTER, remembered([knownLine({})], 2));
    expect(shown(chat.state())).toMatchObject({
      hair: "grey crop, wet from the rain",
      relationship: "",
    });
    // Nor may the snapshot that still holds it carry it back into the notebook.
    const context = memoryContextAt(chat.state(), chat.state().messages.length);
    expect(context?.find(({ anchor }) => anchor.name === RUTH)?.known).toEqual({
      hair: "grey crop, wet from the rain",
    });
  });

  it("leaves a discovery the owner had the notebook forget out of the next memory", async () => {
    const chat = castChat(() => Promise.resolve(remembered([knownLine({})])));
    chat.state().setGreetings(["The bar is empty."]);
    await tick();
    const learned = () =>
      memoryContextAt(chat.state(), chat.state().messages.length)?.find(
        ({ anchor }) => anchor.name === RUTH,
      )?.known;
    await chat.say("Ruth Amsel, are you there?");
    await chat.answer(discovers("grey crop, dyed"));
    expect(learned()).toEqual({ hair: "grey crop, dyed" });
    // The first memory took it over, and the owner has it forgotten.
    const told = { hair: "grey crop, dyed" };
    chat.state().receiveCastMemory(CHARACTER, remembered([knownLine(told)], 2));
    expect(learned()).toEqual(told);
    chat.state().receiveCastMemory(CHARACTER, remembered([knownLine({})], 3));
    expect(learned()).toBeUndefined();
    // The record of this chat still shows it: the notebook is what forgot.
    expect(shown(chat.state())?.hair).toBe("grey crop, dyed");
    // Seen again, it is learned again.
    await chat.say("Ruth Amsel turns under the lamp.");
    const again = discovers("grey crop, dyed");
    const hair = { value: "grey crop, dyed", basis: "seen", evidence: "turns under the lamp" };
    await chat.answer({
      ...again,
      cast: { [RUTH]: { discovered: { hair } } },
    } as CastChanges);
    expect(learned()).toEqual(told);
  });

  it("forgets nothing because a memory was forgotten with its notebook edits, however that arrives", async () => {
    const chat = castChat(() => Promise.resolve(remembered([knownLine({})])));
    chat.state().setGreetings(["The bar is empty."]);
    await tick();
    await chat.say("Ruth Amsel, are you there?");
    await chat.answer(discovers("grey crop, dyed"));
    const told = { hair: "grey crop, dyed" };
    const learned = () =>
      memoryContextAt(chat.state(), chat.state().messages.length)?.find(
        ({ anchor }) => anchor.name === RUTH,
      )?.known;
    chat.state().receiveCastMemory(CHARACTER, remembered([knownLine(told)], 2));
    // Said as the Forget goes out: the memory gone and the earlier list back is the undo, answered
    // or not, and whatever else of the notebook was edited before this chat saw it.
    chat.state().expectCastUndo(CHARACTER, crypto.randomUUID(), [knownLine({})]);
    chat.state().receiveCastMemory(CHARACTER, remembered([knownLine({})], 4, true, "Edited."));
    expect(chat.state().cast.forgotten).toEqual({});
    // Its turns are still the chat's: the next memory takes it up again.
    expect(learned()).toEqual(told);
    // Once only: the same list left by the owner's own edit later is theirs.
    chat.state().receiveCastMemory(CHARACTER, remembered([knownLine(told)], 4));
    chat.state().receiveCastMemory(CHARACTER, remembered([knownLine({})], 5));
    expect(learned()).toBeUndefined();
  });

  it("takes the owner's own Forget of a detail after a memory was forgotten without undoing the notebook", async () => {
    const chat = castChat(() => Promise.resolve(remembered([knownLine({})])));
    chat.state().setGreetings(["The bar is empty."]);
    await tick();
    await chat.say("Ruth Amsel, are you there?");
    await chat.answer(discovers("grey crop, dyed"));
    const told = knownLine({ hair: "grey crop, dyed" });
    // The owner rewrote the situation since the memory, so its Forget leaves the notebook as it is.
    chat.state().receiveCastMemory(CHARACTER, remembered([told], 3, true, "Mine."));
    chat.state().expectCastUndo(CHARACTER, crypto.randomUUID(), [knownLine({})]);
    chat.state().receiveCastMemory(CHARACTER, remembered([told], 3, true, "Mine."));
    // Then they have the detail itself forgotten: that is theirs.
    chat.state().receiveCastMemory(CHARACTER, remembered([knownLine({})], 4, true, "Mine."));
    const context = memoryContextAt(chat.state(), chat.state().messages.length);
    expect(context?.find(({ anchor }) => anchor.name === RUTH)?.known).toBeUndefined();
  });

  it("forgets nothing because the notebook is turned off", async () => {
    const lines = [knownLine({ hair: "grey crop, dyed" })];
    const chat = castChat(() => Promise.resolve(remembered(lines)));
    chat.state().setGreetings(["The bar is empty."]);
    await tick();
    await chat.say("Ruth Amsel, are you there?");
    await chat.answer(discovers("grey crop, dyed"));
    chat.state().receiveCastMemory(CHARACTER, undefined);
    expect(chat.state().cast.forgotten).toEqual({});
  });

  it("hands the archivist what was learned, and marks the card's own people", async () => {
    const chat = castChat();
    chat.state().setGreetings(["Ava Lind waves."]);
    await chat.sheet([{ ...SHEET_ENTRY, known: { hair: "copper" } }]);
    await chat.answer({
      cast: {
        "Ava Lind": {
          state: { present: true },
          discovered: {
            breasts: { value: "small and freckled", basis: "seen", evidence: "Ava Lind waves" },
          },
        },
      },
      absent: [],
    });
    const [ava] = memoryContextAt(chat.state(), 1) ?? [];
    // Her hair the card tells the next chat by itself.
    expect(ava).toMatchObject({ card: true, known: { breasts: "small and freckled" } });
    expect(ava?.known).not.toHaveProperty("hair");
  });

  it("waits at the chat's end for the keeper that is reading the last reply, and for no other", async () => {
    const asked: RememberRequest[] = [];
    const chat = castChat(undefined, undefined, undefined, async (request) => {
      asked.push(request);
      return { ok: false, reason: "memory_failed", lost: false };
    });
    await chat.say("Ruth Amsel, are you there?");
    expect(chat.keeper).toHaveLength(1);
    const ending = chat.state().rememberEnding();
    await tick();
    expect(asked).toHaveLength(0);
    await chat.answer({
      cast: {
        [RUTH]: {
          gender: "female",
          anchor: { hair: "grey crop" },
          state: { present: true },
          discovered: { hair: { value: "grey crop", basis: "seen", evidence: "Ruth Amsel" } },
        },
      },
      absent: [],
    });
    expect(await ending).toEqual({ status: "failed", reason: "memory_failed" });
    expect(asked[0]?.castContext?.[0]?.known).toEqual({ hair: true });
    // Nothing is being read now: the call goes at once.
    void chat.state().rememberEnding();
    expect(asked).toHaveLength(2);
  });
});

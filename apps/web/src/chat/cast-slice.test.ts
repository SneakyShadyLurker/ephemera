import {
  blankCard,
  CAST_LIMITS,
  type CastAnchor,
  type CastChanges,
  type CastSheetEntry,
  type CastUpdateRequest,
  type CharacterMemory,
  emptyCastAnchor,
  emptyNotebook,
  type GenerateRequest,
  type PreviewRequest,
  type RememberRequest,
  type SceneRequest,
} from "@ephemera/core";
import { describe, expect, it } from "vitest";
import type { CastFailure, CastSheetOutcome, CastUpdateOutcome } from "../cast/queries.ts";
import { tick } from "../testing.ts";
import { currentRegister, memoryContextAt, recordedHidden, stale } from "./cast-slice.ts";
import { discoveredRegister } from "./cast-ui.ts";
import {
  type AssistantMessage,
  createChatStore,
  type Selection,
  type StreamReply,
  shownReply,
} from "./store.ts";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CHARACTER = uuid(901);
const OTHER_CHARACTER = uuid(902);
const FINGERPRINT = "f".repeat(64);
/** The first id a chat gives; the next ones count up. */
const FIRST = uuid(100);

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const NOTHING: CastChanges = { cast: {}, absent: [] };
/** The keeper's answer that names `name` present, with these state fields. */
const present = (name: string, state: Record<string, string> = {}): CastChanges => ({
  cast: { [name]: { gender: "female", role: "principal", anchor: { age: "30" }, state } },
  absent: [],
});
const crowd = (names: string[]): CastChanges => ({
  cast: Object.fromEntries(
    names.map((name) => [name, { gender: "male", state: { present: false } }]),
  ),
  absent: [],
});

const AVA: CastSheetEntry = {
  id: uuid(1),
  role: "principal",
  aka: [],
  anchor: { ...emptyCastAnchor("Ava Lind", "female"), hair: "copper" },
};

const notebook = (people: Record<string, unknown>[], revision = 1): CharacterMemory => ({
  state: {
    enabled: true,
    notebook: {
      ...emptyNotebook(),
      cast: people.map((person) => JSON.stringify({ gender: "female", ...person })),
    },
    opening: "",
    revision,
    updatedAt: revision,
  },
  episodes: [],
});
const ILSE = { name: "Ilse Brandt", hair: "black bob" };

/** A chat whose replies, keeper calls and sheet requests the test answers. */
function castChat({
  memory,
  stream,
  remember,
}: {
  memory?: () => Promise<CharacterMemory | undefined>;
  stream?: StreamReply;
  remember?: (request: RememberRequest) => void;
} = {}) {
  const selection: Selection = {
    model: "model-a",
    samplerPresetId: null,
    promptPresetId: null,
    characterId: CHARACTER,
    personaId: null,
    reasoning: null,
    reasoningEffort: null,
  };
  /** How the next replies end; whole when the script is empty. */
  const script: ("stop" | "fail" | "length")[] = [];
  const generated: GenerateRequest[] = [];
  const previews: PreviewRequest[] = [];
  const scenes: SceneRequest[] = [];
  const keeper: {
    request: CastUpdateRequest;
    signal: AbortSignal;
    settle: (outcome: CastUpdateOutcome) => void;
  }[] = [];
  const sheets: {
    characterId: string;
    signal: AbortSignal;
    settle: (outcome: CastSheetOutcome) => void;
  }[] = [];
  const settings = {
    frequency: "every" as "every" | "paired" | "off",
    model: "cast-model" as string | null,
    reasoning: null,
    windowKnown: true,
  };
  let replies = 0;
  let ids = 100;
  const store = createChatStore(
    (request, signal) => {
      generated.push(request);
      if (stream !== undefined) return stream(request, signal);
      const end = script.shift();
      replies += 1;
      const text = `reply ${replies}`;
      return (async function* () {
        if (end === "fail") throw new Error("upstream");
        yield end === "length" ? { text, finishReason: end } : { text };
        if (end === "stop") store.getState().stop();
      })();
    },
    () => selection,
    {
      clock: () => ({ now: 0, timeZone: "UTC" }),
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
              settings: () => ({
                spanTokens: 1_000_000,
                keepTurns: 1,
                memoryModel: null,
                reasoning: null,
              }),
              remember: async (request) => {
                remember(request);
                return { ok: false, reason: "memory_failed", lost: false };
              },
              forget: async () => ({ state: null, restored: false }),
            },
          }),
      cast: {
        ...(memory === undefined ? {} : { memory }),
        update: (request, signal) => {
          const answer = deferred<CastUpdateOutcome>();
          keeper.push({ request, signal, settle: answer.resolve });
          return answer.promise;
        },
        sheet: (characterId, _request, signal) => {
          const answer = deferred<CastSheetOutcome>();
          sheets.push({ characterId, signal, settle: answer.resolve });
          return answer.promise;
        },
        settings: () => settings,
        newId: () => uuid(ids++),
        player: () => "Rowan",
      },
      scene: {
        streamScene: async (request) => {
          scenes.push(request);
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
    },
  );
  const state = () => store.getState();
  const reply = (nth: number) => {
    const message = state().messages.filter((m): m is AssistantMessage => m.role === "assistant")[
      nth
    ];
    if (message === undefined) throw new Error(`No reply ${nth}`);
    return message;
  };
  const chat = {
    state,
    selection,
    script,
    generated,
    previews,
    scenes,
    keeper,
    sheets,
    settings,
    reply,
    names: () => currentRegister(state()).entries.map((entry) => entry.anchor.name),
    person: (name: string) =>
      currentRegister(state()).entries.find((entry) => entry.anchor.name === name),
    /** Whether the nth reply has a snapshot. */
    read: (nth: number) => state().cast.snapshots[shownReply(reply(nth)).id] !== undefined,
    /** The turns and the people a keeper call was given. */
    turns: (at = -1) => keeper.at(at)?.request.turns.map((turn) => turn.content),
    given: (at = -1) => keeper.at(at)?.request.register.entries ?? [],
    say: async (text: string) => {
      state().setDraft(text);
      await state().send();
      await tick();
    },
    retry: async () => {
      state().retryCast();
      await tick();
    },
    answer: async (changes: CastChanges, at = -1) => {
      keeper.at(at)?.settle({ ok: true, response: { changes, usage: { inputTokens: 40 } } });
      await tick();
    },
    refuse: async (reason: CastFailure) => {
      keeper.at(-1)?.settle({ ok: false, reason });
      await tick();
    },
    /** The sheet lands; null for a call that failed. */
    sheet: async (entries: CastSheetEntry[] | null, { at = -1, current = true } = {}) => {
      const sheet = { characterId: CHARACTER, fingerprint: FINGERPRINT, revision: 0, updatedAt: 0 };
      sheets
        .at(at)
        ?.settle(
          entries === null
            ? { ok: false, reason: "cast_failed" }
            : { ok: true, current, sheet: { ...sheet, entries } },
        );
      await tick();
    },
    /** Eight exchanges the keeper missed, which it then starts to read in batches. */
    missEight: async () => {
      settings.model = null;
      for (let at = 1; at <= 8; at++) await chat.say(`missed ${at}`);
      settings.model = "cast-model";
      await chat.retry();
    },
  };
  return chat;
}

describe("the keeper", () => {
  it("reads every whole reply, and after a failure all it has missed", async () => {
    const chat = castChat();
    await chat.say("One");
    expect(chat.keeper[0]?.request).toMatchObject({
      characterId: CHARACTER,
      model: "cast-model",
      mode: "update",
      register: { entries: [] },
      turns: [
        { role: "user", content: "One" },
        { role: "assistant", content: "reply 1" },
      ],
    });
    await chat.answer(present("Ilse"));
    expect(chat.names()).toEqual(["Ilse"]);

    await chat.say("Two");
    expect(chat.turns()).toEqual(["Two", "reply 2"]);
    await chat.refuse("upstream_busy");
    expect(chat.state().cast).toMatchObject({ status: "failed", failure: "upstream_busy" });
    expect(stale(chat.state())).toBe(true);

    for (const end of ["stop", "length"] as const) {
      chat.script.push(end);
      await chat.say(end);
    }
    expect(chat.keeper).toHaveLength(2);
    await chat.say("Three");
    expect(chat.turns()?.[0]).toBe("Two");
    expect(chat.turns()?.at(-1)).toBe("reply 5");
    await chat.answer(NOTHING);
    expect(stale(chat.state())).toBe(false);
  });

  it("gives the narrator the register, marked while a reply is still unread", async () => {
    const chat = castChat();
    await chat.say("One");
    expect(chat.generated[0]).not.toHaveProperty("cast");
    await chat.answer(present("Ilse"));
    await chat.say("Two");
    expect(chat.generated[1]?.cast?.entries.map((entry) => entry.anchor.name)).toEqual(["Ilse"]);
    expect(chat.generated[1]).not.toHaveProperty("castBehind");
    await chat.state().requestPreview();
    expect(chat.previews.at(-1)).toMatchObject({
      cast: { entries: [{ anchor: { name: "Ilse" } }] },
      castBehind: true,
    });
  });

  it("makes one call at a time, never pays twice for a reply, and drops a late answer", async () => {
    const chat = castChat();
    await chat.say("One");
    await chat.say("Two");
    await chat.retry();
    expect(chat.keeper).toHaveLength(1);
    await chat.answer(present("Ilse"));
    expect(chat.keeper).toHaveLength(2);
    expect(chat.turns()).toEqual(["Two", "reply 2"]);
    await chat.answer(NOTHING);
    await chat.retry();
    expect(chat.keeper).toHaveLength(2);

    await chat.say("Three");
    chat.state().clear();
    expect(chat.keeper[2]?.signal.aborted).toBe(true);
    await chat.answer(present("Late"));
    expect(chat.state().cast).toMatchObject({ snapshots: {}, activeCall: null });
  });

  it("reads a long gap in batches, shows nothing half read, and resumes where it failed", async () => {
    const chat = castChat();
    await chat.missEight();
    expect(chat.turns()).toHaveLength(CAST_LIMITS.turns);
    await chat.refuse("prompt_too_long");
    expect(chat.turns()).toHaveLength(CAST_LIMITS.turns / 2);
    await chat.answer(present("Noor", { injuries: "broken leg" }));
    expect(chat.names()).toEqual([]);
    expect(chat.turns()?.[0]).toBe("missed 4");
    await chat.refuse("timeout");
    await chat.retry();
    expect(chat.turns()?.[0]).toBe("missed 4");
    expect(chat.given()[0]?.state.injuries).toBe("broken leg");
    await chat.answer(NOTHING);
    expect(chat.person("Noor")?.state.injuries).toBe("broken leg");
    expect(chat.read(7)).toBe(true);
  });

  it.each([
    ["a correction", "starts over"],
    ["another model", "starts over"],
    ["the sheet", "starts over"],
    ["an edit", "waits"],
    ["another character", "waits"],
  ] as const)("drops a half-read gap on %s and %s", async (change, then) => {
    const chat = castChat();
    await chat.say("Base");
    await chat.answer(present("Noor"));
    await chat.missEight();
    await chat.answer(present("Half read"));
    const running = chat.keeper.length;
    if (change === "a correction") chat.state().correctCast(FIRST, { anchor: { hair: "red" } });
    else if (change === "another model") chat.settings.model = "other-model";
    else if (change === "the sheet") await chat.sheet([AVA]);
    else if (change === "an edit") chat.state().edit(chat.state().messages[2]?.id ?? "", "Edited");
    else chat.selection.characterId = OTHER_CHARACTER;
    await chat.answer(present("Late"), running - 1);
    expect(chat.names()).not.toContain("Half read");
    expect(chat.names()).not.toContain("Late");
    expect(chat.keeper).toHaveLength(running + (then === "waits" ? 0 : 1));
    if (then === "waits") await chat.retry();
    expect(chat.turns()?.[0]).toBe(change === "an edit" ? "Edited" : "missed 1");
    expect(chat.given().map((entry) => entry.anchor.name)).not.toContain("Half read");
  });

  it("reads every second reply when paired, and nothing at all when off", async () => {
    const chat = castChat();
    chat.settings.frequency = "paired";
    chat.state().syncCastFrequency();
    await chat.say("One");
    await chat.answer(present("Ilse"));
    await chat.say("Two");
    expect(chat.keeper).toHaveLength(1);
    await chat.say("Three");
    expect(chat.turns()).toEqual(["Two", "reply 2", "Three", "reply 3"]);

    chat.settings.frequency = "off";
    chat.state().syncCastFrequency();
    expect(chat.keeper[1]?.signal.aborted).toBe(true);
    await chat.say("Four");
    expect(chat.generated.at(-1)?.cast).toBeUndefined();
    expect(memoryContextAt(chat.state(), 8)).toBeUndefined();
    expect(chat.keeper).toHaveLength(2);

    chat.settings.frequency = "every";
    chat.state().syncCastFrequency();
    expect(chat.names()).toEqual(["Ilse"]);
    await chat.say("Five");
    expect(chat.turns()?.[0]).toBe("Two");
  });
});

describe("the register after each reply", () => {
  it("follows the alternate shown, which borrows only who people are", async () => {
    const chat = castChat();
    await chat.say("One");
    await chat.answer(present("Noor", { outfit: "red dress" }));
    await chat.state().swipe(1);
    expect(chat.given()).toEqual([]);
    await chat.answer({ cast: { Noor: { state: { mood: "calm" } } }, absent: [] });
    expect(chat.person("Noor")).toMatchObject({ id: FIRST, state: { outfit: "", mood: "calm" } });
    await chat.state().swipe(-1);
    expect(chat.person("Noor")?.state).toMatchObject({ outfit: "red dress", mood: "" });
  });

  it("is kept when a Regenerate fails, and read again after a Continue", async () => {
    const chat = castChat();
    await chat.say("One");
    await chat.answer(present("First"));
    chat.script.push("fail");
    await chat.state().regenerate();
    expect(chat.names()).toEqual(["First"]);

    await chat.state().continueReply();
    await tick();
    expect(chat.turns()).toEqual(["One", "reply 1 reply 3"]);
    expect(chat.given()).toEqual([]);
    expect(chat.names()).toEqual(["First"]);
    await chat.refuse("cast_failed");
    expect(stale(chat.state())).toBe(true);
    await chat.retry();
    await chat.answer(present("Continued"));
    expect(chat.names()).toEqual(["Continued"]);
  });

  it("is dropped from an edited turn on, and read again with the same people", async () => {
    const chat = castChat();
    await chat.say("One");
    await chat.answer({ cast: { ...present("Noor").cast, ...present("Wren").cast }, absent: [] });
    chat.state().correctCast(FIRST, { anchor: { hair: "silver" } });
    chat.state().removeCast(uuid(101));
    await chat.say("Two");
    const late = chat.keeper.length - 1;
    chat.state().edit(chat.state().messages[0]?.id ?? "", "Edited");
    await chat.answer(present("Late"), late);
    expect(chat.state().cast.snapshots).toEqual({});
    await chat.retry();
    expect(chat.turns()).toEqual(["Edited", "reply 1", "Two", "reply 2"]);
    await chat.answer({ cast: { Noor: { state: { mood: "calm" } }, Wren: {} }, absent: [] });
    expect(chat.names()).toEqual(["Noor"]);
    expect(chat.person("Noor")).toMatchObject({ id: FIRST, anchor: { hair: "silver" } });
  });

  it("goes with a deleted turn and comes back with Undo", async () => {
    const chat = castChat();
    await chat.say("One");
    await chat.answer(present("First"));
    await chat.say("Two");
    await chat.answer(present("Second"));
    chat.state().removeFrom(chat.state().messages[2]?.id ?? "");
    expect(chat.names()).toEqual(["First"]);
    chat.state().undoDelete();
    expect(chat.names()).toEqual(["First", "Second"]);

    // What was read of the chat without the turn does not outlast Undo.
    await chat.say("Three");
    await chat.refuse("cast_failed");
    chat.state().remove(chat.state().messages[0]?.id ?? "");
    await chat.retry();
    chat.state().undoDelete();
    await chat.answer(present("Wrong"));
    expect(chat.names()).toEqual(["First", "Second"]);
    expect(stale(chat.state())).toBe(true);
  });

  it("forgets everyone on Clear", async () => {
    const chat = castChat();
    await chat.say("One");
    await chat.answer(present("Noor"));
    chat.state().clear();
    await chat.say("One");
    await chat.answer(present("Noor"));
    expect(chat.person("Noor")?.id).toBe(uuid(101));
  });
});

describe("the owner's corrections", () => {
  async function withIlse() {
    const chat = castChat();
    await chat.say("One");
    await chat.answer({
      cast: {
        Ilse: {
          gender: "female",
          anchor: { age: "30" },
          state: { outfit: "red dress" },
          hidden: { mood: { value: "furious", evidence: "reply 1" } },
        },
        Mara: { gender: "female" },
      },
      absent: [],
    });
    return chat;
  }

  it("hold for who someone is, and yield to the story for how they are", async () => {
    const chat = await withIlse();
    chat.state().correctCast(FIRST, {
      anchor: { name: "Ilse Brandt", age: "41", hair: "" },
      state: { outfit: "coat" },
    });
    await chat.say("Two");
    expect(chat.given()[0]).toMatchObject({
      anchor: { name: "Ilse Brandt", age: "41" },
      state: { outfit: "coat" },
    });
    expect(chat.keeper.at(-1)?.request.cleared).toEqual({ [FIRST]: ["hair"] });
    await chat.answer({
      cast: { "Ilse Brandt": { anchor: { hair: "black" }, state: { outfit: "towel" } } },
      absent: [],
    });
    expect(chat.person("Ilse Brandt")).toMatchObject({
      anchor: { age: "41", hair: "" },
      state: { outfit: "towel" },
    });
    for (const field of ["name", "age"] as const) chat.state().revertCast(FIRST, field);
    expect(chat.person("Ilse")?.anchor.age).toBe("30");
  });

  it("made or taken back while the keeper reads outlast its answer", async () => {
    const chat = await withIlse();
    chat.state().correctCast(FIRST, { state: { outfit: "coat" } });
    await chat.say("Two");
    chat.state().revertCast(FIRST, "outfit");
    chat.state().correctCast(FIRST, { state: { mood: "bored" } });
    await chat.answer({ cast: { Ilse: { state: { mood: "calm" } } }, absent: [] });
    expect(chat.person("Ilse")?.state).toMatchObject({ outfit: "red dress", mood: "bored" });
  });

  it("end a hidden field until the story establishes it again", async () => {
    const chat = await withIlse();
    chat.state().endCastHidden(FIRST, "mood");
    expect(chat.person("Ilse")).not.toHaveProperty("hidden");
    expect(recordedHidden(chat.state(), FIRST)).toEqual({ mood: "furious" });
    chat.state().restoreCastHidden(FIRST, "mood");
    expect(chat.person("Ilse")?.hidden).toEqual({ mood: "furious" });

    chat.state().endCastHidden(FIRST, "mood");
    await chat.say("Two");
    expect(chat.given()[0]).not.toHaveProperty("hidden");
    await chat.answer(NOTHING);
    expect(recordedHidden(chat.state(), FIRST)).toBeUndefined();

    await chat.say("Three");
    const again = { mood: { value: "furious", evidence: "reply 3" } };
    await chat.answer({ cast: { Ilse: { hidden: again } }, absent: [] });
    chat.state().endCastHidden(FIRST, "mood");
    await chat.say("Four");
    // In the very words the owner ended, it is the keeper's fresh record.
    again.mood.evidence = "reply 4";
    await chat.answer({ cast: { Ilse: { hidden: again } }, absent: [] });
    expect(chat.person("Ilse")?.hidden).toEqual({ mood: "furious" });
  });

  it("remove someone from every request until restored, though the story names them", async () => {
    const chat = await withIlse();
    chat.state().removeCast(FIRST);
    await chat.say("Two");
    expect(chat.generated[1]?.cast?.entries.map((entry) => entry.anchor.name)).toEqual(["Mara"]);
    expect(chat.given().map((entry) => entry.anchor.name)).toEqual(["Mara"]);
    await chat.answer(present("Ilse"));
    expect(chat.names()).toEqual(["Mara"]);
    chat.state().restoreCast(FIRST);
    expect(chat.names()).toEqual(["Ilse", "Mara"]);
  });

  it("keep someone removed when a newcomer to a full register took their place", async () => {
    const chat = castChat();
    const guests = Array.from({ length: CAST_LIMITS.entries }, (_, n) => `Guest ${n}`);
    await chat.say("One");
    await chat.answer(crowd(guests));
    chat.state().removeCast(chat.person("Guest 7")?.id ?? "");
    await chat.say("Two");
    await chat.answer(present("Tilda"));
    const after = [...guests.filter((name) => name !== "Guest 7"), "Tilda"];
    expect(chat.names()).toEqual(after);
    await chat.say("Three");
    await chat.answer(present("Guest 7"));
    expect(chat.names()).toEqual(after);
  });
});

describe("the card's sheet", () => {
  it("opens the chat: the keeper reads the greeting shown over it, once", async () => {
    const chat = castChat();
    chat.state().setGreetings(["Hello", "Good evening"]);
    await chat.sheet([AVA]);
    expect(chat.keeper[0]?.request).toMatchObject({
      mode: "seed",
      sheetFingerprint: FINGERPRINT,
      greeting: { at: 0, sheetRevision: 0 },
      register: { entries: [{ anchor: { name: "Ava Lind" } }] },
      turns: [{ role: "assistant", content: "Hello" }],
    });
    chat.state().pickGreeting(1);
    expect(chat.keeper[0]?.signal.aborted).toBe(true);
    expect(chat.keeper[1]?.request.greeting?.at).toBe(1);
    await chat.answer(NOTHING);
    chat.state().pickGreeting(1);
    await chat.say("Hi");
    expect(chat.keeper).toHaveLength(3);
    expect(chat.keeper[2]?.request.mode).toBe("update");
    expect(chat.sheets).toHaveLength(1);
  });

  it("asks no stored reading for a greeting of the chat's own or a corrected cast", async () => {
    const memory = castChat();
    memory.state().setGreetingChoices(() => [{ content: "You are back.", key: "memory" }]);
    await memory.sheet([AVA]);
    expect(memory.keeper[0]?.request).not.toHaveProperty("greeting");

    const corrected = castChat();
    corrected.state().setGreetings(["Hello"]);
    await corrected.sheet([AVA]);
    await corrected.refuse("unreachable");
    // A failed reading waits for Try again, whoever shows the greeting anew.
    corrected.state().setGreetings(["Hello"]);
    expect(corrected.keeper).toHaveLength(1);
    corrected.state().correctCast(AVA.id, { state: { mood: "calm" } });
    await corrected.retry();
    expect(corrected.keeper[1]?.request).not.toHaveProperty("greeting");
  });

  it("lands over a chat under way without another call", async () => {
    const chat = castChat();
    await chat.say("One");
    await chat.sheet([AVA]);
    await chat.answer(present("Ava Lind", { outfit: "coat" }));
    expect(chat.keeper).toHaveLength(1);
    expect(chat.names()).toEqual(["Ava Lind"]);
    expect(chat.person("Ava Lind")).toMatchObject({
      anchor: { hair: "copper" },
      state: { outfit: "coat" },
    });
    await chat.say("Two");
    expect(chat.keeper[1]?.request.sheetFingerprint).toBe(FINGERPRINT);
  });

  it("belongs to one chat and one character", async () => {
    const chat = castChat();
    chat.state().setGreetings([]);
    chat.state().clear();
    expect(chat.sheets[0]?.signal.aborted).toBe(true);
    await chat.sheet([AVA], { at: 0 });
    expect(chat.state().cast.sheet).toBeNull();
    chat.state().setGreetings([]);
    await chat.sheet([AVA]);
    chat.selection.characterId = OTHER_CHARACTER;
    await chat.say("One");
    expect(chat.sheets.at(-1)?.characterId).toBe(OTHER_CHARACTER);
    expect(chat.state().cast).toMatchObject({ sheet: null, sheetStatus: "loading" });
  });

  it("is not taken from a card changed since, and Try again reads it before the keeper", async () => {
    const chat = castChat();
    await chat.say("One");
    await chat.sheet([AVA], { current: false });
    expect(chat.state().cast).toMatchObject({ sheet: null, sheetStatus: "failed" });
    await chat.refuse("cast_failed");
    await chat.retry();
    await chat.retry();
    expect(chat.sheets).toHaveLength(2);
    expect(chat.keeper).toHaveLength(1);
    await chat.sheet([AVA]);
    expect(chat.keeper).toHaveLength(2);
    expect(chat.keeper[1]?.request.sheetFingerprint).toBe(FINGERPRINT);
  });

  it.each([{ model: null }, { windowKnown: false }])(
    "waits without failing: %j",
    async (missing) => {
      const chat = castChat();
      Object.assign(chat.settings, missing);
      chat.state().setGreetings(["Hello"]);
      expect(chat.sheets).toHaveLength(0);
      expect(chat.state().cast.sheetStatus).toBe("waiting");
      Object.assign(chat.settings, { model: "cast-model", windowKnown: true });
      chat.state().castModelReady();
      await chat.sheet([AVA]);
      expect(chat.keeper).toHaveLength(1);
    },
  );
});

describe("people the notebook remembers", () => {
  it("are waited for by the first reply, which Stop still ends", async () => {
    const loading = deferred<CharacterMemory | undefined>();
    const chat = castChat({ memory: () => loading.promise });
    const stopped = chat.say("One");
    await tick();
    chat.state().stop();
    await stopped;
    const sending = chat.say("Two");
    await tick();
    expect(chat.generated).toHaveLength(0);
    loading.resolve(notebook([ILSE]));
    await sending;
    expect(chat.generated).toHaveLength(1);
    expect(chat.generated[0]?.cast?.entries[0]?.anchor).toMatchObject(ILSE);
  });

  it("join the card's, whose word wins, and never the player", async () => {
    const loading = deferred<CharacterMemory | undefined>();
    const chat = castChat({ memory: () => loading.promise });
    chat.selection.personaId = uuid(8);
    chat.state().setGreetings(["Hello"]);
    await chat.sheet([AVA]);
    expect(chat.keeper).toHaveLength(0);
    loading.resolve(notebook([{ name: "Ava Lind", hair: "black" }, ILSE, { name: "Rowan" }]));
    await tick();
    expect(chat.keeper).toHaveLength(1);
    expect(chat.given().map(({ anchor }) => [anchor.name, anchor.hair])).toEqual([
      ["Ava Lind", "copper"],
      ["Ilse Brandt", "black bob"],
    ]);
  });

  it("follow the notebook until the story has them", async () => {
    const chat = castChat({ memory: async () => notebook([ILSE, { name: "Wren" }]) });
    await chat.say("Ilse Brandt pours a drink.");
    await chat.answer(NOTHING);
    const id = chat.person("Ilse Brandt")?.id;
    expect(chat.names()).toEqual(["Ilse Brandt", "Wren"]);
    chat.state().remove(chat.reply(0).id);
    chat.state().receiveCastMemory(CHARACTER, notebook([], 2));
    chat.state().undoDelete();
    expect(chat.names()).toEqual(["Ilse Brandt"]);
    expect(chat.person("Ilse Brandt")?.id).toBe(id);
  });

  it("restart a keeper call when they change, not when other notes do", async () => {
    const chat = castChat({ memory: async () => notebook([ILSE]) });
    await chat.say("One");
    chat.state().receiveCastMemory(CHARACTER, notebook([ILSE], 2));
    await tick();
    expect(chat.keeper).toHaveLength(1);
    chat.state().receiveCastMemory(CHARACTER, notebook([{ name: "Wren" }], 3));
    await tick();
    expect(chat.keeper[0]?.signal.aborted).toBe(true);
    expect(chat.given().map((entry) => entry.anchor.name)).toEqual(["Wren"]);
  });
});

describe("what the player learned, between chats", () => {
  const DYED = "grey crop, dyed";
  const ruth = (known: Partial<Record<keyof CastAnchor, string | true>> = {}) => ({
    name: "Ruth Amsel",
    age: "51",
    hair: "grey crop",
    known,
  });
  /** A chat that remembers Ruth and finds out that her hair is dyed. */
  async function meetRuth(known: Parameters<typeof ruth>[0] = {}) {
    const chat = castChat({ memory: async () => notebook([ruth(known)]) });
    await chat.say("Ruth Amsel, are you there?");
    await chat.answer({
      cast: {
        "Ruth Amsel": {
          state: { present: true },
          discovered: { hair: { value: DYED, basis: "seen", evidence: "Ruth Amsel" } },
        },
      },
      absent: [],
    });
    const hears = (people: Parameters<typeof notebook>[0], revision: number) =>
      chat.state().receiveCastMemory(CHARACTER, notebook(people, revision));
    return {
      chat,
      hears,
      shown: () => discoveredRegister(chat.state()).entries[0]?.anchor,
      /** What the next memory is told the player knows. */
      learned: () => memoryContextAt(chat.state(), 2)?.[0]?.known,
    };
  }

  it("shows from the notebook as it is now, under what this chat found out", async () => {
    const { hears, shown, learned } = await meetRuth({ hair: true, relationship: "a friend" });
    expect(shown()).toMatchObject({ hair: DYED, relationship: "a friend", age: "" });
    hears([ruth()], 2);
    expect(shown()).toMatchObject({ hair: DYED, relationship: "" });
    expect(learned()).toEqual({ hair: DYED });
  });

  it("is not remembered again once the owner has the notebook forget it", async () => {
    const { hears, shown, learned } = await meetRuth();
    hears([ruth({ hair: DYED })], 2);
    expect(learned()).toEqual({ hair: DYED });
    hears([ruth()], 3);
    expect(learned()).toBeUndefined();
    expect(shown()?.hair).toBe(DYED);
  });

  it("is remembered again after a whole memory was forgotten, or the notebook turned off", async () => {
    const { chat, hears, learned } = await meetRuth();
    hears([ruth({ hair: DYED })], 2);
    const lines = notebook([ruth()]).state?.notebook.cast ?? [];
    chat.state().expectCastUndo(CHARACTER, uuid(77), lines);
    hears([ruth()], 3);
    expect(learned()).toEqual({ hair: DYED });
    chat.state().receiveCastMemory(CHARACTER, undefined);
    expect(chat.state().cast.forgotten).toEqual({});
  });

  it("is read from the last reply before the chat's end is remembered", async () => {
    const asked: RememberRequest[] = [];
    const chat = castChat({ remember: (request) => asked.push(request) });
    await chat.say("One");
    const ending = chat.state().rememberEnding();
    await tick();
    expect(asked).toHaveLength(0);
    await chat.answer(present("Ruth"));
    await ending;
    expect(asked[0]?.castContext?.[0]?.anchor.name).toBe("Ruth");
  });
});

it("gives the archivist the cast as it stood at the boundary, corrected", async () => {
  const chat = castChat();
  await chat.say("One");
  await chat.answer(present("Noor"));
  await chat.say("Two");
  await chat.answer(present("Later"));
  chat.state().correctCast(FIRST, { anchor: { hair: "silver" } });
  expect(memoryContextAt(chat.state(), 0)).toBeUndefined();
  expect(memoryContextAt(chat.state(), 2)).toMatchObject([
    { anchor: { name: "Noor", hair: "silver" } },
  ]);
});

it("pictures the people as they were when the picture was asked for", async () => {
  const chat = castChat();
  await chat.say("One");
  await chat.answer(present("Ilse", { outfit: "red dress" }));
  chat.state().pictureScene();
  await tick();
  chat.state().correctCast(FIRST, { state: { outfit: "coat" } });
  chat.state().retryScene(chat.state().scenes[0]?.id ?? "");
  await tick();
  expect(chat.scenes.map(({ source }) => source.includes("red dress"))).toEqual([true, true]);
});

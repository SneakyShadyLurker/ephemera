import { type EventsState, type LorebookState, MEMORY_GREETING } from "@ephemera/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "../testing.ts";
import { type GreetingChoice, hasChatContent, nextPrompt } from "./store.ts";
import {
  assistant,
  CLOCK,
  messageId,
  promptOf,
  shown,
  signedOut,
  testChat,
  texts,
} from "./store-testing.ts";
import { GenerationError } from "./transport.ts";

const aborted = () => new DOMException("aborted", "AbortError");

/** A chat with one answered turn: "hello", then "A". */
async function answered() {
  const chat = testChat();
  await chat.say("hello", "A");
  return chat;
}

/** As `answered`, the reply's second alternate "B" shown. */
async function twoAlternates() {
  const chat = await answered();
  await chat.answer(chat.state().swipe(1), "B");
  return chat;
}

const alternates = (chat: ReturnType<typeof testChat>) =>
  assistant(chat.state()).replies.map((reply) => reply.text);

afterEach(() => {
  vi.useRealTimers();
});

describe("send", () => {
  it("sends the draft with the selection and streams the reply into the chat", async () => {
    const chat = testChat({
      samplerPresetId: "sampler",
      promptPresetId: "prompt",
      characterId: "mara",
      personaId: "aria",
      reasoningEffort: "high",
    });
    const { state } = chat;
    state().setDraft("hello");
    const sending = state().send();
    expect(state().draft).toBe("");
    chat.sent().push("Hi");
    await tick();
    expect(shown(state())).toMatchObject({ text: "Hi", status: "streaming" });
    chat.sent().push("Hi there");
    chat.sent().finish();
    await sending;
    expect(texts(state())).toEqual(["hello", "Hi there"]);
    expect(shown(state()).status).toBe("complete");
    expect(state()).toMatchObject({ generating: false, generationEnd: "complete" });
    expect(chat.sent().request).toMatchObject({
      model: "model-a",
      samplerPresetId: "sampler",
      promptPresetId: "prompt",
      characterId: "mara",
      personaId: "aria",
      reasoningEffort: "high",
      clock: CLOCK,
      pickSeed: 1,
      cacheKey: "key-1",
      mode: "reply",
      messages: [{ role: "user", content: "hello" }],
    });
  });

  it("sends nothing without a model, a draft or a session, or while a reply streams", async () => {
    const chat = testChat({ model: null });
    const { state, selection, session, replies } = chat;
    state().setDraft("one");
    await state().send();
    selection.model = "model-a";
    session.signedIn = false;
    await state().send();
    session.signedIn = true;
    state().setDraft("   ");
    await state().send();
    expect(replies).toHaveLength(0);
    state().setDraft("one");
    void state().send();
    state().setDraft("two");
    await state().send();
    await state().swipe(1);
    state().remove(messageId(state(), 0));
    expect(replies).toHaveLength(1);
    expect(texts(state())).toEqual(["one", ""]);
  });

  it.each([
    ["fails as the request aborts", aborted()],
    ["just ends", undefined],
  ])("Stop keeps the partial reply when its stream %s", async (_, end) => {
    const chat = testChat();
    chat.state().setDraft("hello");
    const sending = chat.state().send();
    chat.sent().push("half a");
    await tick();
    chat.state().stop();
    expect(chat.sent().signal.aborted).toBe(true);
    chat.sent().finish(end);
    await sending;
    expect(shown(chat.state())).toMatchObject({ text: "half a", status: "stopped" });
    expect(shown(chat.state())).not.toHaveProperty("refusal");
  });

  it.each([
    [new TypeError("Failed to fetch"), { failure: "unreachable" }],
    [new GenerationError("stream"), { failure: "stream" }],
    [new GenerationError("provider", undefined, "upstream_busy"), { upstream: "upstream_busy" }],
    [new GenerationError("refused", "prompt_too_long"), { refusal: "prompt_too_long" }],
  ])("says why a reply failed (%s) and leaves it out of the next request", async (error, why) => {
    const chat = testChat();
    await chat.say("hello", "half", error);
    expect(shown(chat.state())).toMatchObject({ status: "failed", ...why });
    await chat.say("retry", "Hi");
    expect(chat.sent().request.messages.map((turn) => turn.content)).toEqual(["hello", "retry"]);
  });

  it("says a reply is reconnecting until its connection is back or the reply ended", async () => {
    const chat = testChat();
    chat.state().setDraft("hello");
    const sending = chat.state().send();
    chat.sent().reconnecting(true);
    expect(chat.state().reconnecting).toBe(true);
    chat.sent().reconnecting(false);
    expect(chat.state().reconnecting).toBe(false);
    chat.sent().reconnecting(true);
    chat.sent().finish(new GenerationError("stream"));
    await sending;
    expect(chat.state().reconnecting).toBe(false);
  });

  it("drops what a refused attempt wrote once the server starts over", async () => {
    const chat = testChat();
    chat.state().setDraft("hello");
    const sending = chat.state().send();
    chat.sent().push({ text: "abandoned", reasoning: "discard" });
    chat.sent().push({ text: "", reasoning: "", reset: true });
    chat.sent().push("Accepted");
    chat.sent().finish();
    await sending;
    expect(shown(chat.state())).toMatchObject({ text: "Accepted", reasoning: "", thoughtMs: null });
  });

  it("keeps the prompt sent and the model's counts for the inspector", async () => {
    const chat = testChat();
    await chat.say("hello", { text: "Hi", prompt: promptOf(), inputTokens: 7, cachedTokens: 4 });
    expect(chat.state().lastSent).toMatchObject({
      prompt: promptOf(),
      inputTokens: 7,
      cachedTokens: 4,
      outputTokens: null,
    });
  });
});

describe("Clear", () => {
  const CHARACTER = "3f6c1a52-8e4b-4c1d-9a2e-5b7d0c4e8f11";
  const prompt = promptOf({
    lorebookState: { characterId: CHARACTER, effects: [{ index: 0, digest: "ab12", start: 2 }] },
    eventsState: { characterId: CHARACTER, fired: [{ id: CHARACTER, start: 1 }] },
    macroState: { local: { mood: "calm" }, global: { seen: "yes" } },
  });

  it("empties the chat, aborts its reply and drops what still arrives of it", async () => {
    const chat = testChat();
    const { state, store } = chat;
    const { epoch, pickSeed, cacheKey } = state();
    await chat.say("hello", { text: "Hi", prompt });
    state().startEdit(messageId(state(), 0));
    state().setDraft("next");
    const old = state().send();
    chat.sent().reconnecting(true);
    chat.sent().push({ text: "partial", prompt });
    state().setDraft("unsent");
    await tick();

    state().clear();
    const cleared = {
      messages: [],
      draft: "",
      editing: null,
      deleted: null,
      lastSent: null,
      lorebookState: null,
      eventsState: null,
      preview: { status: "idle", prompt: null, draftIndex: null },
      generating: false,
      reconnecting: false,
      pending: null,
    };
    expect(state()).toMatchObject({ epoch: epoch + 1, ...cleared });
    expect(state().macroState).toEqual({ local: {}, global: {} });
    expect(state().usage.calls).toEqual([]);
    expect(state().pickSeed).not.toBe(pickSeed);
    expect(state().cacheKey).not.toBe(cacheKey);
    const late = chat.sent();
    expect(late.signal.aborted).toBe(true);
    const settled = store.getState();
    late.reconnecting(true);
    late.push({ text: "late", prompt, inputTokens: 9 });
    await tick();
    expect(state()).toBe(settled);

    // The next chat is not disturbed by the old one's end.
    state().setDraft("again");
    const fresh = state().send();
    late.finish(new Error("aborted"));
    await old;
    expect(state().generating).toBe(true);
    await chat.answer(fresh, "Welcome.");
    expect(texts(state())).toEqual(["again", "Welcome."]);
    expect(chat.sent().request).not.toHaveProperty("lorebookState");
  });

  it.each([
    ["alternate", "swipe"],
    ["continuation", "continueReply"],
    ["draft of Write for me", "impersonate"],
  ] as const)("drops a late %s", async (_, action) => {
    const chat = await answered();
    const running = chat.state()[action](1);
    await tick();
    chat.state().clear();
    await chat.answer(running, "late");
    expect(chat.state()).toMatchObject({ messages: [], draft: "", generating: false });
  });
});

describe("preview", () => {
  it("follows the draft after a pause, not while a reply streams or signed out", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { state, previews, sent, session } = testChat();
    state().setDraft("a");
    state().setDraft("ab");
    await vi.runAllTimersAsync();
    expect(previews.map(({ request }) => request.messages)).toEqual([
      [{ role: "user", content: "ab" }],
    ]);
    expect(previews[0]?.request).not.toHaveProperty("cacheKey");

    const sending = state().send();
    expect(previews[0]?.signal.aborted).toBe(true);
    await vi.runAllTimersAsync();
    expect(previews).toHaveLength(1);
    sent().finish();
    await sending;
    await vi.runAllTimersAsync();
    expect(previews).toHaveLength(2);
    session.signedIn = false;
    state().setDraft("later");
    await vi.runAllTimersAsync();
    expect(previews).toHaveLength(2);
  });

  it("shows the newest answer, or why the next prompt is refused", async () => {
    const chat = await answered();
    chat.state().setDraft("a draft");
    const stale = await chat.preview();
    const newer = await chat.preview();
    expect(stale.signal.aborted).toBe(true);
    stale.answer({ ok: true, prompt: promptOf({ estimate: 1 }) });
    await tick();
    expect(chat.state().preview.status).toBe("loading");
    newer.answer({ ok: true, prompt: promptOf({ estimate: 2 }) });
    await tick();
    expect(chat.state().preview).toMatchObject({ status: "ready", draftIndex: 2 });
    expect(nextPrompt(chat.state())?.estimate).toBe(2);

    (await chat.preview()).answer({ ok: false, error: "prompt_too_long" });
    await tick();
    expect(chat.state().preview.status).toBe("prompt_too_long");
    expect(nextPrompt(chat.state())).toBeNull();
  });
});

describe("greetings", () => {
  it("open an empty chat, switch without a request and go with the first message", async () => {
    const chat = testChat();
    const { state, replies } = chat;
    state().setGreetings(["One.", "Two.", "Three."]);
    expect(hasChatContent(state())).toBe(false);
    for (let step = 0; step < 3; step++) await state().swipe(1);
    expect(texts(state())).toEqual(["Three."]);
    state().pickGreeting(1);
    await state().continueReply();
    expect(replies).toHaveLength(0);
    await chat.say("hello", "Hi");
    expect(chat.sent().request.messages).toEqual([
      { role: "assistant", content: "Two." },
      { role: "user", content: "hello" },
    ]);
    state().setGreetings(["Another."]);
    expect(texts(state())).toEqual(["Two.", "hello", "Hi"]);
  });

  it("are refilled while untouched, keeping the one shown; an edited or deleted one stays so", () => {
    const { state } = testChat();
    const opening: GreetingChoice = { content: "The pier.", key: MEMORY_GREETING };
    const card = (name: string): GreetingChoice[] => [
      { content: `Hi, ${name}.`, key: "card:0" },
      { content: `Bye, ${name}.`, key: "card:1" },
    ];
    state().setGreetingChoices(() => card("Ash"));
    void state().swipe(1);
    state().setGreetingChoices(() => [opening, ...card("Wren")]);
    expect(texts(state())).toEqual(["Bye, Wren."]);
    state().edit(messageId(state(), 0), "Mine.");
    expect(hasChatContent(state())).toBe(true);
    state().setGreetings(["Hi, Kai."]);
    expect(texts(state())).toEqual(["Mine."]);
    state().remove(messageId(state(), 0));
    state().setGreetings(["Hi, Kai."]);
    expect(state().messages).toEqual([]);
    state().undoDelete();
    expect(texts(state())).toEqual(["Mine."]);
  });

  it("leave with a move to a character without any", () => {
    const { state } = testChat();
    state().setGreetings(["One."]);
    state().setGreetings([]);
    expect(state().messages).toEqual([]);
  });

  it("say they did not load only while the chat waits for one", async () => {
    const chat = testChat();
    chat.state().setGreetingFailed(true);
    expect(chat.state().greetingFailed).toBe(true);
    chat.state().setGreetings(["One."]);
    expect(chat.state().greetingFailed).toBe(false);
    await chat.say("hello", "Hi");
    chat.state().setGreetingFailed(true);
    expect(chat.state().greetingFailed).toBe(false);
  });
});

describe("alternates", () => {
  it("are written from the history before the reply, kept beside it, and the shown one is sent", async () => {
    const chat = await twoAlternates();
    expect(chat.sent().request).toMatchObject({
      generationType: "swipe",
      messages: [{ role: "user", content: "hello" }],
    });
    expect(alternates(chat)).toEqual(["A", "B"]);
    void chat.state().swipe(-1);
    await chat.answer(chat.state().regenerate(), "C");
    expect(alternates(chat)).toEqual(["C", "B"]);
    expect(chat.replies).toHaveLength(3);
    void chat.state().swipe(1);
    await chat.say("next", "D");
    expect(chat.sent().request.messages[1]).toMatchObject({ role: "assistant", content: "B" });
  });

  it("need a user turn to answer", async () => {
    const chat = await answered();
    chat.state().remove(messageId(chat.state(), 0));
    await chat.state().swipe(1);
    await chat.state().regenerate();
    expect(chat.replies).toHaveLength(1);
  });

  it.each([
    ["fails", { text: "lost" }, new Error("upstream"), {}],
    ["is blank", { text: "  " }, undefined, {}],
    [
      "is filtered",
      { text: "cut", finishReason: "content-filter" as const },
      undefined,
      { failedUpstream: "upstream_refused" },
    ],
  ])(
    "Replace and Continue put the reply back when the new text %s",
    async (_, update, error, why) => {
      const chat = await answered();
      const before = shown(chat.state());
      await chat.answer(chat.state().regenerate(), update, error);
      expect(shown(chat.state())).toEqual({ ...before, failed: "replace", ...why });
      await chat.answer(chat.state().continueReply(), update, error);
      expect(shown(chat.state())).toMatchObject({
        text: "A",
        status: "complete",
        failed: "continue",
        ...why,
      });
      expect(chat.state().generationEnd).toBe(error === undefined ? "complete" : "failed");
    },
  );
});

describe("Continue and Write for me", () => {
  it("Continue adds to the reply, an echo of it never shown", async () => {
    const chat = testChat();
    await chat.say("hello", { text: "She waits", finishReason: "length" });
    const seen = new Set<string>();
    const unsubscribe = chat.store.subscribe((state) => seen.add(texts(state).at(-1) ?? ""));
    const continuing = chat.state().continueReply();
    expect(chat.sent().request).toMatchObject({
      mode: "continue",
      messages: [{ content: "hello" }, { role: "assistant", content: "She waits" }],
    });
    for (const text of ["She", "She waits", "She waits for rain."]) {
      chat.sent().push(text);
      await tick();
    }
    chat.sent().finish();
    await continuing;
    unsubscribe();
    expect([...seen]).toEqual(["She waits", "She waits for rain."]);
    expect(shown(chat.state()).status).toBe("complete");
    expect(shown(chat.state())).not.toHaveProperty("finishReason");
  });

  it("a filtered reply shows, but is neither continued nor sent until it is edited", async () => {
    const chat = testChat();
    await chat.say("hello", { text: "Cut", reasoning: "why", finishReason: "content-filter" });
    expect(texts(chat.state())).toEqual(["hello", "Cut"]);
    await chat.state().continueReply();
    expect(chat.replies).toHaveLength(1);
    await chat.say("next", "B");
    expect(chat.sent().request.messages).toHaveLength(2);
    chat.state().edit(messageId(chat.state(), 1), "Mine");
    await chat.say("again", "C");
    expect(chat.sent().request.messages[1]).toEqual({ role: "assistant", content: "Mine" });
  });

  it("Write for me fills the empty composer, never the chat", async () => {
    const chat = await answered();
    chat.state().setDraft("mine");
    await chat.state().impersonate();
    expect(chat.replies).toHaveLength(1);
    chat.state().setDraft("");
    const writing = chat.state().impersonate();
    expect(chat.sent().request.mode).toBe("impersonate");
    chat.sent().push("I hes");
    await tick();
    chat.state().stop();
    chat.sent().finish();
    await writing;
    expect(chat.state()).toMatchObject({ draft: "I hes", impersonation: { status: "stopped" } });
    expect(texts(chat.state())).toEqual(["hello", "A"]);
    chat.state().setDraft("");
    await chat.answer(chat.state().impersonate(), { text: "Cut", finishReason: "content-filter" });
    expect(chat.state()).toMatchObject({ draft: "", impersonation: { status: "failed" } });
  });
});

describe("edit and delete", () => {
  it("an edit changes the shown text only once it is saved, and never while a reply streams", async () => {
    const chat = await twoAlternates();
    const { state } = chat;
    state().startEdit(messageId(state(), 1));
    state().setEditText("   ");
    expect(state().saveEdit()).toBe(false);
    state().setEditText("B, edited");
    state().setDraft("next");
    const sending = state().send();
    expect(state().saveEdit()).toBe(false);
    await chat.answer(sending, "C");
    expect(state().editing?.text).toBe("B, edited");
    expect(state().saveEdit()).toBe(true);
    const [, reply] = state().messages;
    expect(reply?.role === "assistant" && reply.replies.map((other) => other.text)).toEqual([
      "A",
      "B, edited",
    ]);
  });

  it("an open edit closes with its message or when another alternate shows", async () => {
    const chat = await twoAlternates();
    const { state } = chat;
    state().startEdit(messageId(state(), 1));
    state().setEditText("for B only");
    void state().swipe(-1);
    expect(state().editing).toBeNull();
    state().removeAlternate();
    state().startEdit(messageId(state(), 1));
    state().undoDelete();
    expect(state().editing).toBeNull();
    state().startEdit(messageId(state(), 0));
    state().remove(messageId(state(), 0));
    expect(state().saveEdit()).toBe(false);
    expect(alternates(chat)).toEqual(["A", "B"]);
  });

  it("a deleted message, everything from one on, or an alternate comes back with Undo", async () => {
    const chat = await twoAlternates();
    const { state } = chat;
    await chat.say("second", "C");
    state().remove(messageId(state(), 1));
    expect(texts(state())).toEqual(["hello", "second", "C"]);
    state().undoDelete();
    state().removeFrom(messageId(state(), 1));
    expect(texts(state())).toEqual(["hello"]);
    state().undoDelete();
    expect(texts(state())).toEqual(["hello", "B", "second", "C"]);

    state().removeFrom(messageId(state(), 2));
    state().removeAlternate();
    expect(alternates(chat)).toEqual(["A"]);
    state().undoDelete();
    expect(alternates(chat)).toEqual(["A", "B"]);
    expect(texts(state())).toEqual(["hello", "B"]);
    state().remove(messageId(state(), 1));
    state().edit(messageId(state(), 0), "changed");
    expect(state().deleted).toBeNull();
  });
});

it("reasoning is timed, edited, and sent back as the prompt preset says", async () => {
  let now = 1_000;
  const chat = testChat({}, { now: () => now });
  const { state, selection } = chat;
  state().setDraft("one");
  const sending = state().send();
  chat.sent().push({ text: "", reasoning: "Plan" });
  await tick();
  now = 4_200;
  await chat.answer(sending, { text: "Hi", reasoning: "Plan" });
  expect(shown(state())).toMatchObject({ reasoning: "Plan", thoughtMs: 3_200 });
  state().startEdit(messageId(state(), 1), "reasoning");
  state().setEditText("Better plan");
  expect(state().saveEdit()).toBe(true);
  await chat.say("two", { text: "Ho", reasoning: "Second" });
  const sentBack = async () => {
    await chat.say("next", "Reply");
    return chat.sent().request.messages.flatMap((turn) => turn.reasoning ?? []);
  };
  expect(await sentBack()).toEqual(["Better plan", "Second"]);
  selection.reasoning = { addToPrompts: true, maxAdditions: 1 };
  expect(await sentBack()).toEqual(["Second"]);
  selection.reasoning = { addToPrompts: false, maxAdditions: 1 };
  expect(await sentBack()).toEqual([]);
});

describe("a generation the sign-in redirect refused", () => {
  /** Runs `action` into the redirect; the session is gone until `resumed`. */
  async function refused(chat: ReturnType<typeof testChat>, action: Promise<unknown>) {
    chat.session.signedIn = false;
    chat.sent().finish(signedOut());
    await action;
    expect(chat.state().pending).not.toBeNull();
    chat.session.signedIn = true;
  }
  async function resumed(chat: ReturnType<typeof testChat>, text: string) {
    const resuming = chat.state().resume();
    await chat.answer(resuming, text);
    expect(await resuming).toBe(true);
    await tick();
    // Once is once.
    expect(await chat.state().resume()).toBe(false);
  }

  it("a send keeps its turn and goes out once in place, the new draft untouched", async () => {
    const chat = await answered();
    chat.state().setDraft("Where to?");
    await refused(chat, chat.state().send());
    expect(shown(chat.state())).toMatchObject({ text: "", status: "waiting" });
    chat.state().setDraft("And then?");
    await resumed(chat, "Downriver.");
    expect(texts(chat.state())).toEqual(["hello", "A", "Where to?", "Downriver."]);
    expect(chat.state().draft).toBe("And then?");
  });

  it.each([
    ["regenerate", "regenerate", ["hello", "New."], ""],
    ["continueReply", "continue", ["hello", "A New."], ""],
    ["impersonate", "impersonate", ["hello", "A"], "New."],
  ] as const)(
    "%s leaves the chat as it was, then does what was asked",
    async (action, type, after, draft) => {
      const chat = await answered();
      const before = shown(chat.state());
      await refused(chat, chat.state()[action]());
      expect(shown(chat.state())).toMatchObject({ text: "A", status: "complete" });
      expect(shown(chat.state()).failed).toBe(before.failed);
      await resumed(chat, "New.");
      expect(chat.sent().request.generationType).toBe(type);
      expect(texts(chat.state())).toEqual(after);
      expect(chat.state().draft).toBe(draft);
    },
  );

  it("is dropped with the alternate or message it was for, and by Clear", async () => {
    const gone: ((chat: ReturnType<typeof testChat>) => void)[] = [
      (chat) => chat.state().removeAlternate(),
      (chat) => chat.state().remove(messageId(chat.state(), 1)),
      (chat) => chat.state().clear(),
    ];
    for (const drop of gone) {
      const chat = await twoAlternates();
      await refused(chat, chat.state().regenerate());
      drop(chat);
      expect(await chat.state().resume()).toBe(false);
      expect(chat.replies).toHaveLength(3);
    }
  });

  it("goes at once when the session is back, but only after the renewal's saves", async () => {
    const chat = testChat();
    chat.session.resumable = false;
    chat.state().setDraft("hello");
    const sending = chat.state().send();
    chat.sent().finish(signedOut());
    await sending;
    await tick();
    expect(chat.replies).toHaveLength(1);
    chat.session.resumable = true;
    const resuming = chat.state().resume();
    // Refused again for the older sign-in: this time nothing holds it.
    chat.sent().finish(signedOut());
    await resuming;
    await tick();
    expect(chat.replies).toHaveLength(3);
  });

  it("gives way to a new send, its slot shown as not sent", async () => {
    const chat = testChat();
    chat.state().setDraft("hello");
    await refused(chat, chat.state().send());
    await chat.say("again", "Hi.");
    expect(chat.state().pending).toBeNull();
    const [, first] = chat.state().messages;
    expect(first?.role === "assistant" && first.replies[0]?.status).toBe("failed");
  });

  it("is not retried once text arrived", async () => {
    const chat = testChat();
    await chat.say("hello", "Half a", signedOut());
    expect(shown(chat.state())).toMatchObject({ text: "Half a", status: "failed" });
    expect(chat.state().pending).toBeNull();
  });
});

describe("the lorebook's and the events' state", () => {
  const CHARACTER = "3f6c1a52-8e4b-4c1d-9a2e-5b7d0c4e8f11";
  const [A, B] = ["7d0b2c1e-4f3a-4b5c-8d6e-0a1b2c3d4e5f", "8e1c3d2f-5a4b-4c6d-9e7f-1b2c3d4e5f60"];
  const book = (start: number): LorebookState => ({
    characterId: CHARACTER,
    effects: [{ index: 0, digest: "ab12", start }],
  });
  const fired = (...records: [id: string, start: number][]): EventsState => ({
    characterId: CHARACTER,
    fired: records.map(([id, start]) => ({ id, start })),
  });

  it("follow each prompt sent, whatever becomes of its reply, and never a preview", async () => {
    const chat = testChat();
    const states = { lorebookState: book(2), eventsState: fired([A, 1]) };
    await chat.say("hello", { text: "", prompt: promptOf(states) }, new Error("upstream"));
    expect(chat.state()).toMatchObject(states);
    const preview = await chat.preview();
    expect(preview.request).toMatchObject(states);
    preview.answer({
      ok: true,
      prompt: promptOf({ lorebookState: book(9), eventsState: fired([B, 9]) }),
    });
    await tick();
    expect(chat.state()).toMatchObject(states);
    // The server leaves out an empty state.
    await chat.say("next", { text: "B", prompt: promptOf() });
    expect(chat.sent().request).toMatchObject(states);
    expect(chat.state()).toMatchObject({ lorebookState: null, eventsState: null });
  });

  it("the events move with the turns deleted, brought back or edited into the history", async () => {
    const chat = testChat();
    const { state } = chat;
    await chat.say("hello", { text: "A", prompt: promptOf({ eventsState: fired([A, 1]) }) });
    const both = fired([A, 1], [B, 3]);
    await chat.say("next", { text: "B", prompt: promptOf({ eventsState: both }) });
    state().remove(messageId(state(), 1));
    expect(state().eventsState).toEqual(fired([B, 2]));
    state().undoDelete();
    expect(state().eventsState).toEqual(both);
    state().removeFrom(messageId(state(), 2));
    expect(state().eventsState).toEqual(fired([A, 1]));
    state().undoDelete();
    expect(state().eventsState).toEqual(both);

    const failed = testChat();
    await failed.say("hello", "", new Error("upstream"));
    const prompt = promptOf({ eventsState: fired([B, 2]) });
    await failed.say("again", { text: "B", prompt });
    failed.state().edit(messageId(failed.state(), 1), "Written by hand");
    expect(failed.state().eventsState).toEqual(fired([B, 3]));
  });
});

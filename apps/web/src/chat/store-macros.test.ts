import { defaultPromptPreset, fillChatText, type MacroState } from "@ephemera/core";
import { describe, expect, it } from "vitest";
import { tick } from "../testing.ts";
import type { ChatDeps, GreetingChoice, MacroSubject, Selection, SubjectResult } from "./store.ts";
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

/** Synthetic values only: a persona and the built-in preset. */
const loaded = (
  name: string | null = "Ash",
  change: Partial<MacroSubject> = {},
): SubjectResult => ({
  ok: true,
  subject: {
    character: null,
    persona: name === null ? null : { name, description: "" },
    preset: defaultPromptPreset(),
    ...change,
  },
});

/** A chat that fills macros from `subject`. */
const macroChat = (
  subject: (selection: Selection) => Promise<SubjectResult> = async () => loaded(),
  deps: Partial<ChatDeps> = {},
) => testChat({}, { subject, random: () => 0.5, ...deps });

const vars = (local: Record<string, string>, global: Record<string, string> = {}): MacroState => ({
  local,
  global,
});

/** Past the macro limits: a variable too large, after one that would have been set. */
const TOO_MUCH = `{{setvar::kept::1}}{{setvar::big::${"x".repeat(70_000)}}}Too much`;

describe("macros in a chat", () => {
  it("are filled once for each message and reply, committed once, and never by a preview", async () => {
    const chat = macroChat();
    const { state } = chat;
    const raw = "{{setglobalvar::seen::yes}}Turn {{getvar::turn}}";
    state().setDraft("{{setvar::mood::calm}}I am {{user}}, {{getvar::mood}}.");
    const first = state().send();
    await tick();
    expect(chat.sent().request).toMatchObject({
      macroState: vars({ mood: "calm" }),
      messages: [{ role: "user", content: "I am Ash, calm.", name: "Ash" }],
    });
    // The prompt's effects commit as it arrives, the output's once it ends.
    chat.sent().push({ text: raw, prompt: promptOf({ macroState: vars({ turn: "1" }) }) });
    await tick();
    expect(state().macroState).toEqual(vars({ turn: "1" }));
    chat.sent().finish();
    await first;
    const committed = vars({ turn: "1" }, { seen: "yes" });
    expect(shown(state()).text).toBe("Turn 1");
    expect(state().macroState).toEqual(committed);

    state().setDraft("{{setvar::mood::tense}}Again");
    const preview = await chat.preview();
    expect(preview.request.macroState?.local.mood).toBe("tense");
    expect(preview.request.messages.at(-1)?.content).toBe("Again");
    preview.answer({ ok: true, prompt: promptOf({ macroState: vars({ mood: "bogus" }) }) });
    await tick();
    expect(state().macroState).toEqual(committed);

    // The model's own text goes back as it wrote it, for the server to fill.
    await chat.answer(state().send(), "Yes.");
    expect(chat.sent().request.messages[1]).toEqual({
      role: "assistant",
      content: raw,
      macroEligible: true,
      scanText: "Turn 1",
    });
  });

  it("a send retried after a sign-in is not filled again", async () => {
    const chat = macroChat();
    chat.state().setDraft("{{addvar::n::1}}Hi");
    const sending = chat.state().send();
    await tick();
    chat.session.signedIn = false;
    chat.sent().finish(signedOut());
    await sending;
    chat.session.signedIn = true;
    await chat.answer(chat.state().resume(), "Back.");
    expect(chat.sent().request).toMatchObject({
      macroState: vars({ n: "1" }),
      messages: [{ role: "user", content: "Hi" }],
    });
  });

  it("only the greeting shown sets variables, from the state before any greeting", () => {
    const { state } = macroChat();
    const evaluate = (macroState: MacroState): GreetingChoice[] =>
      ["{{addvar::n::1}}One.", "{{setglobalvar::picked::two}}Two."].map((raw, at) => ({
        key: `card:${at}`,
        ...fillChatText(raw, {
          character: null,
          persona: null,
          clock: CLOCK,
          pickSeed: 1,
          random: () => 0.5,
          macroState,
        }),
        rawText: raw,
      }));
    state().setGreetingChoices(evaluate);
    expect(state().macroState).toEqual(vars({ n: "1" }));
    void state().swipe(1);
    expect(state().macroState).toEqual(vars({}, { picked: "two" }));
    state().setGreetingChoices(evaluate);
    state().pickGreeting(0);
    expect(state().macroState).toEqual(vars({ n: "1" }));
  });

  it("the greeting goes as shown and each message keeps the persona it was sent as", async () => {
    let name: string | null = "Ash";
    const chat = macroChat(async () => loaded(name));
    chat
      .state()
      .setGreetingChoices(() => [
        { key: "card:0", content: "Hello1", rawText: "Hello{{incvar::n}}" },
      ]);
    await chat.say("one", "A");
    name = "Wren";
    await chat.say("two", "B");
    name = null;
    await chat.say("three", "C");
    const { messages } = chat.sent().request;
    expect(messages[0]).toEqual({ role: "assistant", content: "Hello1" });
    expect(messages.flatMap((turn) => (turn.role === "user" ? [turn.name] : []))).toEqual([
      "Ash",
      "Wren",
      "User",
    ]);
  });

  it("Write for me's draft is filled once it ends", async () => {
    const chat = macroChat();
    await chat.answer(chat.state().impersonate(), "{{setvar::w::1}}I wave, {{user}}.");
    expect(chat.state()).toMatchObject({ draft: "I wave, Ash.", macroState: vars({ w: "1" }) });
  });

  it("a request says how long the user was away, which alternate shows and what is typed", async () => {
    let now = CLOCK.now;
    const chat = macroChat(undefined, { clock: () => ({ ...CLOCK, now }), isMobile: () => true });
    await chat.say("one", { text: "A", prompt: promptOf({ firstIncludedMessageId: 0 }) });
    now += 3 * 60 * 60 * 1000;
    await chat.say("two", "B");
    expect(chat.sent().request.macroRuntime).toMatchObject({
      firstIncludedMessageId: 0,
      isMobile: true,
      idleDuration: "3 hours",
      input: "",
    });
    await chat.answer(chat.state().swipe(1), "C");
    chat.state().setDraft("draft");
    await chat.answer(chat.state().continueReply(), "more");
    expect(chat.sent().request.macroRuntime).toMatchObject({
      currentSwipeId: 1,
      lastSwipeId: 1,
      input: "draft",
    });
  });
});

describe("macros in a continued or replaced reply", () => {
  it("only what a Continue adds is filled; edited text stays as written", async () => {
    const chat = macroChat();
    const { state } = chat;
    await chat.say("hello", "{{setvar::mood::calm}}She is {{getvar::mood}}");
    await chat.answer(state().continueReply(), "and {{user}} waits.");
    expect(shown(state()).text).toBe("She is calm and Ash waits.");

    const literal = "{{setvar::x::5}}Edited";
    state().edit(messageId(state(), 1), literal);
    await chat.answer(state().continueReply(), `${literal} {{incvar::n}} more`);
    expect(chat.sent().request.messages[1]).toEqual({ role: "assistant", content: literal });
    expect(shown(state()).text).toBe(`${literal} 1 more`);
    expect(state().macroState).toEqual(vars({ mood: "calm", n: "1" }));
    const continued = shown(state());

    await chat.answer(state().continueReply(), "{{incvar::n}} lost", new Error("upstream"));
    await chat.answer(state().regenerate(), "{{incvar::n}} lost", new Error("upstream"));
    expect(shown(state())).toEqual({ ...continued, failed: "replace" });
    expect(state().macroState.local.n).toBe("1");
    await chat.say("next", "B");
    expect(chat.sent().request.messages[1]).toEqual({
      role: "assistant",
      content: `${literal} {{incvar::n}} more`,
      macroEligible: true,
      scanText: `${literal} 1 more`,
      macroPrefixLength: `${literal} `.length,
    });
  });

  it("a reply past the macro limits stays as written, literal, and sets nothing", async () => {
    const chat = macroChat();
    await chat.say("one", TOO_MUCH);
    expect(shown(chat.state())).toMatchObject({ text: TOO_MUCH, status: "complete" });
    expect(chat.state().macroNotice).toBe("output");
    expect(chat.state().macroState).toEqual(vars({}));
    await chat.answer(chat.state().continueReply(), TOO_MUCH.replace("Too", "Far too"));
    expect(chat.state().macroNotice).toBe("output");
    expect(chat.state().macroState).toEqual(vars({}));
    await chat.say("two", "Fine.");
    expect(chat.state().macroNotice).toBeNull();
    expect(chat.sent().request.messages[1]).toEqual({
      role: "assistant",
      content: `${TOO_MUCH} ${TOO_MUCH.replace("Too", "Far too")}`,
    });
  });
});

describe("while the character, persona and preset load", () => {
  it.each([
    [{ ok: false } as const, "{{setvar::a::1}}Hi", "unavailable"],
    [{ ok: false, reason: "context_window_unknown" } as const, "Hi", "window"],
    [loaded(), "{{setvar::a::1}}", "empty"],
    [loaded(), TOO_MUCH, "limit"],
  ])("a message that cannot go keeps the draft and says why (%#)", async (subject, draft, why) => {
    const chat = macroChat(async () => subject);
    chat.state().setDraft(draft);
    await chat.state().send();
    expect(chat.state()).toMatchObject({ draft, macroNotice: why, messages: [] });
    expect(chat.state().macroState).toEqual(vars({}));
    expect(chat.replies).toHaveLength(0);
  });

  /** A subject that loads at once, or, while held, once released. */
  function heldSubject() {
    let gate = Promise.withResolvers<void>();
    gate.resolve();
    return {
      load: async () => {
        await gate.promise;
        return loaded();
      },
      hold: () => {
        gate = Promise.withResolvers<void>();
      },
      release: () => gate.resolve(),
    };
  }

  it("a Clear ends the send, and the new chat's own goes once", async () => {
    const subject = heldSubject();
    const chat = macroChat(subject.load);
    subject.hold();
    chat.state().setDraft("{{setvar::a::1}}old");
    const old = chat.state().send();
    chat.state().clear();
    chat.state().setDraft("new");
    const fresh = chat.state().send();
    subject.release();
    await old;
    await chat.answer(fresh, "Hi");
    expect(chat.replies).toHaveLength(1);
    expect(texts(chat.state())).toEqual(["new", "Hi"]);
    expect(chat.state().macroState).toEqual(vars({}));
  });

  it("an action on a reply gives way to what the owner did to it meanwhile", async () => {
    const subject = heldSubject();
    const chat = macroChat(subject.load);
    const { state } = chat;
    await chat.say("hello", "A");
    await chat.answer(state().swipe(1), "B");
    const raced = async (act: () => Promise<void>, meanwhile: () => void) => {
      subject.hold();
      const acting = act();
      meanwhile();
      subject.release();
      await acting;
      expect(state().macroNotice).toBe("changed");
    };
    await raced(state().regenerate, () => void state().swipe(-1));
    await raced(state().continueReply, () => void state().swipe(1));
    await raced(state().appendAlternate, () => state().edit(messageId(state(), 1), "Mine"));
    expect(assistant(state()).replies.map((reply) => reply.text)).toEqual(["A", "Mine"]);
    await raced(state().regenerate, () => state().remove(messageId(state(), 1)));
    expect(texts(state())).toEqual(["hello"]);
    expect(chat.replies).toHaveLength(2);
  });
});

import type {
  ArtStreamEvent,
  BrainstormOption,
  CreatorBrainstormEvent,
  CreatorBrainstormRequest,
  CreatorCardEvent,
} from "@ephemera/core";
import { describe, expect, it, vi } from "vitest";
import { SignedOut } from "../signin/signin.ts";
import { controlled, tick } from "../testing.ts";
import type { StreamArt } from "./art-slice.ts";
import type { StreamBrainstorm } from "./brainstorm-slice.ts";
import { createCreatorStore, type StreamCard } from "./store.ts";

/** Idea `n` of a list told apart by `tag`. */
const idea = (n: number, tag = "a"): BrainstormOption => ({
  pitch: `Idea ${n} of ${tag}`,
  brief: `Brief ${n} of ${tag}.`,
});
const list = (tag: string) => Array.from({ length: 10 }, (_, n) => idea(n + 1, tag));

function setup(refuse?: () => Promise<never> | undefined) {
  const ideas = controlled<CreatorBrainstormEvent>();
  const store = createCreatorStore({
    streamBrainstorm: ((request: unknown, signal: AbortSignal) =>
      refuse?.() ?? ideas.open(request, signal)) as StreamBrainstorm,
    streamCard: controlled<CreatorCardEvent>().open as StreamCard,
    streamArt: controlled<ArtStreamEvent>().open as StreamArt,
    artStatus: async () => ({ state: "off" }),
    saveCard: async () => ({ ok: true }),
    savePortrait: async () => ({ ok: true, version: 1 }),
  });
  const state = () => store.getState();
  const session = () => state().brainstorm;
  const request = () => ideas.calls.at(-1)?.request as CreatorBrainstormRequest;
  const send = async (...events: CreatorBrainstormEvent[]) => {
    for (const event of events) ideas.push(event);
    await tick();
  };
  const written = (n: number, tag: string): CreatorBrainstormEvent => ({
    type: "option",
    index: n - 1,
    option: idea(n, tag),
  });
  const ask = async () => {
    state().openBrainstorm();
    state().askIdeas("Something slow", "model-a", "provider-default");
    await tick();
  };
  const adjust = async (feedback = "") => {
    state().setIdeasFeedback(feedback);
    state().adjustIdeas(feedback, "model-a", "provider-default");
    await tick();
  };
  const switchKind = async (kind: "subject" | "group") => {
    state().switchIdeasKind(kind, "model-a", "provider-default");
    await tick();
  };
  /** A first round read as a Scenario, with list `a`. */
  const first = async () => {
    await ask();
    await send({ type: "kind", kind: "scenario" }, { type: "result", options: list("a") });
  };
  return { ideas, state, session, request, send, written, ask, adjust, switchKind, first };
}

describe("a round", () => {
  it("shows the kind read and the ideas as written, then settles on the result", async () => {
    const { session, request, send, written, ask } = setup();
    await ask();
    expect(session().status).toBe("classifying");
    expect(request()).toEqual({
      cacheKey: expect.any(String),
      description: "Something slow",
      rounds: [],
      model: "model-a",
    });
    await send({ type: "kind", kind: "scenario" }, written(1, "a"), written(2, "a"));
    expect(session()).toMatchObject({
      kind: "scenario",
      status: "writing",
      incoming: [idea(1), idea(2)],
    });
    await send({ type: "retry" });
    expect(session()).toMatchObject({ incoming: [], retried: true });
    await send({ type: "result", options: list("a") });
    expect(session()).toMatchObject({ status: "complete", options: list("a"), incoming: [] });
  });

  it("carries the last three lists with what was said of each", async () => {
    const { request, send, adjust, first } = setup();
    await first();
    for (const tag of ["b", "c", "d"]) {
      await adjust(`Then ${tag}`);
      await send({ type: "result", options: list(tag) });
    }
    await adjust("  ");
    expect(request()).toMatchObject({
      kind: "scenario",
      rounds: [
        { kind: "scenario", options: list("b"), feedback: "Then c" },
        { kind: "scenario", options: list("c"), feedback: "Then d" },
        { kind: "scenario", options: list("d") },
      ],
    });
  });

  it.each<[string, CreatorBrainstormEvent | "stop" | "end"]>([
    ["fails", { type: "error", code: "cut" }],
    ["breaks off", "end"],
    ["is stopped", "stop"],
  ])(
    "that %s without a list restores the one before, its kind and the feedback",
    async (_, end) => {
      const { ideas, state, session, request, send, adjust, switchKind, first } = setup();
      await first();
      state().setIdeasFeedback("Darker");
      await switchKind("group");
      if (end === "stop") state().stopIdeas();
      else if (end === "end") ideas.finish();
      else await send(end);
      await tick();
      expect(session()).toMatchObject({
        kind: "scenario",
        options: list("a"),
        rounds: [],
        feedback: "Darker",
      });
      await adjust("Darker");
      expect(request().rounds).toEqual([
        { kind: "scenario", options: list("a"), feedback: "Darker" },
      ]);
    },
  );

  it("keeps the ideas that arrived when it is stopped, and nothing later", async () => {
    const { state, session, send, written, adjust, first } = setup();
    await first();
    await adjust("Darker");
    await send(written(1, "b"), written(2, "b"));
    state().stopIdeas();
    const stopped = session();
    expect(stopped).toMatchObject({
      status: "stopped",
      options: [idea(1, "b"), idea(2, "b")],
      rounds: [{ kind: "scenario", options: list("a"), feedback: "Darker" }],
      feedback: "",
    });
    await send(written(3, "b"), { type: "result", options: list("c") });
    expect(session()).toEqual(stopped);
  });

  it("keeps feedback typed while it ran", async () => {
    const { state, session, send, adjust, first } = setup();
    await first();
    await adjust("Darker");
    state().setIdeasFeedback("Now lighter");
    await send({ type: "result", options: list("b") });
    expect(session().feedback).toBe("Now lighter");
  });

  it("whose kind stayed unclear goes on with the one chosen", async () => {
    const { session, request, send, ask, switchKind } = setup();
    await ask();
    await send({ type: "error", code: "kind_unclear" });
    expect(session()).toMatchObject({ status: "failed", failure: "kind_unclear", kind: null });
    await switchKind("group");
    expect(request()).toMatchObject({ kind: "group", rounds: [] });
  });

  it.each(["clear", "leave"] as const)("ends with the session on %s", async (action) => {
    const { ideas, state, session, send, adjust, first } = setup();
    await first();
    await adjust("Darker");
    state()[action]();
    expect(ideas.calls.at(-1)?.signal.aborted).toBe(true);
    await send({ type: "result", options: list("late") });
    expect(session()).toMatchObject({ status: "idle", request: "", options: [], rounds: [] });
  });
});

describe("an idea", () => {
  it("opens Describe with its brief, and its edit is remembered until a new list", async () => {
    const { state, session, send, adjust, first } = setup();
    await first();
    state().pickIdea(2, 480);
    expect(state()).toMatchObject({
      stage: "describe",
      kind: "scenario",
      description: idea(3).brief,
    });
    state().setDescription("My own take");
    state().backToIdeas();
    expect(state().stage).toBe("brainstorm");
    state().pickIdea(4, 0);
    expect(state().description).toBe(idea(5).brief);
    state().backToIdeas();
    state().pickIdea(2, 0);
    expect(state().description).toBe("My own take");
    state().backToIdeas();
    await adjust();
    state().pickIdea(0, 0);
    expect(state().stage).toBe("brainstorm");
    await send({ type: "result", options: list("b") });
    expect(session()).toMatchObject({ picked: null, edits: {} });
  });

  it("is still one Back away from its card", async () => {
    const { state, session, first } = setup();
    await first();
    state().pickIdea(2, 120);
    state().create("model-a", "provider-default", null);
    state().discard();
    expect(state()).toMatchObject({ stage: "describe", description: idea(3).brief });
    state().backToIdeas();
    expect(state().stage).toBe("brainstorm");
    expect(session()).toMatchObject({ options: list("a"), scroll: 120 });
  });

  it("is left alone by a description opened from a kind tile", async () => {
    const { state, session, first } = setup();
    await first();
    state().pickIdea(2, 0);
    state().change();
    state().choose("group");
    state().setDescription("A tile's own text");
    state().backToIdeas();
    expect(state().stage).toBe("describe");
    expect(session().edits).toEqual({});
  });
});

describe("a round the sign-in refused", () => {
  it.each([
    ["when resumed", false],
    ["at once when the sign-in was renewed meanwhile", true],
  ])("goes out once, %s", async (_, renewed) => {
    const refuse = vi
      .fn<() => Promise<never> | undefined>()
      .mockImplementationOnce(() => Promise.reject(new SignedOut(renewed)));
    const { ideas, state, ask } = setup(refuse);
    await ask();
    if (!renewed) {
      expect(state().pending).toBe("brainstorm");
      state().resume();
      state().resume();
    }
    await tick();
    expect(ideas.calls).toHaveLength(1);
    expect(state()).toMatchObject({ pending: null, brainstorm: { status: "classifying" } });
  });

  it("is not sent again once stopped", async () => {
    const refuse = vi.fn(() => Promise.reject(new SignedOut()));
    const { state, ask } = setup(refuse);
    await ask();
    state().stopIdeas();
    state().resume();
    await tick();
    expect(state()).toMatchObject({ pending: null, brainstorm: { status: "stopped" } });
    expect(refuse).toHaveBeenCalledOnce();
  });
});

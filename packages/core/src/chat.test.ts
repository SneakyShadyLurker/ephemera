import { describe, expect, it } from "vitest";
import { generateRequestSchema, joinContinuation, previewRequestSchema } from "./chat.ts";

const ID = "00000000-0000-4000-8000-000000000001";
const user = { role: "user", content: "x" };
const reply = { role: "assistant", content: "Edited raw" };
const request = {
  model: "m",
  clock: { now: Date.UTC(2026, 8, 29, 19, 42), timeZone: "Europe/Berlin" },
  pickSeed: 2_654_435_769,
  messages: [user],
};
const accepted = (change: object) =>
  generateRequestSchema.safeParse({ ...request, ...change }).success;
const previewed = (change: object) =>
  previewRequestSchema.safeParse({ ...request, ...change }).success;

describe("a generation request", () => {
  it("carries the chat, what it was sent with and the tab's state, unchanged", () => {
    const whole = {
      ...request,
      promptPresetId: ID,
      samplerPresetId: ID,
      characterId: ID,
      personaId: ID,
      mode: "reply",
      generationType: "swipe",
      reasoningEffort: "high",
      macroState: { local: { tone: "quiet" }, global: {} },
      macroRuntime: { firstIncludedMessageId: 0, isMobile: false },
      lorebookState: { characterId: ID, effects: [{ index: 0, digest: "a1b2", start: 2 }] },
      messages: [user, { ...reply, macroEligible: true, macroPrefixLength: 7 }, user],
    };
    expect(generateRequestSchema.parse(whole)).toEqual(whole);
    const { mode: _mode, ...preview } = whole;
    expect(previewRequestSchema.parse(preview)).toEqual(preview);
  });

  it.each([
    [{ model: "" }],
    [{ clock: { ...request.clock, timeZone: "Mars/Olympus" } }],
    [{ pickSeed: 2 ** 32 }],
    [{ pickSeed: undefined }],
    [{ characterId: "mara" }],
    [{ reasoningEffort: "ultra" }],
    [{ extra: 1 }],
    [{ messages: [{ role: "system", content: "x" }] }],
    [{ macroState: { local: { huge: "x".repeat(65_537) }, global: {} } }],
    // Only the model's own text may be filled again, past an edited start inside it.
    [{ messages: [{ ...user, macroEligible: true }] }],
    [{ messages: [{ ...reply, macroPrefixLength: 1 }, user] }],
    [{ messages: [{ ...reply, macroEligible: true, macroPrefixLength: 99 }, user] }],
  ])("is refused, as its preview is, with %j", (change) => {
    expect(accepted(change)).toBe(false);
    expect(previewed(change)).toBe(false);
  });

  it.each([
    ["reply", [user], true],
    ["reply", [user, reply], false],
    ["reply", [], false],
    ["continue", [user, reply], true],
    ["continue", [user], false],
    ["continue", [{ ...reply, content: "" }], false],
    ["impersonate", [], true],
    ["swipe", [user], false],
  ])("to %s after %j: %s", (mode, messages, ok) => {
    expect(accepted({ mode, messages })).toBe(ok);
  });

  it("names the action that asked for it, which must fit its mode", () => {
    expect(accepted({ generationType: "regenerate" })).toBe(true);
    expect(accepted({ generationType: "continue" })).toBe(false);
    expect(previewed({ generationType: "impersonate" })).toBe(false);
    expect(previewed({ messages: [] })).toBe(true);
  });
});

describe("joinContinuation", () => {
  it.each([
    ["She waits", "for the tide.", "She waits for the tide."],
    ["She waits", "...", "She waits..."],
    ["She waits\n", "Later.", "She waits\nLater."],
    ["She waits", "", "She waits"],
    // An echo of the reply goes, whatever whitespace the model gave its seam.
    ["She waits", "She waits for rain.", "She waits for rain."],
    ["She waits", "She waits", "She waits"],
    ["She waits\n", "She waits \tagain.", "She waits\nagain."],
    ["She waits ", "She waits\n\nLater.", "She waits \n\nLater."],
    // A start that only looks like one is the model's text.
    ["She waits", "She", "She waits She"],
    ["She waits", "She waves", "She waits She waves"],
  ])("%j and %j make %j", (text, continuation, joined) => {
    expect(joinContinuation(text, continuation)).toBe(joined);
  });

  it("holds a possible echo back while it streams, and joins a suffix as it is", () => {
    for (const chunk of ["", "She", "She waits"])
      expect(joinContinuation("She waits ", chunk, { streaming: true })).toBe("She waits ");
    expect(joinContinuation("She waits", "She waves", { streaming: true })).toBe(
      "She waits She waves",
    );
    expect(joinContinuation("She waits ", "She waits", { echo: false })).toBe(
      "She waits She waits",
    );
  });
});

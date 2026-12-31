import type { InspectedPrompt } from "@ephemera/core";
import { expect, it } from "vitest";
import { cacheBreak } from "./cache-break.ts";
import { countCacheBreak, emptyUsage } from "./usage.ts";

type Message = InspectedPrompt["messages"][number];

const message = (content: string, source: Message["source"]): Message => ({
  role: "system",
  content,
  tokens: 10,
  source,
});
const main = message("Write the next reply.", { kind: "block", id: "main" });
const book = (content: string) =>
  message(content, { kind: "lorebook", position: "before", entries: 1 });
const turn = (content: string) => message(content, { kind: "history", index: 0 });
const prompt = (...messages: Message[]) => ({ model: "model-a", messages });
const sent = prompt(main, book("The harbour"), turn("Hello"));

it("a next prompt stops matching at its first difference, counted by the characters shared", () => {
  expect(cacheBreak(sent, prompt(...sent.messages, turn("More")))).toEqual({
    shared: { messages: 3, tokens: 30 },
    at: null,
  });
  // "The harb" is 8 of the 10 characters, so 8 of its 10 tokens.
  expect(cacheBreak(sent, prompt(main, book("The harbor"), turn("Hello")))).toEqual({
    shared: { messages: 1, tokens: 19 },
    at: 1,
  });
  expect(cacheBreak(sent, prompt(main))).toEqual({ shared: { messages: 1, tokens: 10 }, at: 1 });
  expect(cacheBreak(sent, { ...sent, model: "model-b" })).toBeNull();
});

it("the ledger counts a break by its kind of source, without any of its text", () => {
  const changed = prompt(main, book("A storm"), turn("Hello"));
  const once = countCacheBreak(emptyUsage(), sent, changed);
  expect(countCacheBreak(once, sent, prompt(main))).toEqual({
    ...emptyUsage(),
    cacheBreaks: { lorebook: 1, shorter: 1 },
  });
});

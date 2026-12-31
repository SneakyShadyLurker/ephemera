import type { InspectedPrompt } from "@ephemera/core";
import { expect, it } from "vitest";
import { promptParts } from "./prompt-parts.ts";

type Message = InspectedPrompt["messages"][number];
type Source = Message["source"];

const message = (source: Source, tokens = 20, merged?: Source[]): Message => ({
  role: "system",
  content: "…",
  tokens,
  source,
  ...(merged ? { merged } : {}),
});
const main = message({ kind: "block", id: "main" }, 100);
const post = message({ kind: "block", id: "postHistory" }, 10);
const history = (index: number): Source => ({ kind: "history", index });
const turn = (index: number, tokens?: number) => message(history(index), tokens);

it("the blocks, the chat with what sits in it, and the draft are told apart", () => {
  const cast = message({ kind: "castState", depth: 1 });
  const entry = message({
    kind: "lorebook",
    position: "depth",
    depth: 1,
    role: "user",
    entries: 1,
  });
  const before = message({ kind: "lorebook", position: "before", entries: 3 }, 30);
  const parts = promptParts([main, before, turn(0), entry, cast, turn(1), turn(2, 7), post], 2);
  expect(parts.band).toEqual([turn(0), entry, cast, turn(1), turn(2, 7)]);
  expect(parts).toMatchObject({
    blocks: 140,
    draft: 7,
    turns: 2,
    hasDraft: true,
    lorebookBlocks: 1,
  });
});

it("a Continue's reply after the last blocks still counts as chat", () => {
  const nudge = message({ kind: "instruction", id: "continue" }, 5);
  const parts = promptParts([main, turn(0), post, turn(1), nudge], null);
  expect(parts.band).toEqual([turn(0)]);
  expect(parts.after).toEqual([post, turn(1), nudge]);
  expect(parts).toMatchObject({ blocks: 115, turns: 2 });
});

it("a message merged from blocks and turns is chat, with each of its turns", () => {
  const single = message(main.source, 200, [history(0), history(1), post.source]);
  const parts = promptParts([single], null);
  expect(parts.band).toEqual([single]);
  expect(parts).toMatchObject({ blocks: 0, turns: 2, hasDraft: false });
});

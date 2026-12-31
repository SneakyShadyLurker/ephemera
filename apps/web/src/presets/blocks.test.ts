import { PRESET_LIMITS, type PromptBlock } from "@ephemera/core";
import { expect, it } from "vitest";
import { plainPromptPreset } from "../../../../packages/core/test-fixtures/preset.ts";
import {
  addOptional,
  inChat,
  insertCustom,
  missingOptional,
  moveBefore,
  moveInOrder,
  removeBlock,
  restoreBlock,
  runningOrder,
  setPlace,
  setTriggers,
  shiftDepth,
} from "./blocks.ts";

type Custom = Extract<PromptBlock, { kind: "custom" }>;
const custom = (id: string, extra: Partial<Custom> = {}): PromptBlock => ({
  kind: "custom",
  id,
  name: id,
  role: "system",
  content: "",
  enabled: true,
  depth: null,
  ...extra,
});

const ids = (blocks: PromptBlock[]) => blocks.map((block) => block.id);
const base = plainPromptPreset().blocks;

it("lists in-chat blocks apart, as they are sent: deepest first, then by order and role", () => {
  const blocks = [
    ...base,
    custom("latest", { depth: 0 }),
    custom("late order", { depth: 4, order: 200 }),
    custom("system", { depth: 4 }),
    custom("user", { depth: 4, role: "user" }),
    custom("running"),
  ];
  expect(ids(inChat(blocks))).toEqual(["user", "system", "late order", "latest"]);
  expect(ids(runningOrder(blocks))).toEqual([...ids(base), "running"]);
});

it("moves a block through the running order, stopping at the ends", () => {
  expect(ids(moveInOrder(base, "lorebookBefore", -1)).slice(0, 2)).toEqual([
    "lorebookBefore",
    "main",
  ]);
  expect(moveInOrder(base, "main", -1)).toBe(base);
  expect(ids(moveBefore(base, "postHistory", "main"))[0]).toBe("postHistory");
});

it("inserts a block after the open one, or just above the chat history", () => {
  expect(ids(insertCustom(base, custom("new"), "main")).slice(0, 2)).toEqual(["main", "new"]);
  const order = ids(insertCustom(base, custom("new"), null));
  expect(order.indexOf("new")).toBe(order.indexOf("chatHistory") - 1);
});

it("places a custom or built-in block in the chat and back, keeping what it was imported with", () => {
  const imported = { order: 7, triggers: ["swipe" as const] };
  const blocks = [...base, custom("x", imported)];
  const inside = setPlace(setPlace(blocks, "x", 0), "personaDescription", 2);
  expect(ids(inChat(inside))).toEqual(["personaDescription", "x"]);
  const [, deeper] = inChat(shiftDepth(inside, "x", 1));
  expect(deeper).toMatchObject({ depth: 1, ...imported });
  expect(inChat(shiftDepth(inside, "x", -1))[1]).toMatchObject({ depth: 0 });

  const back = setPlace(setPlace(inside, "x", null), "personaDescription", null);
  expect(ids(back).filter((id) => id !== "x")).toEqual(ids(base));
  expect(back.find((block) => block.id === "x")).toMatchObject({ depth: null, ...imported });
});

it("keeps in-chat blocks at their stored places through edits of the others", () => {
  const blocks = setPlace(base, "main", PRESET_LIMITS.defaultDepth);
  const edited = insertCustom(moveInOrder(blocks, "dialogueExamples", -1), custom("new"), null);
  expect(ids(edited)[0]).toBe("main");
  expect(ids(setPlace(edited, "main", null))[0]).toBe("main");
});

it("restores a removed block where it was", () => {
  const blocks = [...base.slice(0, 3), custom("x"), ...base.slice(3)];
  const { blocks: without, removed } = removeBlock(blocks, "x");
  expect(ids(without)).toEqual(ids(base));
  expect(restoreBlock(without, removed)).toEqual(blocks);
});

it("offers the cast block to a preset saved before it, and adds it in its place", () => {
  const without = base.filter((block) => block.id !== "castAnchors");
  expect(missingOptional(base)).toEqual([]);
  expect(missingOptional(without)).toEqual(["castAnchors"]);
  expect(ids(addOptional(without, "castAnchors"))).toEqual(ids(base));
});

it("keeps triggers once each, in the order the editor shows them", () => {
  const [main] = setTriggers(base, "main", ["continue", "normal", "continue"]);
  expect(main).toMatchObject({ triggers: ["normal", "continue"] });
});

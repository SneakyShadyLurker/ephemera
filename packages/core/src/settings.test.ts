import { expect, it } from "vitest";
import {
  castModelOf,
  castReasoningOf,
  DEFAULT_SETTINGS,
  figureModelOf,
  figureReasoningOf,
  imagePromptModelOf,
  settingsPatchSchema,
  settingsSchema,
} from "./index.ts";

it("starts from valid defaults", () => {
  expect(settingsSchema.parse(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS);
});

it("falls back from the figure's model and effort to the cast's, memory's and the reply's", () => {
  const reply = { ...DEFAULT_SETTINGS, model: "reply" };
  const memory = { ...reply, memoryModel: "memory", memoryReasoning: "low" as const };
  const cast = { ...memory, castModel: "cast", castReasoning: "high" as const };
  const figure = { ...cast, figureModel: "figure", figureReasoning: "none" as const };
  const read = (settings: typeof figure | typeof DEFAULT_SETTINGS) => [
    ...[castModelOf(settings), castReasoningOf(settings)],
    ...[figureModelOf(settings), figureReasoningOf(settings)],
  ];
  expect(read(DEFAULT_SETTINGS)).toEqual([null, null, null, null]);
  expect(read(reply)).toEqual(["reply", null, "reply", null]);
  expect(read(memory)).toEqual(["memory", "low", "memory", "low"]);
  expect(read(cast)).toEqual(["cast", "high", "cast", "high"]);
  expect(read(figure)).toEqual(["cast", "high", "figure", "none"]);
});

it("writes image prompts with the session's model, else the setting's, else the surface's", () => {
  expect(imagePromptModelOf("chosen", "setting", "card")).toBe("chosen");
  expect(imagePromptModelOf(null, "setting", "card")).toBe("setting");
  expect(imagePromptModelOf(null, null, "card")).toBe("card");
});

it("refuses a picture server address that carries credentials or a query", () => {
  const accepts = (comfyuiBaseUrl: string) => settingsPatchSchema.validate({ comfyuiBaseUrl });
  expect(accepts("https://comfy.test:8188")).toBe(true);
  expect(accepts("")).toBe(true);
  for (const address of [
    ["https://user", "placeholder@comfy.test"].join(":"),
    "https://comfy.test/?token=secret",
    "file:///etc/passwd",
  ])
    expect(accepts(address)).toBe(false);
});

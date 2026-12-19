import { defaultSamplerPreset } from "@ephemera/core";
import { describe, expect, it } from "vitest";
import { plainPromptPreset } from "../../../packages/core/test-fixtures/preset.ts";
import { catalogEntry, fakeUpstream } from "./fake-upstream.ts";
import {
  CLOCK,
  PICK_SEED,
  postJson,
  promptPart,
  responseParts,
  TEST_USER,
  testApp,
} from "./helpers.ts";

describe("chat output limits", () => {
  it.each([
    { chosen: 8_192, limit: 512, sent: 512, reserve: 512 },
    { chosen: 256, limit: 512, sent: 256, reserve: 256 },
    { chosen: 768, limit: null, sent: 768, reserve: 768 },
    { chosen: null, limit: 512, sent: undefined, reserve: 1_024 },
  ])(
    "fits and sends $chosen with reported output limit $limit",
    async ({ chosen, limit, sent, reserve }) => {
      const model = "small";
      const upstream = fakeUpstream({
        chunks: ["Aye."],
        catalog: [{ ...catalogEntry(model), context_window: 4_096, max_completion_tokens: limit }],
      });
      const { app, instances } = testApp({ fetch: upstream.fetch });
      const { presets } = instances.instance(TEST_USER).stores;
      const samplerPresetId = presets.sampler.create(
        { name: "Reply", values: { ...defaultSamplerPreset().values, maxOutputTokens: chosen } },
        crypto.randomUUID(),
      );
      const promptPresetId = presets.prompt.create(plainPromptPreset(), crypto.randomUUID());
      const response = await app.request(
        "/api/chat",
        postJson({
          model,
          samplerPresetId,
          promptPresetId,
          clock: CLOCK,
          pickSeed: PICK_SEED,
          messages: [{ role: "user", content: "hi" }],
        }),
      );
      const prompt = promptPart(await responseParts(response));
      expect(prompt.reserve).toBe(reserve);
      expect(prompt.settings.maxOutputTokens).toBe(sent);
      expect(upstream.records).toHaveLength(1);
      const body = upstream.records[0]?.body;
      if (sent === undefined) expect(body).not.toHaveProperty("max_tokens");
      else expect(body).toMatchObject({ max_tokens: sent });
      expect(presets.sampler.get(samplerPresetId)?.values.maxOutputTokens).toBe(chosen);
    },
  );
});

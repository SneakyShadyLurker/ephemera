import {
  blankCard,
  defaultPromptPreset,
  defaultSamplerPreset,
  toCharacterFile,
} from "@ephemera/core";
import { describe, expect, it } from "vitest";
import { fakeUpstream } from "./fake-upstream.ts";
import {
  CLOCK,
  ownerHeaders,
  PICK_SEED,
  postJson,
  requestJson,
  TEST_USER,
  testApp,
} from "./helpers.ts";

function setup() {
  const upstream = fakeUpstream({ models: ["fake-model", "kimi-k3"], chunks: ["ok"] });
  const { app, lines, instances } = testApp({ fetch: upstream.fetch });
  const { presets, settings } = instances.instance(TEST_USER).stores;
  const ids = { promptId: crypto.randomUUID(), samplerId: crypto.randomUUID() };
  const importFile = (file: unknown) =>
    app.request("/api/presets/import", postJson({ ...ids, name: "Harbourlight", file }));
  const counts = () => [presets.prompt.list().length, presets.sampler.list().length];
  return { app, lines, upstream, presets, settings, ids, importFile, counts };
}

describe("a preset file", () => {
  const foreign = {
    temperature: 0.8,
    top_k: 40,
    custom_model: "kimi-k3",
    prompts: [{ identifier: "main", role: "system", content: "Be {{char}}." }],
  };

  it("from SillyTavern becomes one preset of each kind, however often it is sent", async () => {
    const { presets, ids, importFile, counts } = setup();
    for (let sent = 0; sent < 2; sent++) {
      const response = await importFile(foreign);
      expect(response.status).toBe(201);
      expect(JSON.stringify(await response.json())).toContain("Top K");
    }
    expect(counts()).toEqual([2, 2]);
    expect(presets.prompt.get(ids.promptId)).toMatchObject({ name: "Harbourlight" });
    // The model is kept because the provider's catalog offers it.
    expect(presets.sampler.get(ids.samplerId)?.values).toMatchObject({
      temperature: 0.8,
      model: "kimi-k3",
    });
  });

  it("from SillyTavern is stored whole or not at all", () => {
    const { presets, ids, counts } = setup();
    const { values } = defaultSamplerPreset();
    expect(() =>
      presets.createPair(
        defaultPromptPreset(),
        { name: "Hot", values: { ...values, temperature: 9 } },
        { prompt: ids.promptId, sampler: ids.samplerId },
      ),
    ).toThrow();
    expect(counts()).toEqual([1, 1]);
  });

  it.each(["prompt", "sampler"] as const)(
    "exported from a %s preset imports as that preset alone, without asking the provider",
    async (kind) => {
      const { app, upstream, presets, ids, importFile, counts } = setup();
      const saved =
        kind === "prompt"
          ? presets.prompt.create(defaultPromptPreset("Mine: v2"), crypto.randomUUID())
          : presets.sampler.create(defaultSamplerPreset("Mine: v2"), crypto.randomUUID());
      const exported = await app.request(`/api/presets/${kind}/${saved}/export`, {
        headers: ownerHeaders(),
      });
      expect(exported.headers.get("Content-Disposition")).toContain("Mine v2.json");
      const file = (await exported.json()) as object;
      expect(file).toMatchObject({ format: `ephemera.${kind}-preset` });
      const response = await importFile(file);
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({
        format: kind,
        id: kind === "prompt" ? ids.promptId : ids.samplerId,
        name: "Mine: v2",
      });
      expect(counts()).toEqual(kind === "prompt" ? [3, 1] : [1, 3]);
      expect(upstream.records).toEqual([]);
    },
  );

  it("of another kind is refused, and nothing of it is stored or logged", async () => {
    const { lines, importFile, counts } = setup();
    const response = await importFile(toCharacterFile(blankCard("canary")));
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "not_a_preset" });
    expect(counts()).toEqual([1, 1]);
    expect(lines.join("\n")).not.toContain("canary");
  });
});

it("a new user has one preset of each kind in use, and the last of a kind stays", async () => {
  const { app, presets, settings } = setup();
  const [seeded] = presets.prompt.list();
  expect(settings.get()).toMatchObject({
    promptPresetId: seeded?.id,
    samplerPresetId: presets.sampler.list()[0]?.id,
  });
  const chosen = presets.prompt.create(defaultPromptPreset("Slow burn"), crypto.randomUUID());
  settings.update({ promptPresetId: chosen });
  const remove = (id: string | undefined) =>
    app.request(`/api/presets/prompt/${id}`, requestJson("DELETE"));
  // Deleting the preset in use hands the chat to the one left.
  expect((await remove(chosen)).status).toBe(204);
  expect(settings.get().promptPresetId).toBe(seeded?.id);
  const last = await remove(seeded?.id);
  expect(last.status).toBe(409);
  expect(await last.json()).toEqual({ error: "last_preset" });
});

it("an edit cannot leave a prompt preset without its chat history", async () => {
  const { app, presets } = setup();
  const [seeded] = presets.prompt.list();
  const blocks = seeded?.blocks.filter((block) => block.id !== "chatHistory");
  const response = await app.request(
    `/api/presets/prompt/${seeded?.id}`,
    requestJson("PATCH", { blocks, revision: 0 }),
  );
  expect(response.status).toBe(400);
  expect(presets.prompt.get(seeded?.id ?? "")).toEqual(seeded);
});

it("a sampler preset sends the values it sets and nothing else", async () => {
  const { app, upstream, presets } = setup();
  const { values } = defaultSamplerPreset();
  const set = {
    temperature: 0,
    topP: 0.5,
    maxOutputTokens: 1_200,
    frequencyPenalty: -1,
    presencePenalty: 2,
    seed: 0,
    reasoning: "low" as const,
  };
  const all = presets.sampler.create(
    { name: "All", values: { ...values, ...set } },
    crypto.randomUUID(),
  );
  const [none] = presets.sampler.list().filter((preset) => preset.id !== all);
  for (const samplerPresetId of [all, none?.id]) {
    const response = await app.request(
      "/api/chat",
      postJson({
        model: "fake-model",
        samplerPresetId,
        clock: CLOCK,
        pickSeed: PICK_SEED,
        messages: [{ role: "user", content: "hi" }],
      }),
    );
    await response.text();
  }
  const sent = {
    temperature: 0,
    top_p: 0.5,
    max_tokens: 1_200,
    frequency_penalty: -1,
    presence_penalty: 2,
    seed: 0,
    reasoning_effort: "low",
  };
  const [first, second] = upstream.records.map((record) => record.body as object);
  expect(first).toMatchObject(sent);
  for (const key of Object.keys(sent)) expect(second).not.toHaveProperty(key);
});

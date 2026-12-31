import { blankCard, defaultPromptPreset, defaultSamplerPreset } from "@ephemera/core";
import { expect, it } from "vitest";
import type { Stores } from "../src/persistence/index.ts";
import { requestJson, TEST_USER, testApp } from "./helpers.ts";

const id = "00000000-0000-4000-8000-000000000001";

/** The kinds of entity autosave edits against a revision, each with a text field it changes. */
it.each([
  [
    "characters",
    (stores: Stores) => stores.characters.create(blankCard("Mara")),
    "description",
    (stores: Stores, own: string) => stores.characters.get(own)?.card.description,
  ],
  [
    "personas",
    (stores: Stores) => stores.personas.create({ name: "Aria", description: "" }, id),
    "description",
    (stores: Stores, own: string) => stores.personas.get(own)?.description,
  ],
  [
    "presets/prompt",
    (stores: Stores) => stores.presets.prompt.create(defaultPromptPreset("Slow"), id),
    "name",
    (stores: Stores, own: string) => stores.presets.prompt.get(own)?.name,
  ],
  [
    "presets/sampler",
    (stores: Stores) => stores.presets.sampler.create(defaultSamplerPreset("Warm"), id),
    "name",
    (stores: Stores, own: string) => stores.presets.sampler.get(own)?.name,
  ],
] as const)("an edit of %s never overwrites another tab's", async (path, create, field, text) => {
  const { app, instances } = testApp();
  const { stores } = instances.instance(TEST_USER);
  const own = (create(stores) as string | undefined) ?? id;
  const edit = async (value: string, revision?: number) => {
    const response = await app.request(
      `/api/${path}/${own}`,
      requestJson("PATCH", { [field]: value, revision }),
    );
    const body = (await response.json()) as { revision?: number; preset?: { revision: number } };
    return [response.status, body.preset?.revision ?? body.revision];
  };
  expect(await edit("First", 0)).toEqual([200, 1]);
  expect(await edit("From another tab", 0)).toEqual([409, 1]);
  // Its answer was lost: the same edit sent again is saved already.
  expect(await edit("First", 0)).toEqual([200, 1]);
  expect((await edit("Unsaid"))[0]).toBe(400);
  expect(text(stores, own)).toBe("First");
  expect(await edit("Second", 1)).toEqual([200, 2]);
});

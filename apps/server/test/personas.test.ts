import { blankCard } from "@ephemera/core";
import { expect, it } from "vitest";
import { fileForm, formRequest, requestJson, TEST_USER, testApp } from "./helpers.ts";
import { plainPng, svg } from "./image-fixtures.ts";

function setup() {
  const { app, instances } = testApp();
  const { characters, personas } = instances.instance(TEST_USER).stores;
  const persona = (name: string) => personas.create({ name, description: "" }, crypto.randomUUID());
  return { app, characters, personas, persona };
}

it("a character goes with one persona, until either is deleted or it is taken back", async () => {
  const { app, characters, personas, persona } = setup();
  const mara = characters.create(blankCard("Mara"));
  const wren = characters.create(blankCard("Wren"));
  const [aria, ines] = [persona("Aria"), persona("Ines")];
  const bind = async (characterId: string, personaId: string | null) =>
    (await app.request(`/api/personas/bindings/${characterId}`, requestJson("PUT", { personaId })))
      .status;
  const bound = (id: string) => personas.get(id)?.characterIds;

  expect(await bind(mara, aria)).toBe(204);
  expect(await bind(mara, ines)).toBe(204);
  expect(await bind(wren, ines)).toBe(204);
  expect([bound(aria), bound(ines)]).toEqual([[], [mara, wren]]);
  expect(personas.list().find(({ id }) => id === ines)?.characterIds).toEqual([mara, wren]);
  expect(bound(personas.duplicate(ines) ?? "")).toEqual([]);

  expect(await bind(mara, crypto.randomUUID())).toBe(404);
  expect(await bind(crypto.randomUUID(), ines)).toBe(404);
  characters.remove(mara);
  expect(await bind(wren, null)).toBe(204);
  expect(bound(ines)).toEqual([]);
  await bind(wren, ines);
  personas.remove(ines);
  expect(await bind(wren, null)).toBe(204);
});

it("a persona's portrait is its own and refuses what is no image", async () => {
  const { app, personas, persona } = setup();
  const id = persona("Aria");
  const put = (bytes: Uint8Array) =>
    app.request(`/api/personas/${id}/portrait`, formRequest("PUT", fileForm(bytes, "me.png")));
  expect((await put(svg)).status).toBe(415);
  const { portrait } = (await (await put(await plainPng())).json()) as { portrait: number };
  expect(personas.get(id)?.portrait).toBe(portrait);
  const copy = personas.duplicate(id) ?? "";
  personas.removePortrait(id);
  expect(await personas.portrait(id, "full")).toBeUndefined();
  expect(await personas.portrait(copy, "full")).toBeDefined();
});

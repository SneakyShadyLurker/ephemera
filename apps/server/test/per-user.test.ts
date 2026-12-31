import { randomUUID } from "node:crypto";
import {
  blankCard,
  blankLorebook,
  defaultPromptPreset,
  defaultSamplerPreset,
  emptyCastAnchor,
  emptyNotebook,
  PALETTE_ROLES,
  paletteSchemeSchema,
} from "@ephemera/core";
import type { MiddlewareHandler } from "hono";
import { expect, it } from "vitest";
import { createStores } from "../src/persistence/create-stores.ts";
import { createMemoryPortraitFiles } from "../src/persistence/portrait-files.ts";
import type { InstanceRegistry, Stores } from "../src/persistence/store.ts";
import { openUserDatabase } from "../src/persistence/user-database.ts";
import { fakeUpstream } from "./fake-upstream.ts";
import {
  CLOCK,
  fileForm,
  formRequest,
  ownerHeaders,
  PICK_SEED,
  requestJson,
  samplePortrait,
  sharedStores,
  TEST_USER,
  testApp,
} from "./helpers.ts";
import { plainPng } from "./image-fixtures.ts";
import { storeUserWorkflow, userGraph } from "./test-workflows.ts";

/*
 * Nothing one user stores reaches another: every route that takes an id
 * answers another user's as if it did not exist, and changes nothing.
 */

const OTHER = "bob";
const MARKER = "canary-of-the-owner";
const as = (user: string) => ownerHeaders({ "Remote-User": user });

const scheme = paletteSchemeSchema.parse(
  Object.fromEntries(PALETTE_ROLES.map((role) => [role, "#123456"])),
);
const palette = {
  name: MARKER,
  base: "nord" as const,
  light: scheme,
  dark: scheme,
  origin: { light: scheme, dark: scheme },
  handSet: { light: [], dark: [] },
};

/** One of everything a user can store, each holding the marker; answers the ids by table. */
async function fill(stores: Stores) {
  const portrait = await samplePortrait();
  const characters = stores.characters.create(
    { ...blankCard(MARKER), description: MARKER },
    portrait,
  );
  const personas = stores.personas.create({ name: MARKER, description: MARKER }, randomUUID());
  stores.personas.setPortrait(personas, portrait);
  const lorebooks = stores.lorebooks.create(
    { name: MARKER, book: blankLorebook(MARKER) },
    randomUUID(),
  );
  stores.lorebooks.link(lorebooks, characters);
  const events = randomUUID();
  stores.events.create(
    { text: MARKER, chance: 20, cooldown: 0, enabled: true, scope: { kind: "all" } },
    events,
  );
  const remembered = stores.memory.remember(characters, {
    output: { title: MARKER, summary: MARKER, cues: [], notebook: emptyNotebook(), opening: "" },
    turns: 2,
    notebookRevision: 0,
  });
  if (typeof remembered === "string") throw new Error(remembered);
  const pictures = randomUUID();
  stores.album.add(
    { id: pictures, characterId: characters, subject: { kind: "scene", person: null } },
    { full: portrait.medium, preview: portrait.thumb, width: 20, height: 30 },
  );
  const subject = randomUUID();
  stores.castSheets.put(characters, {
    fingerprint: "a".repeat(64),
    entries: [
      { id: subject, role: "principal", anchor: emptyCastAnchor(MARKER, "female"), aka: [] },
    ],
  });
  const prompt = stores.presets.prompt.create(
    { ...defaultPromptPreset(), name: MARKER },
    randomUUID(),
  );
  const sampler = stores.presets.sampler.create(defaultSamplerPreset(MARKER), randomUUID());
  const { uuid: workflows } = storeUserWorkflow(stores.workflows, { name: MARKER });
  stores.palettes.create(1, palette);
  return {
    characters,
    personas,
    lorebooks,
    events,
    episodes: remembered.episode.id,
    pictures,
    subject,
    prompt,
    sampler,
    workflows,
  };
}
type Ids = Awaited<ReturnType<typeof fill>>;

/** What each write sends, valid enough to reach the lookup; routes not named send no body. */
const bodies = (ids: Ids): Record<string, unknown> => {
  const changed = { revision: 0, name: "Changed" };
  const call = { model: "fake-model" };
  return {
    "PATCH /api/characters/:id": { revision: 0, description: "Changed" },
    "PUT /api/personas/bindings/:characterId": { personaId: ids.personas },
    "PATCH /api/personas/:id": changed,
    "PATCH /api/lorebooks/:id": changed,
    "PATCH /api/events/:id": { revision: 0, text: "Changed" },
    "PATCH /api/memory/characters/:id": { revision: 1, opening: "Changed" },
    "PATCH /api/memory/episodes/:id": { revision: 0, title: "Changed" },
    "POST /api/memory/episodes/:id/forget": {},
    "POST /api/memory/characters/:id/opening": call,
    "PATCH /api/album/characters/:id": { enabled: false },
    "POST /api/album/characters/:id/remove": { pictures: [ids.pictures] },
    "PATCH /api/album/pictures/:id": { revision: 0, caption: "Changed" },
    "PUT /api/album/pictures/:id/memory": { memoryId: ids.episodes },
    "POST /api/cast/sheets/:characterId": call,
    "POST /api/figure/:characterId/analyze": {},
    "PATCH /api/figure/:characterId/subjects/:subjectId": { revision: 0, patch: {} },
    "PATCH /api/presets/prompt/:id": changed,
    "PATCH /api/presets/sampler/:id": changed,
    "PATCH /api/workflows/:id": changed,
    "PUT /api/workflows/:id/graph": { revision: 0, graph: userGraph(), choices: {} },
  };
};

/** What the two routes that need no character answer for one nobody has, instead of 404. */
const ANSWERS: Record<string, number> = {
  "GET /api/scene/workflow/:characterId": 200,
  "POST /api/memory/characters/:id/opening": 409,
};

/** The kind of row a route's `:id` names. */
const idOf = (path: string, ids: Ids) => {
  const [, , area = "", kind = ""] = path.split("/");
  const named = [kind, area].find((name): name is keyof Ids => name in ids);
  if (named === undefined) throw new Error(`No id for ${path}: add its table to fill()`);
  return ids[named];
};

/** The owner's and the other user's stores over databases the test can compare. */
async function twoUsers() {
  const users = [TEST_USER, OTHER].map((username) => {
    const { db, client } = openUserDatabase(undefined);
    const stores = createStores(db, createMemoryPortraitFiles());
    return { username, client, stores, user: sharedStores(stores).instance(TEST_USER) };
  });
  const [owner, other] = users;
  if (owner === undefined || other === undefined) throw new Error("No users");
  const instances: InstanceRegistry = {
    instance: (username) => (username === OTHER ? other.user : owner.user),
    size: 2,
    close: async () => {},
  };
  const upstream = fakeUpstream({ chunks: ["Aye."] });
  const { app } = testApp({ instances, fetch: upstream.fetch });
  return { app, owner, upstream, ids: await fill(owner.stores) };
}

it("answers every route that takes an id as if another user's did not exist", async () => {
  const { app, owner, upstream, ids } = await twoUsers();
  const before = owner.client.serialize();
  const body = bodies(ids);
  const routes = app.routes.filter(({ method, path }) => method !== "ALL" && path.includes(":"));
  // A palette's slot is a number every user has, not an id.
  const byId = new Set(
    routes.map(({ method, path }) => `${method} ${path}`).filter((name) => !name.includes(":slot")),
  );
  expect(byId.size).toBeGreaterThan(50);
  for (const name of byId) {
    const [method = "", path = ""] = name.split(" ");
    const url = path
      .replace(":characterId", ids.characters)
      .replace(":subjectId", ids.subject)
      .replace(":id", () => idOf(path, ids));
    const init =
      method === "PUT" && path.endsWith("/portrait")
        ? formRequest(method, fileForm(await plainPng(), "portrait.png"), as(OTHER))
        : requestJson(method, body[name], { headers: as(OTHER) });
    const response = await app.request(url, init);
    expect(`${name} ${response.status}`).toBe(`${name} ${ANSWERS[name] ?? 404}`);
    expect(await response.text()).not.toContain(MARKER);
  }
  expect(Buffer.from(owner.client.serialize()).equals(Buffer.from(before))).toBe(true);
  expect(upstream.records).toEqual([]);
});

it("lists, styles and answers settings from the requester's own data", async () => {
  const { app, owner, ids } = await twoUsers();
  owner.stores.settings.update({ characterId: ids.characters, model: MARKER });
  const lists = app.routes.filter(({ method, path }) => method === "GET" && !path.includes(":"));
  const holding: string[] = [];
  for (const path of new Set(lists.map((route) => route.path))) {
    if (path === "/api/creator/art/status") continue;
    const text = async (user: string) => (await app.request(path, { headers: as(user) })).text();
    if ((await text(TEST_USER)).includes(MARKER)) holding.push(path);
    expect(await text(OTHER)).not.toContain(MARKER);
  }
  expect(holding.sort()).toEqual([
    "/api/characters",
    "/api/creator/art/workflows",
    "/api/events",
    "/api/lorebooks",
    "/api/palettes",
    "/api/personas",
    "/api/presets/prompt",
    "/api/presets/sampler",
    "/api/settings",
    "/api/workflows",
  ]);
});

it("sends nothing of another user's entities a chat names", async () => {
  const { app, upstream, ids } = await twoUsers();
  const chat = async (path: string, characterId: string, personaId: string, presets: string[]) => {
    const [promptPresetId, samplerPresetId] = presets;
    const body = {
      model: "fake-model",
      clock: CLOCK,
      pickSeed: PICK_SEED,
      messages: [{ role: "user", content: "hello there" }],
      ...{ characterId, personaId, promptPresetId, samplerPresetId },
    };
    return (await app.request(path, requestJson("POST", body, { headers: as(OTHER) }))).text();
  };
  const unknown = () => randomUUID();
  const theirs = [ids.characters, ids.personas, [ids.prompt, ids.sampler]] as const;
  const nobodys = [unknown(), unknown(), [unknown(), unknown()]] as [string, string, string[]];
  const preview = await chat("/api/chat/preview", theirs[0], theirs[1], [...theirs[2]]);
  expect(preview).not.toContain(MARKER);
  expect(preview).toBe(await chat("/api/chat/preview", ...nobodys));

  await chat("/api/chat", theirs[0], theirs[1], [...theirs[2]]);
  await chat("/api/chat", ...nobodys);
  const [named, unnamed] = upstream.records.map((record) => JSON.stringify(record.body));
  expect(named).not.toContain(MARKER);
  expect(named).toBe(unnamed);
});

it("names the requester, with their own theme, on every HTML page", async () => {
  const page: MiddlewareHandler = async (c) =>
    c.html('<!doctype html><html lang="en"><title>page</title></html>');
  const { app, instances } = testApp({ appShell: page, renewalPage: page });
  instances.instance(TEST_USER).stores.settings.update({ theme: "dark" });
  const html = async (path: string, user: string) =>
    (await app.request(path, { headers: as(user) })).text();
  expect(await html("/characters", TEST_USER)).toContain(
    `<html lang="en" data-theme="dark" data-user="${TEST_USER}">`,
  );
  for (const path of ["/characters", "/auth/renewed"])
    expect(await html(path, OTHER)).toContain(`<html lang="en" data-user="${OTHER}">`);
});

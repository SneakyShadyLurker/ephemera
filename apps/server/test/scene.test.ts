import {
  ART_STREAM_TYPE,
  type ArtStreamEvent,
  blankCard,
  CREATOR_TAGS,
  type CreatorKind,
  decodeArtFrames,
  PERSON_METAPROMPTS,
  PHOTO_FALLBACK,
  type PortraitOrigin,
  SCENE_METAPROMPTS,
  sceneMetaprompt,
  scenePrompt,
  sceneReferencePrompt,
  type WorkflowGraph,
} from "@ephemera/core";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { detectionPortrait, faceReference } from "../src/comfyui/face.ts";
import { createWorkflowRegistry, originOf } from "../src/comfyui/workflow.ts";
import { usernameSchema } from "../src/identity.ts";
import { toPortrait, toSceneReference } from "../src/images.ts";
import { type FakeComfyuiOptions, fakeComfyui, fakePng, UPSTREAM_SECRET } from "./fake-comfyui.ts";
import { catalogEntry, type FakeUpstreamOptions, fakeUpstream } from "./fake-upstream.ts";
import { fileForm, formRequest, ownerHeaders, postJson, TEST_USER, testApp } from "./helpers.ts";
import { storeUserWorkflow, TEST_WORKFLOWS, userGraph } from "./test-workflows.ts";
import { until } from "./vitest-helpers.ts";

const COMFY = "https://comfy.test:8188";
const SOURCE = "canary-scene-source-7d21 Ava: She takes off her coat by the lamp.";
const IMAGE_PROMPT = "canary-scene-image-prompt-4e90 a POV snapshot of a keeper by a lamp at night";
/** What a prose graph gets for `IMAGE_PROMPT`: core closes every image prompt with this line. */
const SENT_PROMPT = `${IMAGE_PROMPT}. Highly realistic anatomy and anatomical details. Realistic skin details including subtle natural imperfections.`;
const UPSTREAM_TEXT = "upstream-error-text-scene-1b6c";

interface Setup {
  detect?: boolean;
  upstream?: FakeUpstreamOptions;
  comfy?: FakeComfyuiOptions;
  /** The saved ComfyUI address; empty means none. */
  address?: string;
  /** The stored card's kind, by its tag. */
  kind?: CreatorKind;
  /** Whether the character has a stored portrait. */
  portrait?: boolean;
}

async function setup(options: Setup = {}) {
  const upstream = fakeUpstream({
    chunks: [IMAGE_PROMPT],
    catalog: [{ ...catalogEntry("fake-model"), input_modalities: ["text", "image"] }],
    ...options.upstream,
  });
  const comfy = fakeComfyui(options.comfy);
  // One outbound fetch, as in app.ts: ComfyUI's host goes to the fake ComfyUI.
  const fetch = (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return url.origin === COMFY ? comfy.fetch(input, init) : upstream.fetch(input, init);
  };
  const { app, lines, instances } = testApp(
    {
      fetch,
      comfyuiSocket: comfy.socket,
      workflows: options.comfy?.workflows ?? TEST_WORKFLOWS,
    },
    { sceneReference: options.detect ? "sam3" : "classic" },
  );
  const { stores } = instances.instance(TEST_USER);
  stores.settings.update({ comfyuiBaseUrl: options.address ?? COMFY });
  const characterId = stores.characters.create({
    ...blankCard("Ava"),
    tags: [CREATOR_TAGS[options.kind ?? "subject"]],
  });
  const stored = await toPortrait(fakePng(200, 300));
  if (options.portrait ?? true) stores.characters.setPortrait(characterId, stored);
  // What the album keeps of a scene is album.test.ts's subject.
  stores.album.setEnabled(characterId, { enabled: false });

  const post = (extra: Record<string, unknown> = {}, init?: RequestInit) =>
    app.request(
      "/api/scene",
      postJson(
        {
          model: "fake-model",
          characterId,
          picture: crypto.randomUUID(),
          kind: "subject",
          source: SOURCE,
          workflow: "h3-sample",
          ...extra,
        },
        init,
      ),
    );
  /** The stream's events; once a run is over, ComfyUI holds nothing of it. */
  const scene = async (extra?: Record<string, unknown>) => {
    const events = await sceneEvents(await post(extra));
    await until(() => comfy.clean());
    return events;
  };
  /** The system and user messages of one call as they went upstream. */
  const written = (index = 0) => {
    const body = upstream.records[index]?.body as
      | { messages: { role: string; content: Part[] | string }[] }
      | undefined;
    return { system: body?.messages[0]?.content, user: body?.messages.at(-1)?.content };
  };
  const graphs = () => [...comfy.state.prompts.values()] as WorkflowGraph[];
  const logged = (event: string) =>
    lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((line) => line.event === event);
  return {
    app,
    lines,
    upstream,
    comfy,
    stores,
    instances,
    characterId,
    stored,
    post,
    scene,
    written,
    graphs,
    logged,
  };
}

type Part = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

async function sceneEvents(response: Response): Promise<ArtStreamEvent[]> {
  async function* chunks() {
    yield new Uint8Array(await response.arrayBuffer());
  }
  const all: ArtStreamEvent[] = [];
  for await (const event of decodeArtFrames(chunks())) {
    // The prompt call's receipt is the usage tests' subject (upstream.test.ts).
    if ("accounting" in event) {
      const { accounting: _accounting, ...rest } = event;
      all.push(rest);
    } else all.push(event);
  }
  return all;
}

const sha256 = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
const DONE = { type: "done" };

/** No log line holds the source, the prompt, the picture, the portrait or the upstream's text. */
function expectContentFree(lines: string[], extra: string[] = []) {
  const log = lines.join("\n");
  for (const text of [SOURCE, IMAGE_PROMPT, UPSTREAM_SECRET, UPSTREAM_TEXT, ...extra]) {
    expect(log).not.toContain(text);
  }
}

describe("painting a scene", () => {
  it("writes the image prompt with the portrait, then streams one picture and done", async () => {
    const { post, comfy, written, graphs, lines, logged, characterId } = await setup();
    const response = await post();
    expect(response.headers.get("Content-Type")).toBe(ART_STREAM_TYPE);
    expect(response.headers.get("Cache-Control")).toBe("no-store, no-transform");
    const events = await sceneEvents(response);
    expect(events.slice(0, 2)).toEqual([
      { type: "progress", phase: "prompt", value: 0, max: 1 },
      { type: "progress", phase: "prompt", value: 1, max: 1 },
    ]);
    expect(events.filter((event) => event.type === "image")).toEqual([
      { type: "image", index: 0, png: new Uint8Array(fakePng()) },
    ]);
    expect(events.at(-1)).toEqual(DONE);

    const { system, user } = written();
    expect(system).toBe(SCENE_METAPROMPTS.h3.subject);
    expect(user).toEqual([
      { type: "image_url", image_url: { url: expect.stringMatching(/^data:image\//) } },
      { type: "text", text: scenePrompt(SOURCE, true) },
    ]);
    // A plain instance runs the text graph for one image and never receives the portrait.
    expect(graphs()).toMatchObject([
      { "4": { inputs: { text: SENT_PROMPT } }, "6": { inputs: { batch_size: 1 } } },
    ]);
    expect(comfy.state.uploads).toEqual([]);
    expect(logged("scene.end")).toMatchObject({ reference: true, referenceGraph: false });
    expectContentFree(lines, [characterId, Buffer.from(fakePng()).toString("base64")]);
  });

  it("gives the private worker the portrait's top third and binds the face in words", async () => {
    const { scene, comfy, graphs, lines, stored, logged } = await setup({
      comfy: { mode: "private", installedWorkflow: "h3-fixture", sam3: true },
    });
    expect((await scene({ workflow: "h3-fixture" })).at(-1)).toEqual(DONE);
    const crop = await toSceneReference(stored.png);
    expect(comfy.state.uploads.map((upload) => upload.sha256)).toEqual([sha256(crop)]);
    const prompt = sceneReferencePrompt("h3", "subject", SENT_PROMPT);
    expect(graphs()[0]?.["4"]?.inputs).toMatchObject({ prompt, width: 1664, height: 2496 });
    expect(logged("scene.end")).toMatchObject({ reference: true, referenceGraph: true });
    expectContentFree(lines);
  });

  it.each<
    [string, Setup, Record<string, unknown>, { system: string; portrait: boolean; uploads: number }]
  >([
    [
      "a Group's portrait goes with it",
      { kind: "group" },
      {},
      { system: SCENE_METAPROMPTS.h3.group, portrait: true, uploads: 1 },
    ],
    [
      "a Scenario's portrait goes nowhere, whatever kind the tab sent",
      { kind: "scenario" },
      { kind: "subject" },
      { system: SCENE_METAPROMPTS.h3.scenario, portrait: false, uploads: 0 },
    ],
    [
      "someone of the cast is painted without the card's portrait",
      {},
      { focus: "person", person: "Nell" },
      { system: PERSON_METAPROMPTS.h3, portrait: false, uploads: 0 },
    ],
    [
      "a chosen passage is asked for as any moment",
      {},
      { focus: "passage" },
      { system: sceneMetaprompt("h3", "subject", { passage: true }), portrait: true, uploads: 1 },
    ],
    [
      "a photo has its own instructions",
      {},
      { photo: "selfie" },
      { system: sceneMetaprompt("h3", "subject", { photo: "selfie" }), portrait: true, uploads: 1 },
    ],
    [
      "a card without a portrait is painted from its notes",
      { portrait: false },
      {},
      { system: SCENE_METAPROMPTS.h3.subject, portrait: false, uploads: 0 },
    ],
    [
      "a text-only model gets no picture, the worker still does",
      { upstream: { catalog: [{ ...catalogEntry("fake-model"), input_modalities: ["text"] }] } },
      {},
      { system: SCENE_METAPROMPTS.h3.subject, portrait: false, uploads: 1 },
    ],
  ])("%s", async (_, options, extra, { system, portrait, uploads }) => {
    const { scene, written, comfy } = await setup({ comfy: { mode: "private" }, ...options });
    expect((await scene(extra)).at(-1)).toEqual(DONE);
    expect(written().system).toBe(system);
    expect(Array.isArray(written().user)).toBe(portrait);
    expect(comfy.state.uploads).toHaveLength(uploads);
  });

  it("paints with a user's stored graph, never uploading to it", async () => {
    const { scene, stores, comfy, graphs } = await setup({ comfy: { mode: "private" } });
    const { id } = storeUserWorkflow(stores.workflows);
    expect((await scene({ workflow: id })).at(-1)).toEqual(DONE);
    expect(graphs()[0]?.["7"]?.inputs.steps).toBe(5);
    expect(comfy.state.uploads).toEqual([]);
  });

  it("puts a MOSS file's trigger into its text graph and none into its edit graph", async () => {
    const base = TEST_WORKFLOWS.get("moss-fixture").graph;
    const edit = structuredClone(TEST_WORKFLOWS.get("h3-sample").reference?.graph ?? {});
    edit["2"] = base["2"] ?? { class_type: "CLIPLoader", inputs: {} };
    for (const node of Object.values(edit)) {
      if (node.class_type !== "TextEncodeQwenImageEdit") continue;
      node.class_type = "TextEncodeMOSSImageEdit";
      node.inputs.edit_format = "Moss-Image-Edit";
    }
    const ephemera = { mossProfile: "phone", mossTrigger: "capture.\n\n" };
    const workflows = createWorkflowRegistry({
      files: [
        { file: "moss-example.json", source: { ...base, ephemera } },
        { file: "moss-example.reference.json", source: edit },
      ],
      defaultWorkflow: "moss-example",
    });
    const plan = { summary: IMAGE_PROMPT, items: [{ slot: "centre", caption: "She waits." }] };
    for (const mode of ["private", "plain"] as const) {
      const { scene, graphs } = await setup({
        upstream: { chunks: [JSON.stringify(plan)] },
        comfy: { workflows, mode },
      });
      expect((await scene({ workflow: "moss-example" })).at(-1)).toEqual(DONE);
      const [graph] = graphs();
      if (mode === "plain") expect(graph?.["4"]?.inputs.text).toMatch(/^capture\.\n\ncanary/);
      else expect(JSON.stringify(graph)).not.toContain("capture.");
    }
  });

  it("paints the moment instead when the writer finds no such photo, asking once more only", async () => {
    const { scene, written, graphs, upstream } = await setup({
      upstream: { turns: [{ chunks: [PHOTO_FALLBACK] }, { chunks: ["A keeper by a lamp."] }] },
    });
    expect((await scene({ photo: "photo" })).at(-1)).toEqual(DONE);
    expect(upstream.records).toHaveLength(2);
    expect(written(1).system).toBe(sceneMetaprompt("h3", "subject", { fallback: true }));
    // A moment is seen through the viewer's eyes, also when the writer forgot to say so.
    expect(graphs()[0]?.["4"]?.inputs.text).toMatch(/^A POV shot, .* A keeper by a lamp\./);

    const repeated = await setup({ upstream: { chunks: [PHOTO_FALLBACK] } });
    expect((await repeated.scene({ photo: "photo" })).at(-1)).toMatchObject({ code: "upstream" });
    expect(repeated.upstream.records).toHaveLength(2);
    expect(repeated.graphs()).toEqual([]);
  });

  it.each([
    ["the user's own selfie", "NO_PORTRAIT\nA selfie of a man in his kitchen.", "selfie"],
    ["a view without the character", "VIEW_ONLY\nA closed door in the hallway.", undefined],
  ])("keeps the card's portrait out of %s", async (_, answer, photo) => {
    const { scene, comfy, graphs } = await setup({
      upstream: { chunks: [answer] },
      comfy: { mode: "private" },
    });
    expect((await scene(photo === undefined ? {} : { photo })).at(-1)).toEqual(DONE);
    expect(comfy.state.uploads).toEqual([]);
    expect(graphs()[0]?.["4"]?.inputs.text).not.toMatch(/NO_PORTRAIT|VIEW_ONLY/);
  });
});

describe("detecting the face (sam3)", () => {
  /** A white face at `x`, `y` of the 200 x 300 portrait, on the padded detector canvas. */
  const faceMask = async (x: number, y: number, w: number, h: number) =>
    new Uint8Array(
      await sharp({ create: { width: w, height: h, channels: 3, background: "white" } })
        .extend({ left: 412 + x, top: 618 + y, right: 612 - x - w, bottom: 918 - y - h })
        .png()
        .toBuffer(),
    );

  it("runs a private pass of its own and paints with the crop around the face", async () => {
    const mask = await faceMask(100, 172, 36, 40);
    const { scene, comfy, graphs, stored, lines } = await setup({
      detect: true,
      comfy: {
        mode: "private",
        sam3: true,
        images: (graph) => [JSON.stringify(graph).includes("SAM3_Detect") ? mask : fakePng()],
      },
    });
    const events = await scene();
    expect(events.at(-1)).toEqual(DONE);
    expect(events.filter((event) => event.type === "image")).toHaveLength(1);
    expect(graphs()).toHaveLength(2);
    expect(JSON.stringify(graphs()[0])).not.toContain(IMAGE_PROMPT);
    const crop = await sharp(stored.png)
      .extract({ left: 78, top: 150, width: 80, height: 96 })
      .png()
      .toBuffer();
    expect(comfy.state.uploads.at(-1)?.sha256).toBe(sha256(crop));
    expect(comfy.state.released).toHaveLength(2);
    expectContentFree(lines);
  });

  it("falls back to the top third without a detector or a face", async () => {
    for (const options of [{ missingNodes: ["SAM3_Detect"] }, { images: [fakePng()] }]) {
      const { scene, comfy, stored } = await setup({
        detect: true,
        comfy: { mode: "private", sam3: true, ...options },
      });
      expect((await scene()).at(-1)).toEqual(DONE);
      expect(comfy.state.uploads.at(-1)?.sha256).toBe(sha256(await toSceneReference(stored.png)));
    }
  });

  it("keeps the crop inside the portrait and refuses an implausible mask", async () => {
    const portrait = (await toPortrait(fakePng(200, 300))).png;
    const frame = await detectionPortrait(portrait);
    if (!frame) throw new Error("expected detector frame");
    const crop = await faceReference(portrait, frame, await faceMask(0, 0, 36, 40));
    expect(await sharp(crop).metadata()).toMatchObject({ width: 58, height: 74 });
    const wide = await faceMask(2, 2, 160, 20);
    expect(await faceReference(portrait, frame, wide)).toBeUndefined();
  });
});

describe("a scene that cannot be painted", () => {
  it.each<[string, Setup, string]>([
    ["no address is saved", { address: "" }, "not_configured"],
    ["its origin is not allowed", { address: "https://retired.test:8188" }, "not_allowed"],
    [
      "the prompt does not fit the model",
      { upstream: { catalog: [{ ...catalogEntry("fake-model"), context_window: 64 }] } },
      "too_large",
    ],
  ])("ends before any call when %s", async (_, options, code) => {
    const { scene, upstream, comfy } = await setup(options);
    expect(await scene()).toEqual([{ type: "error", code }]);
    expect(upstream.records).toEqual([]);
    expect(comfy.state.prompts.size).toBe(0);
  });

  it("never finds another user's character", async () => {
    const { scene, instances, upstream, comfy } = await setup();
    const other = instances.instance(usernameSchema.parse("someone-else")).stores;
    const characterId = other.characters.create(blankCard("Bo"));
    expect(await scene({ characterId })).toEqual([{ type: "error", code: "not_found" }]);
    expect(upstream.records).toEqual([]);
    expect(comfy.state.requests).toEqual([]);
  });

  it("refuses a workflow that is gone or no longer admitted before any stream", async () => {
    const { post, stores, upstream } = await setup();
    const { id } = storeUserWorkflow(stores.workflows, {
      graph: userGraph(5, { "20": { class_type: "OperatorNode", inputs: {} } }),
    });
    for (const workflow of ["moss-removed", id]) {
      expect((await post({ workflow })).status).toBe(400);
    }
    expect(upstream.records).toEqual([]);
  });

  it.each<[string, FakeUpstreamOptions, string]>([
    ["refused", { finishReason: "content_filter" }, "upstream_refused"],
    ["cut short", { finishReason: "length" }, "upstream"],
    ["an incomplete marker", { chunks: ["VIEW_ONLY\n"] }, "upstream"],
    ["an error", { failWith: { status: 400, body: UPSTREAM_TEXT } }, "upstream"],
  ])("paints nothing when the prompt is %s", async (_, upstream, code) => {
    const { scene, comfy, lines } = await setup({ upstream });
    expect((await scene()).at(-1)).toMatchObject({ type: "error", code });
    expect(comfy.state.prompts.size).toBe(0);
    expectContentFree(lines);
  });

  it("shortens only the instructions for a long excerpt in a small window", async () => {
    const { scene, written } = await setup({
      kind: "scenario",
      upstream: { catalog: [{ ...catalogEntry("fake-model"), context_window: 8192 }] },
    });
    const source = "scene ".repeat(5300) + SOURCE;
    expect((await scene({ source })).at(-1)).toEqual(DONE);
    expect(written()).toEqual({
      system: sceneMetaprompt("h3", "scenario", { compact: true }),
      user: source,
    });
  });

  it("reports a failed upload by its reason only", async () => {
    const { scene, lines, logged } = await setup({ comfy: { mode: "private", upload: "refused" } });
    expect((await scene()).at(-1)).toEqual({ type: "error", code: "comfyui" });
    expect(logged("scene.comfyui")).toMatchObject({ level: "error", errorClass: "upload" });
    expectContentFree(lines);
  });

  it("stops the job and releases its input when the client goes away", async () => {
    const { post, comfy, lines, logged } = await setup({ comfy: { mode: "private", hang: true } });
    const client = new AbortController();
    const response = await post({}, { signal: client.signal });
    await until(() => comfy.state.running !== undefined);
    client.abort();
    await response.body?.cancel().catch(() => {});
    await until(() => comfy.state.released.length === 1 && comfy.clean());
    await until(() => logged("scene.abort") !== undefined);
    expect(lines.filter((line) => line.includes('"level":"error"'))).toEqual([]);
  });
});

describe("the workflow a character's pictures are painted with", () => {
  type Context = Awaited<ReturnType<typeof setup>>;
  const server = (id: string) => originOf(TEST_WORKFLOWS.get(id));
  /** Stores the portrait as the browser uploads a candidate the art stream gave `origin`. */
  async function upload({ app, characterId, stored }: Context, origin?: PortraitOrigin) {
    const form = fileForm(stored.png, "portrait.png");
    if (origin !== undefined) form.set("origin", JSON.stringify(origin));
    const path = `/api/characters/${characterId}/portrait`;
    expect((await app.request(path, formRequest("PUT", form))).status).toBe(200);
  }
  const version = ({ stores, characterId }: Context) =>
    String(stores.characters.portraitVersion(characterId));
  const asked = async (context: Context, query: Record<string, string> = {}) => {
    const search = new URLSearchParams({ portrait: version(context), ...query });
    const response = await context.app.request(
      `/api/scene/workflow/${context.characterId}?${search}`,
      { headers: ownerHeaders() },
    );
    return response.json();
  };
  const ready = { state: "ready" };

  it("is the portrait's own, and the default for an image from elsewhere", async () => {
    const context = await setup({ comfy: { installedWorkflow: "h3-fixture" } });
    await upload(context, server("h3-fixture"));
    expect(await asked(context)).toEqual({
      workflow: "h3-fixture",
      match: "workflow",
      status: ready,
    });
    await upload(context);
    expect(await asked(context)).toMatchObject({ workflow: "h3-sample", match: null });
    expect(await asked(context, { fallback: "h3-fixture" })).toMatchObject({
      workflow: "h3-fixture",
      match: null,
    });
  });

  it("is the closest that can paint: its model, then its family, then the default", async () => {
    const context = await setup();
    const fallback = "moss-fixture";
    const { id, uuid } = storeUserWorkflow(context.stores.workflows);
    await upload(context, { ...server("h3-sample"), workflow: id });
    context.stores.workflows.remove(uuid);
    const close = { workflow: "h3-sample", status: ready };
    expect(await asked(context, { fallback })).toEqual({ ...close, match: "model" });
    await upload(context, server("h3-fixture"));
    expect(await asked(context, { fallback })).toEqual({ ...close, match: "family" });
    await upload(context, server("moss-fixture"));
    expect(await asked(context)).toEqual({ ...close, match: "default" });
  });

  it("stays the portrait's while ComfyUI is away", async () => {
    const context = await setup({ comfy: { down: true } });
    await upload(context, server("moss-fixture"));
    expect(await asked(context)).toEqual({
      workflow: "moss-fixture",
      match: "workflow",
      status: { state: "unavailable", reason: "unreachable" },
    });
  });

  it("is the one chosen in the chat until that is deleted or the portrait changes", async () => {
    const context = await setup({ comfy: { installedWorkflow: "h3-fixture" } });
    await upload(context, server("h3-fixture"));
    const choice = { chosen: "moss-fixture", portrait: version(context) };
    expect(await asked(context, choice)).toMatchObject({
      workflow: "moss-fixture",
      match: "chosen",
      status: { state: "missing" },
    });
    const own = { workflow: "h3-fixture", match: "workflow" };
    expect(await asked(context, { chosen: "moss-removed" })).toMatchObject(own);
    await upload(context, server("h3-fixture"));
    expect(await asked(context, choice)).toMatchObject(own);
  });
});

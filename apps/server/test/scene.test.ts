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
} from "@ephemera/core";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { detectionPortrait, faceReference } from "../src/comfyui/face.ts";
import { workflowLike } from "../src/comfyui/origin.ts";
import {
  createWorkflowRegistry,
  originOf,
  type RunWorkflow,
  type WorkflowCatalog,
  type WorkflowGraph,
} from "../src/comfyui/workflow.ts";
import { usernameSchema } from "../src/identity.ts";
import { toPortrait, toSceneReference } from "../src/images.ts";
import { readWorkflowFiles } from "../src/persistence/workflow-files.ts";
import { type FakeComfyuiOptions, fakeComfyui, fakePng, UPSTREAM_SECRET } from "./fake-comfyui.ts";
import {
  type CatalogEntry,
  catalogEntry,
  type FakeUpstreamOptions,
  fakeUpstream,
} from "./fake-upstream.ts";
import { fileForm, formRequest, ownerHeaders, postJson, TEST_USER, testApp } from "./helpers.ts";
import { imageMetadata } from "./image-fixtures.ts";
import {
  FIXTURE_WORKFLOWS_DIR,
  storeUserWorkflow,
  TEST_WORKFLOWS,
  userGraph,
} from "./test-workflows.ts";
import { until } from "./vitest-helpers.ts";

const COMFY = "https://comfy.test:8188";
const SOURCE = "canary-scene-source-7d21 Ava: She takes off her coat by the lamp.";
const IMAGE_PROMPT = "canary-scene-image-prompt-4e90 a POV snapshot of a keeper by a lamp at night";
/** What a prose graph gets for `IMAGE_PROMPT`: core closes every image prompt with this line. */
const SENT_PROMPT = `${IMAGE_PROMPT}. Highly realistic anatomy and anatomical details. Realistic skin details including subtle natural imperfections.`;
const UPSTREAM_TEXT = "upstream-error-text-scene-1b6c";

const withModalities = (input_modalities: unknown): CatalogEntry[] => [
  { ...catalogEntry("fake-model"), input_modalities },
];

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
    catalog: withModalities(["text", "image"]),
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
  const card = blankCard("Ava");
  const characterId = stores.characters.create({
    ...card,
    tags: [CREATOR_TAGS[options.kind ?? "subject"]],
  });
  const stored = await toPortrait(fakePng(200, 300));
  if (options.portrait ?? true) stores.characters.setPortrait(characterId, stored);
  // What the album keeps of a scene is album.test.ts's subject.
  stores.album.setEnabled(characterId, { enabled: false });
  return { app, lines, upstream, comfy, stores, instances, characterId, stored };
}

const request = (characterId: string, extra: Record<string, unknown> = {}) => ({
  model: "fake-model",
  characterId,
  picture: crypto.randomUUID(),
  kind: "subject",
  source: SOURCE,
  workflow: "h3-sample",
  ...extra,
});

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

type Part = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
/** The system and user messages as they went upstream. */
function sent(upstream: ReturnType<typeof fakeUpstream>, index = 0) {
  const body = upstream.records[index]?.body as {
    messages: { role: string; content: Part[] | string }[];
    max_tokens?: number;
  };
  return {
    system: body.messages[0],
    user: body.messages.at(-1)?.content,
    maxTokens: body.max_tokens,
  };
}

const logged = (lines: string[], event: string) =>
  lines
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .find((line) => line.event === event);

const sha256 = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

/** A face low in a 200 x 300 source, translated onto the padded detector canvas. */
async function faceMask(x = 100, y = 172, w = 36, h = 40) {
  return new Uint8Array(
    await sharp({ create: { width: w, height: h, channels: 3, background: "white" } })
      .extend({ left: 412 + x, top: 618 + y, right: 612 - x - w, bottom: 918 - y - h })
      .png()
      .toBuffer(),
  );
}

/** No log line holds the source, the prompt, the picture, the portrait or the upstream's text. */
function expectContentFree(lines: string[], extra: string[] = []) {
  const log = lines.join("\n");
  for (const text of [SOURCE, IMAGE_PROMPT, UPSTREAM_SECRET, UPSTREAM_TEXT, ...extra]) {
    expect(log).not.toContain(text);
  }
}

// Reuse a pair of graphs the fake already knows, with a different prompt family.
const ideogramWorkflows = () =>
  createWorkflowRegistry({
    files: readWorkflowFiles(FIXTURE_WORKFLOWS_DIR)
      .filter(({ file }) => file.startsWith("h3-sample."))
      .map(({ file, source }) => ({
        file: file.replace("h3-sample", "ideogram-example"),
        source,
      })),
    defaultWorkflow: "ideogram-example",
  });

describe("POST /api/scene", () => {
  it.each(["private", "plain", "group", "missing", "clip", "format", "tiny", "scenario"] as const)(
    "limits MOSS edits to supported private Subject scenes (%s)",
    async (path) => {
      const base = TEST_WORKFLOWS.get("moss-fixture").graph;
      const original = TEST_WORKFLOWS.get("h3-sample").reference;
      if (!original) throw new Error("Missing test companion");
      const graph = structuredClone(original.graph);
      graph["2"] = base["2"] ?? { class_type: "CLIPLoader", inputs: {} };
      for (const node of Object.values(graph))
        if (node.class_type === "TextEncodeQwenImageEdit") {
          node.class_type = "TextEncodeMOSSImageEdit";
          node.inputs.edit_format = "Moss-Image-Edit";
        }
      const workflows = createWorkflowRegistry({
        files: [
          {
            file: "moss-example.json",
            source: { ...base, ephemera: { mossProfile: "phone", mossTrigger: "capture.\n\n" } },
          },
          { file: "moss-example.reference.json", source: graph },
        ],
        defaultWorkflow: "moss-example",
      });
      const kind = path === "group" || path === "scenario" ? path : "subject";
      const { app, comfy, upstream, characterId, stores, lines } = await setup({
        kind,
        upstream: {
          chunks: [
            path === "group"
              ? JSON.stringify({
                  summary: IMAGE_PROMPT,
                  items: [
                    { slot: "left", caption: "A." },
                    { slot: "right", caption: "B." },
                  ],
                })
              : JSON.stringify({
                  summary: IMAGE_PROMPT,
                  items: [{ slot: "centre", caption: "She waits." }],
                }),
          ],
        },
        comfy: {
          workflows,
          mode: path === "plain" ? "plain" : "private",
          missingNodes: path === "missing" ? ["TextEncodeMOSSImageEdit"] : [],
          missingModels:
            path === "clip" ? ["moss_image"] : path === "format" ? ["Moss-Image-Edit"] : [],
        },
      });
      if (path === "tiny")
        stores.characters.setPortrait(characterId, await toPortrait(fakePng(16, 24)));
      const all = await sceneEvents(
        await app.request(
          "/api/scene",
          postJson(request(characterId, { workflow: workflows.defaultWorkflow })),
        ),
      );
      expect(all.at(-1)).toEqual({ type: "done" });
      expect(comfy.state.uploads).toHaveLength(path === "private" ? 1 : 0);
      expect(sent(upstream).system?.content).toContain("natural handheld perspective");
      const [painted] = [...comfy.state.prompts.values()] as WorkflowGraph[];
      if (path === "private") {
        expect(painted?.["8"]?.inputs.prompt).toContain("Use the picture for identity alone");
        expect(painted?.["8"]?.inputs.prompt).not.toContain("capture.");
      } else if (path === "group") {
        expect(JSON.parse(String(painted?.["4"]?.inputs.text)).summary).toEqual({
          canvas: "single",
          caption: `capture.\n\n${SENT_PROMPT}`,
        });
      } else {
        // One person alone has no box to set them apart from.
        expect(painted?.["4"]?.inputs.text).toBe(
          `capture.\n\n${SENT_PROMPT.replace(IMAGE_PROMPT, `${IMAGE_PROMPT} She waits`)}`,
        );
      }
      await until(() => comfy.clean());
      expectContentFree(lines);
    },
  );
  it.each(["reference", "tiny", "missing", "plain"] as const)(
    "sends the Ideogram edit only to the reference graph (%s)",
    async (path) => {
      const workflows = ideogramWorkflows();
      const prompt = JSON.stringify({
        high_level_description: IMAGE_PROMPT,
        style_description: {
          aesthetics: "quiet",
          lighting: "lamplight",
          photo: "snapshot",
          medium: "photograph",
        },
        compositional_deconstruction: {
          background: "A cabin.",
          elements: [{ type: "obj", desc: "A keeper by the lamp." }],
        },
      });
      const { app, upstream, comfy, characterId, stores, lines } = await setup({
        upstream: { chunks: [prompt] },
        comfy: {
          workflows,
          mode: path === "plain" ? "plain" : "private",
          missingNodes: path === "missing" ? ["TextEncodeQwenImageEdit"] : [],
        },
      });
      if (path !== "tiny")
        stores.characters.setPortrait(characterId, await toPortrait(fakePng(512, 768)));
      const events = await sceneEvents(
        await app.request(
          "/api/scene",
          postJson(request(characterId, { workflow: workflows.defaultWorkflow })),
        ),
      );
      expect(events.at(-1)).toEqual({ type: "done" });
      expect(sent(upstream).system?.content).toBe(SCENE_METAPROMPTS.ideogram.subject);
      expect(upstream.records).toHaveLength(1);
      expect(comfy.state.uploads).toHaveLength(path === "reference" ? 1 : 0);
      const [graph] = [...comfy.state.prompts.values()] as WorkflowGraph[];
      if (path === "reference")
        expect(graph?.["8"]?.inputs.prompt).toContain('"instruction_caption"');
      else expect(graph?.["4"]?.inputs.text).toBe(prompt.replace(IMAGE_PROMPT, SENT_PROMPT));
      await until(() => comfy.clean());
      expectContentFree(lines);
    },
  );
  it("streams binary PNGs with phase controls for the scene's one-image batch", async () => {
    const { app, comfy, characterId } = await setup({
      comfy: { mode: "private", silent: true },
    });
    const events = await sceneEvents(
      await app.request("/api/scene", postJson(request(characterId))),
    );
    expect(events.filter((event) => event.type === "image").map((event) => event.index)).toEqual([
      0,
    ]);
    expect(events.at(-1)).toEqual({ type: "done" });
    await expect.poll(() => comfy.clean()).toBe(true);
  });
  it.each([
    ["content_filter", "upstream_refused"],
    ["length", "upstream"],
    ["tool_calls", "upstream"],
  ] as const)("never paints a prompt interrupted by %s", async (finishReason, code) => {
    const { app, upstream, comfy, characterId } = await setup({ upstream: { finishReason } });
    const events = await sceneEvents(
      await app.request("/api/scene", postJson(request(characterId))),
    );
    expect(events.at(-1)).toEqual({ type: "error", code });
    expect(upstream.records).toHaveLength(1);
    expect(comfy.state.prompts.size).toBe(0);
  });
  it("preflights the scene prompt and image before submitting either job", async () => {
    const { app, upstream, comfy, characterId } = await setup({
      upstream: { catalog: [{ ...catalogEntry("fake-model"), context_window: 64 }] },
    });
    const events = await sceneEvents(
      await app.request("/api/scene", postJson(request(characterId))),
    );
    expect(events).toEqual([{ type: "error", code: "too_large" }]);
    expect(upstream.records).toHaveLength(0);
    expect(comfy.state.prompts.size).toBe(0);
  });
  it("fits a previously admitted excerpt by shortening only the instructions before calling the writer", async () => {
    const { app, upstream, characterId } = await setup({
      kind: "scenario",
      upstream: { catalog: [{ ...catalogEntry("fake-model"), context_window: 8192 }] },
    });
    const source = "scene ".repeat(5300) + SOURCE;
    const events = await sceneEvents(
      await app.request("/api/scene", postJson(request(characterId, { source }))),
    );
    expect(events[0]).toEqual({ type: "progress", phase: "prompt", value: 0, max: 1 });
    expect(events.at(-1)).toEqual({ type: "done" });
    expect(upstream.records).toHaveLength(1);
    const { system, user, maxTokens } = sent(upstream);
    expect(system?.content).toBe(sceneMetaprompt("h3", "scenario", { compact: true }));
    expect(user).toBe(source);
    expect(maxTokens).toBeGreaterThanOrEqual(1024);
  });

  it("keeps the card portrait off a user-only selfie via NO_PORTRAIT while keeping anatomical realism", async () => {
    const { app, comfy, characterId, lines } = await setup({
      detect: true,
      upstream: { chunks: ["NO_PORTRAIT\nA smartphone selfie of a man in his kitchen."] },
      comfy: { mode: "private", sam3: true },
    });
    const events = await sceneEvents(
      await app.request(
        "/api/scene",
        postJson(
          request(characterId, {
            photo: "selfie",
            source: "I snap a selfie of myself in the kitchen and send it to her.",
          }),
        ),
      ),
    );
    expect(events.at(-1)).toEqual({ type: "done" });
    expect(comfy.state.uploads).toEqual([]);
    const [graph] = [...comfy.state.prompts.values()] as WorkflowGraph[];
    expect(graph?.["4"]?.inputs.text).toBe(
      "A smartphone selfie of a man in his kitchen. Highly realistic anatomy and anatomical details. Realistic skin details including subtle natural imperfections.",
    );
    expect(logged(lines, "scene.end")).toMatchObject({ reference: true, referenceGraph: false });
    await until(() => comfy.clean());
  });

  it("binds Ideogram's reference only to the card subject in a couple selfie and skips it for noPortrait", async () => {
    const workflows = ideogramWorkflows();
    const couple = JSON.stringify({
      high_level_description: "A smartphone selfie of two people in a bathroom mirror.",
      style_description: {
        aesthetics: "candid",
        lighting: "overhead lamp",
        photo: "mirror selfie",
      },
      compositional_deconstruction: {
        background: "A tiled bathroom.",
        elements: [
          { type: "obj", person: true, desc: "A tall woman on the left smiling." },
          { type: "obj", desc: "A man on the right holding a phone." },
        ],
      },
    });
    const { app, comfy, characterId, stores } = await setup({
      upstream: { chunks: [couple] },
      comfy: { mode: "private", workflows },
    });
    stores.characters.setPortrait(characterId, await toPortrait(fakePng(512, 768)));
    const events = await sceneEvents(
      await app.request(
        "/api/scene",
        postJson(
          request(characterId, {
            workflow: workflows.defaultWorkflow,
            photo: "selfie",
            source: "We take a mirror selfie together.",
          }),
        ),
      ),
    );
    expect(events.at(-1)).toEqual({ type: "done" });
    expect(comfy.state.uploads).toHaveLength(1);
    const [graph] = [...comfy.state.prompts.values()] as WorkflowGraph[];
    const edit = JSON.parse(String(graph?.["8"]?.inputs.prompt)).instruction_caption;
    expect(edit.content_change_instructions.map((e: { type: string }) => e.type)).toEqual([
      "background_variation",
      "character_reference:character_modify",
      "object_add",
    ]);
    await until(() => comfy.clean());

    const soloUser = JSON.stringify({
      noPortrait: true,
      high_level_description: "A smartphone selfie of a man.",
      style_description: { aesthetics: "candid", lighting: "window light", photo: "selfie" },
      compositional_deconstruction: {
        background: "A bedroom.",
        elements: [{ type: "obj", desc: "A man holding the camera at arm's length." }],
      },
    });
    const solo = await setup({
      upstream: { chunks: [soloUser] },
      comfy: { mode: "private", workflows },
    });
    solo.stores.characters.setPortrait(solo.characterId, await toPortrait(fakePng(512, 768)));
    const soloEvents = await sceneEvents(
      await solo.app.request(
        "/api/scene",
        postJson(
          request(solo.characterId, {
            workflow: workflows.defaultWorkflow,
            photo: "selfie",
            source: "I send her a selfie of myself.",
          }),
        ),
      ),
    );
    expect(soloEvents.at(-1)).toEqual({ type: "done" });
    expect(solo.comfy.state.uploads).toEqual([]);
    const [soloGraph] = [...solo.comfy.state.prompts.values()] as WorkflowGraph[];
    expect(String(soloGraph?.["4"]?.inputs.text)).not.toMatch(/noPortrait|instruction_caption/);
    expect(String(soloGraph?.["4"]?.inputs.text)).toContain("Highly realistic anatomy");
    await until(() => solo.comfy.clean());
  });

  it("keeps the portrait out of a view from behind a closed door", async () => {
    const { app, comfy, characterId, lines } = await setup({
      detect: true,
      upstream: { chunks: ["VIEW_ONLY\nA closed door in the hallway."] },
      comfy: { mode: "private", sam3: true },
    });
    const events = await sceneEvents(
      await app.request(
        "/api/scene",
        postJson(request(characterId, { source: "I wait outside her closed door." })),
      ),
    );
    expect(events.at(-1)).toEqual({ type: "done" });
    expect(comfy.state.uploads).toEqual([]);
    const [graph] = [...comfy.state.prompts.values()] as WorkflowGraph[];
    expect(graph?.["4"]?.inputs.text).toBe(
      "A POV shot, seen through the viewer's own eyes. A closed door in the hallway.",
    );
    expect(logged(lines, "scene.end")).toMatchObject({ reference: true, referenceGraph: false });
    await until(() => comfy.clean());
  });

  it("writes the scene's image prompt with the portrait, then streams one picture and done", async () => {
    const { app, lines, upstream, comfy, characterId } = await setup();
    const response = await app.request("/api/scene", postJson(request(characterId)));
    expect(response.headers.get("Content-Type")).toBe(ART_STREAM_TYPE);
    expect(response.headers.get("Cache-Control")).toBe("no-store, no-transform");
    const all = await sceneEvents(response);
    expect(all.slice(0, 2)).toEqual([
      { type: "progress", phase: "prompt", value: 0, max: 1 },
      { type: "progress", phase: "prompt", value: 1, max: 1 },
    ]);
    const png = Buffer.from(fakePng()).toString("base64");
    expect(all.filter((event) => event.type === "image")).toEqual([
      { type: "image", index: 0, png: new Uint8Array(fakePng()) },
    ]);
    expect(all.slice(-2).map((event) => event.type)).toEqual(["image", "done"]);

    const { system, user, maxTokens } = sent(upstream);
    expect(system).toEqual({ role: "system", content: SCENE_METAPROMPTS.h3.subject });
    expect(maxTokens).toBe(8_192);
    if (typeof user === "string" || user === undefined) throw new Error("expected parts");
    expect(user[0]?.type).toBe("image_url");
    expect(user[1]).toEqual({ type: "text", text: scenePrompt(SOURCE, true) });

    // A plain instance runs the text graph, one image, and never receives the portrait.
    const [graph] = [...comfy.state.prompts.values()] as WorkflowGraph[];
    expect(graph?.["4"]?.inputs.text).toBe(SENT_PROMPT);
    expect(graph?.["6"]?.inputs.batch_size).toBe(1);
    expect(comfy.state.requests.some((r) => r.url.includes("/inputs/"))).toBe(false);
    expect(logged(lines, "scene.end")).toMatchObject({
      model: "fake-model",
      reference: true,
      referenceGraph: false,
    });
    await until(() => comfy.clean());
    const url = user[0]?.type === "image_url" ? user[0].image_url.url : "";
    expectContentFree(lines, [png, url.slice(-200), characterId]);
  });

  it("uploads the portrait's top third to the private worker and runs the reference graph", async () => {
    const { app, lines, comfy, characterId, stored } = await setup({
      comfy: { mode: "private", sam3: true },
    });
    const all = await sceneEvents(await app.request("/api/scene", postJson(request(characterId))));
    expect(all.at(-1)).toEqual({ type: "done" });
    const crop = await toSceneReference(stored.png);
    const meta = await imageMetadata(Buffer.from(crop));
    expect(meta).toMatchObject({ format: "png", width: 200, height: 100 });
    const [upload] = comfy.state.uploads;
    expect(upload).toMatchObject({ bytes: crop.byteLength, sha256: sha256(crop) });
    const [graph] = [...comfy.state.prompts.values()] as WorkflowGraph[];
    const load = Object.values(graph ?? {}).find((node) => node.class_type === "AtelierLoadImage");
    expect(load?.inputs.image).toMatch(new RegExp(`^${upload?.lease}:[0-9a-f-]{36}$`));
    expect(JSON.stringify(graph)).toContain(IMAGE_PROMPT);
    expect(JSON.stringify(graph)).toContain("<Picture 1>");
    expect(logged(lines, "scene.end")).toMatchObject({ reference: true, referenceGraph: true });
    await until(() => comfy.clean());
    expectContentFree(lines);
  });

  it.each(["h3-sample", "h3-fixture"])(
    "keeps the detection pass private and sends the padded face crop to %s",
    async (workflow) => {
      const mask = await faceMask();
      const { app, lines, comfy, characterId, stored } = await setup({
        detect: true,
        comfy: {
          mode: "private",
          sam3: true,
          installedWorkflow: workflow,
          images: (graph) => [JSON.stringify(graph).includes("SAM3_Detect") ? mask : fakePng()],
        },
      });
      const all = await sceneEvents(
        await app.request("/api/scene", postJson(request(characterId, { workflow }))),
      );
      expect(all.at(-1)).toEqual({ type: "done" });
      expect(all.filter((e) => e.type === "image")).toEqual([
        { type: "image", index: 0, png: fakePng() },
      ]);
      const graphs = [...comfy.state.prompts.values()] as WorkflowGraph[];
      expect(graphs).toHaveLength(2);
      expect(JSON.stringify(graphs[0])).toContain("SAM3_Detect");
      expect(JSON.stringify(graphs[0])).not.toContain(IMAGE_PROMPT);
      expect(JSON.stringify(graphs[1])).toContain(IMAGE_PROMPT);
      const frame = await detectionPortrait(stored.png);
      if (!frame) throw new Error("expected detector frame");
      const crop = await sharp(stored.png)
        .extract({ left: 78, top: 150, width: 80, height: 96 })
        .png()
        .toBuffer();
      expect(comfy.state.uploads.map((upload) => upload.sha256)).toEqual([
        sha256(frame.png),
        sha256(crop),
      ]);
      await until(() => comfy.clean());
      expect(comfy.state.released).toEqual(comfy.state.uploads.map((upload) => upload.lease));
      expect(new Set(comfy.state.released).size).toBe(2);
      // Both jobs judge their graphs by one inventory.
      expect(comfy.state.requests.filter(({ url }) => url.endsWith("/object_info"))).toHaveLength(
        1,
      );
      expectContentFree(lines, [characterId, sha256(mask), sha256(frame.png)]);
    },
  );

  it("clips to source edges and rejects empty, tiny and implausible face masks", async () => {
    expect(await detectionPortrait(fakePng())).toMatchObject({
      left: 0,
      top: 0,
      width: 1024,
      height: 1536,
    });
    const portrait = (await toPortrait(fakePng(200, 300))).png;
    const frame = await detectionPortrait(portrait);
    if (!frame) throw new Error("expected detector frame");
    const crop = await faceReference(portrait, frame, await faceMask(0, 0));
    expect(await sharp(crop).metadata()).toMatchObject({ width: 58, height: 74 });
    for (const mask of [
      await faceMask(210, 330),
      await faceMask(3, 3, 2, 2),
      await faceMask(2, 2, 160, 20),
    ]) {
      expect(await faceReference(portrait, frame, mask)).toBeUndefined();
    }
  });

  it.each([
    ["missing detector", { missingNodes: ["SAM3_Detect"] }, 1],
    ["missing checkpoint", { missingModels: ["sam3.1_multiplex_fp16.safetensors"] }, 1],
    ["empty mask", { images: [fakePng()] }, 2],
  ] satisfies [string, FakeComfyuiOptions, number][])(
    "uses the original top third for a %s",
    async (_, options, jobs) => {
      const { app, comfy, characterId, stored } = await setup({
        detect: true,
        comfy: { mode: "private", sam3: true, ...options },
      });
      const all = await sceneEvents(
        await app.request("/api/scene", postJson(request(characterId))),
      );
      expect(all.at(-1)).toEqual({ type: "done" });
      expect(comfy.state.uploads).toHaveLength(jobs);
      expect(comfy.state.uploads.at(-1)?.sha256).toBe(sha256(await toSceneReference(stored.png)));
      await until(() => comfy.clean());
    },
  );

  it("does not detect when a reference node is missing and the scene must run from text", async () => {
    const { app, comfy, characterId, lines } = await setup({
      detect: true,
      comfy: { mode: "private", sam3: true, missingNodes: ["TextEncodeQwenImageEdit"] },
    });
    const all = await sceneEvents(await app.request("/api/scene", postJson(request(characterId))));
    expect(all.at(-1)).toEqual({ type: "done" });
    expect(comfy.state.uploads).toEqual([]);
    expect(comfy.state.prompts.size).toBe(1);
    expect(lines.filter((line) => line.includes('"event":"comfyui.reference"'))).toHaveLength(1);
    await until(() => comfy.clean());
  });

  it("rejects malformed detector output and releases the portrait without rendering a scene", async () => {
    const { app, comfy, characterId } = await setup({
      detect: true,
      comfy: { mode: "private", sam3: true, images: [fakePng(200, 300)] },
    });
    const all = await sceneEvents(await app.request("/api/scene", postJson(request(characterId))));
    expect(all.at(-1)?.type).toBe("error");
    expect(all.some((event) => event.type === "image")).toBe(false);
    expect(comfy.state.prompts.size).toBe(1);
    await until(() => comfy.clean());
  });

  it.each([
    ["subject", "plain", "h3-sample", 0],
    ["subject", "private", "moss-fixture", 0],
    ["scenario", "private", "h3-sample", 0],
    ["group", "private", "h3-sample", 1],
  ] as const)("skips detection for %s on %s using %s", async (kind, mode, workflow, uploads) => {
    const { app, comfy, characterId, stored } = await setup({
      detect: true,
      kind,
      comfy: { mode, sam3: true, installedWorkflow: workflow },
    });
    const all = await sceneEvents(
      await app.request("/api/scene", postJson(request(characterId, { workflow }))),
    );
    expect(all.at(-1)).toEqual({ type: "done" });
    expect(comfy.state.prompts.size).toBe(1);
    expect(comfy.state.uploads).toHaveLength(uploads);
    if (uploads)
      expect(comfy.state.uploads[0]?.sha256).toBe(sha256(await toSceneReference(stored.png)));
    await until(() => comfy.clean());
  });

  it("gives a text-only model no file part, while the private worker still gets the face", async () => {
    const { app, lines, upstream, comfy, characterId } = await setup({
      upstream: { catalog: withModalities(["text"]) },
      comfy: { mode: "private" },
    });
    const all = await sceneEvents(await app.request("/api/scene", postJson(request(characterId))));
    expect(all.at(-1)).toEqual({ type: "done" });
    expect(sent(upstream).user).toBe(scenePrompt(SOURCE, false));
    expect(comfy.state.uploads).toHaveLength(1);
    expect(logged(lines, "scene.end")).toMatchObject({ reference: false, referenceGraph: true });
    await until(() => comfy.clean());
  });

  it("sends a Scenario card's portrait nowhere and takes the stored card's kind over the request's", async () => {
    const { app, upstream, comfy, characterId } = await setup({
      kind: "scenario",
      comfy: { mode: "private" },
    });
    const all = await sceneEvents(
      await app.request("/api/scene", postJson(request(characterId, { kind: "subject" }))),
    );
    expect(all.at(-1)).toEqual({ type: "done" });
    const { system, user } = sent(upstream);
    expect(system).toEqual({ role: "system", content: SCENE_METAPROMPTS.h3.scenario });
    expect(user).toBe(SOURCE);
    expect(comfy.state.uploads).toEqual([]);
    await until(() => comfy.clean());
  });

  it("paints someone of the cast from their notes alone, with the card's portrait sent nowhere", async () => {
    for (const kind of ["subject", "group", "scenario"] as const) {
      const { app, lines, upstream, comfy, characterId } = await setup({
        kind,
        comfy: { mode: "private" },
      });
      const all = await sceneEvents(
        await app.request(
          "/api/scene",
          postJson(request(characterId, { focus: "person", person: "Nell" })),
        ),
      );
      expect(all.at(-1)).toEqual({ type: "done" });
      expect(all.filter((event) => event.type === "image")).toHaveLength(1);
      const { system, user } = sent(upstream);
      expect(system).toEqual({ role: "system", content: PERSON_METAPROMPTS.h3 });
      expect(user).toBe(SOURCE);
      expect(comfy.state.uploads).toEqual([]);
      expect(logged(lines, "scene.end")).toMatchObject({ reference: false, referenceGraph: false });
      expectContentFree(lines);
      await until(() => comfy.clean());
    }
  });

  it("asks for a chosen passage's instant, with the portrait as for any moment", async () => {
    const { app, upstream, comfy, characterId } = await setup({ comfy: { mode: "private" } });
    const all = await sceneEvents(
      await app.request("/api/scene", postJson(request(characterId, { focus: "passage" }))),
    );
    expect(all.at(-1)).toEqual({ type: "done" });
    expect(sent(upstream).system?.content).toBe(
      sceneMetaprompt("h3", "subject", { passage: true }),
    );
    expect(comfy.state.uploads).toHaveLength(1);
    await until(() => comfy.clean());
  });

  it("opens a moment's prompt as a POV shot when the writer left the keyword out, never a photo's", async () => {
    const written = "A keeper by a lamp at night.";
    for (const photo of [undefined, "selfie"] as const) {
      const { app, comfy, characterId } = await setup({
        upstream: { chunks: [written] },
        kind: "scenario",
        comfy: { mode: "private", installedWorkflow: "h3-fixture" },
      });
      const extra = { workflow: "h3-fixture", ...(photo === undefined ? {} : { photo }) };
      const all = await sceneEvents(
        await app.request("/api/scene", postJson(request(characterId, extra))),
      );
      expect(all.at(-1)).toEqual({ type: "done" });
      const [graph] = [...comfy.state.prompts.values()] as WorkflowGraph[];
      const prompt = String(graph?.["4"]?.inputs.prompt);
      expect(prompt).toContain(written);
      expect(prompt.startsWith("A POV shot, seen through the viewer's own eyes. ")).toBe(
        photo === undefined,
      );
      await until(() => comfy.clean());
    }
  });

  it.each(["selfie", "photo"] as const)(
    "switches a user-only %s on a voice call to the actual view without loading a face",
    async (photo) => {
      const { app, upstream, comfy, characterId, lines } = await setup({
        detect: true,
        upstream: {
          turns: [{ chunks: [PHOTO_FALLBACK] }, { chunks: ["VIEW_ONLY\nA kitchen window."] }],
        },
        comfy: { mode: "private", sam3: true },
      });
      const source = `On a voice call from my kitchen I send her a ${photo} of just me.`;
      const events = await sceneEvents(
        await app.request("/api/scene", postJson(request(characterId, { source, photo }))),
      );
      expect(events.at(-1)).toEqual({ type: "done" });
      expect(upstream.records).toHaveLength(2);
      expect(sent(upstream).system?.content).toBe(sceneMetaprompt("h3", "subject", { photo }));
      expect(sent(upstream, 1).system?.content).toBe(
        sceneMetaprompt("h3", "subject", { fallback: true }),
      );
      expect(sent(upstream, 1).user).toEqual(sent(upstream).user);
      expect(comfy.state.uploads).toEqual([]);
      expect(comfy.state.prompts.size).toBe(1);
      const [graph] = [...comfy.state.prompts.values()] as WorkflowGraph[];
      expect(graph?.["4"]?.inputs.text).toBe(
        "A POV shot, seen through the viewer's own eyes. A kitchen window.",
      );
      expectContentFree(lines, [source, PHOTO_FALLBACK, "A kitchen window."]);
      await until(() => comfy.clean());
    },
  );

  const closedDoor = JSON.stringify({
    viewOnly: true,
    high_level_description: "A closed door.",
    style_description: { aesthetics: "quiet", lighting: "daylight", photo: "eye level" },
    compositional_deconstruction: {
      background: "A hallway.",
      elements: [{ type: "obj", desc: "A closed blue door." }],
    },
  });

  it("rejects a misspelled Ideogram visibility key before uploading the portrait", async () => {
    const workflows = ideogramWorkflows();
    const { app, upstream, comfy, characterId, stores } = await setup({
      upstream: { chunks: [closedDoor.replace("viewOnly", "ViewOnly")] },
      comfy: { mode: "private", workflows },
    });
    stores.characters.setPortrait(characterId, await toPortrait(fakePng(512, 768)));
    const events = await sceneEvents(
      await app.request(
        "/api/scene",
        postJson(request(characterId, { workflow: workflows.defaultWorkflow })),
      ),
    );
    expect(events.at(-1)).toMatchObject({ type: "error", code: "upstream" });
    expect(upstream.records).toHaveLength(2);
    expect(comfy.state.uploads).toEqual([]);
    expect(comfy.state.prompts.size).toBe(0);
  });

  it("uses the Ideogram text graph for a hidden subject even when the photo had an available edit graph", async () => {
    const workflows = ideogramWorkflows();
    const { app, upstream, comfy, characterId, stores } = await setup({
      upstream: { turns: [{ chunks: [PHOTO_FALLBACK] }, { chunks: [closedDoor] }] },
      comfy: { mode: "private", workflows },
    });
    stores.characters.setPortrait(characterId, await toPortrait(fakePng(512, 768)));
    const events = await sceneEvents(
      await app.request(
        "/api/scene",
        postJson(
          request(characterId, {
            workflow: workflows.defaultWorkflow,
            photo: "selfie",
            source: "Outside her closed door I text her a selfie of myself.",
          }),
        ),
      ),
    );
    expect(events.at(-1)).toEqual({ type: "done" });
    expect(upstream.records).toHaveLength(2);
    expect(sent(upstream, 1).system?.content).toBe(
      sceneMetaprompt("ideogram", "subject", { fallback: true }),
    );
    expect(comfy.state.uploads).toEqual([]);
    const [graph] = [...comfy.state.prompts.values()] as WorkflowGraph[];
    const text = String(graph?.["4"]?.inputs.text);
    expect(JSON.parse(text).high_level_description).toContain("POV shot");
    expect(text).toContain("A closed blue door.");
    expect(text).not.toMatch(/viewOnly|instruction_caption|anatomy/);
    await until(() => comfy.clean());
  });

  it.each([
    "VIEW_ONLY\n",
    "VIEW_ONLY: A hallway.",
    "VIEW-ONLY\nA closed door.",
    "VIEW\\_ONLY\nA closed door.",
    "VIEW ONLY\nA closed door.",
    "CURRENT_MOMENT.",
    "CURRENT MOMENT",
    "CURRENT\\_MOMENT",
  ])("never paints an incomplete or malformed scene marker %j", async (marker) => {
    const { app, upstream, comfy, characterId } = await setup({
      detect: true,
      upstream: { chunks: [marker] },
      comfy: { mode: "private", sam3: true },
    });
    const events = await sceneEvents(
      await app.request("/api/scene", postJson(request(characterId))),
    );
    expect(events.at(-1)).toMatchObject({ type: "error", code: "upstream" });
    expect(upstream.records).toHaveLength(1);
    expect(comfy.state.uploads).toEqual([]);
    expect(comfy.state.prompts.size).toBe(0);
  });

  it("excludes a declined photo even when it is visible to the viewer", async () => {
    const { app, upstream, characterId } = await setup({
      upstream: { turns: [{ chunks: [PHOTO_FALLBACK] }, { chunks: [IMAGE_PROMPT] }] },
    });
    const source = "She holds up a photo of me for me to see.";
    const events = await sceneEvents(
      await app.request("/api/scene", postJson(request(characterId, { photo: "photo", source }))),
    );
    expect(events.at(-1)).toEqual({ type: "done" });
    expect(sent(upstream, 1).system?.content).toContain(
      "Leave the requested photo and everything it depicts out",
    );
  });

  it("stops a repeated fallback marker before painting or calling the writer a third time", async () => {
    const { app, upstream, comfy, characterId } = await setup({
      upstream: { chunks: [PHOTO_FALLBACK] },
    });
    const events = await sceneEvents(
      await app.request("/api/scene", postJson(request(characterId, { photo: "selfie" }))),
    );
    expect(events.at(-1)).toMatchObject({ type: "error", code: "upstream" });
    expect(upstream.records).toHaveLength(2);
    expect(comfy.state.prompts.size).toBe(0);
  });

  it("uses a profiled MOSS moment layout and JSON portrait note after a prose photo falls back", async () => {
    const workflows = createWorkflowRegistry({
      files: [
        {
          file: "moss-example.json",
          source: {
            ...TEST_WORKFLOWS.get("moss-fixture").graph,
            ephemera: { mossProfile: "phone", mossTrigger: "snapshot" },
          },
        },
      ],
      defaultWorkflow: "moss-example",
    });
    const scene = JSON.stringify({
      summary: "A sailor.",
      items: [
        { slot: "centre", caption: "A sailor in blue." },
        { viewer: true, slot: "left", caption: "The viewer's hand." },
      ],
    });
    const { app, upstream, comfy, characterId } = await setup({
      upstream: { turns: [{ chunks: [PHOTO_FALLBACK] }, { chunks: [scene] }] },
      comfy: { mode: "private", workflows },
    });
    const events = await sceneEvents(
      await app.request(
        "/api/scene",
        postJson(request(characterId, { workflow: workflows.defaultWorkflow, photo: "photo" })),
      ),
    );
    expect(events.at(-1)).toEqual({ type: "done" });
    expect(upstream.records).toHaveLength(2);
    expect(JSON.stringify(sent(upstream).user)).toContain("plain-text answer");
    expect(JSON.stringify(sent(upstream, 1).user)).toContain("JSON answer");
    expect(sent(upstream, 1).system?.content).toContain(
      sceneMetaprompt("moss", "subject", { layout: true }),
    );
    const [graph] = [...comfy.state.prompts.values()] as WorkflowGraph[];
    const plan = JSON.parse(String(graph?.["4"]?.inputs.text));
    expect(plan.summary.caption).toMatch(/^snapshot A POV shot/);
    expect(plan.items).toMatchObject([{ label: "character" }, { label: "object" }]);
    await until(() => comfy.clean());
  });

  it("writes a photo's prompt with its family's own photo metaprompt, and refuses an unknown kind", async () => {
    const { app, upstream, comfy, characterId } = await setup({
      kind: "group",
      comfy: { mode: "private", installedWorkflow: "moss-fixture" },
    });
    const all = await sceneEvents(
      await app.request(
        "/api/scene",
        postJson(request(characterId, { workflow: "moss-fixture", photo: "selfie" })),
      ),
    );
    expect(all.at(-1)).toEqual({ type: "done" });
    expect(sent(upstream).system).toEqual({
      role: "system",
      content: sceneMetaprompt("moss", "group", { photo: "selfie" }),
    });
    const refused = await app.request(
      "/api/scene",
      postJson({ ...request(characterId), photo: "video" }),
    );
    expect(refused.status).toBe(400);
    expect(upstream.records).toHaveLength(1);
    await until(() => comfy.clean());
  });

  it("writes a Group card's prompt with the group metaprompt and a MOSS workflow's with MOSS's", async () => {
    const { app, upstream, comfy, characterId } = await setup({
      kind: "group",
      comfy: { mode: "private", installedWorkflow: "moss-fixture" },
    });
    const all = await sceneEvents(
      await app.request("/api/scene", postJson(request(characterId, { workflow: "moss-fixture" }))),
    );
    expect(all.at(-1)).toEqual({ type: "done" });
    expect(sent(upstream).system).toEqual({
      role: "system",
      content: SCENE_METAPROMPTS.moss.group,
    });
    // This workflow has no reference graph. Only the text graph runs.
    expect(comfy.state.uploads).toEqual([]);
    await until(() => comfy.clean());
  });

  it("paints a one-picture workflow's scene as one job and one image, untagged", async () => {
    const { app, comfy, characterId } = await setup({
      comfy: { mode: "private", installedWorkflow: "h3-fixture" },
    });
    const all = await sceneEvents(
      await app.request("/api/scene", postJson(request(characterId, { workflow: "h3-fixture" }))),
    );
    expect(all.at(-1)).toEqual({ type: "done" });
    expect(comfy.state.prompts.size).toBe(1);
    expect(all.filter((event) => event.type === "image")).toHaveLength(1);
    expect(all.some((event) => "picture" in event)).toBe(false);
    await until(() => comfy.clean());
  });

  it("binds a Subject's face to an H3 reference graph in words, at the scene size", async () => {
    const { app, lines, comfy, characterId } = await setup({
      comfy: { mode: "private", installedWorkflow: "h3-fixture" },
    });
    const all = await sceneEvents(
      await app.request("/api/scene", postJson(request(characterId, { workflow: "h3-fixture" }))),
    );
    expect(all.at(-1)).toEqual({ type: "done" });
    expect(comfy.state.uploads).toHaveLength(1);
    const [graph] = [...comfy.state.prompts.values()] as WorkflowGraph[];
    const referencePrompt = sceneReferencePrompt("h3", "subject", SENT_PROMPT);
    expect(referencePrompt).not.toBe(SENT_PROMPT);
    expect(graph?.["4"]?.inputs).toMatchObject({
      prompt: referencePrompt,
      width: 1664,
      height: 2496,
      "images.image_1": ["20", 0],
    });
    expect(graph?.["20"]?.class_type).toBe("AtelierLoadImage");
    expect(logged(lines, "scene.end")).toMatchObject({ reference: true, referenceGraph: true });
    await until(() => comfy.clean());
    expectContentFree(lines, [referencePrompt]);
  });

  it("runs a Scenario's written prompt on the H3 text graph, without a picture", async () => {
    const { app, comfy, characterId } = await setup({
      kind: "scenario",
      comfy: { mode: "private", installedWorkflow: "h3-fixture" },
    });
    const all = await sceneEvents(
      await app.request("/api/scene", postJson(request(characterId, { workflow: "h3-fixture" }))),
    );
    expect(all.at(-1)).toEqual({ type: "done" });
    expect(comfy.state.uploads).toEqual([]);
    const [graph] = [...comfy.state.prompts.values()] as WorkflowGraph[];
    expect(graph?.["20"]).toBeUndefined();
    expect(graph?.["4"]?.inputs).toMatchObject({ prompt: SENT_PROMPT, width: 1664, height: 2496 });
    await until(() => comfy.clean());
  });

  it("paints from the notes alone for a character without a portrait", async () => {
    const { app, upstream, comfy, characterId } = await setup({
      portrait: false,
      comfy: { mode: "private" },
    });
    const all = await sceneEvents(await app.request("/api/scene", postJson(request(characterId))));
    expect(all.at(-1)).toEqual({ type: "done" });
    expect(sent(upstream).user).toBe(SOURCE);
    expect(comfy.state.uploads).toEqual([]);
    await until(() => comfy.clean());
  });

  it.each([
    ["an unknown character", async () => crypto.randomUUID()],
    [
      "another user's character",
      async (instances: Awaited<ReturnType<typeof setup>>["instances"]) =>
        instances
          .instance(usernameSchema.parse("someone-else"))
          .stores.characters.create(blankCard("Bo")),
    ],
  ])("answers not_found for %s before any outbound call but the catalog", async (_, idOf) => {
    const { app, lines, upstream, comfy, instances } = await setup();
    const characterId = await idOf(instances);
    const all = await sceneEvents(await app.request("/api/scene", postJson(request(characterId))));
    expect(all).toEqual([{ type: "error", code: "not_found" }]);
    expect(upstream.records).toEqual([]);
    expect(comfy.state.requests).toEqual([]);
    expectContentFree(lines, [characterId]);
  });

  it("answers not_configured without an address and not_allowed for a retired origin, sending nothing", async () => {
    for (const [address, code] of [
      ["", "not_configured"],
      ["https://retired.test:8188", "not_allowed"],
    ] as const) {
      const { app, upstream, comfy, characterId } = await setup({ address });
      const all = await sceneEvents(
        await app.request("/api/scene", postJson(request(characterId))),
      );
      expect(all).toEqual([{ type: "error", code }]);
      expect(upstream.records).toEqual([]);
      expect(comfy.state.requests).toEqual([]);
    }
  });

  describe("the workflow a character's pictures are painted with", () => {
    type Context = Awaited<ReturnType<typeof setup>>;
    /** Stores the portrait as the browser uploads a candidate the art stream gave `origin`. */
    async function upload({ app, characterId, stored }: Context, origin?: PortraitOrigin) {
      const form = fileForm(stored.png, "portrait.png");
      if (origin !== undefined) form.set("origin", JSON.stringify(origin));
      const response = await app.request(
        `/api/characters/${characterId}/portrait`,
        formRequest("PUT", form),
      );
      expect(response.status).toBe(200);
    }
    const server = (id: string) => originOf(TEST_WORKFLOWS.get(id));
    /** What the batch graph under a user's id is recorded with. */
    const own = (id: string): PortraitOrigin => ({ ...server("h3-sample"), workflow: id });
    const asked = async (
      { app, characterId, stores }: Context,
      query: { chosen?: string; fallback?: string; portrait?: string } = {},
    ) => {
      const version = stores.characters.portraitVersion(characterId);
      const search = new URLSearchParams({ portrait: String(version), ...query });
      const response = await app.request(`/api/scene/workflow/${characterId}?${search}`, {
        headers: ownerHeaders(),
      });
      expect(response.status).toBe(200);
      return response.json();
    };
    const ready = { state: "ready" };

    it("is the portrait's own before the saved one, and the saved one for any other image", async () => {
      const context = await setup({ comfy: { installedWorkflow: "h3-fixture" } });
      await upload(context, server("h3-fixture"));
      expect(context.stores.characters.portraitOrigin(context.characterId)).toEqual({
        workflow: "h3-fixture",
        family: "h3",
        models: ["h3-fixture-base.safetensors"],
      });
      expect(await asked(context)).toEqual({
        workflow: "h3-fixture",
        match: "workflow",
        status: ready,
      });

      await upload(context);
      expect(await asked(context)).toMatchObject({ workflow: "h3-sample", match: null });
      expect(await asked(context, { fallback: "h3-fixture" })).toEqual({
        workflow: "h3-fixture",
        match: null,
        status: ready,
      });
    });

    it("is one with the same image model once the portrait's own is deleted", async () => {
      const context = await setup();
      const { id, uuid } = storeUserWorkflow(context.stores.workflows);
      await upload(context, own(id));
      expect(await asked(context, { fallback: "moss-fixture" })).toMatchObject({ workflow: id });
      context.stores.workflows.remove(uuid);
      expect(await asked(context, { fallback: "moss-fixture" })).toEqual({
        workflow: "h3-sample",
        match: "model",
        status: ready,
      });
    });

    it("is one of the same family while ComfyUI lacks the portrait's model", async () => {
      const context = await setup();
      await upload(context, server("h3-fixture"));
      expect(await asked(context, { fallback: "moss-fixture" })).toEqual({
        workflow: "h3-sample",
        match: "family",
        status: ready,
      });
    });

    it("is the default when nothing close can paint, and stays the portrait's while ComfyUI is away", async () => {
      const context = await setup();
      await upload(context, server("moss-fixture"));
      expect(await asked(context)).toEqual({
        workflow: "h3-sample",
        match: "default",
        status: ready,
      });

      const away = await setup({ comfy: { down: true } });
      await upload(away, server("moss-fixture"));
      expect(await asked(away)).toEqual({
        workflow: "moss-fixture",
        match: "workflow",
        status: { state: "unavailable", reason: "unreachable" },
      });
    });

    it("passes over a workflow the allowlist no longer admits", async () => {
      const context = await setup();
      const { id } = storeUserWorkflow(context.stores.workflows, {
        graph: userGraph(5, { "20": { class_type: "OperatorNode", inputs: {} } }),
      });
      await upload(context, own(id));
      expect(await asked(context, { fallback: "moss-fixture" })).toMatchObject({
        workflow: "h3-sample",
        match: "model",
      });
    });

    it("takes a workflow deleted since for no choice at all", async () => {
      const context = await setup({ comfy: { installedWorkflow: "h3-fixture" } });
      await upload(context, server("h3-fixture"));
      const chosen = "moss-fixture";
      expect(await asked(context, { chosen })).toMatchObject({
        workflow: chosen,
        match: "chosen",
        status: { state: "missing" },
      });
      const gone = { chosen: "moss-removed", fallback: "h3-removed" };
      expect(await asked(context, gone)).toMatchObject({
        workflow: "h3-fixture",
        match: "workflow",
      });
      await upload(context);
      expect(await asked(context, gone)).toMatchObject({ workflow: "h3-sample", match: null });
    });

    it("ends a choice with the portrait it was made beside", async () => {
      const context = await setup({ comfy: { installedWorkflow: "h3-fixture" } });
      await upload(context, server("moss-fixture"));
      const choice = {
        chosen: "h3-sample",
        portrait: String(context.stores.characters.portraitVersion(context.characterId)),
      };
      expect(await asked(context, choice)).toMatchObject({ match: "chosen" });
      await upload(context, server("h3-fixture"));
      expect(await asked(context, choice)).toMatchObject({
        workflow: "h3-fixture",
        match: "workflow",
      });
      await upload(context);
      expect(await asked(context, choice)).toMatchObject({ match: null });
    });

    it("judges the workflows as they are once ComfyUI answered", async () => {
      const mine = { ...TEST_WORKFLOWS.get("h3-sample"), id: "mine" };
      /** Lists `mine`, replaced by a MOSS graph or deleted while the inventory is read. */
      const during = (after: RunWorkflow | undefined) => {
        let now: RunWorkflow | undefined = mine;
        const catalog = (): WorkflowCatalog => {
          const listed = now;
          const { workflows } = TEST_WORKFLOWS.list;
          return {
            ...TEST_WORKFLOWS,
            list: {
              workflows: listed
                ? [...workflows, { id: "mine", name: "Mine", family: listed.family, scope: "user" }]
                : workflows,
            },
            get: (id) => (id === "mine" && listed ? listed : TEST_WORKFLOWS.get(id)),
          };
        };
        return workflowLike(
          {
            allows: () => true,
            inspect: async () => {
              now = after;
              return {
                reachable: true,
                meta: new Map(),
                missing: () => ({ missingNodes: [], missingModels: [] }),
              };
            },
          },
          {
            current: () => ({
              chosen: undefined,
              origin: originOf(mine),
              catalog: catalog(),
              fallback: "moss-fixture",
            }),
            baseUrl: COMFY,
            signal: new AbortController().signal,
          },
        );
      };
      expect(await during(mine)).toMatchObject({ workflow: "mine", match: "workflow" });
      const sibling = { workflow: "h3-sample", match: "model", status: ready };
      expect(await during(undefined)).toEqual(sibling);
      expect(await during({ ...TEST_WORKFLOWS.get("moss-fixture"), id: "mine" })).toEqual(sibling);
    });
  });

  it("refuses a bad body or an unknown workflow before calling anything", async () => {
    const { app, upstream, comfy, characterId } = await setup();
    for (const body of [
      request(characterId, { workflow: "moss-removed" }),
      request(characterId, { extra: true }),
      request(characterId, { source: " " }),
      request("ava"),
    ]) {
      const response = await app.request("/api/scene", postJson(body));
      expect(response.status).toBe(400);
    }
    expect(upstream.records).toEqual([]);
    expect(comfy.state.requests).toEqual([]);
  });

  it.each(["plain", "private"] as const)(
    "paints a scene with a user's stored graph on %s without uploading",
    async (mode) => {
      const { app, comfy, stores, characterId } = await setup({
        detect: true,
        comfy: { mode, sam3: true },
      });
      const { id } = storeUserWorkflow(stores.workflows);
      const all = await sceneEvents(
        await app.request("/api/scene", postJson(request(characterId, { workflow: id }))),
      );
      expect(all.filter((event) => event.type === "image")).toHaveLength(1);
      expect(all.at(-1)).toEqual({ type: "done" });
      const graphs = [...comfy.state.prompts.values()] as WorkflowGraph[];
      expect(graphs.map((graph) => graph["7"]?.inputs.steps)).toEqual([5]);
      expect(comfy.state.uploads).toEqual([]);
      await until(() => comfy.clean());
    },
  );

  it("refuses a user's workflow whose class the allowlist no longer admits before any stream", async () => {
    const { app, upstream, comfy, stores, characterId } = await setup();
    const { id } = storeUserWorkflow(stores.workflows, {
      graph: userGraph(5, { "20": { class_type: "OperatorNode", inputs: {} } }),
    });
    const response = await app.request(
      "/api/scene",
      postJson(request(characterId, { workflow: id })),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_request" });
    expect(upstream.records).toEqual([]);
    expect(comfy.state.requests).toEqual([]);
  });

  it("reports an upstream failure of the prompt call and never reaches ComfyUI", async () => {
    const { app, lines, comfy, characterId } = await setup({
      upstream: {
        failWith: { status: 400, body: JSON.stringify({ error: { message: UPSTREAM_TEXT } }) },
      },
    });
    const all = await sceneEvents(await app.request("/api/scene", postJson(request(characterId))));
    expect(all).toEqual([
      { type: "progress", phase: "prompt", value: 0, max: 1 },
      { type: "error", code: "upstream" },
    ]);
    expect(comfy.state.requests).toEqual([]);
    expectContentFree(lines);
  });

  it("reports a failed upload as comfyui, logging its reason only", async () => {
    const { app, lines, comfy, characterId } = await setup({
      comfy: { mode: "private", upload: "refused" },
    });
    const all = await sceneEvents(await app.request("/api/scene", postJson(request(characterId))));
    expect(all.at(-1)).toEqual({ type: "error", code: "comfyui" });
    expect(logged(lines, "scene.comfyui")).toMatchObject({ level: "error", errorClass: "upload" });
    await until(() => comfy.clean());
    expectContentFree(lines);
  });

  it.each([true, false])(
    "releases the lease and stops on disconnect (detect %s)",
    async (detect) => {
      const { app, lines, comfy, characterId } = await setup({
        detect,
        comfy: { mode: "private", hang: true, sam3: true },
      });
      const client = new AbortController();
      const response = await app.request(
        "/api/scene",
        postJson(request(characterId), { signal: client.signal }),
      );
      const reader = response.body?.getReader();
      await until(() => comfy.state.running !== undefined);
      client.abort();
      await reader?.cancel().catch(() => {});
      await until(() => comfy.state.released.length === 1 && comfy.clean());
      await until(() => lines.some((line) => line.includes('"event":"scene.abort"')));
      expect(comfy.state.inputs.size).toBe(0);
      expect(comfy.state.prompts.size).toBe(1);
      expect(JSON.stringify([...comfy.state.prompts.values()]).includes("SAM3_Detect")).toBe(
        detect,
      );
      expect(lines.filter((line) => line.includes('"level":"error"'))).toEqual([]);
    },
  );
});

import {
  type ArtStreamEvent,
  artMetaprompt,
  artPrompt,
  BRAINSTORM_CLASSIFY_PROMPT,
  BRAINSTORM_PROMPTS,
  type BrainstormOption,
  blankCard,
  brainstormMessages,
  brainstormRetryPrompt,
  CARD_LIMITS,
  CARD_SYSTEM_PROMPTS,
  CREATOR_LIMITS,
  type CreatorKind,
  cardPrompt,
  cardRetryPrompt,
  creatorArtStatusSchema,
  creatorBrainstormEventSchema,
  creatorCardEventSchema,
  creatorImageCardEventSchema,
  decodeArtFrames,
  imageCardPrompt,
  MEMORY_LIMITS,
  REPAIR_ART,
  REPAIR_PROSE,
  REWORK_PRECISE_SYSTEM_PROMPT,
  REWORK_SYSTEM_PROMPT,
  reworkEventSchema,
} from "@ephemera/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import type { CleanupTiming } from "../src/comfyui/timing.ts";
import { originOf, type WorkflowGraph } from "../src/comfyui/workflow.ts";
import { usernameSchema } from "../src/identity.ts";
import { IMAGE_LIMITS, toPortrait } from "../src/images.ts";
import { helperInputTokens } from "../src/object-call.ts";
import {
  COMFY,
  type FakeComfyuiOptions,
  fakeComfyui,
  fakePng,
  outbound,
  UPSTREAM_SECRET,
} from "./fake-comfyui.ts";
import {
  type CatalogEntry,
  catalogEntry,
  type FakeTurn,
  type FakeUpstreamOptions,
  fakeUpstream,
} from "./fake-upstream.ts";
import {
  ANSWERED_LIFETIME_MS,
  integrationHeaders,
  ownerHeaders,
  postJson,
  QUICK_COMFYUI,
  TEST_USER,
  testApp,
} from "./helpers.ts";
import { html, imageMetadata, plainPng, pngWithNoise } from "./image-fixtures.ts";
import { serverRun, storeUserWorkflow, TEST_WORKFLOWS, userGraph } from "./test-workflows.ts";
import { muteConsole, until } from "./vitest-helpers.ts";

/* Creation drafts: none of them may reach a log line. */
const DESCRIPTION = "canary-creator-description a lighthouse keeper";
const CARD_CANARY = "canary-creator-card";
const IMAGE_PROMPT = "canary-creator-image-prompt a keeper on a pier";
const SOURCE = "canary-creator-source tall, grey eyes";
const NOTES = "canary-image-card-notes a baker at golden hour";
const DIRECTION = "canary-creator-direction a retired sea captain";
const REQUEST = "canary-rework-request make her older";
const UPSTREAM_TEXT = "canary-upstream-error-text";
const DRAFTS = [
  DESCRIPTION,
  CARD_CANARY,
  IMAGE_PROMPT,
  SOURCE,
  NOTES,
  DIRECTION,
  REQUEST,
  UPSTREAM_TEXT,
  UPSTREAM_SECRET,
];

const subject = (name: string) =>
  [
    `<${name}>`,
    `<backgroundstory>Is 30. ${CARD_CANARY}</backgroundstory>`,
    "<appearance>Tall, grey eyes.</appearance>",
    "<personality>Calm.</personality>",
    '<vocabulary>"Sample phrase."</vocabulary>',
    `</${name}>`,
  ].join("\n");
const answer = (description: string) =>
  [
    "<name>Ada Reed</name>",
    `<description>\n${description}\n</description>`,
    "<firstMessage>Ada looks up.</firstMessage>",
    "<creatorNotes>A pitch.</creatorNotes>",
  ].join("\n");
const ANSWERS: Record<CreatorKind, string> = {
  subject: answer(subject("ada_reed")),
  group: answer(`${subject("ada_reed")}\n${subject("bo")}`),
  scenario: answer(
    "<Roleplay>\nA premise.\n</Roleplay>\n<Setting>A town.</Setting>\n<People>Millers.</People>\n<Tone>Quiet.</Tone>",
  ),
};
const SUBJECT = ANSWERS.subject;
/** Invalid: the opening is gone. */
const NO_OPENING = SUBJECT.replace("<firstMessage>Ada looks up.</firstMessage>\n", "");
const NO_OPENING_PROBLEMS = [{ code: "missing" as const, section: "firstMessage" as const }];

/** The answer in pieces, as a model streams it. */
const pieces = (text: string, size = 40) =>
  Array.from({ length: Math.ceil(text.length / size) }, (_, i) =>
    text.slice(i * size, (i + 1) * size),
  );
const model = (extra: Partial<CatalogEntry> = {}): CatalogEntry[] => [
  { ...catalogEntry("fake-model"), ...extra },
];
const failing = (status: number, headers: Record<string, string> = {}): FakeTurn => ({
  failWith: {
    status,
    body: JSON.stringify({ error: { message: `${UPSTREAM_TEXT} ${DESCRIPTION} ${REQUEST}` } }),
    headers,
  },
});

interface Setup {
  upstream?: FakeUpstreamOptions;
  comfy?: FakeComfyuiOptions;
  /** An upstream on this machine, whose refusals are asked again. */
  local?: boolean;
  /** The saved ComfyUI address; empty means none. */
  address?: string;
  requestTimeoutMs?: number;
  timing?: Partial<CleanupTiming>;
}

function setup(options: Setup = {}) {
  const upstream = fakeUpstream(options.upstream);
  const comfy = fakeComfyui(options.comfy);
  const { app, lines, instances } = testApp(
    {
      fetch: outbound(comfy, upstream),
      comfyuiSocket: comfy.socket,
      workflows: TEST_WORKFLOWS,
      comfyuiTiming: { ...QUICK_COMFYUI, timing: { ...QUICK_COMFYUI.timing, ...options.timing } },
    },
    {
      ...(options.local ? { upstreamBaseUrl: "http://localhost:11434/v1" } : {}),
      ...(options.requestTimeoutMs === undefined
        ? {}
        : { requestTimeoutMs: options.requestTimeoutMs }),
    },
  );
  const { stores } = instances.instance(TEST_USER);
  stores.settings.update({ comfyuiBaseUrl: options.address ?? COMFY, model: "fake-model" });
  return { app, lines, upstream, comfy, stores, instances };
}
type Context = ReturnType<typeof setup>;

type Part = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
interface Sent {
  messages: { role: string; content: string | Part[] }[];
  max_tokens?: number;
  reasoning_effort?: string;
}
const sent = ({ upstream }: Context, call = 0) => upstream.records[call]?.body as Sent;
/** The user turn of a call: its text and the picture attached before it, when there is one. */
function userTurn(context: Context) {
  const content = sent(context).messages[1]?.content ?? "";
  if (typeof content === "string") return { text: content, image: undefined };
  const [image, text] = content;
  if (image?.type !== "image_url" || text?.type !== "text") throw new Error("unexpected parts");
  const [head, base64 = ""] = image.image_url.url.split(",");
  expect(head).toBe("data:image/jpeg;base64");
  return { text: text.text, image: Buffer.from(base64, "base64") };
}
/** Each call's cache key, as body `prompt_cache_key` and header `x-session-affinity` agree on it. */
const cacheKeys = ({ upstream }: Context) =>
  upstream.records.map((record) => {
    const key = (record.body as { prompt_cache_key?: unknown }).prompt_cache_key;
    expect(record.affinity).toBe(key);
    return key;
  });

/**
 * An NDJSON response's events. The last one closes with the usage of its
 * calls, taken off here; Atelier's image card stream carries none.
 */
async function ndjson<Schema extends z.ZodType<{ type: string }>>(
  response: Response,
  schema: Schema,
): Promise<z.infer<Schema>[]> {
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store, no-transform");
  const lines = (await response.text()).split("\n").filter((line) => line !== "");
  return lines.map((line, at) => {
    const { accounting, ...event } = JSON.parse(line);
    schema.parse(JSON.parse(line));
    const counted = at === lines.length - 1 && schema !== (creatorImageCardEventSchema as unknown);
    expect(accounting !== undefined).toBe(counted);
    return event as z.infer<Schema>;
  });
}
const card = async ({ app }: Context, extra: object = {}) =>
  ndjson(
    await app.request(
      "/api/creator/card",
      postJson({ kind: "subject", description: DESCRIPTION, model: "fake-model", ...extra }),
    ),
    creatorCardEventSchema,
  );

/** No log line carries any creation draft. */
function expectContentFree(lines: string[], extra: string[] = []) {
  const log = lines.join("\n");
  for (const draft of [...DRAFTS, ...extra]) expect(log).not.toContain(draft);
}
const textOf = (events: { type: string; text?: string }[]) =>
  events.map((event) => (event.type === "delta" ? event.text : "")).join("");
const stream = (body: Response) => {
  const reader = body.body?.getReader();
  if (reader === undefined) throw new Error("no body");
  return reader;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/creator/card", () => {
  it.each([
    ["subject", ["ada_reed"], CREATOR_LIMITS.subjectBlockTokens],
    ["group", ["ada_reed", "bo"], CREATOR_LIMITS.subjectBlockTokens],
    ["scenario", ["description"], CREATOR_LIMITS.scenarioDescriptionTokens],
  ] as const)("streams a %s card and counts its blocks", async (kind, blocks, cap) => {
    const context = setup({ upstream: { chunks: pieces(ANSWERS[kind]) } });
    const events = await card(context, { kind });
    expect(textOf(events)).toBe(ANSWERS[kind]);
    expect(events.at(-1)).toEqual({
      type: "result",
      validation: { ok: true },
      tokens: blocks.map((block) => ({ block, cap, tokens: expect.any(Number) })),
    });
    expect(sent(context).messages).toEqual([
      { role: "system", content: CARD_SYSTEM_PROMPTS[kind] },
      { role: "user", content: DESCRIPTION },
    ]);
    expectContentFree(context.lines);
  });

  it("writes for the chosen persona, and without one that no longer exists", async () => {
    const context = setup({ upstream: { chunks: [SUBJECT] } });
    const persona = { name: "Kai Moss", description: "canary-creator-persona a sailor" };
    const personaId = crypto.randomUUID();
    context.stores.personas.create(persona, personaId);
    await card(context, { personaId });
    await card(context, { personaId: crypto.randomUUID() });
    expect(sent(context, 0).messages[1]?.content).toBe(cardPrompt(DESCRIPTION, persona));
    expect(sent(context, 1).messages[1]?.content).toBe(DESCRIPTION);
    expectContentFree(context.lines, [persona.description]);
  });

  it("keeps the effort and the output within what the model offers", async () => {
    const context = setup({
      upstream: {
        chunks: [SUBJECT],
        catalog: model({
          max_completion_tokens: 32_000,
          supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }],
        }),
      },
    });
    for (const reasoning of ["high", "medium", "minimal", undefined])
      await card(context, { reasoning });
    const calls = context.upstream.records.map(({ body }) => body as Sent);
    expect(calls.map((call) => call.reasoning_effort)).toEqual([
      "high",
      "low",
      undefined,
      undefined,
    ]);
    expect(calls[0]?.max_tokens).toBe(32_000);
  });

  it("asks once more after an invalid answer, with its problems, on one cache key", async () => {
    const context = setup({
      upstream: { turns: [{ chunks: [NO_OPENING] }, { chunks: [SUBJECT] }] },
    });
    const events = await card(context);
    expect(events).toEqual([
      { type: "delta", text: NO_OPENING },
      { type: "retry", problems: NO_OPENING_PROBLEMS },
      { type: "delta", text: SUBJECT },
      { type: "result", validation: { ok: true }, tokens: expect.any(Array) },
    ]);
    expect(sent(context, 1).messages.slice(2)).toEqual([
      { role: "assistant", content: NO_OPENING },
      { role: "user", content: cardRetryPrompt(NO_OPENING_PROBLEMS) },
    ]);
    const [first, retry] = cacheKeys(context);
    expect(first).toEqual(expect.any(String));
    expect(retry).toBe(first);
    expectContentFree(context.lines);
  });

  it("ends with the problems after a second invalid answer, or at once when a retry cannot fit", async () => {
    const window =
      helperInputTokens([CARD_SYSTEM_PROMPTS.subject, DESCRIPTION]) + MEMORY_LIMITS.replyReserve;
    for (const [catalog, calls] of [
      [model(), 2],
      [model({ context_window: window + 8 }), 1],
    ] as const) {
      const context = setup({ upstream: { chunks: [NO_OPENING], catalog } });
      expect((await card(context)).at(-1)).toEqual({
        type: "result",
        validation: { ok: false, problems: NO_OPENING_PROBLEMS },
        tokens: [],
      });
      expect(context.upstream.records).toHaveLength(calls);
    }
  });

  it("asks a local model again after a refusal, five times for the whole request", async () => {
    const refused = { chunks: ["discard"], finishReason: "content_filter" };
    const context = setup({
      local: true,
      upstream: {
        turns: [refused, { chunks: [NO_OPENING] }, ...Array.from({ length: 5 }, () => refused)],
      },
    });
    const events = await card(context);
    expect(events.slice(0, 4).map(({ type }) => type)).toEqual([
      "delta",
      "reset",
      "delta",
      "retry",
    ]);
    expect(events.filter(({ type }) => type === "reset")).toHaveLength(5);
    expect(events.at(-1)).toEqual({ type: "error", code: "filtered" });
    expect(context.upstream.records).toHaveLength(7);
  });

  it.each<[string, FakeUpstreamOptions, object, number]>([
    ["cut", { chunks: ["<name>"], finishReason: "length" }, { code: "cut" }, 1],
    ["filtered", { chunks: ["<name>"], finishReason: "content_filter" }, { code: "filtered" }, 1],
    ["broken off", { chunks: ["<name>"], streamError: UPSTREAM_TEXT }, { code: "upstream" }, 1],
    ["refused by the provider", failing(400), { code: "upstream" }, 1],
    // The first call and the AI SDK's two retries, then no card retry.
    ["busy", failing(429, { "Retry-After": "0" }), { code: "upstream_busy", retryAfterS: 0 }, 3],
    [
      "too large for the window",
      { catalog: model({ context_window: 64 }) },
      { code: "too_large" },
      0,
    ],
  ])("ends an answer that is %s with its code, content-free", async (_, upstream, error, calls) => {
    const consoleSpies = muteConsole();
    const context = setup({ upstream });
    const events = await card(context);
    expect(events.at(-1)).toEqual({ type: "error", ...error });
    expect(events.some(({ type }) => type === "retry" || type === "result")).toBe(false);
    expect(JSON.stringify(events)).not.toContain(UPSTREAM_TEXT);
    expect(context.upstream.records).toHaveLength(calls);
    expectContentFree(context.lines);
    expectContentFree(consoleSpies.map((spy) => JSON.stringify(spy.mock.calls)));
  });

  it("says that the model thinks without a word of it, in either form", async () => {
    const thought = "canary-creator-reasoning";
    const think = `<think>${thought} <name>Wrong</name></think>\n`;
    for (const upstream of [
      { reasoning: [thought, thought], chunks: [SUBJECT] },
      { chunks: pieces(think + SUBJECT, 13) },
    ]) {
      const context = setup({ upstream });
      const events = await card(context);
      expect(events.filter(({ type }) => type === "thinking")).toEqual([{ type: "thinking" }]);
      expect(textOf(events)).toBe(SUBJECT);
      expect(events.at(-1)).toMatchObject({ validation: { ok: true } });
      expectContentFree(context.lines, [thought]);
    }
  });

  it("stops the model when the client leaves or the request's time is up", async () => {
    const left = setup({ upstream: { chunks: ["<name>Ada"], hang: true } });
    const body = { kind: "subject", description: DESCRIPTION, model: "fake-model" };
    const response = await left.app.request("/api/creator/card", postJson(body));
    const reader = stream(response);
    await reader.read();
    await reader.cancel();
    await until(() => left.upstream.records[0]?.aborted === true);

    const late = setup({
      upstream: { chunks: ["<name>Ada"], hang: true },
      requestTimeoutMs: ANSWERED_LIFETIME_MS,
    });
    expect((await card(late)).at(-1)).toEqual({ type: "error", code: "timeout" });
    expect(late.upstream.records[0]?.aborted).toBe(true);
  });
});

describe("POST /api/creator/brainstorm", () => {
  const IDEA = "canary-brainstorm-idea";
  const ideas = (count: number, round = 1): BrainstormOption[] =>
    Array.from({ length: count }, (_, i) => ({
      pitch: `Idea ${i + 1} of round ${round}, ${IDEA}.`,
      brief: `A brief for idea ${i + 1} of round ${round}, ${IDEA}.`,
    }));
  const lines = (options: BrainstormOption[]) =>
    options.map((option) => `${JSON.stringify(option)}\n`).join("");
  const live = (options: BrainstormOption[]) =>
    options.map((option, index) => ({ type: "option", index, option }));
  const brainstorm = async ({ app }: Context, extra: object = {}) =>
    ndjson(
      await app.request(
        "/api/creator/brainstorm",
        postJson({ description: DESCRIPTION, rounds: [], model: "fake-model", ...extra }),
      ),
      creatorBrainstormEventSchema,
    );

  it("reads the kind of a request, then streams ten ideas as their lines complete", async () => {
    const context = setup({
      upstream: { turns: [{ chunks: ["scenario\n"] }, { chunks: pieces(lines(ideas(10)), 37) }] },
    });
    expect(await brainstorm(context)).toEqual([
      { type: "kind", kind: "scenario" },
      ...live(ideas(10)),
      { type: "result", options: ideas(10) },
    ]);
    expect([0, 1].map((call) => sent(context, call).messages)).toEqual(
      [BRAINSTORM_CLASSIFY_PROMPT, BRAINSTORM_PROMPTS.scenario].map((content) => [
        { role: "system", content },
        { role: "user", content: DESCRIPTION },
      ]),
    );
    expect(new Set(cacheKeys(context)).size).toBe(1);
    expectContentFree(context.lines, [IDEA]);
  });

  it("rebuilds the conversation from the rounds, with no classifier call", async () => {
    const context = setup({ upstream: { chunks: [lines(ideas(10, 2))] } });
    const feedback = "canary-brainstorm-feedback keep 3 and 7";
    const rounds = [{ kind: "scenario" as const, options: ideas(10), feedback }];
    const events = await brainstorm(context, { kind: "subject", rounds });
    expect(events.at(-1)).toEqual({ type: "result", options: ideas(10, 2) });
    expect(context.upstream.records).toHaveLength(1);
    expect(sent(context).messages).toEqual([
      { role: "system", content: BRAINSTORM_PROMPTS.subject },
      ...brainstormMessages(DESCRIPTION, rounds, "subject"),
    ]);
    expectContentFree(context.lines, [IDEA, feedback]);
  });

  it("writes a short list again once, starting the live list over", async () => {
    const context = setup({
      upstream: { turns: [{ chunks: [lines(ideas(9))] }, { chunks: [lines(ideas(10, 2))] }] },
    });
    expect(await brainstorm(context, { kind: "group" })).toEqual([
      ...live(ideas(9)),
      { type: "retry" },
      ...live(ideas(10, 2)),
      { type: "result", options: ideas(10, 2) },
    ]);
    expect(sent(context, 1).messages.slice(2)).toEqual([
      { role: "assistant", content: lines(ideas(9)) },
      { role: "user", content: brainstormRetryPrompt(9) },
    ]);
  });

  it.each<[string, FakeTurn]>([
    ["gave fewer", { chunks: [lines(ideas(8, 2))] }],
    ["failed", failing(400)],
  ])("keeps the first list when the second %s", async (_, second) => {
    const context = setup({ upstream: { turns: [{ chunks: [lines(ideas(9))] }, second] } });
    const events = await brainstorm(context, { kind: "subject" });
    expect(events.at(-1)).toEqual({ type: "result", options: ideas(9) });
  });

  it("drops the live ideas of a refused attempt", async () => {
    const refused = { chunks: [lines(ideas(2))], finishReason: "content_filter" };
    const context = setup({
      local: true,
      upstream: { turns: [refused, { chunks: [lines(ideas(10, 2))] }] },
    });
    expect(await brainstorm(context, { kind: "subject" })).toEqual([
      ...live(ideas(2)),
      { type: "reset" },
      ...live(ideas(10, 2)),
      { type: "result", options: ideas(10, 2) },
    ]);
  });

  it.each<[string, FakeUpstreamOptions, object, string]>([
    ["the kind stays unclear", { chunks: ["maybe a person"] }, {}, "kind_unclear"],
    ["no answer holds an idea", { chunks: ["I cannot."] }, { kind: "subject" }, "unusable"],
    ["the classifier fails", failing(400), {}, "upstream"],
    ["the window is too small", { catalog: model({ context_window: 64 }) }, {}, "too_large"],
  ])("ends with a code when %s", async (_, upstream, extra, code) => {
    const context = setup({ upstream });
    expect((await brainstorm(context, extra)).at(-1)).toEqual({ type: "error", code });
    expectContentFree(context.lines);
  });
});

describe("POST /api/creator/art", () => {
  const SENT_PROMPT = `${IMAGE_PROMPT}. Highly realistic anatomy and anatomical details. Realistic skin details including subtle natural imperfections.`;
  const request = (extra: object = {}) =>
    postJson({
      kind: "subject",
      model: "fake-model",
      source: SOURCE,
      workflow: "h3-sample",
      ...extra,
    });
  async function art({ app }: Context, extra: object = {}): Promise<ArtStreamEvent[]> {
    const response = await app.request("/api/creator/art", request(extra));
    expect(response.headers.get("Cache-Control")).toBe("no-store, no-transform");
    const events: ArtStreamEvent[] = [];
    async function* chunks() {
      yield new Uint8Array(await response.arrayBuffer());
    }
    for await (const event of decodeArtFrames(chunks())) {
      if ("accounting" in event) Reflect.deleteProperty(event, "accounting");
      events.push(event);
    }
    return events;
  }
  const graphs = ({ comfy }: Context) => [...comfy.state.prompts.values()] as WorkflowGraph[];

  it("writes the image prompt, then streams the run, four portraits and what painted them", async () => {
    const context = setup({ upstream: { chunks: [` ${IMAGE_PROMPT}\n`] } });
    const events = await art(context);
    expect(events.slice(0, 3)).toEqual([
      { type: "progress", phase: "prompt", value: 0, max: 1 },
      { type: "progress", phase: "prompt", value: 1, max: 1 },
      { type: "progress", phase: "queued", value: 0, max: 1 },
    ]);
    const png = new Uint8Array(fakePng());
    expect(events.filter(({ type }) => type !== "progress")).toEqual([
      { type: "origin", origin: originOf(serverRun()) },
      ...[0, 1, 2, 3].map((index) => ({ type: "image", index, png })),
      { type: "done" },
    ]);
    expect(sent(context).messages).toEqual([
      { role: "system", content: artMetaprompt("h3", "subject") },
      { role: "user", content: SOURCE },
    ]);
    expect(graphs(context).map((graph) => graph["4"]?.inputs.text)).toEqual([SENT_PROMPT]);
    await until(() => context.comfy.clean());
    expectContentFree(context.lines, [Buffer.from(png).toString("base64")]);
  });

  it("asks for the composition, look and direction chosen, and no look on a Scenario", async () => {
    for (const [extra, look] of [
      [{ kind: "subject", composition: "diptych", look: "film" }, "film"],
      [{ kind: "scenario", look: "film" }, null],
    ] as const) {
      const context = setup({ upstream: { chunks: [IMAGE_PROMPT] } });
      await art(context, { ...extra, direction: ` ${DIRECTION} ` });
      const composition = "composition" in extra ? extra.composition : undefined;
      expect(sent(context).messages.map(({ content }) => content)).toEqual([
        artMetaprompt("h3", extra.kind, composition),
        artPrompt(SOURCE, DIRECTION, false, look, "h3", extra.kind, composition),
      ]);
      expectContentFree(context.lines);
    }
  });

  it("paints with the workflow named, else the saved one, and refuses one that is gone or blocked", async () => {
    const context = setup({ upstream: { chunks: [IMAGE_PROMPT] } });
    const { stores, app, upstream, comfy } = context;
    const mine = storeUserWorkflow(stores.workflows, { graph: userGraph(9) });
    stores.settings.update({ comfyuiWorkflow: "moss-fixture" });
    await art(context, { workflow: mine.id });
    await art(context, { workflow: undefined });
    const [own, saved] = graphs(context);
    expect(own?.["7"]?.inputs.steps).toBe(9);
    expect(saved?.["1"]?.inputs.unet_name).toBe("moss-fixture-base.safetensors");
    expect(sent(context, 1).messages[0]?.content).toBe(artMetaprompt("moss", "subject"));

    const calls = [upstream.records.length, comfy.state.prompts.size];
    const blocked = storeUserWorkflow(stores.workflows, {
      name: "Blocked",
      graph: userGraph(5, { "20": { class_type: "OperatorNode", inputs: {} } }),
    });
    for (const workflow of ["moss-removed", blocked.id]) {
      const response = await app.request("/api/creator/art", request({ workflow }));
      expect(response.status).toBe(400);
    }
    expect([upstream.records.length, comfy.state.prompts.size]).toEqual(calls);
  });

  it("has an answer in the wrong form rebuilt once from the source, and never paints it", async () => {
    const layout = (...slots: string[]) =>
      JSON.stringify({
        summary: IMAGE_PROMPT,
        items: slots.map((slot) => ({ slot, caption: "A keeper." })),
      });
    const bad = layout("left", "left");
    const good = layout("left", "right");
    // A group's cover takes a layout, a subject's takes prose.
    for (const [kind, second, repair, last, painted] of [
      ["group", good, REPAIR_ART, { type: "done" }, 1],
      ["group", bad, REPAIR_ART, { type: "error", code: "upstream" }, 0],
      ["subject", "A keeper by a lamp.", REPAIR_PROSE, { type: "done" }, 1],
      ["subject", good, REPAIR_PROSE, { type: "error", code: "upstream" }, 0],
    ] as const) {
      const context = setup({ upstream: { turns: [{ chunks: [bad] }, { chunks: [second] }] } });
      const events = await art(context, { kind, workflow: "moss-fixture" });
      expect(events.at(-1)).toEqual(last);
      expect(context.upstream.records).toHaveLength(2);
      expect(JSON.stringify(sent(context, 1))).not.toContain(IMAGE_PROMPT);
      expect(sent(context, 1).messages[0]?.content).toBe(
        `${artMetaprompt("moss", kind)}\n\n${repair}`,
      );
      expect(graphs(context)).toHaveLength(painted);
      expectContentFree(context.lines);
    }
  });

  it.each<[string, Setup, object]>([
    ["the prompt call fails", { upstream: failing(400) }, { code: "upstream" }],
    ["no address is saved", { address: "" }, { code: "not_configured" }],
    [
      "the address is no longer allowed",
      { address: "https://retired.test" },
      { code: "not_allowed" },
    ],
  ])("never reaches ComfyUI when %s", async (_, options, error) => {
    const context = setup(options);
    expect((await art(context)).at(-1)).toEqual({ type: "error", ...error });
    expect(context.comfy.state.requests).toEqual([]);
    expectContentFree(context.lines);
  });

  it("reports a failed run content-free and leaves nothing behind", async () => {
    const context = setup({
      upstream: { chunks: [IMAGE_PROMPT] },
      comfy: { executionError: true },
    });
    const events = await art(context);
    expect(events.at(-1)).toEqual({ type: "error", code: "comfyui" });
    expect(events.some(({ type }) => type === "image")).toBe(false);
    await until(() => context.comfy.clean());
    expectContentFree(context.lines);
  });

  it("stops the run when the client leaves, and logs no failure", async () => {
    const { app, comfy, lines } = setup({
      upstream: { chunks: [IMAGE_PROMPT] },
      comfy: { hang: true },
      // The poll outlasts the fake's stop, so cleanup cancels once.
      timing: { pollMs: 250 },
    });
    const client = new AbortController();
    const init = { ...request(), signal: client.signal };
    const reader = stream(await app.request("/api/creator/art", init));
    await until(() => comfy.state.running !== undefined);
    client.abort();
    await reader.cancel().catch(() => {});
    await until(() => comfy.state.interrupted.length === 1 && comfy.clean());
    await until(() => lines.some((line) => line.includes('"event":"creator.art.abort"')));
    expect(lines.some((line) => line.includes('"level":"error"'))).toBe(false);
  });

  describe("with the card's portrait", () => {
    async function referenced(options: Setup = {}) {
      const context = setup({
        ...options,
        upstream: { chunks: [IMAGE_PROMPT], ...options.upstream },
      });
      const { characters } = context.stores;
      const characterId = characters.create(blankCard("Ada Reed"));
      characters.setPortrait(characterId, await toPortrait(fakePng(200, 300)));
      return { ...context, characterId };
    }

    it("shows the model a small copy, with the note about it", async () => {
      const context = await referenced();
      const events = await art(context, { reference: { characterId: context.characterId } });
      expect(events.at(-1)).toEqual({ type: "done" });
      const { text, image = Buffer.of() } = userTurn(context);
      expect(text).toBe(artPrompt(SOURCE, null, true));
      const { width } = await imageMetadata(image);
      expect(width).toBeLessThanOrEqual(IMAGE_LIMITS.vision.width);
      expectContentFree(context.lines, [image.toString("base64"), context.characterId]);
    });

    it("paints from the notes alone for a model that reads text only", async () => {
      const catalog = model({ input_modalities: ["text"] });
      const context = await referenced({ upstream: { catalog } });
      const events = await art(context, { reference: { characterId: context.characterId } });
      expect(events.at(-1)).toEqual({ type: "done" });
      expect(userTurn(context)).toEqual({ text: SOURCE, image: undefined });
    });

    it("finds neither a removed character nor another user's, before any call", async () => {
      const context = await referenced();
      const others = context.instances.instance(usernameSchema.parse("someone-else")).stores;
      for (const characterId of [crypto.randomUUID(), others.characters.create(blankCard("Bo"))]) {
        const events = await art(context, { reference: { characterId } });
        expect(events).toEqual([{ type: "error", code: "not_found" }]);
      }
      expect(context.upstream.records).toEqual([]);
      expect(context.comfy.state.requests).toEqual([]);
    });
  });
});

describe("GET /api/creator/art/status", () => {
  it.each<[string, Setup, object]>([
    ["off without an address", { address: "" }, { state: "off" }],
    [
      "unavailable at an address no longer allowed",
      { address: "https://retired.test" },
      { state: "unavailable", reason: "not_allowed" },
    ],
    [
      "unavailable while down",
      { comfy: { down: true } },
      { state: "unavailable", reason: "unreachable" },
    ],
    [
      "unavailable without its token",
      { comfy: { token: "needed" } },
      { state: "unavailable", reason: "unauthorized" },
    ],
    ["ready", {}, { state: "ready" }],
    [
      "missing a model",
      { comfy: { missingModels: ["fixture-vae.safetensors"] } },
      { state: "missing", nodes: [], models: ["fixture-vae.safetensors"] },
    ],
  ])("is %s", async (_, options, status) => {
    const { app } = setup(options);
    const response = await app.request("/api/creator/art/status", { headers: ownerHeaders() });
    expect(creatorArtStatusSchema.parse(await response.json())).toEqual(status);
  });

  it("names a blocked class and an unset file of the workflow asked for, and refuses one that is gone", async () => {
    const { app, stores } = setup();
    const graph = userGraph(5, {
      "20": { class_type: "OperatorNode", inputs: {} },
      "21": { class_type: "UNETLoader", inputs: { unet_name: "" } },
    });
    const { id } = storeUserWorkflow(stores.workflows, { graph });
    const ask = (workflow: string) =>
      app.request(`/api/creator/art/status?workflow=${workflow}`, { headers: ownerHeaders() });
    expect(await (await ask(id)).json()).toEqual({
      state: "missing",
      nodes: ["OperatorNode"],
      models: ["(no file chosen)"],
    });
    expect((await ask("moss-removed")).status).toBe(400);
  });
});

describe("POST /api/creator/rework", () => {
  const FIELD = "canary-rework-field Ada keeps the lighthouse.";
  const CHANGE =
    "<change>\n<field>description</field>\n<why>Older.</why>\n<find>Ada keeps</find>\n<replace>Ada, now sixty, keeps</replace>\n</change>\n";
  const ANSWER = `${CHANGE}<summary>Made her older.</summary>`;

  async function reworked(options: Setup = {}) {
    const context = setup({ ...options, upstream: { chunks: [ANSWER], ...options.upstream } });
    const { characters } = context.stores;
    const characterId = characters.create(blankCard("Ada Reed"));
    characters.setPortrait(characterId, await toPortrait(fakePng(200, 300)));
    const rework = async (extra: object = {}) => {
      const body = {
        characterId,
        model: "fake-model",
        request: REQUEST,
        portrait: false,
        card: {
          name: "Ada Reed",
          description: FIELD,
          firstMessage: "Ada looks up.",
          alternateGreetings: [],
          creatorNotes: "",
          tags: [],
          characterNote: null,
          lorebook: null,
        },
        ...extra,
      };
      const response = await context.app.request("/api/creator/rework", postJson(body));
      return ndjson(response, reworkEventSchema);
    };
    return { ...context, rework };
  }

  it("streams the changes for the card, the request and the chosen persona", async () => {
    const context = await reworked();
    const persona = { name: "Kai Moss", description: "canary-rework-persona a sailor" };
    const personaId = crypto.randomUUID();
    context.stores.personas.create(persona, personaId);
    expect(await context.rework({ personaId })).toEqual([
      { type: "delta", text: ANSWER },
      { type: "result", problems: [] },
    ]);
    expect(sent(context).messages[0]?.content).toBe(REWORK_SYSTEM_PROMPT);
    const { text, image } = userTurn(context);
    for (const part of [REQUEST, FIELD, persona.description]) expect(text).toContain(part);
    expect(image).toBeUndefined();
    await context.rework({ precise: true });
    expect(sent(context, 1).messages[0]?.content).toBe(REWORK_PRECISE_SYSTEM_PROMPT);
    expectContentFree(context.lines, [FIELD, persona.description]);
  });

  it("attaches the portrait for a model that reads images", async () => {
    const context = await reworked();
    await context.rework({ portrait: true });
    expect(userTurn(context).image).toBeDefined();

    const blind = await reworked({ upstream: { catalog: model({ input_modalities: ["text"] }) } });
    await blind.rework({ portrait: true });
    expect(userTurn(blind).image).toBeUndefined();
  });

  it("calls an answer the output ceiling cut incomplete, even between two changes", async () => {
    const { rework } = await reworked({ upstream: { chunks: [CHANGE], finishReason: "length" } });
    expect((await rework()).at(-1)).toEqual({
      type: "result",
      problems: ["incomplete", "no_summary"],
    });
  });

  it.each<[string, FakeUpstreamOptions, object, string]>([
    ["a gone character", {}, { characterId: crypto.randomUUID() }, "not_found"],
    ["an unknown window", { catalog: [{ slug: "fake-model" }] }, {}, "context_window_unknown"],
    ["a small window", { catalog: model({ context_window: 64 }) }, {}, "too_large"],
    ["a filtered answer", { finishReason: "content_filter" }, {}, "upstream_refused"],
    ["a failed call", failing(400), {}, "upstream"],
  ])("ends with a content-free code for %s", async (_, upstream, extra, code) => {
    const { rework, lines } = await reworked({ upstream });
    expect((await rework(extra)).at(-1)).toEqual({ type: "error", code });
    expectContentFree(lines, [FIELD]);
  });
});

it.each([
  ["card", { kind: "villain", description: DESCRIPTION, model: "m" }],
  [
    "card",
    { kind: "subject", description: "x".repeat(CREATOR_LIMITS.descriptionLength + 1), model: "m" },
  ],
  ["card", { kind: "subject", description: DESCRIPTION, model: "m", extra: DESCRIPTION }],
  ["brainstorm", { description: " ", model: "m", rounds: [] }],
  ["art", { kind: "subject", model: "m", source: SOURCE, look: "polaroid" }],
  ["rework", { request: REQUEST }],
])("refuses an invalid %s request without echoing it", async (route, body) => {
  const { app, lines, upstream } = setup();
  const response = await app.request(`/api/creator/${route}`, postJson(body));
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "invalid_request" });
  expect(upstream.records).toEqual([]);
  expectContentFree(lines);
});

describe("POST /api/creator/card/from-image", () => {
  const ROUTE = "/api/creator/card/from-image";
  /** Valid to the validator, unusable for an automatic keep. */
  const NO_NOTES = SUBJECT.replace("A pitch.", "");

  async function form(fields: Record<string, string> = {}, file?: Uint8Array) {
    const body = new FormData();
    for (const [name, value] of Object.entries({ id: crypto.randomUUID(), ...fields }))
      body.set(name, value);
    const bytes = new Uint8Array(file ?? (await plainPng()));
    body.set("file", new File([bytes], "tile.png", { type: "image/png" }));
    return { method: "POST", headers: integrationHeaders(), body };
  }
  const read = (response: Response) => ndjson(response, creatorImageCardEventSchema);
  const keep = async ({ app }: Context, fields?: Record<string, string>, file?: Uint8Array) =>
    read(await app.request(ROUTE, await form(fields, file)));
  const status = (...phases: string[]) => phases.map((phase) => ({ type: "status", phase }));

  it.each([
    ["subject", "Subject"],
    ["group", "Multiple Subjects"],
    ["scenario", "Scenario"],
  ] as const)("writes, saves and names a %s card", async (kind, tag) => {
    const context = setup({ upstream: { chunks: [ANSWERS[kind]] } });
    const id = crypto.randomUUID();
    const fields = { id, kind, notes: ` ${NOTES} `, direction: ` ${DIRECTION} ` };
    expect(await keep(context, fields)).toEqual([
      ...status("writing", "saving"),
      { type: "result", id, name: "Ada Reed" },
    ]);
    expect(context.stores.characters.get(id)?.card).toMatchObject({
      firstMessage: "Ada looks up.",
      tags: [tag],
    });
    expect(sent(context).messages[0]?.content).toBe(CARD_SYSTEM_PROMPTS[kind]);
    expect(userTurn(context).text).toBe(imageCardPrompt(kind, NOTES, DIRECTION));
    expectContentFree(context.lines);
  });

  it("stores the picture as the portrait and sends the model a small copy", async () => {
    const context = setup({ upstream: { chunks: [SUBJECT] } });
    const id = crypto.randomUUID();
    await keep(context, { id }, pngWithNoise(1024, 1536, 1536));
    const { image = Buffer.of() } = userTurn(context);
    // As a PNG this noise would pass an upstream's request body limit.
    expect(image.byteLength).toBeLessThan(IMAGE_LIMITS.vision.worstCaseBytes);
    const stored = await context.stores.characters.portrait(id, "full");
    expect(await imageMetadata(stored?.bytes ?? new Uint8Array())).toMatchObject({
      format: "png",
      width: 1024,
      height: 1536,
    });
  });

  it.each([
    ["an invalid answer", NO_OPENING, cardRetryPrompt(NO_OPENING_PROBLEMS)],
    ["empty creator notes", NO_NOTES, cardRetryPrompt([], ["creatorNotes"])],
  ])("asks once more after %s, then keeps the card or gives up", async (_, first, correction) => {
    const second = setup({ upstream: { turns: [{ chunks: [first] }, { chunks: [SUBJECT] }] } });
    expect((await keep(second)).slice(0, 3)).toEqual(status("writing", "rewriting", "saving"));
    expect(sent(second, 1).messages.slice(2)).toEqual([
      { role: "assistant", content: first },
      { role: "user", content: correction },
    ]);
    const never = setup({ upstream: { chunks: [first] } });
    expect((await keep(never)).at(-1)).toEqual({ type: "error", code: "invalid_card" });
    expect(never.upstream.records).toHaveLength(2);
    expect(never.stores.characters.list()).toEqual([]);
  });

  it("asks from the start after an empty answer, sending no empty assistant turn", async () => {
    const context = setup({
      upstream: { turns: [{ chunks: ["<think>still weighing"] }, { chunks: [SUBJECT] }] },
    });
    expect((await keep(context)).at(-1)).toMatchObject({ type: "result" });
    expect(sent(context, 1).messages).toHaveLength(2);
  });

  it.each<[string, Setup, object]>([
    [
      "the model reads text only",
      { upstream: { catalog: model({ input_modalities: ["text"] }) } },
      { code: "text_only_model" },
    ],
    [
      "the window is unknown",
      { upstream: { catalog: [{ slug: "fake-model" }] } },
      { code: "context_window_unknown" },
    ],
    [
      "the window is too small",
      { upstream: { catalog: model({ context_window: 2_048 }) } },
      { code: "too_large" },
    ],
    [
      "the answer is cut",
      { upstream: { chunks: [SUBJECT], finishReason: "length" } },
      { code: "invalid_card" },
    ],
    [
      "the model refuses",
      { upstream: { chunks: [SUBJECT], finishReason: "content_filter" } },
      { code: "upstream" },
    ],
    ["the call fails", { upstream: failing(400) }, { code: "upstream" }],
    [
      "the provider is busy",
      { upstream: failing(429, { "Retry-After": "0" }) },
      { code: "upstream_busy", retryAfterS: 0 },
    ],
    [
      "time runs out",
      { upstream: { chunks: ["<name>"], hang: true }, requestTimeoutMs: ANSWERED_LIFETIME_MS },
      { code: "timeout" },
    ],
  ])("keeps nothing and says why when %s", async (_, options, error) => {
    const context = setup(options);
    const events = await keep(context, { notes: NOTES, direction: DIRECTION });
    expect(events.at(-1)).toEqual({ type: "error", ...error });
    expect(context.stores.characters.list()).toEqual([]);
    expectContentFree(context.lines);
  });

  it.each<
    [string, string, (stores: Context["stores"], fault: () => never) => { mockRestore(): void }]
  >([
    [
      "a failed save",
      "save_failed",
      ({ characters }, fault) => vi.spyOn(characters, "create").mockImplementation(fault),
    ],
    [
      "an unexpected fault",
      "internal",
      ({ settings }, fault) => vi.spyOn(settings, "get").mockImplementation(fault),
    ],
  ])("reports %s by class alone and frees its slot", async (_, code, breakStore) => {
    const context = setup({ upstream: { chunks: [SUBJECT] } });
    const broken = breakStore(context.stores, () => {
      throw new Error(`disk full ${NOTES}`);
    });
    expect((await keep(context)).at(-1)).toEqual({ type: "error", code });
    expectContentFree(context.lines, ["disk full"]);
    broken.mockRestore();
    const both = await Promise.all([keep(context), keep(context)]);
    for (const events of both) expect(events.at(-1)).toMatchObject({ type: "result" });
  });

  it("stops the model and keeps nothing when the client leaves", async () => {
    const { app, upstream, stores } = setup({ upstream: { hang: true } });
    const reader = stream(await app.request(ROUTE, await form()));
    await until(() => upstream.records.length === 1);
    await reader.cancel();
    await until(() => upstream.records[0]?.aborted === true);
    expect(stores.characters.list()).toEqual([]);
  });

  it("refuses no saved model, an unknown kind, a file that is no image and one past the cap", async () => {
    const context = setup();
    const { app, stores, upstream } = context;
    const huge = new Uint8Array(CARD_LIMITS.uploadBytes + 128 * 1024);
    for (const [fields, file, code] of [
      [{ kind: "villain" }, undefined, 400],
      [{ direction: "x".repeat(CREATOR_LIMITS.imageCardDirectionLength + 1) }, undefined, 400],
      [{}, new Uint8Array(html), 415],
      [{}, huge, 413],
    ] as const) {
      expect((await app.request(ROUTE, await form(fields, file))).status).toBe(code);
    }
    stores.settings.update({ model: null });
    expect(await keep(context)).toEqual([{ type: "error", code: "no_model" }]);
    expect(upstream.records).toEqual([]);
  });

  it("answers a third request busy, and admits it once another ends", async () => {
    const { app, upstream } = setup({ upstream: { hang: true } });
    const running = [
      await app.request(ROUTE, await form()),
      await app.request(ROUTE, await form()),
    ];
    await until(() => upstream.records.length === 2);
    const busy = await app.request(ROUTE, await form());
    expect(busy.status).toBe(429);
    expect(busy.headers.get("Retry-After")).toBe("10");
    await running[0]?.body?.cancel();
    const next = await vi.waitFor(async () => {
      const response = await app.request(ROUTE, await form());
      expect(response.status).toBe(200);
      return response;
    });
    await Promise.all([running[1]?.body?.cancel(), next.body?.cancel()]);
  });

  it("answers a repeated id with the card it kept, and only for its owner", async () => {
    const context = setup({ upstream: { chunks: [SUBJECT] } });
    const { app, stores, upstream, instances } = context;
    const id = crypto.randomUUID();
    await keep(context, { id });
    expect(await keep(context, { id })).toEqual([{ type: "result", id, name: "Ada Reed" }]);
    // Another user's request by that id is a new one in their own instance.
    const other = usernameSchema.parse("other-user");
    const theirs = {
      ...(await form({ id })),
      headers: integrationHeaders({ "Remote-User": other }),
    };
    expect(await read(await app.request(ROUTE, theirs))).toEqual([
      { type: "error", code: "no_model" },
    ]);
    expect(instances.instance(other).stores.characters.list()).toEqual([]);
    expect(upstream.records).toHaveLength(1);
    expect(stores.characters.list()).toHaveLength(1);
  });

  it("shares one call between two requests for an id, though the first client leaves", async () => {
    const gate = Promise.withResolvers<boolean>();
    const context = setup({
      upstream: { chunks: [SUBJECT], pauseAfter: { index: 0, wait: () => gate.promise } },
    });
    const id = crypto.randomUUID();
    const first = await context.app.request(ROUTE, await form({ id }));
    await until(() => context.upstream.records.length === 1);
    const second = await context.app.request(ROUTE, await form({ id }));
    await first.body?.cancel();
    gate.resolve(true);
    expect((await read(second)).at(-1)).toEqual({ type: "result", id, name: "Ada Reed" });
    expect(context.upstream.records).toHaveLength(1);
    expect(context.stores.characters.list()).toHaveLength(1);
  });
});

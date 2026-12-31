import { CREATOR_ART, type WorkflowGraph } from "@ephemera/core";
import { describe, expect, it, onTestFinished } from "vitest";
import type { UpstreamFetch } from "../src/catalog.ts";
import { type ComfyuiEvent, createComfyui, type GenerateInput } from "../src/comfyui/client.ts";
import { portraitShaped } from "../src/comfyui/portrait-shape.ts";
import { trackProgress } from "../src/comfyui/progress.ts";
import type { CleanupTiming, RecoveryTiming } from "../src/comfyui/timing.ts";
import { createLogger } from "../src/log.ts";
import { type FakeComfyuiOptions, fakeComfyui, fakePng, UPSTREAM_SECRET } from "./fake-comfyui.ts";
import { QUICK_COMFYUI } from "./helpers.ts";
import { pngChunk } from "./image-fixtures.ts";
import { serverRun } from "./test-workflows.ts";
import { until } from "./vitest-helpers.ts";

const BASE = "https://comfy.test:8188";
const PROMPT = "A synthetic lighthouse keeper at dusk";

/** One request as a test sees or replaces it on its way to the fake. */
interface Call {
  method: string;
  path: string;
  signal: AbortSignal | null | undefined;
  /** What the fake answers; a test that never calls it keeps the request from arriving. */
  answer: () => Promise<Response>;
}

interface Setup extends FakeComfyuiOptions {
  apiKey?: string;
  ca?: string;
  timing?: Partial<CleanupTiming>;
  recovery?: Partial<RecoveryTiming>;
  intercept?: (call: Call) => Promise<Response>;
}

/** A client on a fake ComfyUI, its waits short unless a test names its own. */
function setup({ apiKey, ca, timing, recovery, intercept, ...options }: Setup = {}) {
  const fake = fakeComfyui(options);
  onTestFinished(fake.dispose);
  const lines: string[] = [];
  const fetch: UpstreamFetch = (input, init) => {
    const answer = () => fake.fetch(input, init);
    if (intercept === undefined) return answer();
    const { pathname: path } = new URL(String(input));
    return intercept({ method: init?.method ?? "GET", path, signal: init?.signal, answer });
  };
  const client = createComfyui({
    fetch,
    socket: fake.socket,
    apiKey,
    ca,
    allowedOrigins: [BASE, "http://comfy.test:8188"],
    executionTimeoutMs: 600_000,
    log: createLogger((line) => lines.push(line)),
    timing: { ...QUICK_COMFYUI.timing, ...timing },
    recoveryTiming: { ...QUICK_COMFYUI.recoveryTiming, ...recovery },
  });

  /** The run's events once its detached cleanup has ended too; `onEvent` sees each as it comes. */
  const paint = async (
    input: Partial<GenerateInput> = {},
    onEvent: (event: ComfyuiEvent) => void = () => {},
  ) => {
    const events: ComfyuiEvent[] = [];
    try {
      for await (const event of client.generate({
        baseUrl: BASE,
        workflow: serverRun("h3-sample"),
        prompt: PROMPT,
        seed: 42,
        count: CREATOR_ART.count,
        surface: "cover",
        signal: new AbortController().signal,
        ...input,
      })) {
        events.push(event);
        onEvent(event);
      }
    } finally {
      await client.settled();
    }
    return events;
  };
  const status = (workflow = serverRun("h3-sample"), baseUrl = BASE) =>
    client.status({ baseUrl, workflow, signal: new AbortController().signal });
  const graphs = () => [...fake.state.prompts.values()] as WorkflowGraph[];
  const requested = (method: string, path: RegExp) =>
    fake.state.requests.filter((r) => r.method === method && path.test(new URL(r.url).pathname));
  return { fake, client, lines, paint, status, graphs, requested };
}

const imagesOf = (events: ComfyuiEvent[]) =>
  events.flatMap((event) => (event.type === "images" ? event.pngs : []));
const phasesOf = (events: ComfyuiEvent[]) =>
  events.flatMap((event) => (event.type === "progress" ? [event.phase] : []));

/** The run aborted once `when` holds for one of its events. */
async function abortedAt(
  { paint }: ReturnType<typeof setup>,
  when: (event: ComfyuiEvent) => boolean,
  input: Partial<GenerateInput> = {},
) {
  const controller = new AbortController();
  await expect(
    paint({ ...input, signal: controller.signal }, (event) => {
      if (when(event)) controller.abort();
    }),
  ).rejects.toMatchObject({ reason: "aborted" });
}
const inPhase = (phase: string) => (event: ComfyuiEvent) =>
  event.type === "progress" && event.phase === phase;

const LEASE = /\/jobs\/[^/]+$/;
const OUTPUT = /\/outputs\//;

describe("a plain ComfyUI", () => {
  it("streams progress, then the batch, and nothing of the run is left", async () => {
    const run = setup();
    const events = await run.paint();
    const phases = [...new Set(phasesOf(events))];
    expect(phases).toEqual(["queued", "loading", "running", "decoding", "sending"]);
    expect(events.at(-1)).toEqual({
      type: "images",
      pngs: Array.from({ length: CREATOR_ART.count }, () => fakePng()),
      referenceGraph: false,
    });
    const [graph] = run.graphs();
    expect(graph?.["4"]?.inputs.text).toBe(PROMPT);
    expect(graph?.["6"]?.inputs).toEqual({ width: 1024, height: 1536, batch_size: 4 });
    expect(run.fake.clean()).toBe(true);
    expect(run.fake.state.interrupted).toEqual([]);
  });

  it("never gets the reference image, whose upload would be written to disk", async () => {
    const run = setup();
    const events = await run.paint({ count: 1, reference: new Uint8Array(fakePng(64, 32)) });
    expect(events.at(-1)).toMatchObject({ referenceGraph: false });
    expect(run.requested("PUT", /./)).toEqual([]);
  });

  it.each<[string, Setup, string]>([
    ["too few pictures", { images: [fakePng()] }, "invalid_output"],
    ["a picture of another size", { images: Array(4).fill(fakePng(1024, 1024)) }, "invalid_output"],
    [
      "an oversized picture",
      { images: [fakePng(1024, 1536, CREATOR_ART.imageBytes)] },
      "oversized",
    ],
    ["a refused graph", { submit: "refused" }, "rejected"],
    ["a failed run", { executionError: true }, "execution"],
    ["a lost socket", { dropSocket: true }, "socket"],
  ])("fails on %s without ComfyUI's text and leaves nothing", async (_, options, reason) => {
    const run = setup(options);
    const error: unknown = await run.paint().catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({ name: "ComfyuiError", reason, code: "comfyui" });
    expect(String(error)).not.toContain(UPSTREAM_SECRET);
    expect(run.fake.clean()).toBe(true);
  });

  it("stops its own running prompt when aborted", async () => {
    const run = setup({ hang: true, timing: { pollMs: 50 } });
    await abortedAt(run, inPhase("running"));
    expect(run.fake.state.interrupted).toEqual([...run.fake.state.prompts.keys()]);
    expect(run.fake.clean()).toBe(true);
  });

  it("removes a stopped prompt that finishes its step first, once it has left", async () => {
    const run = setup({ hang: true, stopDelay: 80, timing: { pollTimeoutMs: 30 } });
    await abortedAt(run, inPhase("running"));
    expect(run.fake.state.prompts.size).toBe(1);
    expect(run.fake.clean()).toBe(true);
  });

  it("leaves another client's running prompt alone when aborted in the queue", async () => {
    const run = setup({ busy: true });
    await abortedAt(run, inPhase("queued"));
    expect(run.fake.state.running).toBe("other-client-prompt");
    expect(run.fake.state.interrupted).toEqual([]);
    expect(run.fake.clean()).toBe(true);
  });

  it("removes a prompt ComfyUI admits only after its submit was aborted", async () => {
    const controller = new AbortController();
    const run = setup({
      lateSubmit: 80,
      hang: true,
      timing: { pollTimeoutMs: 30 },
      intercept: ({ path, answer }) => {
        const answered = answer();
        if (path === "/prompt") controller.abort();
        return answered;
      },
    });
    await expect(run.paint({ signal: controller.signal })).rejects.toMatchObject({
      reason: "aborted",
    });
    expect(run.fake.state.prompts.size).toBe(1);
    expect(run.fake.clean()).toBe(true);
  });

  it("removes a finished prompt although the queue cannot be read", async () => {
    const run = setup({ failing: { queueRead: Number.POSITIVE_INFINITY } });
    expect(imagesOf(await run.paint())).toHaveLength(4);
    expect(run.fake.state.interrupted).toEqual([]);
    expect(run.fake.clean()).toBe(true);
  });

  it("retries a failed cleanup and logs one that stays failed, by reason only", async () => {
    const recovering = [
      setup({ failing: { history: 2, free: 2 } }),
      setup({ mode: "private", failing: { release: 2 } }),
    ];
    for (const passing of recovering) {
      await passing.paint();
      expect(passing.fake.clean()).toBe(true);
      expect(passing.lines).toEqual([]);
    }

    const failing = setup({ failing: { history: Number.POSITIVE_INFINITY } });
    await failing.paint();
    expect(failing.lines.map((line) => JSON.parse(line))).toEqual([
      {
        time: expect.any(String),
        level: "warn",
        event: "comfyui.cleanup.unresolved",
        errorClass: "history_delete",
      },
    ]);
  });
});

describe("the private worker", () => {
  it("paints under a lease, returns the pictures in order and releases it", async () => {
    const images = [1, 2, 3, 4].map((padding) => fakePng(undefined, undefined, padding));
    const run = setup({ mode: "private", token: "secret", apiKey: "secret", ca: "PEM", images });
    expect(imagesOf(await run.paint())).toEqual(images);
    const [id] = run.fake.state.prompts.keys();
    expect(run.fake.state.released).toEqual([id]);
    expect(run.fake.state.controls.get(id ?? "")).toMatchObject({
      executionTimeoutSeconds: 600,
      previews: false,
    });
    expect(run.fake.state.sockets[0]).toMatchObject({
      url: expect.stringMatching(/^wss:\/\/comfy\.test:8188\/ws\?clientId=/),
      options: { headers: { Authorization: "Bearer secret" }, tls: { ca: "PEM" } },
    });
    expect(run.requested("GET", /^\/history/)).toEqual([]);
    expect(run.fake.clean()).toBe(true);
  });

  it.each<[string, Setup]>([
    ["the socket says nothing", { silent: true }],
    ["the socket drops", { dropSocket: true }],
    ["the submit's answer is lost", { submit: "lost", silent: true }],
  ])("recovers a completed job through its lease when %s", async (_, options) => {
    const run = setup({ mode: "private", ...options });
    expect(imagesOf(await run.paint())).toHaveLength(4);
    expect(run.requested("POST", /^\/prompt$/)).toHaveLength(1);
    expect(run.fake.clean()).toBe(true);
  });

  it("tries a broken download again, and gives up on one that stays broken", async () => {
    const broken = (failures: number) =>
      setup({
        mode: "private",
        intercept: async ({ path, answer }) =>
          OUTPUT.test(path) && failures-- > 0 ? new Response(null, { status: 503 }) : answer(),
      });
    expect(imagesOf(await broken(2).paint({ count: 1 }))).toHaveLength(1);
    const lost = broken(Number.POSITIVE_INFINITY);
    await expect(lost.paint({ count: 1 })).rejects.toMatchObject({ reason: "unreachable" });
    expect(lost.fake.clean()).toBe(true);
  });

  it("renews the lease while its pictures are read", async () => {
    const run = setup({
      mode: "private",
      recovery: { renewalMs: 5 },
      intercept: async ({ path, answer }) => {
        if (OUTPUT.test(path)) await until(() => run.fake.state.renewed.length > 0);
        return answer();
      },
    });
    expect(imagesOf(await run.paint())).toHaveLength(4);
  });

  it("rides out a short outage and fails once it outlasts the bound", async () => {
    const outage = (failures: number, statusOutageMs: number) =>
      setup({
        mode: "private",
        silent: true,
        recovery: { statusOutageMs },
        intercept: async ({ method, path, answer }) => {
          if (method === "GET" && LEASE.test(path) && failures-- > 0) throw new TypeError("reset");
          return answer();
        },
      });
    expect(imagesOf(await outage(6, 5_000).paint())).toHaveLength(4);
    const away = outage(Number.POSITIVE_INFINITY, 80);
    await expect(away.paint()).rejects.toMatchObject({ reason: "unreachable" });
    expect(away.fake.clean()).toBe(true);
  });

  it.each<[string, Setup, string]>([
    ["too few pictures", { images: [fakePng()] }, "invalid_output"],
    ["pictures of another size", { images: Array(4).fill(fakePng(12, 18)) }, "invalid_output"],
    ["a failed run", { executionError: true }, "execution"],
    ["a refused graph", { submit: "refused" }, "rejected"],
  ])("fails on %s and releases the lease", async (_, options, reason) => {
    const run = setup({ mode: "private", ...options });
    await expect(run.paint()).rejects.toMatchObject({ reason });
    expect(run.fake.state.released).toHaveLength(1);
    expect(run.fake.clean()).toBe(true);
  });

  it("stops the job and releases the lease when aborted", async () => {
    const run = setup({ mode: "private", hang: true });
    await abortedAt(run, inPhase("running"));
    expect(run.fake.state.released).toHaveLength(1);
    expect(run.fake.state.running).toBeUndefined();
    expect(run.fake.clean()).toBe(true);
  });

  it("waits its turn while the worker is busy, saying each new place once", async () => {
    const run = setup({
      mode: "private",
      admission: { busyResponses: 4, retryAfter: "0", positions: ["2", "2", "1", undefined] },
    });
    const events = await run.paint();
    expect(
      events.flatMap((event) =>
        event.type === "progress" && event.phase === "busy" ? [event.position] : [],
      ),
    ).toEqual([2, 1, undefined]);
    expect(imagesOf(events)).toHaveLength(4);
    expect(run.fake.state.prompts.size).toBe(1);
    expect(run.fake.clean()).toBe(true);
  });

  it("gives up on a worker that stays busy, with nothing to release", async () => {
    const run = setup({
      mode: "private",
      admission: { busyResponses: Number.POSITIVE_INFINITY },
      recovery: { admissionMs: 35 },
    });
    await expect(run.paint()).rejects.toMatchObject({ code: "comfyui_busy" });
    expect(run.fake.state.prompts.size).toBe(0);
    expect(run.fake.state.released).toEqual([]);
  });

  it("waits while the worker starts, but not past the start-up bound", async () => {
    const starting = setup({ mode: "private", startingAnswers: 2 });
    const events = await starting.paint();
    expect(phasesOf(events).filter((phase) => phase === "starting")).toHaveLength(1);
    expect(imagesOf(events)).toHaveLength(4);
    for (const [options, reason] of [
      [{ mode: "private", ready: false }, "not_ready"],
      [{ down: true }, "unreachable"],
    ] as const) {
      const run = setup({ ...options, recovery: { startingMs: 20 } });
      await expect(run.paint()).rejects.toMatchObject({ reason });
      expect(run.fake.state.prompts.size).toBe(0);
    }
  });

  it("is never taken for a plain ComfyUI when its handshake lacks what a run needs", async () => {
    const run = setup({
      mode: "private",
      intercept: async ({ path, answer }) => {
        const response = await answer();
        if (!path.endsWith("/privacy")) return response;
        const body = (await response.json()) as { capabilities: Record<string, unknown> };
        delete body.capabilities.image_outputs;
        return Response.json(body);
      },
    });
    expect(await run.status()).toEqual({ reachable: false, reason: "not_ready" });
    await expect(run.paint()).rejects.toMatchObject({ reason: "not_ready" });
    expect(run.fake.state.requests.every(({ url }) => url.endsWith("/privacy"))).toBe(true);
  });

  it("takes no lease for a graph the worker would refuse", async () => {
    const run = setup({ mode: "private", allowedNodes: ["AtelierSaveImages"] });
    await expect(run.paint()).rejects.toMatchObject({ reason: "not_ready" });
    expect(run.requested("POST", LEASE)).toEqual([]);
  });

  describe("with a reference image", () => {
    const reference = new Uint8Array(fakePng(64, 32));

    it("uploads it under the lease and runs the reference graph and prompt on it", async () => {
      const run = setup({ mode: "private", installedWorkflow: "h3-fixture" });
      const events = await run.paint({
        workflow: serverRun("h3-fixture"),
        count: 1,
        surface: "scene",
        reference,
        referencePrompt: "The person in <Picture 1> stays.",
      });
      expect(events.at(-1)).toMatchObject({ type: "images", referenceGraph: true });
      const [id] = run.fake.state.prompts.keys();
      expect(run.fake.state.uploads).toMatchObject([{ lease: id, bytes: reference.byteLength }]);
      const [graph] = run.graphs();
      expect(graph?.["4"]?.inputs).toMatchObject({
        prompt: "The person in <Picture 1> stays.",
        width: 1664,
        height: 2496,
      });
      expect(graph?.["20"]).toMatchObject({
        class_type: "AtelierLoadImage",
        inputs: { image: expect.stringMatching(new RegExp(`^${id}:`)) },
      });
      expect(run.fake.clean()).toBe(true);
    });

    it("runs the text graph when the worker lacks a reference node or model, and logs why", async () => {
      const cases: [Setup, string][] = [
        [{ missingNodes: ["TextEncodeQwenImageEdit"] }, "missing_nodes"],
        [{ missingModels: ["fixture-edit.safetensors"] }, "missing_models"],
      ];
      for (const [lacks, errorClass] of cases) {
        const run = setup({ mode: "private", ...lacks });
        const events = await run.paint({ count: 1, reference });
        expect(events.at(-1)).toMatchObject({ type: "images", referenceGraph: false });
        expect(run.fake.state.uploads).toEqual([]);
        expect(run.lines.map((line) => JSON.parse(line))).toEqual([
          expect.objectContaining({ event: "comfyui.reference", errorClass }),
        ]);
      }
    });

    it("submits nothing when the upload fails, and the stored input goes with the lease", async () => {
      const run = setup({ mode: "private", upload: "lost" });
      await expect(run.paint({ count: 1, reference })).rejects.toMatchObject({ reason: "upload" });
      expect(run.fake.state.prompts.size).toBe(0);
      expect(run.fake.state.released).toHaveLength(1);
      expect(run.fake.clean()).toBe(true);
    });
  });
});

describe("a workflow that paints one picture per run", () => {
  const workflow = serverRun("h3-fixture");

  it("paints a batch as jobs in turn, each with its seed, size and lease", async () => {
    const leases: string[] = [];
    const run = setup({
      mode: "private",
      installedWorkflow: "h3-fixture",
      intercept: async ({ method, path, answer }) => {
        if (LEASE.test(path) && method === "POST") leases.push(method);
        if (!LEASE.test(path) || method !== "DELETE") return answer();
        // A slow release: the next lease waits for its end, not for its start.
        await new Promise((resolve) => setTimeout(resolve, 10));
        const response = await answer();
        leases.push(method);
        return response;
      },
    });
    const events = await run.paint({ workflow, seed: 2 ** 32 - 2 });
    const graphs = run.graphs();
    expect(graphs.map((graph) => graph["13"]?.inputs.noise_seed)).toEqual([
      2 ** 32 - 2,
      2 ** 32 - 1,
      0,
      1,
    ]);
    expect(graphs[0]?.["4"]?.inputs).toMatchObject({ width: 2304, height: 3456 });
    expect(graphs[0]?.["12"]?.inputs.scale_by).toBe(1024 / 2304);
    // Each picture comes as soon as it is in, its progress saying which it is.
    let number = 1;
    for (const event of events) {
      if (event.type === "images") number++;
      else expect(event.picture).toEqual({ number, of: 4 });
    }
    expect(imagesOf(events)).toHaveLength(4);
    // The worker holds one job at a time, so a lease waits for the last one's release.
    expect(leases).toEqual(Array(4).fill(["POST", "DELETE"]).flat());
    expect(run.fake.clean()).toBe(true);
  });

  it("submits no further job once stopped", async () => {
    const run = setup({ installedWorkflow: "h3-fixture" });
    await abortedAt(run, (event) => event.type === "progress" && event.picture?.number === 2, {
      workflow,
    });
    expect(run.fake.state.prompts.size).toBe(2);
    expect(run.fake.clean()).toBe(true);
  });
});

describe("status", () => {
  const withNodes = (extra: WorkflowGraph) => {
    const run = serverRun("h3-sample");
    return { ...run, graph: { ...run.graph, ...extra } };
  };
  const ready = { reachable: true, missingNodes: [], missingModels: [] };

  it("is ready with everything installed, on both kinds of instance", async () => {
    expect(await setup().status()).toEqual(ready);
    expect(await setup({ mode: "private" }).status()).toEqual(ready);
  });

  it("lists missing classes, live output nodes and classes the allowlist dropped", async () => {
    const lacking = { ...ready, missingNodes: ["ModelAttentionBackend"] };
    expect(await setup({ missingNodes: ["ModelAttentionBackend"] }).status()).toEqual(lacking);
    expect(await setup({ outputNodes: ["ModelAttentionBackend"] }).status()).toEqual(lacking);
    const blocked = { ...serverRun("h3-sample"), blocked: ["ModelAttentionBackend"] };
    const run = setup();
    expect(await run.status(blocked)).toEqual(lacking);
    await expect(run.paint({ workflow: blocked })).rejects.toMatchObject({ reason: "blocked" });
    expect(run.fake.state.prompts.size).toBe(0);
  });

  it("lists missing model files, whatever input names them, and no other choice", async () => {
    const workflow = withNodes({
      "20": {
        class_type: "DualCLIPLoader",
        inputs: { clip_name1: "absent-clip.safetensors", type: "flux" },
      },
      "21": { class_type: "ModelPatchLoader", inputs: { name: "absent-patch.safetensors" } },
      "22": { class_type: "VAELoader", inputs: { vae_name: "pixel_space" } },
      "23": {
        class_type: "LoadLoraModel",
        inputs: {
          "loras.0.lora_name": "fixture-lora.safetensors",
          "loras.1.lora_name": "absent-lora.safetensors",
        },
      },
    });
    expect(await setup({ missingModels: ["euler"] }).status(workflow)).toEqual({
      ...ready,
      missingModels: [
        "absent-clip.safetensors",
        "absent-patch.safetensors",
        "absent-lora.safetensors",
      ],
    });
  });

  it("counts a loader without the mode a model family needs as missing", async () => {
    const loader = { class_type: "CLIPLoader", inputs: { type: "ideogram4" } };
    expect(await setup().status(withNodes({ "20": loader }))).toEqual({
      ...ready,
      missingNodes: ["CLIPLoader"],
    });
  });

  it("sends the token and the pinned CA with every request", async () => {
    const run = setup({ token: "secret", apiKey: "secret", ca: "PEM" });
    expect(await run.status()).toEqual(ready);
    for (const request of run.fake.state.requests) {
      expect(request).toMatchObject({ authorization: "Bearer secret", ca: "PEM" });
    }
    expect(await setup({ token: "secret" }).status()).toEqual({
      reachable: false,
      reason: "unauthorized",
    });
  });

  it.each([
    ["an origin the server does not allow", "https://elsewhere.test:8188", "not_allowed"],
    ["plain http with a token", "http://comfy.test:8188", "insecure"],
  ])("sends nothing to %s", async (_, baseUrl, reason) => {
    const run = setup({ apiKey: "secret" });
    expect(await run.status(undefined, baseUrl)).toEqual({ reachable: false, reason });
    await expect(run.paint({ baseUrl })).rejects.toMatchObject({ reason });
    expect(run.fake.state.requests).toEqual([]);
    expect(run.fake.state.sockets).toEqual([]);
  });

  it("does not follow a redirect", async () => {
    const run = setup({ redirect: true });
    expect(await run.status()).toEqual({ reachable: false, reason: "unreachable" });
    expect(run.fake.state.requests).toMatchObject([{ redirect: "manual" }]);
  });
});

describe("progress", () => {
  const track = () =>
    trackProgress({
      promptId: "own",
      output: "9",
      count: 1,
      graph: {
        "1": { class_type: "UNETLoader", inputs: {} },
        "7": { class_type: "KSampler", inputs: {} },
        "12": { class_type: "ImageScaleBy", inputs: {} },
        "9": { class_type: "SaveImageWebsocket", inputs: {} },
      },
    });
  const progress = (prompt_id: string, node: string, value: number, max: number) =>
    JSON.stringify({ type: "progress", data: { prompt_id, node, value, max } });

  it("follows its own prompt only, and never says loading again once sampling began", () => {
    const { read } = track();
    const phases = [
      progress("other", "7", 1, 4),
      progress("own", "1", 1, 1),
      progress("own", "7", 1, 4),
      progress("own", "7", 1, 4),
      progress("own", "12", 0, 1),
      progress("own", "9", 1, 1),
      "not json",
    ].flatMap((frame) => read(frame).events.map(({ phase, value }) => [phase, value]));
    expect(phases).toEqual([
      ["loading", 1],
      ["running", 1],
      ["sending", 1],
    ]);
  });

  it("reads native snapshots, fractional values as whole ones", () => {
    const node = { prompt_id: "own", node_id: "7", state: "running", value: 0.75, max: 1.5 };
    const frame = { type: "progress_state", data: { prompt_id: "own", nodes: { "7": node } } };
    expect(track().read(JSON.stringify(frame)).events).toEqual([
      { type: "progress", phase: "running", value: 500, max: 1_000 },
    ]);
  });
});

describe("portraitShaped", () => {
  const edited = (edit: (png: Uint8Array) => void) => {
    const png = fakePng();
    edit(png);
    return png;
  };
  /** A portrait `rows` tall under a header that states the batch's height. */
  const claiming = (rows: number) => {
    const png = fakePng(CREATOR_ART.width, rows);
    new DataView(png.buffer).setUint32(20, CREATOR_ART.height);
    return png;
  };
  /** A portrait with one more chunk before IEND. */
  const withChunk = (type: string, data: Uint8Array) => {
    const png = fakePng();
    const end = png.byteLength - 12;
    return new Uint8Array(
      Buffer.concat([png.subarray(0, end), pngChunk(type, data), png.subarray(end)]),
    );
  };

  it("accepts a picture as ComfyUI sends it", async () => {
    expect(await portraitShaped(fakePng())).toBe(true);
  });

  it.each([
    ["another file type", Uint8Array.of(0xff, 0xd8, 0xff, 0xe0)],
    [
      "another colour type",
      edited((png) => {
        png[25] = 3;
      }),
    ],
    ["data that inflates past its pixels", claiming(CREATOR_ART.height * 2)],
    ["data cut short", claiming(CREATOR_ART.height / 2)],
    ["data after the image", withChunk("IDAT", new Uint8Array(480).fill(7))],
    ["a chunk the browser must not decode", withChunk("iCCP", new Uint8Array(8))],
  ])("refuses %s", async (_, png) => {
    expect(await portraitShaped(png)).toBe(false);
  });
});

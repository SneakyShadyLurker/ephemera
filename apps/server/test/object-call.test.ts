import { isRecord, MEMORY_LIMITS, openingAnswerSchema } from "@ephemera/core";
import { describe, expect, it } from "vitest";
import { createLogger } from "../src/log.ts";
import { helperInputTokens, objectCaller, roomFor } from "../src/object-call.ts";
import { objectFormat } from "../src/object-format.ts";
import { createUpstream } from "../src/upstream.ts";
import { type FakeTurn, fakeUpstream } from "./fake-upstream.ts";
import { config } from "./helpers.ts";

const target = {
  model: "local-weights",
  window: 100_000,
  maxOutput: 100_000,
  ratio: 1,
  settings: {},
  cacheKey: "synthetic",
};
const texts = ["Return JSON.", "Write a short opening."];

function assertStrict(node: unknown): void {
  if (!isRecord(node)) throw new Error("Missing schema node");
  if (node.type === "object" && isRecord(node.properties)) {
    expect(Object.keys(node).sort()).toEqual([
      "additionalProperties",
      "properties",
      "required",
      "type",
    ]);
    expect(node.required).toEqual(Object.keys(node.properties));
    expect(node.additionalProperties).toBe(false);
    for (const child of Object.values(node.properties)) assertStrict(child);
  } else if (node.type === "array") {
    expect(Object.keys(node).sort()).toEqual(["items", "type"]);
    assertStrict(node.items);
  } else {
    expect(Object.keys(node)).toEqual(["type"]);
    expect(["string", "integer"]).toContain(node.type);
  }
}

describe("object repairs", () => {
  const event = "memory.opening";
  const instructions = "Return JSON.";
  const message = "Write a short opening.";
  const cut = {
    chunks: ['{"opening":"Do not accept."}', " lost".repeat(4_000)],
    finishReason: "length",
  };
  const good = { chunks: ['{"opening":"At the harbour."}'] };
  const reserve = MEMORY_LIMITS.openingReserve;

  async function repair(turns: FakeTurn[], spare = 100) {
    const fake = fakeUpstream({ turns });
    const log = createLogger(() => {});
    const upstream = createUpstream(config, fake.fetch, log);
    const call = { ...target, structuredOutput: "schema" as const, ratio: 1.25 };
    const input = helperInputTokens([instructions, message]) + objectFormat(call, event).tokens;
    call.window = Math.ceil(input * call.ratio) + reserve + spare;
    const result = await objectCaller({ log, upstream })(call, {
      event,
      instructions,
      message,
      room: reserve + spare,
      schema: openingAnswerSchema,
      clamp: (value) => value,
      failure: "memory_failed",
      signal: new AbortController().signal,
    });
    return { result, bodies: fake.records.map((record) => record.body) };
  }

  it.each([cut, { chunks: ["  \n"], finishReason: "stop" }])(
    "asks again without the draft after a cut or blank answer (%#)",
    async (first) => {
      const { result, bodies } = await repair([first, good]);
      expect(result).toMatchObject({ ok: true, value: { opening: "At the harbour." } });
      expect(bodies[1]).toMatchObject({
        messages: [
          { role: "system", content: instructions },
          { role: "user", content: expect.stringContaining(message) },
        ],
        prompt_cache_key: target.cacheKey,
      });
    },
  );

  it("shows an invalid answer to the model for correction", async () => {
    const { bodies } = await repair([{ chunks: ['{"opening":""}'] }, good]);
    expect(bodies[1]).toMatchObject({
      messages: [
        { role: "system" },
        { role: "user", content: message },
        { role: "assistant", content: '{"opening":""}' },
        { role: "user" },
      ],
    });
  });

  it("asks twice at most, only with room for it, and never takes a cut draft", async () => {
    const twice = await repair([cut, cut, good]);
    expect(twice.result).toEqual({ ok: false, error: "memory_failed" });
    expect(twice.bodies).toHaveLength(2);
    expect((await repair([cut, good], 0)).bodies).toHaveLength(1);
  });
});

describe("object response formats", () => {
  it.each(["memory.opening", "memory.chapter", "memory.remember"] as const)(
    "sends only strict structural keys for %s",
    (event) => {
      const { format, tokens } = objectFormat({ model: "codex/gpt-5.3-codex" }, event);
      expect(tokens).toBeGreaterThan(0);
      if (format?.type !== "json_schema") throw new Error("Expected strict schema");
      expect(format.json_schema.strict).toBe(true);
      assertStrict(format.json_schema.schema);
    },
  );

  it.each([
    ["an unknown route", target, "memory.opening", undefined],
    ["a stated lack", { model: "gpt-5", structuredOutput: "text" }, "memory.opening", undefined],
    [
      "a stated JSON mode",
      { model: "gpt-5", structuredOutput: "json" },
      "memory.opening",
      "json_object",
    ],
    ["a stated schema", { ...target, structuredOutput: "schema" }, "memory.opening", "json_schema"],
    ["a cast call", { ...target, structuredOutput: "schema" }, "cast.sheet", "json_object"],
  ] as const)("follow what the model can do: %s", (_, call, event, type) => {
    expect(objectFormat(call, event).format?.type).toBe(type);
  });

  it("leave the answer its reserve in the window, or refuse the prompt", () => {
    const call = { ...target, structuredOutput: "schema" as const };
    const event = "memory.opening";
    const input = helperInputTokens(texts) + objectFormat(call, event).tokens;
    const reserve = MEMORY_LIMITS.openingReserve;
    expect(roomFor({ ...call, window: input + reserve - 1 }, texts, event)).toBeNull();
    expect(roomFor({ ...call, window: input + reserve }, texts, event)).toBe(reserve);
    expect(roomFor({ ...call, maxOutput: 2048 }, texts, event)).toBe(2048);
  });
});

describe("refused calls", () => {
  it("share one budget, a format downgrade and a correction included", async () => {
    const unsupported = {
      failWith: {
        status: 400,
        body: JSON.stringify({
          error: {
            code: "unsupported_parameter",
            param: "response_format",
            message: "unsupported",
          },
        }),
      },
    };
    const filtered = { chunks: ['{"opening":"discard"}'], finishReason: "content_filter" };
    const fake = fakeUpstream({
      turns: [
        unsupported,
        filtered,
        { chunks: ['{"opening":""}'] },
        ...Array.from({ length: 5 }, () => filtered),
        { chunks: ['{"opening":"Too late."}'] },
      ],
    });
    const log = createLogger(() => {});
    const upstream = createUpstream(
      { ...config, upstreamBaseUrl: "http://node-a:9000/v1", localHosts: ["node-a"] },
      fake.fetch,
      log,
    );
    const result = await objectCaller({ log, upstream })(
      { ...target, structuredOutput: "schema" },
      {
        event: "memory.opening",
        instructions: "Return JSON.",
        message: "Write a short opening.",
        room: 4096,
        schema: openingAnswerSchema,
        clamp: (value) => value,
        failure: "memory_failed",
        signal: new AbortController().signal,
      },
    );
    expect(result).toEqual({ ok: false, error: "upstream_refused" });
    expect(fake.records).toHaveLength(8);
    expect(fake.records[0]?.body).toHaveProperty("response_format");
    for (const record of fake.records.slice(1))
      expect(record.body).not.toHaveProperty("response_format");
    expect(JSON.stringify(fake.records.at(-1)?.body)).not.toContain("discard");
  });

  it("stop at once when their caller leaves", async () => {
    const controller = new AbortController();
    const fake = fakeUpstream({
      finishReason: "content_filter",
      chunks: ['{"opening":"discard"}'],
    });
    const log = createLogger(() => {
      controller.abort();
    });
    const upstream = createUpstream(
      { ...config, upstreamBaseUrl: "http://localhost:9000/v1" },
      fake.fetch,
      log,
    );
    const result = await objectCaller({ log, upstream })(target, {
      event: "memory.opening",
      instructions: "Return JSON.",
      message: "Write a short opening.",
      room: 4096,
      schema: openingAnswerSchema,
      clamp: (value) => value,
      failure: "memory_failed",
      signal: controller.signal,
    });
    expect(result).toEqual({ ok: false, error: "aborted" });
    expect(fake.records).toHaveLength(1);
  });
});

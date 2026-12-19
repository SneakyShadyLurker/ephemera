import { isRecord, MEMORY_LIMITS, openingAnswerSchema } from "@ephemera/core";
import { describe, expect, it } from "vitest";
import { createLogger } from "../src/log.ts";
import { helperInputTokens, objectCaller, roomFor } from "../src/object-call.ts";
import { objectFormat } from "../src/object-format.ts";
import { createUpstream } from "../src/upstream.ts";
import { callRecorder } from "../src/usage.ts";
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
  const original = [instructions, message];
  const corrected = `${message}\n\nReturn only the complete valid JSON object, without surrounding prose.`;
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
    const recorder = callRecorder();
    const call = { ...target, structuredOutput: "schema" as const, ratio: 1.25 };
    const input = helperInputTokens(original) + objectFormat(call, event).tokens;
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
      recorder,
    });
    return {
      result,
      call,
      bodies: fake.records.map((record) => record.body),
      calls: recorder.snapshot().calls,
    };
  }

  it.each([cut, { chunks: ["  \n"], finishReason: "stop" }])(
    "retries a cut or blank answer in one user message (%#)",
    async (first) => {
      const { result, call, bodies, calls } = await repair([first, good]);
      expect(result).toMatchObject({ ok: true, value: { opening: "At the harbour." } });
      expect(bodies).toHaveLength(2);
      expect(bodies[1]).toMatchObject({
        messages: [
          { role: "system", content: instructions },
          { role: "user", content: corrected },
        ],
        max_tokens: roomFor(call, [instructions, corrected], event),
        response_format: objectFormat(call, event).format,
        prompt_cache_key: target.cacheKey,
      });
      expect(calls.map(({ httpAttempts }) => httpAttempts)).toEqual([1, 1]);
    },
  );

  it("avoids a duplicate call when even the reminder would consume the reserve", async () => {
    const { result, bodies, call } = await repair([cut, good], 0);
    expect(roomFor(call, [instructions, corrected], event)).toBeNull();
    expect(bodies).toHaveLength(1);
    expect(result).toEqual({ ok: false, error: "memory_failed" });
  });

  it("never accepts a parseable draft from either truncated attempt", async () => {
    const { result, calls } = await repair([cut, cut, good]);
    expect(calls.map(({ finishReason }) => finishReason)).toEqual(["length", "length"]);
    expect(result).toEqual({ ok: false, error: "memory_failed" });
  });

  it("still shows a nonblank invalid answer to the model for correction", async () => {
    const { bodies } = await repair([{ chunks: ['{"opening":""}'] }, good]);
    expect(bodies[1]).toMatchObject({
      messages: [
        { role: "system", content: instructions },
        { role: "user", content: message },
        { role: "assistant", content: '{"opening":""}' },
        { role: "user", content: expect.stringContaining("complete valid JSON object") },
      ],
    });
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

  it("uses explicit capabilities before family defaults and leaves unknown routes on text", () => {
    const event = "memory.opening";
    expect(objectFormat(target, event).format).toBeUndefined();
    expect(objectFormat({ model: "gpt-oss-20b" }, event).format).toBeUndefined();
    expect(objectFormat({ model: "gpt-4o-realtime-preview" }, event).format).toBeUndefined();
    expect(
      objectFormat({ model: "gpt-5", structuredOutput: "text" }, event).format,
    ).toBeUndefined();
    expect(objectFormat({ model: "gpt-5", structuredOutput: "json" }, event).format).toEqual({
      type: "json_object",
    });
    expect(objectFormat({ ...target, structuredOutput: "schema" }, event).format?.type).toBe(
      "json_schema",
    );
    expect(objectFormat({ ...target, structuredOutput: "schema" }, "cast.sheet").format).toEqual({
      type: "json_object",
    });
  });

  it.each([
    ["memory.opening", MEMORY_LIMITS.openingReserve, 4096],
    ["memory.chapter", MEMORY_LIMITS.chapterReserve, 16384],
    ["cast.sheet", MEMORY_LIMITS.sheetReserve, 32768],
  ] as const)(
    "accounts for framing, schema, output limit and task reserve for %s",
    (event, reserve, cap) => {
      const call = { ...target, structuredOutput: "schema" as const };
      const input = helperInputTokens(texts) + objectFormat(call, event).tokens;
      expect(roomFor({ ...call, window: input + reserve - 1 }, texts, event)).toBeNull();
      expect(roomFor({ ...call, window: input + reserve }, texts, event)).toBe(reserve);
      expect(roomFor(call, texts, event)).toBe(cap);
      expect(roomFor({ ...call, maxOutput: 2048 }, texts, event)).toBe(2048);
    },
  );

  it("shares the refusal budget through an explicit format downgrade and a correction", async () => {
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

  it("stops a refused local call immediately when its caller leaves", async () => {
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

import { z } from "zod";
import type { UpstreamFetch } from "./catalog.ts";
import { readBounded } from "./lifetime.ts";
import type { Logger } from "./log.ts";
import { failureKind, parseBody } from "./upstream-policy.ts";
import { countHttpAttempt, sentLimit } from "./usage.ts";

type Body = Record<string, unknown>;
const fields = [
  "prompt_cache_key",
  "x-session-affinity",
  "thinking_budget",
  "stream_options",
  "response_format",
  "max_tokens",
] as const;
// The provider can require both a different parameter name and a lower limit.
type Field = (typeof fields)[number] | "outputLimit";
const unsupported =
  /\b(?:unsupported|not supported|does not support|unrecognized|unknown|unexpected|not permitted|extra inputs are not permitted)\b/i;
const namedField =
  /\b(prompt_cache_key|x-session-affinity|thinking_budget|stream_options|include_usage|response_format|max_completion_tokens|max_tokens)\b/i;
const validation = z.object({
  error: z
    .object({
      param: z.string().nullish(),
      message: z.string().optional(),
      code: z.union([z.string(), z.number()]).nullish().catch(undefined),
    })
    .optional(),
  detail: z
    .array(
      z.object({
        type: z.string(),
        loc: z.array(z.union([z.string(), z.number()])),
        msg: z.string().optional(),
        ctx: z.object({ le: z.number().optional() }).optional(),
      }),
    )
    .or(z.string())
    .optional()
    .catch(undefined),
});

/** Match only the request's top-level field, never an identically named
 * property inside messages or a user-supplied schema. */
function parameterName(
  param: string | null | undefined,
  loc: (string | number)[] | undefined,
  message: string,
) {
  const path = loc?.[0] === "body" || loc?.[0] === "header" ? loc.slice(1) : loc;
  const name =
    param?.trim().toLowerCase() ||
    path?.join(".").toLowerCase() ||
    namedField.exec(message)?.[1]?.toLowerCase();
  if (name === "include_usage" || name === "stream_options.include_usage") return "stream_options";
  if (
    name === "json_schema" ||
    name === "response_format.json_schema" ||
    name === "response_format.type"
  )
    return "response_format";
  return name;
}

type Adjustment = { field: Field; maximum?: number };

/** Batch only explicit FastAPI rejections of fields sent in that exact
 * location. Mixed errors keep the ordinary first-issue handling below. */
function forbiddenFields(
  issues: { type: string; loc: (string | number)[] }[],
  body: Body,
  headers: Headers,
): Adjustment[] | undefined {
  const changes: Adjustment[] = [];
  for (const { type, loc } of issues) {
    if (type !== "extra_forbidden" || loc.length !== 2) return;
    const field = fields.find((value) => value === loc[1]);
    if (!field || field === "max_tokens") return;
    if (field === "x-session-affinity") {
      if (loc[0] !== "header" || !headers.has(field)) return;
    } else if (loc[0] !== "body" || !Object.hasOwn(body, field)) return;
    changes.push({ field });
  }
  return changes;
}

/** Never treat a context error or an echoed
 * request mentioning a field as evidence that the endpoint lacks it. */
function adjustments(text: string, body: Body, headers: Headers): Adjustment[] | undefined {
  const json = parseBody(text);
  const kind = failureKind(undefined, json);
  if (kind !== undefined && kind !== "permanent") return;
  const parsed = validation.safeParse(json).data;
  // An unsupported parameter can be corrected without replaying the rejected request.
  if (kind === "permanent" && parsed?.error?.code !== "unsupported_parameter") return;
  const detail = parsed?.detail;
  if (!parsed?.error && Array.isArray(detail) && detail.length > 1) {
    const batch = forbiddenFields(detail, body, headers);
    if (batch) return batch;
  }
  const issue = Array.isArray(detail) ? detail[0] : undefined;
  const message =
    parsed?.error?.message ??
    (typeof detail === "string" ? detail : issue?.msg) ??
    (json === undefined ? text : "");
  const name = parameterName(parsed?.error?.param, issue?.loc, message);
  const field = fields.find((value) => value === name);
  if (field === "max_tokens" || name === "max_completion_tokens") {
    const sent = body.max_tokens ?? body.max_completion_tokens;
    if (typeof sent !== "number") return;
    const maximum =
      issue?.ctx?.le ?? Number(/(?:at most|less than or equal to)\s+(\d+)\b/i.exec(message)?.[1]);
    if (
      Number.isSafeInteger(maximum) &&
      maximum > 0 &&
      maximum < sent &&
      (issue?.type === "less_than_equal" || /completion tokens/i.test(message))
    ) {
      return [{ field: "outputLimit", maximum }];
    }
    // Preserve user limits even on a provider that changed the field name.
    if (!/\bmax_completion_tokens\b/i.test(message) || field !== "max_tokens") return;
  }
  if (!field || !(field === "x-session-affinity" ? headers.has(field) : Object.hasOwn(body, field)))
    return;
  if (
    parsed?.error?.code !== "unsupported_parameter" &&
    issue?.type !== "extra_forbidden" &&
    !unsupported.test(message)
  )
    return;
  return [{ field }];
}

function apply(body: Body, field: Field, maximum?: number) {
  if (field === "outputLimit") {
    const key = typeof body.max_tokens === "number" ? "max_tokens" : "max_completion_tokens";
    const sent = body[key];
    if (typeof sent === "number" && maximum !== undefined) body[key] = Math.min(maximum, sent);
    return;
  }
  if (field === "max_tokens") {
    if (typeof body.max_tokens !== "number") return;
    body.max_completion_tokens = body.max_tokens;
  }
  delete body[field];
}

/** Cache only model-level negotiation results, never request bodies, error
 * text or user IDs. Re-probe after a route may have changed. */
export function compatibility(ask: UpstreamFetch, log: Logger) {
  const learned = new Map<string, Map<Field, { until: number; maximum?: number }>>();
  function remember(model: string, field: Field, maximum?: number) {
    const modelFields = learned.get(model) ?? new Map();
    if (!modelFields.has(field)) {
      if (field === "prompt_cache_key") log.warn({ event: "upstream.cache_extensions_off" });
      if (field === "stream_options") log.warn({ event: "upstream.stream_usage_off" });
    }
    modelFields.set(field, {
      until: Date.now() + 15 * 60_000,
      ...(maximum === undefined ? {} : { maximum }),
    });
    learned.set(model, modelFields);
    if (learned.size > 512) {
      const first = learned.keys().next().value;
      if (first !== undefined) learned.delete(first);
    }
  }

  function transformRequestBody(body: Body) {
    sentLimit(body.max_tokens ?? body.max_completion_tokens);
    const model = body.model;
    if (typeof model !== "string") return body;
    const modelFields = learned.get(model);
    if (!modelFields) return body;
    const next = { ...body };
    for (const [field, rule] of modelFields) {
      if (rule.until <= Date.now()) modelFields.delete(field);
      else apply(next, field, rule.maximum);
    }
    sentLimit(next.max_tokens ?? next.max_completion_tokens);
    return next;
  }

  async function send(input: string | URL | Request, init?: RequestInit) {
    const post = (request?: RequestInit) => {
      request?.signal?.throwIfAborted();
      countHttpAttempt();
      return ask(input, request);
    };
    if (init?.method !== "POST" || typeof init.body !== "string") return post(init);
    const headers = new Headers(init.headers);
    let body: Body | undefined;
    // Normal calls never reparse the prompt. Header rejection is exceptional.
    if (
      headers.has("x-session-affinity") &&
      [...learned.values()].some((entry) => entry.has("x-session-affinity"))
    ) {
      body = z.looseObject({}).parse(JSON.parse(init.body));
      if (typeof body.model === "string" && learned.get(body.model)?.has("x-session-affinity"))
        headers.delete("x-session-affinity");
    }
    let response = await post({ ...init, headers });
    const changes = new Map<Field, number | undefined>();
    while (response.status === 400 || response.status === 422) {
      const stream = response.clone().body;
      if (!stream) break;
      const bytes = await readBounded(stream, 64 * 1024, init.signal ?? undefined).catch(
        () => undefined,
      );
      if (!bytes) break;
      body ??= z.looseObject({}).parse(JSON.parse(init.body));
      const batch = adjustments(new TextDecoder().decode(bytes), body, headers);
      if (!batch || batch.some(({ field }) => changes.has(field))) break;
      await response.body?.cancel().catch(() => {});
      for (const { field, maximum } of batch) {
        changes.set(field, maximum);
        if (field === "x-session-affinity") headers.delete(field);
        else apply(body, field, maximum);
      }
      sentLimit(body.max_tokens ?? body.max_completion_tokens);
      response = await post({ ...init, headers, body: JSON.stringify(body) });
    }
    if (response.ok && typeof body?.model === "string") {
      for (const [field, maximum] of changes) remember(body.model, field, maximum);
    }
    return response;
  }
  return { transformRequestBody, fetch: Object.assign(send, { preconnect: () => {} }) };
}

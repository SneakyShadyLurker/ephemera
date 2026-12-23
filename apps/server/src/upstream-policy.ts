import { isRecord, MAX_RETRY_AFTER_S } from "@ephemera/core";
import { z } from "zod";

const CLOUD_PROVIDER =
  /^(?:openai|anthropic|nano-?gpt|openrouter|codex|google|groq|together|fireworks|azure|bedrock|vertexai|xai)(?:[/:]|$)/i;
const CLOUD_MODEL = /^(?:gpt-(?!oss(?:-|:|$))|claude-|gemini-|grok-|o[134](?:-|$))/i;
const CLOUD_HOST =
  /(?:^|\.)(?:openai\.com|anthropic\.com|nano-gpt\.com|openrouter\.ai|googleapis\.com|groq\.com|together\.ai|fireworks\.ai|x\.ai)$/;
const LOOPBACK = /^(?:127\.\d+\.\d+\.\d+|\[::1\]|host\.docker\.internal)$/;
const PRIVATE_V4 = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)\d+(?:\.\d+){1,2}$/;

/** A local name may also be advertised over multicast DNS. */
export function localHostName(host: string): string {
  return host
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/\.local$/, "");
}

/** A proxy address alone says nothing about the destination of a model. */
export function localTarget(
  url: URL,
  model: string,
  localModels: readonly string[] = [],
  localHosts: readonly string[] = [],
): boolean {
  const hostname = url.hostname.replace(/\.$/, "");
  const host = localHostName(url.hostname);
  const knownHost = (name: string) => name === "localhost" || localHosts.includes(name);
  const name = model.trim().toLowerCase();
  const route = name.split("/").map((part) => part.trim());
  if (
    CLOUD_HOST.test(hostname) ||
    route.some((part) => CLOUD_PROVIDER.test(part) || CLOUD_MODEL.test(part))
  )
    return false;
  if (localModels.includes(model)) return true;
  const direct = knownHost(host) || LOOPBACK.test(host);
  const gateway =
    url.port === "8317" && (hostname.endsWith(".local") || /^[a-z0-9_-]+$/.test(hostname));
  if (!direct && !PRIVATE_V4.test(host) && !gateway) return false;
  if (route.length > 1 && route.every(Boolean) && knownHost(localHostName(route[0] ?? "")))
    return true;
  // CLIProxyAPI's native cloud names are unprefixed. Remote and unknown
  // routes, including unqualified models on this gateway, fail closed.
  return direct && url.port !== "8317";
}

/** The Authorization header of a configured key; none for a server that needs no key. */
export const bearer = (key: string | undefined): Record<string, string> =>
  key === undefined ? {} : { Authorization: `Bearer ${key}` };

/** The provider's retry-after-ms or Retry-After (seconds or a date), in whole seconds. */
export function retryAfter(headers: Record<string, string> | undefined): number | undefined {
  const ms = headers?.["retry-after-ms"];
  const after = headers?.["retry-after"];
  let seconds: number | undefined;
  if (ms !== undefined && Number.isFinite(Number(ms))) seconds = Number(ms) / 1_000;
  else if (after !== undefined) {
    const value = Number(after);
    seconds = Number.isNaN(value) ? (Date.parse(after) - Date.now()) / 1_000 : value;
  }
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return undefined;
  return Math.min(Math.ceil(seconds), MAX_RETRY_AFTER_S);
}

const detailSchema = z.object({
  code: z.union([z.string(), z.number()]).nullish().catch(undefined),
  type: z.string().nullish().catch(undefined),
  message: z.string().nullish().catch(undefined),
  retryable: z.boolean().optional().catch(undefined),
});

/** The codes providers name a failure with, by what it means; the first kind that matches wins. */
const FAILURE_CODES = {
  auth: [
    "401",
    "upstream_authentication_required",
    "auth_unavailable",
    "auth_not_found",
    "authentication_error",
    "invalid_api_key",
    "invalid_grant",
  ],
  quota: [
    "402",
    "insufficient_balance",
    "insufficient_quota",
    "daily_usd_limit_exceeded",
    "daily_rpd_limit_exceeded",
    "billing_hard_limit_reached",
  ],
  refusal: [
    "content_filter",
    "content-filter",
    "content_filtered",
    "content_policy_violation",
    "refusal",
    "safety",
    "safety_violation",
    "moderation_blocked",
  ],
  context: ["context_length_exceeded", "context_window_exceeded"],
  busy: [
    "429",
    "503",
    "rate_limit_exceeded",
    "rate_limit_error",
    "overloaded_error",
    "model_cooldown",
  ],
};
type FailureKind = keyof typeof FAILURE_CODES | "permanent";
const KINDS = Object.entries(FAILURE_CODES) as [keyof typeof FAILURE_CODES, string[]][];

/** Only explicit provider signals are classified. Never match generated prose. */
export function failureKind(status: number | undefined, payload: unknown): FailureKind | undefined {
  if (status === 401) return "auth";
  if (status === 402) return "quota";
  const detail = detailSchema.safeParse(errorOf(payload)).data;
  if (!detail) return undefined;
  const codes = [detail.code?.toString(), detail.type, detail.message?.split(":", 1)[0]].map(
    (code) => code?.toLowerCase() ?? "",
  );
  const [kind] = KINDS.find(([, names]) => names.some((name) => codes.includes(name))) ?? [];
  return kind ?? (detail.retryable === false ? "permanent" : undefined);
}

/** The error a provider's payload carries, or the payload itself. */
const errorOf = (payload: unknown) =>
  isRecord(payload) && "error" in payload ? payload.error : payload;

/** Whether a provider's payload says that the same request can never pass. */
export const notRetryable = (payload: unknown) =>
  detailSchema.safeParse(errorOf(payload)).data?.retryable === false;

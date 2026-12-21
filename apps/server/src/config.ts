import { fileURLToPath } from "node:url";
import { classTypeSchema, comfyuiWorkflowIdSchema, modelIdSchema } from "@ephemera/core";
import { z } from "zod";
import { BUILD_REVISION } from "./build.ts";
import { isRefusedNodeClass } from "./comfyui/allowlist.ts";
import { readCertificate } from "./persistence/certificate.ts";
import { localHostName } from "./upstream-policy.ts";

const originSchema = z
  .string()
  .refine((value) => URL.canParse(value) && new URL(value).origin === value, {
    message: "must be an exact origin such as https://ephemera.example",
  });

/** Parses a comma-separated environment list, trimming items and dropping blanks. */
const commaList = <T extends z.ZodType<string[], string[]>>(items: T) =>
  z
    .string()
    .default("")
    .transform((value) =>
      value
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item !== ""),
    )
    .pipe(items);

/** ComfyUI origins Settings may name: comma-separated, each an exact http or https origin. */
const comfyuiOriginsSchema = commaList(
  z.array(originSchema.refine((origin) => /^https?:/.test(origin), "must be http or https")),
);

/** ComfyUI node classes the operator adds to the allowlist: comma-separated, at most 200. */
const extraNodesSchema = commaList(z.array(classTypeSchema).max(200));

/** An optional variable; the empty value `.env.example` ships counts as unset. */
const optional = <T extends z.ZodType<string>>(schema: T) =>
  z.preprocess((value) => (value === "" ? undefined : value), schema.optional());

/** The loopback host the server binds unless `EPHEMERA_HOST` says otherwise. */
export const DEFAULT_HOST = "127.0.0.1";
/** The port the server listens on unless `EPHEMERA_PORT` says otherwise; Vite's dev proxy targets it. */
export const DEFAULT_PORT = 8790;

/**
 * The rules of the variables `./ephemera` asks for or makes, each as the
 * server reads it: `envSchema` is built from them, and setup checks a value
 * against the same rule before it keeps or writes it.
 */
export const envRules = {
  origin: originSchema,
  upstreamUrl: z.url({ protocol: /^https?$/ }),
  proxyKey: z.string().min(32),
  /** 32 random bytes as 64 hex characters. */
  dataKey: z.string().regex(/^[0-9a-fA-F]{64}$/),
  port: z.coerce.number().int().min(1).max(65_535),
};

/** Whether `value` passes a variable's rule. */
export const passesEnvRule = (rule: keyof typeof envRules, value: string | undefined): boolean =>
  envRules[rule].safeParse(value).success;

const envSchema = z.object({
  EPHEMERA_UPSTREAM_BASE_URL: envRules.upstreamUrl.transform((url) => url.replace(/\/+$/, "")),
  /** Empty or unset for a local server that needs no key. */
  EPHEMERA_UPSTREAM_API_KEY: optional(z.string()),
  /** Additional self-hosted routes, exact model IDs only. */
  EPHEMERA_LOCAL_MODELS: commaList(z.array(modelIdSchema).max(200)),
  /** Local inference hosts and their model route prefixes. */
  EPHEMERA_LOCAL_HOSTS: commaList(z.array(z.hostname().transform(localHostName)).max(200)),
  /**
   * The session cache extensions: body `prompt_cache_key` and header `x-session-affinity`.
   * An upstream that refuses them by name loses them by itself (upstream.ts); off sends them never.
   */
  EPHEMERA_UPSTREAM_SESSION_CACHE: optional(z.enum(["on", "off"])).transform(
    (value) => value !== "off",
  ),
  EPHEMERA_WARM_MODEL: optional(modelIdSchema),
  EPHEMERA_WARM_MODEL_CHAT_BUDGET: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().int().positive().optional(),
  ),
  EPHEMERA_PROXY_KEY: envRules.proxyKey,
  /** Atelier's key for the image card route only; unset closes that route to everyone but SWAG. */
  EPHEMERA_INTEGRATION_KEY: optional(z.string().min(32)),
  /** The master key every user's database is encrypted under. */
  EPHEMERA_DATA_KEY: envRules.dataKey.transform((hex) => Buffer.from(hex, "hex")),
  EPHEMERA_ORIGIN: envRules.origin,
  EPHEMERA_HOST: z.string().min(1).default(DEFAULT_HOST),
  EPHEMERA_PORT: envRules.port.default(DEFAULT_PORT),
  EPHEMERA_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(600_000),
  /**
   * How long a chat reply is held for a tab that lost its connection; 0 ends
   * it with the connection. Blank counts as unset: only a written 0 turns the
   * hold off.
   */
  EPHEMERA_REPLY_HOLD_S: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.coerce.number().int().min(0).max(3600).default(300),
  ),
  EPHEMERA_STATIC_DIR: z.string().min(1).optional(),
  /** The deployed commit, set by the image; unset in development and tests. */
  EPHEMERA_BUILD_REVISION: optional(z.string().regex(BUILD_REVISION)),
  /** The data directory, each user's encrypted database and portraits under `users/`; the repository's ignored data/ in development. */
  EPHEMERA_DATA_DIR: z
    .string()
    .min(1)
    .default(fileURLToPath(new URL("../../../data", import.meta.url))),
  /** Bearer token for the owner's ComfyUI (Atelier's private worker requires one). */
  COMFYUI_API_KEY: optional(z.string().regex(/^[\x21-\x7e]+$/)),
  /** A PEM CA certificate that ComfyUI's TLS certificate must chain to. */
  COMFYUI_CA_FILE: optional(z.string().min(1)),
  /** The only ComfyUI origins anyone may use; none turns portraits off for every user. */
  COMFYUI_ALLOWED_ORIGINS: comfyuiOriginsSchema,
  /** Only sam3 permits the private worker to see a whole Subject portrait for face detection. */
  EPHEMERA_SCENE_REFERENCE: optional(z.enum(["classic", "sam3"])),
  /** A directory of more workflow graphs, read once at startup beside the bundled ones. */
  EPHEMERA_WORKFLOWS_DIR: optional(z.string().min(1)),
  /** The workflow a new user starts with and a vanished choice falls back to; the core one when unset. */
  EPHEMERA_DEFAULT_WORKFLOW: optional(comfyuiWorkflowIdSchema),
  /** The reply model a new user's settings start with; none when unset, so the app asks. */
  EPHEMERA_DEFAULT_MODEL: optional(modelIdSchema),
  /** More node classes graphs may use, each kept in memory on the operator's word; never a save or preview node. */
  EPHEMERA_COMFYUI_EXTRA_NODES: extraNodesSchema,
  /** The bundled example character in every new user's library; off leaves new libraries empty. */
  EPHEMERA_STARTER_CHARACTER: optional(z.enum(["on", "off"])).transform((value) => value !== "off"),
});

/** Every server environment variable parsed by `loadConfig`. */
export const SERVER_ENV_KEYS = Object.keys(
  envSchema.shape,
) as readonly (keyof typeof envSchema.shape)[];

export interface AppConfig {
  upstreamBaseUrl: string;
  /** Sent as a bearer token; none for an upstream that needs no key. */
  upstreamApiKey: string | undefined;
  /** Whether a call's cache key reaches the upstream (upstream.ts). */
  upstreamSessionCache: boolean;
  localModels?: readonly string[];
  localHosts?: readonly string[];
  warmModel: string | undefined;
  warmModelChatBudget: number | undefined;
  proxyKey: string;
  /** Opens `POST /api/creator/card/from-image` only (boundary.ts); never equal to `proxyKey`. */
  integrationKey: string | undefined;
  origin: string;
  requestTimeoutMs: number;
  /** How long a chat reply stays in memory without a reader (held.ts); 0 holds none. */
  replyHoldMs: number;
  /** Sent to ComfyUI only, never stored or shown (PRINCIPLES.md 2). */
  comfyuiApiKey: string | undefined;
  /** The pinned CA's PEM text, read once at startup. */
  comfyuiCa: string | undefined;
  /** The only origins the ComfyUI client calls; empty means ComfyUI is off for everyone. */
  comfyuiAllowedOrigins: readonly string[];
  sceneReference: "classic" | "sam3";
  /** The build every response names (build.ts); none outside the image. */
  buildRevision: string | undefined;
}

interface ServerConfig extends AppConfig {
  host: string;
  port: number;
  staticDir: string | undefined;
  dataDir: string;
  /** Kept off AppConfig: only the instance registry and startup verification ever see it. */
  dataKey: Buffer;
  /** Read by the workflow registry index.ts builds; the app gets the registry, not these. */
  workflowsDir: string | undefined;
  defaultWorkflow: string | undefined;
  /** The reply model a new library's settings start with; a saved choice always wins. */
  defaultModel: string | undefined;
  /** The node classes index.ts adds to the allowlist. */
  extraNodes: readonly string[];
  /** Whether index.ts gives the instance registry the bundled starter character. */
  starterCharacter: boolean;
}

export class ConfigError extends Error {
  override name = "ConfigError";
  readonly variables: string[];
  /** `detail` says what is wrong without quoting a secret. */
  constructor(variables: string[], detail?: string) {
    super(
      `Invalid or missing environment variables: ${variables.join(", ")}${detail === undefined ? "" : ` (${detail})`}`,
    );
    this.variables = variables;
  }
}

/**
 * Reads the environment. Errors name variables only, never their values; a
 * refused node class, which is no secret, is named so the operator can remove it.
 */
export function loadConfig(env: Record<string, string | undefined>): ServerConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError([...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))]);
  }
  const e = parsed.data;
  if (e.EPHEMERA_WARM_MODEL_CHAT_BUDGET !== undefined && e.EPHEMERA_WARM_MODEL === undefined) {
    throw new ConfigError(["EPHEMERA_WARM_MODEL_CHAT_BUDGET", "EPHEMERA_WARM_MODEL"]);
  }
  const comfyuiCa =
    e.COMFYUI_CA_FILE === undefined ? undefined : readCertificate(e.COMFYUI_CA_FILE);
  if (e.COMFYUI_CA_FILE !== undefined && comfyuiCa === undefined) {
    throw new ConfigError(["COMFYUI_CA_FILE"]);
  }
  // A shared value would give the integration the SWAG key's reach.
  if (e.EPHEMERA_INTEGRATION_KEY === e.EPHEMERA_PROXY_KEY) {
    throw new ConfigError(["EPHEMERA_INTEGRATION_KEY"]);
  }
  const refused = e.EPHEMERA_COMFYUI_EXTRA_NODES.find(isRefusedNodeClass);
  if (refused !== undefined) {
    throw new ConfigError(
      ["EPHEMERA_COMFYUI_EXTRA_NODES"],
      `${refused} writes files or shows output and is always refused`,
    );
  }
  return {
    upstreamBaseUrl: e.EPHEMERA_UPSTREAM_BASE_URL,
    upstreamApiKey: e.EPHEMERA_UPSTREAM_API_KEY,
    upstreamSessionCache: e.EPHEMERA_UPSTREAM_SESSION_CACHE,
    localModels: e.EPHEMERA_LOCAL_MODELS,
    localHosts: e.EPHEMERA_LOCAL_HOSTS,
    warmModel: e.EPHEMERA_WARM_MODEL,
    warmModelChatBudget: e.EPHEMERA_WARM_MODEL_CHAT_BUDGET,
    proxyKey: e.EPHEMERA_PROXY_KEY,
    integrationKey: e.EPHEMERA_INTEGRATION_KEY,
    origin: e.EPHEMERA_ORIGIN,
    requestTimeoutMs: e.EPHEMERA_REQUEST_TIMEOUT_MS,
    replyHoldMs: e.EPHEMERA_REPLY_HOLD_S * 1000,
    comfyuiApiKey: e.COMFYUI_API_KEY,
    comfyuiCa,
    comfyuiAllowedOrigins: e.COMFYUI_ALLOWED_ORIGINS,
    sceneReference: e.EPHEMERA_SCENE_REFERENCE ?? "classic",
    buildRevision: e.EPHEMERA_BUILD_REVISION,
    host: e.EPHEMERA_HOST,
    port: e.EPHEMERA_PORT,
    staticDir: e.EPHEMERA_STATIC_DIR,
    dataDir: e.EPHEMERA_DATA_DIR,
    dataKey: e.EPHEMERA_DATA_KEY,
    workflowsDir: e.EPHEMERA_WORKFLOWS_DIR,
    defaultWorkflow: e.EPHEMERA_DEFAULT_WORKFLOW,
    defaultModel: e.EPHEMERA_DEFAULT_MODEL,
    extraNodes: e.EPHEMERA_COMFYUI_EXTRA_NODES,
    starterCharacter: e.EPHEMERA_STARTER_CHARACTER,
  };
}

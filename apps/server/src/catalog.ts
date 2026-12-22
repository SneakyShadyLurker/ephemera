import { type ModelInfo, modelsFromCatalog } from "@ephemera/core";
import type { AppConfig } from "./config.ts";
import { readBoundedJson, untilAborted, within } from "./lifetime.ts";
import { errorClass, type Logger } from "./log.ts";
import { retryAfter } from "./upstream-policy.ts";

/** Below Bun's 10 s idle timeout, which would otherwise cut the request first; both requests share it. */
const CATALOG_TIMEOUT_MS = 8_000;
/** How long the chat route reuses the last catalog before asking again. */
const CATALOG_TTL_MS = 60_000;
/** Far past any real catalog; larger is refused unread. */
const MAX_CATALOG_BYTES = 8 * 1024 * 1024;

export type UpstreamFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

type CatalogResult =
  | { ok: true; models: ModelInfo[] }
  | { ok: false; error: "upstream_unavailable" | "upstream_invalid" };

/**
 * The upstream's model catalog, read by `modelsFromCatalog` whatever shape the
 * provider answers. The first query asks for the richest list providers
 * offer: `client_version` selects a catalog with each model's window and
 * reasoning levels (its empty value keeps every level), `detailed=true` adds
 * windows and capabilities where a provider supports it; others ignore both
 * or refuse them, and the plain list answers. Model metadata, never chat
 * content, so the last good catalog may be reused.
 */
export function createCatalog(config: AppConfig, fetch: UpstreamFetch, log: Logger) {
  /** `rich` when the catalog came from the rich query; a plain list never replaces such a one. */
  let cached: { models: ModelInfo[]; at: number; rich: boolean } | undefined;
  let refreshing: Promise<CatalogResult> | undefined;
  let retryAt = 0;
  const headers: Record<string, string> =
    config.upstreamApiKey === undefined ? {} : { Authorization: `Bearer ${config.upstreamApiKey}` };
  const servedRich = () => cached?.rich === true;

  /** One model list request; `refused` when a plain list may still answer. */
  async function ask(
    url: string,
    signal: AbortSignal,
    bounded: AbortSignal,
  ): Promise<CatalogResult & { refused?: boolean }> {
    try {
      const response = await fetch(url, {
        headers,
        signal: bounded,
        // The configured upstream and nothing else: a redirect is a failure (PRINCIPLES.md 2).
        redirect: "manual",
      });
      const { ok, status } = response;
      if (!ok) {
        await response.body?.cancel().catch(() => {});
        log.warn({ event: "upstream.models", status });
        const refused = [400, 404, 405, 422].includes(status);
        const wait = retryAfter(Object.fromEntries(response.headers)) ?? 5;
        if (!signal.aborted && !refused) retryAt = Math.max(retryAt, Date.now() + wait * 1_000);
        return { ok: false, error: "upstream_unavailable", refused };
      }
      const body = await readBoundedJson(response, MAX_CATALOG_BYTES);
      const models = modelsFromCatalog(body.ok ? body.json : undefined);
      if (models !== undefined) return { ok: true, models };
      log.warn({ event: "upstream.models", errorClass: "InvalidModelCatalog" });
      return { ok: false, error: "upstream_invalid", refused: true };
    } catch (error) {
      // No answer, or a body that stopped arriving, is the upstream failing, not an invalid
      // catalog. A caller that left is no sign of its health.
      if (!signal.aborted) log.warn({ event: "upstream.models", errorClass: errorClass(error) });
      return { ok: false, error: "upstream_unavailable" };
    }
  }

  /**
   * The rich catalog, else, when the upstream refuses the query shape or
   * answers something else, the plain `/models` list, both within one budget.
   * Once a rich catalog was served, a failed rich query keeps it instead of
   * asking for the plain list, whose windows are all unknown.
   */
  async function refresh(signal: AbortSignal): Promise<CatalogResult> {
    const bounded = within(signal, CATALOG_TIMEOUT_MS);
    const base = `${config.upstreamBaseUrl}/models`;
    const rich = await ask(`${base}?client_version=&detailed=true`, signal, bounded);
    if (rich.ok) cached = { models: rich.models, at: Date.now(), rich: true };
    if (rich.ok || !rich.refused || servedRich()) return rich;
    const plain = await ask(base, signal, bounded);
    // Checked again: another load's rich catalog may have arrived during this query.
    if (plain.ok && !servedRich()) cached = { models: plain.models, at: Date.now(), rich: false };
    return plain;
  }

  /** Draft previews and explicit refreshes share the upstream's cooldown. */
  async function load(signal: AbortSignal): Promise<CatalogResult> {
    if (Date.now() < retryAt) return { ok: false, error: "upstream_unavailable" };
    const result = await refresh(signal);
    if (!result.ok && !signal.aborted) retryAt = Math.max(retryAt, Date.now() + 5_000);
    return result;
  }

  return {
    /** A fresh catalog, for the model list. */
    load,
    /**
     * The catalog for a generation: reused while recent, and the last good one
     * while the upstream cannot answer; undefined when there never was one.
     * Requests arriving together share one refresh, which no single request's
     * disconnect cancels (only its own timeout ends it); a request that ends
     * stops waiting for it at once.
     */
    async current(signal: AbortSignal): Promise<ModelInfo[] | undefined> {
      if (cached !== undefined && Date.now() - cached.at < CATALOG_TTL_MS) return cached.models;
      refreshing ??= load(new AbortController().signal).finally(() => {
        refreshing = undefined;
      });
      const result = await untilAborted(refreshing, signal);
      return result?.ok ? result.models : cached?.models;
    },
  };
}

export type Catalog = ReturnType<typeof createCatalog>;

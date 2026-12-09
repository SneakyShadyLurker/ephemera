import { noop, QueryClient, type QueryExecuteOptions, type QueryKey } from "@tanstack/react-query";
import { identity } from "../signin/identity.ts";
import { retryable, signIn } from "../signin/signin.ts";

/**
 * The tab's one query cache: server data for characters, personas, presets and
 * settings, in memory only (no persister is installed; PRINCIPLES.md 1).
 * A signed-out request is never retried; it loads again once the session is back.
 */
export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: (count, error) => retryable(error) && count < 3 } },
});

// Another user's session: nothing cached for this one survives until the reload.
identity.onChanged(() => queryClient.clear());

signIn.onRenewed(async () => {
  await queryClient.refetchQueries({ predicate: (query) => query.state.status === "error" });
});

type RouteQuery<T = unknown, K extends QueryKey = QueryKey> = QueryExecuteOptions<
  T,
  Error,
  T,
  T,
  K
>;

/** Loads a fresh entity in a sheet route loader; failures let the sheet render its own error state. */
export function loadFresh<T, K extends QueryKey>(
  client: QueryClient,
  options: RouteQuery<T, K>,
): Promise<T | undefined> {
  return client.query({ ...options, staleTime: 0 }).catch(() => undefined);
}

/** Loads a list route without retrying so navigation never stalls; the screen shows errors and retries. */
export function loadList<T, K extends QueryKey>(
  client: QueryClient,
  options: RouteQuery<T, K>,
): Promise<T | undefined> {
  return client.query({ ...options, staleTime: "static", retry: false }).catch(() => undefined);
}

/** Kicks off non-blocking queries in a route loader and swallows rejections. */
export function prefetchQueries<
  T1,
  K1 extends QueryKey,
  T2 = never,
  K2 extends QueryKey = QueryKey,
  T3 = never,
  K3 extends QueryKey = QueryKey,
>(
  client: QueryClient,
  ...queries:
    | [RouteQuery<T1, K1>]
    | [RouteQuery<T1, K1>, RouteQuery<T2, K2>]
    | [RouteQuery<T1, K1>, RouteQuery<T2, K2>, RouteQuery<T3, K3>]
): void {
  for (const options of queries) void client.query(options as RouteQuery<T1, K1>).catch(noop);
}

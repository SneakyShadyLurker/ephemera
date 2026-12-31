import { afterEach, expect, it, vi } from "vitest";
import { api, apiFetch } from "./api.ts";
import { queryClient } from "./app/query.ts";
import { IdentityChanged, identity } from "./signin/identity.ts";
import { SignedOut, signIn } from "./signin/signin.ts";

const json = (status: number, body: unknown) => Response.json(body, { status });
/** The sign-in redirect as the browser reports it under `redirect: "manual"`. */
const signInRedirect = () => {
  const response = new Response(null);
  const reported = { type: "opaqueredirect", status: 0, ok: false };
  for (const [name, value] of Object.entries(reported))
    Object.defineProperty(response, name, { value });
  return response;
};
const phase = () => signIn.store.getState().phase;

/** A page the server named `user` on, whose requests `answer` answers. */
function page(user: string, answer: () => Response | Promise<Response>) {
  const body = { hidden: false };
  const reload = vi.fn();
  const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => answer());
  vi.stubGlobal("document", { documentElement: { dataset: { user } }, body });
  vi.stubGlobal("window", { location: { reload } });
  vi.stubGlobal("fetch", fetch);
  identity.reset();
  return { body, reload, fetch };
}

afterEach(() => {
  vi.unstubAllGlobals();
  signIn.reset();
  identity.reset();
  queryClient.clear();
});

it("binds every request to the page's user and never follows a redirect", async () => {
  const { fetch } = page("alice", () => json(200, {}));
  await apiFetch("/api/characters/import", { method: "POST", headers: { Accept: "x" } });
  await api.settings.$get();
  for (const [, init] of fetch.mock.calls) {
    expect(new Headers(init?.headers).get("X-Ephemera-User")).toBe("alice");
    expect(init?.redirect).toBe("manual");
  }
  expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("Accept")).toBe("x");
});

it("signs the tab out on the redirect, and back in only on an answer of Ephemera's", async () => {
  page("alice", signInRedirect);
  await expect(api.settings.$get()).rejects.toBeInstanceOf(SignedOut);
  expect(phase()).toBe("expired");
  // The proxy's own error page says nothing about the session.
  page("alice", () => new Response("<html>502</html>", { status: 502 }));
  await apiFetch("/api/settings");
  await Promise.resolve();
  expect(phase()).toBe("expired");
  page("alice", () => json(404, { error: "not_found" }));
  await apiFetch("/api/characters/x");
  await vi.waitFor(() => expect(phase()).toBe("renewed"));
});

it("drops everything and reloads once when the session is another user's", async () => {
  const { fetch, reload, body } = page("alice", () => json(412, { error: "identity_mismatch" }));
  queryClient.setQueryData(["settings"], { theme: "dark" });
  const requests = [apiFetch("/api/settings"), apiFetch("/api/characters")];
  for (const request of requests) await expect(request).rejects.toBeInstanceOf(IdentityChanged);
  expect(reload).toHaveBeenCalledOnce();
  expect(body.hidden).toBe(true);
  expect(queryClient.getQueryCache().getAll()).toEqual([]);
  // Nothing of this user's is sent any more.
  await expect(apiFetch("/api/settings")).rejects.toBeInstanceOf(IdentityChanged);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("hands any other refusal to its caller", async () => {
  for (const [status, error] of [
    [412, "other"],
    [403, "forbidden"],
    [502, "upstream_unavailable"],
  ] as const) {
    const { reload } = page("alice", () => json(status, { error }));
    expect((await apiFetch("/api/settings")).status).toBe(status);
    expect(reload).not.toHaveBeenCalled();
  }
  expect(phase()).toBe("active");
});

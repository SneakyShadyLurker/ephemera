/**
 * Mock ComfyUI for e2e tests: the server tests' fake (both modes, with its
 * recorded queue, history and lease state) behind a real HTTP and WebSocket
 * port, in memory only. Each test makes a scope of its own under
 * `/__scopes/<id>` and saves `http://127.0.0.1:<port>/c/<id>` as the address,
 * so serial groups running side by side never share one. A scope's run sends
 * as many portraits as the graph's batch (four, or a scene's one) whose
 * marks follow from the image prompt's mark (e2e/support/creator-fixtures.ts);
 * it can be told to fail or to stall, or to paint ones that differ in their
 * pixels.
 */

import type { ComfySocket } from "../../apps/server/src/comfyui/socket.ts";
import { fakeComfyui } from "../../apps/server/test/fake-comfyui.ts";
import { CREATOR_ART } from "../../packages/core/src/creator/limits.ts";
import { baseOf, mark, noisyPortraitPng, portraitPng } from "./creator-fixtures.ts";
import { COMFYUI_PORT, SERIAL_COMFYUI_PORT } from "./env.ts";

export interface ScopeOptions {
  mode?: "plain" | "private";
  /** The run fails inside ComfyUI after it started. */
  fail?: boolean;
  /** The run samples until it is interrupted or its lease released. */
  stall?: boolean;
  /** `fail`, `stall` and `hold` begin once this many pictures were painted: none without it. */
  after?: number;
  /** A submitted prompt waits, unanswered, until the scope is released (a plain instance's only). */
  hold?: boolean;
  /** Each portrait's top rows are random pixels, so the four differ and each is unique to its run. */
  distinct?: true;
  /** Actual incompressible PNGs above 4MiB, within the image and batch caps. */
  large?: boolean;
  dropSocket?: boolean;
  silent?: boolean;
  /**
   * A stock ComfyUI's `/object_info`, such as a workflow fixture's
   * `object_info.json`: its classes, `output_node` flags and model files are
   * what the scope serves, so a workflow imported from that fixture reads Ready.
   */
  objectInfo?: Record<string, unknown>;
}

/** What a scope's fake recorded, as counts: nothing of a prompt's text leaves the mock. */
export interface ScopeState {
  /** No queued or running prompt, no history entry, no lease. */
  clean: boolean;
  pending: number;
  running: boolean;
  history: number;
  leases: number;
  released: number;
  interrupted: number;
  /** Job inputs uploaded under a lease, as a reference graph's image: the private worker's only. */
  uploads: number;
  prompts: number;
  /** Submitted graphs holding the `contains` text. */
  containing: number;
}

interface Scope {
  fake: Fake;
  /** Settles once a prompt may go in; null when none waits any more. */
  gate: () => Promise<void> | null;
  release: () => void;
}

type Fake = ReturnType<typeof fakeComfyui>;
const scopes = new Map<string, Scope>();

/** The submitted graph's `batch_size`: four for card art, one for a scene picture. */
function batchSize(graph: unknown): number {
  const nodes = typeof graph === "object" && graph !== null ? Object.values(graph) : [];
  for (const node of nodes) {
    const inputs: unknown =
      typeof node === "object" && node !== null ? Reflect.get(node, "inputs") : undefined;
    const size: unknown =
      typeof inputs === "object" && inputs !== null ? Reflect.get(inputs, "batch_size") : undefined;
    if (typeof size === "number") return size;
  }
  return CREATOR_ART.count;
}

/** The graph's batch of portraits marked from the image prompt in it; `distinct`: noisy ones. */
function portraits(graph: unknown, distinct: boolean, large: boolean, index: number): Uint8Array[] {
  const base = baseOf(JSON.stringify(graph), "prompt") ?? "unmarked";
  const paint = distinct ? noisyPortraitPng : portraitPng;
  // H3 paints one picture per job, including scenes without an EmptyImage.
  const h3 = JSON.stringify(graph).includes('"class_type":"MiniMaxH3ImageConditioning"');
  return Array.from({ length: h3 ? 1 : batchSize(graph) }, (_, i) =>
    large
      ? noisyPortraitPng(mark(base, `img${h3 ? index : i}`), CREATOR_ART.height)
      : paint(mark(base, `img${h3 ? index : i}`)),
  );
}

function scopeState(fake: Fake, contains: string): ScopeState {
  const { state } = fake;
  return {
    clean: fake.clean(),
    pending: state.pending.length,
    running: state.running !== undefined,
    history: state.history.size,
    leases: state.leases.size,
    released: state.released.length,
    interrupted: state.interrupted.length,
    uploads: state.uploads.length,
    prompts: state.prompts.size,
    containing:
      contains === ""
        ? 0
        : [...state.prompts.values()].filter((graph) => JSON.stringify(graph).includes(contains))
            .length,
  };
}

/**
 * One WebSocket between the app and a scope's fake. The fake's socket is
 * made, and registered, before the upgrade is answered, so a prompt the app
 * submits once it is open finds its client; frames it sends before the
 * server side opens wait in `early`.
 */
interface Bridge {
  socket: ComfySocket;
  early: (string | ArrayBuffer)[];
  send?: (frame: string | ArrayBuffer) => void;
  close?: () => void;
}

function bridge(fake: Fake, url: string, authorization: string | null): Bridge {
  const headers: Record<string, string> =
    authorization === null ? {} : { Authorization: authorization };
  const link: Bridge = { socket: fake.socket(url, { headers }), early: [] };
  link.socket.addEventListener("message", ({ data }) => {
    if (typeof data !== "string" && !(data instanceof ArrayBuffer)) return;
    if (link.send === undefined) link.early.push(data);
    else link.send(data);
  });
  link.socket.addEventListener("close", () => link.close?.());
  link.socket.addEventListener("error", () => link.close?.());
  return link;
}

const port = process.argv[2] === "serial" ? SERIAL_COMFYUI_PORT : COMFYUI_PORT;

Bun.serve({
  hostname: "127.0.0.1",
  port,
  idleTimeout: 0,
  async fetch(request, server) {
    const url = new URL(request.url);
    const control = /^\/__scopes\/([\w-]+)$/.exec(url.pathname)?.[1];
    if (control !== undefined) {
      if (request.method === "PUT") {
        const options = (await request.json()) as ScopeOptions;
        let picture = 0;
        const due = () => picture >= (options.after ?? 0);
        const released = Promise.withResolvers<void>();
        let held = options.hold === true;
        const fake = fakeComfyui({
          installedWorkflow: "h3-image",
          mode: options.mode ?? "plain",
          dropSocket: options.dropSocket === true,
          silent: options.silent === true,
          // Read as each prompt runs, so they can begin part way through a batch.
          get executionError() {
            return options.fail === true && due();
          },
          get hang() {
            return options.stall === true && due();
          },
          images: (graph) =>
            portraits(
              graph,
              options.distinct === true,
              options.large === true,
              picture++ % CREATOR_ART.count,
            ),
          ...(options.objectInfo === undefined ? {} : { objectInfo: options.objectInfo }),
        });
        scopes.set(control, {
          fake,
          gate: () => (held && due() ? released.promise : null),
          release: () => {
            held = false;
            released.resolve();
          },
        });
        return new Response(null, { status: 204 });
      }
      if (request.method === "DELETE") {
        scopes.delete(control);
        return new Response(null, { status: 204 });
      }
      const found = scopes.get(control);
      if (found === undefined) return new Response(null, { status: 404 });
      if (request.method === "POST") {
        found.release();
        return new Response(null, { status: 204 });
      }
      return Response.json(scopeState(found.fake, url.searchParams.get("contains") ?? ""));
    }
    const [, scope, path] = /^\/c\/([\w-]+)(\/.*)$/.exec(url.pathname) ?? [];
    const found = scope === undefined ? undefined : scopes.get(scope);
    if (path === undefined || found === undefined) {
      return new Response("not found", { status: 404 });
    }
    const { fake } = found;
    // The fake sees ComfyUI's own paths, as the client would send them to a real instance.
    const forwarded = `http://comfyui.mock${path}${url.search}`;
    if (path === "/ws") {
      const link = bridge(fake, forwarded, request.headers.get("Authorization"));
      // The fake registers its client on a timer; the app may submit as soon as it is open.
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (server.upgrade(request, { data: link })) return;
      link.socket.close();
      return new Response("upgrade failed", { status: 400 });
    }
    const body = request.method === "GET" ? null : await request.arrayBuffer();
    if (path === "/prompt" && request.method === "POST") await found.gate();
    return fake.fetch(
      new Request(forwarded, { method: request.method, headers: request.headers, body }),
    );
  },
  websocket: {
    data: {} as Bridge,
    open(ws) {
      ws.data.send = (frame) => ws.send(frame);
      ws.data.close = () => ws.close();
      for (const frame of ws.data.early.splice(0)) ws.send(frame);
    },
    message() {},
    close(ws) {
      ws.data.socket.close();
    },
  },
});

import { type ArtStreamEvent, parseJson } from "@ephemera/core";
import { z } from "zod";
import type { WorkflowGraph } from "./workflow.ts";

export type ComfyuiProgress = Extract<ArtStreamEvent, { type: "progress" }>;

const messageSchema = z.object({
  type: z.string(),
  data: z.object({
    prompt_id: z.string(),
    node: z.string().nullable().optional(),
    value: z.int().min(0).optional(),
    max: z.int().min(0).optional(),
    /** A native snapshot repeats every active and finished node, not just the current one. */
    nodes: z
      .record(
        z.string(),
        z.object({
          prompt_id: z.string(),
          node_id: z.string(),
          state: z.enum(["pending", "running", "finished", "error"]),
          value: z.number().nonnegative(),
          max: z.number().positive(),
        }),
      )
      .optional(),
  }),
});

/** What one text frame says: progress not said before, and how the prompt ended once it did. */
interface FrameNews {
  events: ComfyuiProgress[];
  end?: "success" | "failed";
}

/**
 * Follows one prompt from its queued word on. A step already said, one behind
 * it and other prompts' frames give no event.
 */
export function trackProgress(run: {
  promptId: string;
  graph: WorkflowGraph;
  output: string;
  count: number;
}) {
  const { promptId, graph, output, count } = run;
  let last: ComfyuiProgress = { type: "progress", phase: "queued", value: 0, max: 1 };
  /** The node that runs now, as the socket last said. */
  let node: string | undefined;
  const reached = new Map<string, number>();

  const phaseOf = (id: string): ComfyuiProgress["phase"] | undefined => {
    const classType = graph[id]?.class_type;
    if (classType === undefined) return undefined;
    if (id === output) return "sending";
    if (classType.includes("VAEDecode")) return "decoding";
    return classType.includes("Sampler") ? "running" : "loading";
  };
  const say = (phase: ComfyuiProgress["phase"], value: number, max: number): ComfyuiProgress[] => {
    if (last.phase === phase && last.value === value && last.max === max) return [];
    last = { type: "progress", phase, value, max };
    return [last];
  };
  const step = (id: string, value: number, max: number): ComfyuiProgress[] => {
    const phase = phaseOf(id);
    const key = `${id}:${max}`;
    if (phase === undefined || max <= 0 || value > max || value <= (reached.get(key) ?? -1))
      return [];
    // A node that only hands the picture on once sampling began, such as a resize before the
    // save, is not ComfyUI getting ready again.
    if (phase === "loading" && last.phase !== "queued" && last.phase !== "loading") return [];
    reached.set(key, value);
    return say(phase, value, max);
  };
  /** The prompt left the queue: ComfyUI loads what the sampler needs before its first step. */
  const started = () => (last.phase === "queued" ? say("loading", 0, 1) : []);
  /** The save node has the pictures. */
  const sending = () => step(output, 0, count);

  function read(text: string): FrameNews {
    const message = messageSchema.safeParse(parseJson(text));
    if (!message.success || message.data.data.prompt_id !== promptId) return { events: [] };
    const { type, data } = message.data;
    switch (type) {
      case "execution_error":
      case "execution_interrupted":
        return { events: [], end: "failed" };
      case "execution_success":
        return { events: [], end: "success" };
      case "execution_start":
        return { events: started() };
      case "executing": {
        if (data.node === null) return { events: [], end: "success" };
        const events = started();
        if (data.node === undefined || data.node === node) return { events };
        node = data.node;
        if (node === output) events.push(...sending());
        else if (phaseOf(node) === "decoding") events.push(...step(node, 0, count));
        return { events };
      }
      case "progress": {
        const { node: at = node, value, max } = data;
        if (typeof at !== "string" || (node !== undefined && at !== node)) return { events: [] };
        return { events: value === undefined || max === undefined ? [] : step(at, value, max) };
      }
      case "progress_state":
        return {
          events: Object.entries(data.nodes ?? {}).flatMap(([id, state]) => {
            const { value, max } = state;
            if (state.prompt_id !== promptId || state.node_id !== id) return [];
            if (state.state !== "running" && state.state !== "finished") return [];
            // Public progress uses integers; native progress may use fractional units.
            return Number.isSafeInteger(value) && Number.isSafeInteger(max)
              ? step(id, value, max)
              : step(id, Math.floor((value / max) * 1_000), 1_000);
          }),
        };
      default:
        return { events: [] };
    }
  }

  return {
    queued: last,
    started,
    sending,
    read,
    /** Whether the save node runs, so a binary frame is a picture and no preview. */
    saving: () => node === output,
    /** The socket is gone, and with it the word on which node runs. */
    disconnected: () => {
      node = undefined;
    },
  };
}
export type ProgressTracker = ReturnType<typeof trackProgress>;

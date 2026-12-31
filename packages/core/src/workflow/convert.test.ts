import { describe, expect, it } from "vitest";
import {
  loadWorkflowFixture,
  loadWorkflowFixtures,
  type WorkflowFixture,
  withoutMeta,
} from "../../test-fixtures/workflows.ts";
import { type ConvertRefusalCode, type ConvertResult, convertWorkflow } from "./convert.ts";
import { WORKFLOW_LIMITS, type WorkflowGraph } from "./graph.ts";
import { type NodeMetaMap, nodeMetaFrom, objectInfoSchema } from "./meta.ts";

interface UiFile {
  nodes: UiNodeFile[];
  links: unknown[];
  definitions?: { subgraphs: { nodes: UiNodeFile[] }[] };
}
interface UiNodeFile {
  id: number;
  type: string;
  mode?: number;
  inputs?: { name: string; type?: string; link: number | null }[];
  widgets_values?: unknown;
  widgets_values_named?: Record<string, unknown> | null;
  [key: string]: unknown;
}

const metaOf = (objectInfo: unknown): NodeMetaMap =>
  nodeMetaFrom(objectInfoSchema.parse(objectInfo));
const metaNamed = (name: string) => metaOf(loadWorkflowFixture(name).objectInfo);

/** A fixture's UI file, cloned for a test to edit. */
const uiOf = (name: string) => structuredClone(loadWorkflowFixture(name).ui) as UiFile;

const nodeIn = (file: UiFile, id: number): UiNodeFile => {
  const node = file.nodes.find((candidate) => candidate.id === id);
  if (node === undefined) throw new Error(`no node ${id}`);
  return node;
};

/** Without the named values, so the positional `widgets_values` are read. */
const positionalOnly = (file: UiFile): UiFile => {
  for (const { nodes } of [file, ...(file.definitions?.subgraphs ?? [])]) {
    for (const node of nodes) delete node.widgets_values_named;
  }
  return file;
};

const graphOf = (result: ConvertResult): WorkflowGraph => {
  if (!result.ok) throw new Error(`refused ${result.refusal.error}`);
  return result.graph;
};

/** `count` instances of a definition holding `inner`; its own id among them nests it in itself. */
const DEFINITION = "0f0f0f0f-0000-4000-8000-000000000001";
const instanced = (count: number, inner: string[]) => ({
  version: 0.4,
  nodes: Array.from({ length: count }, (_, index) => ({ id: index + 1, type: DEFINITION })),
  links: [],
  definitions: {
    subgraphs: [
      {
        id: DEFINITION,
        version: 1,
        nodes: inner.map((type, index) => ({
          id: index + 1,
          type,
          widgets_values: ["sdxl-base.safetensors"],
        })),
        links: [],
      },
    ],
  },
});

describe("convertWorkflow", () => {
  it.each(
    loadWorkflowFixtures().map((fixture): [string, WorkflowFixture] => [fixture.name, fixture]),
  )("converts %s to its API export, from named and from positional values", (_, fixture) => {
    const meta = metaOf(fixture.objectInfo);
    for (const file of [fixture.ui, positionalOnly(structuredClone(fixture.ui) as UiFile)]) {
      const result = convertWorkflow(file, meta);
      expect(graphOf(result)).toEqual(withoutMeta(fixture.api));
      expect(result).toMatchObject({ skipped: [] });
    }
  });

  it("passes each output of a bypassed node the input at its own slot", () => {
    const file = uiOf("sdxl-basic");
    const links = file.links as [number, number, number, number, number, string][];
    for (const link of links) {
      if (link[0] === 4) [link[3], link[4]] = [9, 0];
      if (link[0] === 5) [link[3], link[4]] = [9, 1];
    }
    links.push([11, 9, 0, 5, 1, "CONDITIONING"], [12, 9, 1, 5, 2, "CONDITIONING"]);
    file.nodes.push({
      id: 9,
      type: "ControlNetApplyAdvanced",
      mode: 4,
      inputs: [
        { name: "positive", type: "CONDITIONING", link: 4 },
        { name: "negative", type: "CONDITIONING", link: 5 },
      ],
      outputs: [
        { name: "positive", type: "CONDITIONING", links: [11] },
        { name: "negative", type: "CONDITIONING", links: [12] },
      ],
    });
    for (const input of nodeIn(file, 5).inputs ?? []) {
      if (input.name === "positive") input.link = 11;
      if (input.name === "negative") input.link = 12;
    }
    expect(graphOf(convertWorkflow(file, metaNamed("sdxl-basic")))["5"]?.inputs).toMatchObject({
      positive: ["2", 0],
      negative: ["3", 0],
    });
  });

  it("skips the controls the frontend saves between positional values, and reports a surplus", () => {
    const meta = metaOf({
      CustomSampler: {
        input: {
          required: {
            seed: ["INT", {}],
            mode: [["a", "b"], { control_after_generate: true }],
            tags: [["x", "y"], { multi_select: true, control_after_generate: true }],
            cfg: ["FLOAT", {}],
          },
        },
      },
    });
    const values = [42, "randomize", "b", "fixed", "", ["x"], "fixed", 7, "extra"];
    const nodes = [{ id: 1, type: "CustomSampler", widgets_values: values }];
    expect(convertWorkflow({ version: 0.4, nodes, links: [] }, meta)).toMatchObject({
      // A list goes wrapped, as the frontend queues it: a bare list is a link.
      graph: { "1": { inputs: { seed: 42, mode: "b", tags: { __value__: ["x"] }, cfg: 7 } } },
      skipped: ["CustomSampler (node 1), 1 value the node does not use."],
    });
  });

  it("takes a linked value over the widget's own", () => {
    const file = uiOf("reroute-primitive");
    nodeIn(file, 10).widgets_values = [31, "fixed"];
    const graph = graphOf(convertWorkflow(file, metaNamed("reroute-primitive")));
    expect(graph["5"]?.inputs.steps).toBe(31);
  });

  it("takes an instance's promoted values by position", () => {
    const file = positionalOnly(uiOf("subgraph-promoted"));
    nodeIn(file, 9).widgets_values = ["a red door", "noise", 7, 30];
    const graph = graphOf(convertWorkflow(file, metaNamed("subgraph-promoted")));
    expect(graph["9:2"]?.inputs.text).toBe("a red door");
    expect(graph["9:5"]?.inputs).toMatchObject({ seed: 7, steps: 30, cfg: 7 });
  });
});

/** The sdxl-basic file with one edit. */
const edited = (edit: (file: UiFile) => void) => {
  const file = uiOf("sdxl-basic");
  edit(file);
  return convertWorkflow(file, metaNamed("sdxl-basic"));
};
const sdxlMeta = metaNamed("sdxl-basic");
const LOADER = "CheckpointLoaderSimple";

describe("refusals", () => {
  it.each<[ConvertRefusalCode, string[] | undefined, () => ConvertResult]>([
    [
      "not_a_workflow",
      undefined,
      () => convertWorkflow(loadWorkflowFixture("sdxl-basic").api, sdxlMeta),
    ],
    [
      "too_large",
      undefined,
      () =>
        edited((file) => {
          nodeIn(file, 2).widgets_values_named = {
            text: "x".repeat(WORKFLOW_LIMITS.stringLength + 1),
          };
        }),
    ],
    [
      "too_many_nodes",
      undefined,
      () => convertWorkflow(instanced(50, Array(5).fill(LOADER)), sdxlMeta),
    ],
    ["too_deep", undefined, () => convertWorkflow(instanced(1, [DEFINITION]), sdxlMeta)],
    [
      "unknown_node",
      ["MysteryLatent", "MysteryDecode"],
      () =>
        edited((file) => {
          nodeIn(file, 4).type = "MysteryLatent";
          nodeIn(file, 6).type = "MysteryDecode";
          // A muted node of an unknown class is dropped, never checked.
          Object.assign(nodeIn(file, 8), { type: "MysteryPreview", mode: 2 });
        }),
    ],
    [
      "dynamic_inputs",
      ["TextEncodeQwenImage21"],
      () => {
        const file = uiOf("qwen21-dynamic");
        nodeIn(file, 3).inputs?.push({ name: "images.picture", type: "IMAGE", link: null });
        return convertWorkflow(file, metaNamed("qwen21-dynamic"));
      },
    ],
    [
      "widget_values_short",
      ["4"],
      () =>
        edited((file) => {
          nodeIn(positionalOnly(file), 4).widgets_values = [1024, 1024];
        }),
    ],
    [
      "subgraph_widgets",
      ["9"],
      () => {
        const file = positionalOnly(uiOf("subgraph-promoted"));
        nodeIn(file, 9).widgets_values = ["a red door", 7, 30];
        return convertWorkflow(file, metaNamed("subgraph-promoted"));
      },
    ],
    [
      "muted_dependency",
      undefined,
      () =>
        edited((file) => {
          nodeIn(file, 1).mode = 2;
        }),
    ],
    [
      "bypass_dependency",
      undefined,
      () => {
        const file = uiOf("bypass-mute");
        const lora = nodeIn(file, 9);
        // Bypassed with nothing of the MODEL type to pass through.
        lora.inputs = (lora.inputs ?? []).filter((input) => input.type !== "MODEL");
        return convertWorkflow(file, metaNamed("bypass-mute"));
      },
    ],
    [
      "unconnected_input",
      ["6"],
      () =>
        edited((file) => {
          for (const input of nodeIn(file, 6).inputs ?? []) {
            if (input.name === "vae") input.link = null;
          }
        }),
    ],
  ])("refuses %s", (error, nodes, run) => {
    expect(run()).toMatchObject({
      ok: false,
      refusal: nodes === undefined ? { error } : { error, nodes },
    });
  });
});

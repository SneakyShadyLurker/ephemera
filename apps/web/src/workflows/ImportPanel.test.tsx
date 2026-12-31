import {
  detectWorkflow,
  type Inspection,
  inspectionSchema,
  type WorkflowGraph,
  type WorkflowSummary,
} from "@ephemera/core";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PanelView } from "./ImportPanel.tsx";
import { mappingRows, otherNodes } from "./mapping.ts";
import {
  blockedGroups,
  choiceProblem,
  INITIAL_PANEL,
  isDirty,
  nameCheck,
  type PanelAction,
  type PanelState,
  panelReducer,
  reportOf,
  type SaveTarget,
  saveCheck,
} from "./panel-state.ts";

const node = (class_type: string, inputs: Record<string, unknown>) => ({ class_type, inputs });
/** A checkpoint, two encoders, a latent, a sampler, a decoder, a saver and a preview. */
const GRAPH: WorkflowGraph = {
  "1": node("CheckpointLoaderSimple", { ckpt_name: "sdxl-base.safetensors" }),
  "2": node("CLIPTextEncode", { text: "A harbour at dusk\nfilm grain", clip: ["1", 1] }),
  "3": node("CLIPTextEncode", { text: "blurry", clip: ["1", 1] }),
  "4": node("EmptyLatentImage", { width: 1024, height: 1536, batch_size: 4 }),
  "5": node("KSampler", {
    seed: 42,
    positive: ["2", 0],
    negative: ["3", 0],
    latent_image: ["4", 0],
  }),
  "6": node("VAEDecode", { samples: ["5", 0], vae: ["1", 2] }),
  "7": node("SaveImage", { filename_prefix: "portrait", images: ["6", 0] }),
  "8": node("PreviewImage", { images: ["6", 0] }),
};
/** A second branch of its own size, so neither size nor output is settled. */
const TWO_BRANCHES: WorkflowGraph = {
  ...GRAPH,
  "9": node("EmptyLatentImage", { width: 512, height: 512, batch_size: 1 }),
  "10": node("KSampler", { ...GRAPH["5"]?.inputs, latent_image: ["9", 0] }),
  "11": node("VAEDecode", { samples: ["10", 0], vae: ["1", 2] }),
  "12": node("SaveImage", { filename_prefix: "small", images: ["11", 0] }),
};

/** What the server answers for `graph`, whose outputs wait for a choice. */
function inspectionOf(graph: WorkflowGraph, extra: Partial<Inspection> = {}): Inspection {
  const detected = detectWorkflow({ graph, changed: [], skipped: [] }, undefined);
  if (!detected.ok) throw new Error(detected.refusal.error);
  return inspectionSchema.parse({
    format: "ui",
    checked: true,
    graph,
    nodes: Object.entries(graph).map(([id, { class_type }]) => ({
      id,
      title: class_type,
      classType: class_type,
    })),
    detection: detected.detection,
    report: { changed: [], skipped: [] },
    blocked: [],
    live: { state: "ready" },
    nameSuggestion: "Flux Dev Portrait",
    ...extra,
  });
}

const NEW_ID = "0b6f7c3e-2d4a-4f8e-9a1b-5c6d7e8f9a0b";
const MOSS: WorkflowSummary = {
  id: "1c7f8d4e-3e5b-4f9e-8a2b-6d7e8f9a0b1c",
  name: "Moss Studio",
  family: "moss",
  nodes: 12,
  revision: 3,
  updatedAt: 0,
};
const NAMES = { yours: [MOSS], server: ["MiniMax H3 Image"] };
const CREATE: SaveTarget = { mode: "create", id: NEW_ID };
const REPLACE: SaveTarget = { mode: "replace", workflow: MOSS };
const FILE = { fileName: "flux.json", source: {} };

const after = (state: PanelState, ...actions: PanelAction[]) => actions.reduce(panelReducer, state);
const read = (request = 1): PanelAction[] => [
  { type: "read", request, controller: new AbortController(), fileName: FILE.fileName },
  { type: "parsed", request, file: FILE },
];
const reading = after(INITIAL_PANEL, ...read());
const inspected = (inspection = inspectionOf(GRAPH), target: SaveTarget = CREATE) =>
  after(reading, { type: "inspected", request: 1, inspection, target });
const choose = (place: "output" | "latent", id: string): PanelAction => ({
  type: "choose",
  place,
  node: id,
});
/** The panel with its output chosen, ready to save. */
const ready = (target: SaveTarget = CREATE) =>
  after(inspected(undefined, target), choose("output", "7"));
type SaveFailed = Extract<PanelAction, { type: "saveFailed" }>["failure"];
const failSave = (state: PanelState, failure: SaveFailed) =>
  after(state, { type: "save" }, { type: "saveFailed", request: 1, failure });

const draftIn = (state: PanelState) => {
  if (!("draft" in state)) throw new Error(`no draft in ${state.phase}`);
  return state.draft;
};

describe("reading a file", () => {
  it("ignores the answer for a file the panel moved on from", () => {
    const next = after(reading, ...read(2));
    const late = { type: "inspected", request: 1, inspection: inspectionOf(GRAPH), target: CREATE };
    expect(after(next, late as PanelAction)).toBe(next);
    const saving = after(ready(), { type: "save" });
    expect(after(saving, { type: "saved", request: 2 })).toBe(saving);
  });

  it("refuses a graph no choice can finish", () => {
    const { "8": _preview, ...seedless } = structuredClone(GRAPH);
    const inspection = inspectionOf(seedless);
    delete inspection.graph["5"]?.inputs.seed;
    expect(inspected(inspection)).toMatchObject({
      phase: "refused",
      refusal: { code: "no_seed_slot" },
    });
  });

  it("guards a read file until it is saved", () => {
    expect(isDirty(reading)).toBe(false);
    expect(isDirty(ready())).toBe(true);
    expect(isDirty(after(ready(), { type: "save" }, { type: "saved", request: 1 }))).toBe(false);
  });
});

describe("the mapping", () => {
  it("shows the four places with the file's values, and what keeps its settings", () => {
    const draft = draftIn(ready());
    expect(
      mappingRows(draft).map(({ label, targets, inFile }) => [label, targets[0]?.node, inFile]),
    ).toEqual([
      ["Prompt", "2", '"A harbour at dusk"'],
      ["Size and count", "4", "1024 x 1536, batch 4"],
      ["Seed", "5", "42"],
      ["Image output", "7", null],
    ]);
    expect(otherNodes(draft).map(({ id }) => id)).toEqual(["1", "3", "6"]);
  });

  it("waits for a choice, then finalizes with it and reports what it leaves out", () => {
    const open = inspected();
    expect(saveCheck(open, NAMES)).toEqual({ enabled: false, unchosen: 1 });
    expect(mappingRows(draftIn(open))[3]).toMatchObject({
      targets: [],
      choice: { label: "Output node", options: [{ value: "7" }, { value: "8" }] },
    });
    const chosen = after(open, choose("output", "8"));
    expect(saveCheck(chosen, NAMES)).toEqual({ enabled: true, unchosen: 0 });
    expect(reportOf(draftIn(chosen)).skipped).toEqual([
      "SaveImage (node 7), not the chosen output.",
    ]);
  });

  it("takes the size from the chosen output's branch and refuses one from another", () => {
    const state = after(inspected(inspectionOf(TWO_BRANCHES)), choose("output", "12"));
    expect(mappingRows(draftIn(state))[1]?.targets).toMatchObject([{ node: "9" }]);
    expect(saveCheck(state, NAMES).enabled).toBe(true);
    const wrong = after(state, choose("latent", "4"));
    expect(saveCheck(wrong, NAMES).enabled).toBe(false);
    expect(mappingRows(draftIn(wrong))[1]?.choice?.problem).not.toBeNull();
    const stranger = after(state, choose("latent", "5"));
    expect(choiceProblem(draftIn(stranger))?.nodes).toEqual(["KSampler (node 5)"]);
  });
});

describe("saving", () => {
  it("needs a name none of the user's other workflows has", () => {
    const named = (name: string, target?: SaveTarget) =>
      after(ready(target), { type: "name", name });
    expect(saveCheck(named("  "), NAMES).enabled).toBe(false);
    expect(saveCheck(named("moss studio"), NAMES).enabled).toBe(false);
    expect(saveCheck(named("Moss Studio", REPLACE), NAMES).enabled).toBe(true);
    expect(saveCheck(named("MiniMax H3 Image"), NAMES).enabled).toBe(true);
  });

  it("starts from the suggestion, or from the workflow it replaces", () => {
    expect(draftIn(ready())).toMatchObject({ name: "Flux Dev Portrait", family: "general" });
    expect(draftIn(ready(REPLACE))).toMatchObject({ name: "Moss Studio", family: "moss" });
  });

  it("keeps the draft through every failure and says which let it save again", () => {
    const state = after(ready(), { type: "name", name: "Harbour" });
    const kept = { choices: { output: "7" }, name: "Harbour" };
    const failures: [SaveFailed, boolean][] = [
      [{ ok: false, reason: "unreachable" }, true],
      [{ ok: false, reason: "full" }, true],
      [{ ok: false, reason: "name_taken" }, false],
      [{ ok: false, reason: "conflict", revision: 7 }, false],
      [{ ok: false, reason: "blocked_nodes", nodes: ["VAEDecode", "MysteryNode"] }, false],
    ];
    for (const [failure, enabled] of failures) {
      const failed = failSave(state, failure);
      expect(draftIn(failed)).toMatchObject(kept);
      expect(saveCheck(failed, NAMES).enabled, failure.reason).toBe(enabled);
    }
    const taken = failSave(state, { ok: false, reason: "name_taken" });
    expect(nameCheck(draftIn(after(taken, { type: "name", name: "Pier" })), NAMES).problem).toBe(
      null,
    );
    const blocked = failSave(state, {
      ok: false,
      reason: "blocked_nodes",
      nodes: ["VAEDecode", "MysteryNode"],
    });
    expect(blockedGroups(draftIn(blocked))).toMatchObject([
      { nodes: [{ id: "6" }, { id: null, title: "MysteryNode" }] },
    ]);
  });

  it("makes a create that landed with its answer lost a replace of itself", () => {
    const lost = failSave(ready(), { ok: false, reason: "unreachable" });
    expect(draftIn(lost).unanswered).toBe(true);
    expect(after(lost, { type: "landed", workflow: MOSS })).toBe(lost);
    const landed = { ...MOSS, id: NEW_ID, name: "Flux Dev Portrait", revision: 0 };
    const state = after(lost, { type: "landed", workflow: landed });
    expect(draftIn(state)).toMatchObject({ target: { mode: "replace", workflow: landed } });
    expect(saveCheck(state, { ...NAMES, yours: [MOSS, landed] }).enabled).toBe(true);
  });

  it("sends a replaced graph once, and again at its own revision after another choice", () => {
    const saved: PanelAction = { type: "graphSaved", request: 1, revision: 4 };
    const failure = { ok: false, reason: "unreachable" } as const;
    const state = after(
      ready(REPLACE),
      { type: "save" },
      saved,
      { type: "saveFailed", request: 1, failure },
      { type: "name", name: "Moss Harbour" },
    );
    expect(draftIn(state).graphRevision).toBe(4);
    expect(draftIn(after(state, choose("output", "8")))).toMatchObject({
      graphRevision: null,
      target: { workflow: { revision: 4 } },
    });
  });

  it("imports as new what was deleted elsewhere", () => {
    const gone = failSave(ready(REPLACE), { ok: false, reason: "not_found" });
    expect(draftIn(after(gone, { type: "importAsNew", id: NEW_ID }))).toMatchObject({
      target: CREATE,
      name: "Moss Studio",
    });
  });
});

describe("the panel's way on", () => {
  /** The enabled buttons, by their words. */
  const buttons = (state: PanelState) => {
    const html = renderToStaticMarkup(
      <PanelView
        state={state}
        names={NAMES}
        address="http://comfyui.local:8188"
        notReached="Ephemera could not be reached"
        replacing={null}
        dispatch={() => {}}
        onSave={() => {}}
        onRetry={() => {}}
        onReload={async () => {}}
        onImportAsNew={() => {}}
        onCancel={() => {}}
        onChooseFile={() => {}}
        onEditAddress={() => {}}
      />,
    );
    return [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/gs)]
      .filter(([, attributes = ""]) => !attributes.includes('disabled=""'))
      .map(([, , words = ""]) => words.replace(/<[^>]+>/g, ""));
  };
  const failInspect = (reason: "busy" | "comfyui_required") =>
    after(reading, { type: "inspectFailed", request: 1, failure: { ok: false, reason } });
  const conflict = { ok: false, reason: "conflict", revision: 5 } as const;
  const withLive = (extra: Partial<Inspection>) =>
    after(inspected(inspectionOf(GRAPH, extra)), choose("output", "7"));

  it.each<[string, PanelState, string[], string[]]>([
    ["ready", ready(), ["Save workflow", "Cancel"], []],
    ["reading", reading, ["Cancel"], ["Save workflow"]],
    ["saving", after(ready(), { type: "save" }), [], ["Cancel"]],
    [
      "refused",
      after(INITIAL_PANEL, {
        type: "refused",
        request: null,
        fileName: "a.json",
        refusal: { kind: "not_json" },
      }),
      ["Choose another file"],
      ["Save workflow"],
    ],
    ["busy", failInspect("busy"), ["Try again"], ["Save workflow"]],
    [
      "without the ComfyUI it needs",
      failInspect("comfyui_required"),
      ["Try again", "Edit the address", "Choose another file"],
      ["Save workflow"],
    ],
    [
      "unchecked",
      withLive({ checked: false, live: { state: "unavailable", reason: "unreachable" } }),
      ["Save workflow"],
      [],
    ],
    [
      "lacking model files",
      withLive({ live: { state: "missing", nodes: [], models: ["a.safetensors"] } }),
      ["Save workflow"],
      [],
    ],
    [
      "blocked",
      withLive({ blocked: [{ classType: "KSampler", reason: "not_allowed" }] }),
      ["Cancel"],
      ["Save workflow"],
    ],
    ["not saved", failSave(ready(), { ok: false, reason: "unreachable" }), ["Try again"], []],
    ["changed elsewhere", failSave(ready(REPLACE), conflict), ["Reload", "Keep mine"], []],
    [
      "deleted elsewhere",
      failSave(ready(REPLACE), { ok: false, reason: "not_found" }),
      ["Import as new"],
      [],
    ],
  ])("%s", (_, state, offered, withheld) => {
    const shown = buttons(state);
    expect(shown).toEqual(expect.arrayContaining(offered));
    for (const name of withheld) expect(shown).not.toContain(name);
  });
});

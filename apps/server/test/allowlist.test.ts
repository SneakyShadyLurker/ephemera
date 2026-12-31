import { MODEL_INPUT_EXCEPTIONS } from "@ephemera/core";
import { expect, it } from "vitest";
import {
  CURATED_NODE_CLASSES,
  createAllowlist,
  OUTPUT_CLASS,
  REFUSED_NODE_CLASSES,
} from "../src/comfyui/allowlist.ts";

// A node that writes would leave a picture on ComfyUI's disk.
it("refuses every node that writes, even one the operator adds", () => {
  const writing = ["SaveImage", "LoadLatent", "PreviewAny", "MyCustomSave"];
  const allowlist = createAllowlist([...writing, "MyNode"]);
  for (const context of ["file", "import"] as const) {
    for (const classType of writing)
      expect(allowlist.why(classType, context)).toBe("refused_writes");
    expect(allowlist.allows("MyNode", context)).toBe(true);
    expect(allowlist.why("Unlisted", context)).toBe("not_allowed");
    expect(allowlist.allows(OUTPUT_CLASS, context)).toBe(true);
  }
  // A reference picture is the server's to load, never an imported graph's.
  expect(allowlist.allows("LoadImage", "file")).toBe(true);
  expect(allowlist.why("LoadImage", "import")).toBe("reference_only");
});

it("curates no class it refuses, and every class the model input exceptions name", () => {
  const allowlist = createAllowlist([]);
  const refused = [...CURATED_NODE_CLASSES].filter((name) => !allowlist.allows(name, "file"));
  expect(refused).toEqual([]);
  expect(CURATED_NODE_CLASSES.intersection(REFUSED_NODE_CLASSES).size).toBe(0);
  const excepted = Object.keys(MODEL_INPUT_EXCEPTIONS.files);
  expect(excepted.filter((name) => !CURATED_NODE_CLASSES.has(name))).toEqual([]);
});

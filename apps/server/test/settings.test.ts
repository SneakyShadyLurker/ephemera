import { settingsResponseSchema, userWorkflowId } from "@ephemera/core";
import { expect, it } from "vitest";
import { ownerHeaders, requestJson, TEST_USER, testApp } from "./helpers.ts";
import { storeUserWorkflow, TEST_WORKFLOWS } from "./test-workflows.ts";

it("saves a user's workflow, refuses an unknown one, and shows the default once it is deleted", async () => {
  const { app, instances } = testApp({ workflows: TEST_WORKFLOWS });
  const { workflows } = instances.instance(TEST_USER).stores;
  const { id, uuid } = storeUserWorkflow(workflows);
  const save = (comfyuiWorkflow: string) =>
    app.request("/api/settings", requestJson("PATCH", { comfyuiWorkflow }));
  const shown = async () => {
    const response = await app.request("/api/settings", { headers: ownerHeaders() });
    return settingsResponseSchema.parse(await response.json()).settings.comfyuiWorkflow;
  };
  expect((await save(id)).status).toBe(200);
  const refused = await save(userWorkflowId(crypto.randomUUID()));
  expect(refused.status).toBe(422);
  expect(await refused.json()).toEqual({ error: "unknown_reference" });
  expect(await shown()).toBe(id);
  workflows.remove(uuid);
  expect(await shown()).toBe(TEST_WORKFLOWS.defaultWorkflow);
});

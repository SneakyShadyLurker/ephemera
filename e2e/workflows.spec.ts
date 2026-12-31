import type { Page } from "@playwright/test";
import { uniqueName } from "./support/cards.ts";
import { ART_TIMEOUT, COPY, expectBatch, recordArt } from "./support/creator.ts";
import { keptBase, ownerDescription } from "./support/creator-fixtures.ts";
import {
  choose,
  expectNoOverflow,
  FORM_FACTORS,
  readSettings,
  seriousAxeViolations,
} from "./support/entities.ts";
import { sceneButton, sceneChat, scenePicture } from "./support/scene.ts";
import { expect, test } from "./support/test.ts";
import {
  actionsFor,
  apiFile,
  cleanUiFile,
  importButton,
  importPanel,
  importWorkflow,
  mappingRows,
  openImport,
  pickFile,
  SDXL_CHECKPOINT,
  SDXL_OBJECT_INFO,
  SECOND_SAVER,
  twoSaverUiFile,
  workflowRow,
  yours,
} from "./support/workflow-files.ts";

/*
 * A ComfyUI workflow of the owner's own, imported in Settings > Pictures.
 * The mock ComfyUI serves the fixture's `/object_info`, so the file's nodes
 * and model files are all there.
 */

/** The default workflow Create with AI goes back to. */
const DEFAULT_WORKFLOW = "MiniMax H3 Image";

async function openSettings(page: Page) {
  await page.goto("/settings?section=pictures");
  await expect(importButton(page)).toBeEnabled();
}

/** Create with AI open on a subject, at Describe. */
async function openDescribe(page: Page) {
  await page.goto("/characters");
  await page.getByRole("button", { name: "Create with AI" }).first().click();
  await expect(page.getByRole("textbox", { name: COPY.subject.field })).toBeVisible();
}

test("a workflow file is imported with its output chosen, on every screen size", async ({
  comfy,
  page,
}) => {
  await comfy({ objectInfo: SDXL_OBJECT_INFO });
  await openSettings(page);
  const panel = await openImport(page, twoSaverUiFile());
  await expect(
    panel.getByRole("heading", { name: "Import a workflow", exact: true }),
  ).toBeFocused();
  const rows = mappingRows(panel);
  await expect(rows).toHaveCount(4);
  await expect(rows.first()).toContainText('In this file: "a lighthouse at dusk"');
  const save = panel.getByRole("button", { name: "Save workflow", exact: true });
  await expect(save).toBeDisabled();
  await choose(panel, "Output node", SECOND_SAVER);
  const name = uniqueName("Lighthouse");
  await panel.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  for (const { width, height } of FORM_FACTORS) {
    await page.setViewportSize({ width, height });
    await expectNoOverflow(page);
    await save.scrollIntoViewIfNeeded();
    await expect(save).toBeInViewport({ ratio: 1 });
    expect(await seriousAxeViolations(page)).toEqual([]);
  }
  await save.click();
  await expect(panel).toHaveCount(0);
  await expect(workflowRow(page, name)).toContainText("Ready");
  await expectNoOverflow(page);
  expect(await seriousAxeViolations(page)).toEqual([]);
});

test("a file that cannot be read says why, and one read but not saved is not lost by accident", async ({
  comfy,
  page,
}) => {
  await comfy({ objectInfo: SDXL_OBJECT_INFO });
  await openSettings(page);
  const panel = await openImport(page, {
    name: "portrait.json",
    mimeType: "application/json",
    buffer: Buffer.from("not a workflow {"),
  });
  await expect(panel.getByRole("alert")).toContainText("portrait.json is not a JSON file.");
  await pickFile(
    page,
    () => panel.getByRole("button", { name: "Choose another file" }).click(),
    cleanUiFile(),
  );
  await expect(panel.getByRole("button", { name: "Save workflow", exact: true })).toBeEnabled();

  const guard = page.getByRole("alertdialog", { name: "Discard this import?" });
  const presets = page.getByRole("link", { name: "Presets" });
  await presets.click();
  await guard.getByRole("button", { name: "Keep importing", exact: true }).click();
  await expect(page).toHaveURL(/\/settings\?section=pictures$/);
  await expect(panel).toBeVisible();
  await presets.click();
  await guard.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Presets" })).toBeVisible();
});

test("an imported workflow is listed first in the picker and paints New art and a scene", async ({
  comfy,
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const scope = await comfy({ objectInfo: SDXL_OBJECT_INFO });
  await openSettings(page);
  const name = uniqueName("Lighthouse");
  await importWorkflow(page, name);

  await openDescribe(page);
  await page.getByRole("combobox", { name: "Workflow", exact: true }).click();
  const groups = page.getByRole("listbox").getByRole("group");
  await expect(groups.nth(0)).toHaveAccessibleName("Yours");
  await expect(groups.nth(1)).toHaveAccessibleName("On this server");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await choose(page, "Workflow", name);

  const base = keptBase();
  const art = await recordArt(page);
  await page.getByRole("textbox", { name: COPY.subject.field }).fill(ownerDescription(base));
  await choose(page, "Model", "mock-fast");
  await page.getByRole("button", { name: COPY.subject.create }).click();
  await art.expectPortraits(base);
  await expectBatch(page);
  // Painted with the imported graph, not the server's.
  expect(await scope.state(SDXL_CHECKPOINT)).toMatchObject({ prompts: 1, containing: 1 });

  const character = await sceneChat(page, request, "By the lighthouse lamp");
  await sceneButton(page).click();
  await expect(scenePicture(page, character)).toBeVisible({ timeout: ART_TIMEOUT });
  expect(await scope.state(SDXL_CHECKPOINT)).toMatchObject({ prompts: 2, containing: 2 });
  await scope.expectClean();
});

test("a workflow is renamed and its file replaced, and deleted in use it gives way to the default", async ({
  comfy,
  page,
  request,
}) => {
  await comfy({ objectInfo: SDXL_OBJECT_INFO });
  await openSettings(page);
  const first = uniqueName("Lighthouse");
  await importWorkflow(page, first);

  await actionsFor(page, first).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const field = page.getByRole("textbox", { name: `Name of ${first}`, exact: true });
  await field.fill("  ");
  await field.press("Enter");
  await expect(page.getByRole("alert")).toHaveText("Give the workflow a name.");
  const name = uniqueName("Harbour light");
  await field.fill(name);
  await field.press("Enter");
  await expect(workflowRow(page, name)).toContainText("Ready");

  await actionsFor(page, name).click();
  await pickFile(
    page,
    () => page.getByRole("menuitem", { name: "Replace file" }).click(),
    apiFile(),
  );
  const panel = importPanel(page, `Replace the file of ${name}`);
  await panel.getByRole("button", { name: "Replace file", exact: true }).click();
  await expect(panel).toHaveCount(0);
  await expect(yours(page).getByRole("listitem")).toHaveCount(1);

  const { comfyuiWorkflow: before } = await readSettings(request);
  await openDescribe(page);
  await choose(page, "Workflow", name);
  await expect.poll(async () => (await readSettings(request)).comfyuiWorkflow).not.toBe(before);
  await openSettings(page);
  await expect(workflowRow(page, name)).toContainText("Selected");
  await actionsFor(page, name).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page
    .getByRole("alertdialog", { name: `Delete ${name}?` })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(page.getByText(`${name} was deleted; back to ${DEFAULT_WORKFLOW}.`)).toBeVisible();
  await expect(workflowRow(page, name)).toHaveCount(0);
  await expect.poll(async () => (await readSettings(request)).comfyuiWorkflow).toBe(before);
});

test("a failed check says so, and a workflow without an address leads to it", async ({ page }) => {
  let failing = true;
  await page.route("**/api/creator/art/status?*", (route) =>
    failing ? route.abort() : route.fulfill({ json: { state: "off" } }),
  );
  await openSettings(page);
  const row = page.locator('[data-workflow="h3-image"]');
  await expect(row).toContainText("Couldn't check this workflow: Ephemera could not be reached.");
  failing = false;
  await page.reload();
  await row.getByRole("button", { name: "Add the address", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "Picture server address", exact: true }),
  ).toBeFocused();
});

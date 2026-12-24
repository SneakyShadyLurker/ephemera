import { readFile, rm, writeFile } from "node:fs/promises";
import type { Page, TestInfo } from "@playwright/test";
import { ART_METAPROMPTS } from "../packages/core/src/creator/prompts.ts";
import { tile } from "./support/cards.ts";
import { beacons, upstreamRecords } from "./support/chat.ts";
import {
  ART_TIMEOUT,
  BRAINSTORM_COPY,
  brainstorm,
  COPY,
  createCard,
  expectBatch,
  IMAGES,
  ideaRows,
  KEEP_BEFORE_PORTRAITS,
  KEEP_WITHOUT_PORTRAIT,
  kindControl,
  listCharacters,
  openArtOptions,
  portraits,
  recordArt,
  showcaseAction,
} from "./support/creator.ts";
import {
  brainstormIdea,
  brainstormRequest,
  cardName,
  keptBase,
  mark,
  ownerDescription,
} from "./support/creator-fixtures.ts";
import {
  choose,
  createCharacterViaApi,
  createPersonaViaApi,
  patchSettings,
  readSettings,
} from "./support/entities.ts";
import { APP_SERVERS, canary } from "./support/env.ts";
import {
  expectNoPageFaults,
  expectStorageEmpty,
  expectUrlsClean,
  openProfile,
} from "./support/retention.ts";
import { dataDirContaining, filesContaining, holds } from "./support/scan.ts";
import { appOrigin, expect, test } from "./support/test.ts";

/*
 * AI card creation against the mock upstream and the mock ComfyUI
 * (e2e/support/mock-comfyui.ts). Kept cards are ordinary character data, so
 * their marks are not retention canaries; the drafts' marks are scanned for here.
 */

const heading = (page: Page, name: string) => page.getByRole("heading", { name, level: 2 });

const describeOptions = (page: Page) => page.locator("[data-creator] form details");

/** Same-frame rendered evidence, bounded to Describe's controls and its scroll owner. */
async function describeGeometry(page: Page, info: TestInfo) {
  const geometry = await page.locator("[data-creator]").evaluate((root) => {
    const box = (node: Element | null) => node?.getBoundingClientRect().toJSON();
    const form = root.querySelector("form");
    const details = form?.querySelector("details");
    const scroller = root.querySelector("[data-skip-target]");
    return {
      width: window.innerWidth,
      form: box(form ?? null),
      open: details?.open,
      summary: box(details?.querySelector("summary") ?? null),
      scrollTop: scroller?.scrollTop,
      overflow: (scroller?.scrollWidth ?? 0) - (scroller?.clientWidth ?? 0),
      controls: [...(form?.querySelectorAll("button, summary, textarea") ?? [])].map((node) => ({
        text: node.textContent?.slice(0, 160),
        box: box(node),
        visible: node.checkVisibility(),
      })),
      focus: document.activeElement?.getAttribute("id"),
    };
  });
  const path = info.outputPath(`describe-geometry-${crypto.randomUUID()}.json`);
  await writeFile(path, JSON.stringify(geometry));
  await info.attach("Describe same-frame geometry", { path, contentType: "application/json" });
  return geometry;
}

test.describe("Describe optional controls", () => {
  test.use({ hasTouch: true });
  test.afterEach(async ({ page }, info) => {
    if (info.status !== info.expectedStatus && (await page.locator("[data-creator]").count()))
      await describeGeometry(page, info);
  });

  for (const { width, reducedMotion, colorScheme } of [
    { width: 360, reducedMotion: "no-preference" as const, colorScheme: "light" as const },
  ]) {
    test(`native summary fits and retains choices ${width}/${reducedMotion}/${colorScheme}`, async ({
      page,
      request,
      comfy,
    }, info) => {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ reducedMotion, colorScheme });
      await comfy();
      const personaName = "AlexandrineMargueriteDeLaRochefortDuChateau".slice(0, 40);
      const workflowName = "WorkflowWithFortyUnbrokenLettersForFitting".slice(0, 40);
      const personaId = await createPersonaViaApi(request, personaName);
      await patchSettings(request, { model: "mock-fast", personaId });
      await page.route("**/api/creator/art/workflows", async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        body.workflows[0].name = workflowName;
        await route.fulfill({ response, json: body });
      });
      await page.goto("/characters/create");
      const details = describeOptions(page);
      const summary = details.locator("summary");
      const field = page.getByRole("textbox", { name: COPY.subject.field });
      await expect(summary).toHaveAccessibleName(
        `Reasoning Model default Persona ${personaName} Workflow ${workflowName} Composition Regular Look Auto`,
      );
      await expect(details).not.toHaveAttribute("open");
      await expect(page.getByRole("combobox", { name: "Model", exact: true })).toBeVisible();
      await expect(page.getByRole("combobox", { name: "Reasoning", exact: true })).toBeHidden();
      const folded = await describeGeometry(page, info);
      expect(folded.overflow).toBe(0);
      expect(folded.scrollTop).toBe(0);
      expect(folded.summary?.height).toBeGreaterThanOrEqual(44);
      expect(folded.summary?.right).toBeLessThanOrEqual(width);
      const truncation = await summary
        .locator("span")
        .evaluateAll((nodes) =>
          nodes
            .filter((node) => getComputedStyle(node).textOverflow === "ellipsis")
            .map((node) => ({ width: node.clientWidth, scroll: node.scrollWidth })),
        );
      expect(truncation.filter((node) => node.scroll > node.width)).toHaveLength(2);
      expect(truncation.every((node) => node.width <= 192)).toBe(true);
      // Enter opens, Tab reaches the first control, Space closes and opens natively.
      await summary.focus();
      await page.keyboard.press("Enter");
      await expect(summary).toHaveAccessibleName("Reasoning, persona and portraits");
      await expect(page.getByRole("combobox", { name: "Reasoning", exact: true })).toBeEnabled();
      await expect(summary).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(page.getByRole("combobox", { name: "Reasoning", exact: true })).toBeFocused();
      await choose(page, "Reasoning", "Extra high");
      await page
        .getByRole("group", { name: "Composition", exact: true })
        .getByRole("button", { name: "Diptych", exact: true })
        .click();
      await choose(page, "Look", "Vintage film");
      await summary.focus();
      await page.keyboard.press("Space");
      await expect(details).not.toHaveAttribute("open");
      await expect(summary).toHaveAccessibleName(
        `Reasoning Extra high Persona ${personaName} Workflow ${workflowName} Composition Diptych Look Vintage film`,
      );
      await field.fill("A quiet archivist whose choices stay put.");
      await page.setViewportSize({ width: 834, height: 1000 });
      await expect(details).not.toHaveAttribute("open");
      await page.setViewportSize({ width, height: 844 });
      await expect(details).not.toHaveAttribute("open");
      await summary.focus();
      await page.keyboard.press("Space");
      await page.setViewportSize({ width: 834, height: 1000 });
      await expect(details).toHaveAttribute("open", "");
      await page.setViewportSize({ width, height: 844 });
      await expect(details).toHaveAttribute("open", "");
      await expect(page.getByRole("combobox", { name: "Reasoning", exact: true })).toHaveText(
        "Extra high",
      );
      await expect(page.getByRole("combobox", { name: "Look", exact: true })).toHaveText(
        "Vintage film",
      );
      // The wide layout's rail leaves a moment after the viewport narrows: measure once the form spans the phone again.
      await expect
        .poll(() =>
          page
            .locator("[data-creator] form")
            .evaluate((form) => form.getBoundingClientRect().width),
        )
        .toBe(width);
      const expanded = await describeGeometry(page, info);
      expect(expanded.overflow).toBe(0);
      for (const control of expanded.controls.filter((control) => control.visible)) {
        expect(control.box?.width).toBeGreaterThanOrEqual(44);
        expect(control.box?.height).toBeGreaterThanOrEqual(44);
      }
      const alignment = await page
        .getByRole("combobox", { name: "Model", exact: true })
        .evaluate((model) => {
          const controls = model.closest("form")?.querySelectorAll('[role="combobox"]');
          return [...(controls ?? [])].map((node) => node.getBoundingClientRect().left);
        });
      expect(new Set(alignment).size).toBe(1);
      await page.getByRole("button", { name: "Change from Subject" }).click();
      await page.locator('[data-kind="subject"]').click();
      await expect(details).not.toHaveAttribute("open");
      expect((await describeGeometry(page, info)).scrollTop).toBe(0);
    });
  }

  for (const width of [1440]) {
    test(`optional controls start open at ${width}`, async ({ page, request }) => {
      await page.setViewportSize({ width, height: 1180 });
      await patchSettings(request, { model: "mock-fast", comfyuiBaseUrl: "" });
      await page.goto("/characters/create");
      await expect(describeOptions(page)).toHaveAttribute("open", "");
      await expect(describeOptions(page).locator("summary")).toHaveAccessibleName(
        "Reasoning and persona",
      );
      await describeOptions(page).locator("summary").click();
      await page.getByRole("textbox", { name: COPY.subject.field }).fill("A rerender.");
      await expect(describeOptions(page)).not.toHaveAttribute("open");
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(describeOptions(page)).not.toHaveAttribute("open");
    });
  }

  for (const portraits of [true, false]) {
    test(`creator kinds expose only applicable portrait controls portraits=${portraits}`, async ({
      page,
      request,
      comfy,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      if (portraits) await comfy();
      else await patchSettings(request, { comfyuiBaseUrl: "" });
      await patchSettings(request, { model: "mock-fast" });
      const workflows: string[] = [];
      page.on("request", (sent) => {
        if (new URL(sent.url()).pathname === "/api/creator/art/workflows")
          workflows.push(sent.url());
      });
      await page.goto("/characters/create");
      const details = describeOptions(page);
      await expect(details).not.toHaveAttribute("open");
      if (portraits) await expect(details.locator("summary")).toContainText("MiniMax H3 Image");
      await details.locator("summary").click();
      for (const kind of ["subject", "group", "scenario"] as const) {
        if (kind !== "subject") {
          await page.getByRole("button", { name: /^Change from / }).click();
          await page.locator(`[data-kind="${kind}"]`).click();
          if ((await details.getAttribute("open")) === null)
            await details.locator("summary").click();
        }
        await expect(page.getByRole("combobox", { name: "Persona", exact: true })).toBeVisible();
        await expect(page.getByRole("combobox", { name: "Workflow", exact: true })).toHaveCount(
          portraits ? 1 : 0,
        );
        await expect(page.getByRole("group", { name: "Composition", exact: true })).toHaveCount(
          portraits && kind === "subject" ? 1 : 0,
        );
        await expect(page.getByRole("combobox", { name: "Look", exact: true })).toHaveCount(
          portraits && kind !== "scenario" ? 1 : 0,
        );
      }
      if (!portraits) expect(workflows).toEqual([]);
    });
  }

  test("closed options leave failed model-list recovery and typed creation reachable", async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await patchSettings(request, { model: null, comfyuiBaseUrl: "" });
    await page.route("**/api/models", (route) =>
      route.fulfill({ status: 503, json: { error: "unavailable" } }),
    );
    await page.goto("/characters/create");
    const field = page.getByRole("textbox", { name: COPY.subject.field });
    await expect(field).toHaveAccessibleDescription(/The model list didn't load/, {
      timeout: 15_000,
    });
    await expect(
      page.getByText("The model list didn't load. Type a model ID under Model to write with it."),
    ).toBeVisible();
    await expect(describeOptions(page)).not.toHaveAttribute("open");
    await field.fill(ownerDescription(keptBase()));
    await expect(page.getByRole("button", { name: COPY.subject.create })).toBeDisabled();
    await page.getByRole("combobox", { name: "Model", exact: true }).click();
    await page
      .getByRole("combobox", { name: "Find a model", exact: true })
      .fill("vendor/typed-writer");
    await page.keyboard.press("Enter");
    await expect(field).toHaveAccessibleDescription(/^For example: /);
    await expect(describeOptions(page).locator("summary")).toHaveAccessibleName(
      "Reasoning Model default Persona You",
    );
    const sent = page.waitForRequest("**/api/creator/card");
    await page.getByRole("button", { name: COPY.subject.create }).click();
    expect((await sent).postDataJSON()).toMatchObject({ model: "vendor/typed-writer" });
  });

  test("folded choices reach generation and retain the existing persona and workflow writes", async ({
    page,
    request,
    comfy,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await comfy();
    await patchSettings(request, { model: "mock-fast" });
    const personaId = await createPersonaViaApi(request, "Round10 owner");
    await page.goto("/characters/create");
    await describeOptions(page).locator("summary").click();
    const personaSaved = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname === "/api/settings",
    );
    await choose(page, "Persona", "Round10 owner");
    expect((await personaSaved).request().postDataJSON()).toEqual({ personaId });
    const workflowSaved = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname === "/api/settings",
    );
    await choose(page, "Workflow", "Studio Second");
    const savedWorkflow = (await workflowSaved).request().postDataJSON();
    expect(Object.keys(savedWorkflow)).toEqual(["comfyuiWorkflow"]);
    expect((await readSettings(request)).comfyuiWorkflow).toBe(savedWorkflow.comfyuiWorkflow);
    const restored = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname === "/api/settings",
    );
    await choose(page, "Workflow", "MiniMax H3 Image");
    const generationWorkflow = (await restored).request().postDataJSON().comfyuiWorkflow;
    await expect(page.getByRole("button", { name: "Portraits available: details" })).toBeVisible();
    await choose(page, "Reasoning", "Extra high");
    await page
      .getByRole("group", { name: "Composition", exact: true })
      .getByRole("button", { name: "Diptych" })
      .click();
    await choose(page, "Look", "Black and white");
    await describeOptions(page).locator("summary").click();
    await choose(page, "Model", "mock-lowonly");
    await expect(describeOptions(page).locator("summary")).toHaveAccessibleName(/Reasoning Low/);
    await choose(page, "Model", "mock-fast");
    await expect(describeOptions(page).locator("summary")).toHaveAccessibleName(
      /Reasoning Extra high/,
    );
    const base = keptBase();
    await page.getByRole("textbox", { name: COPY.subject.field }).fill(ownerDescription(base));
    const card = page.waitForRequest("**/api/creator/card");
    const art = page.waitForRequest("**/api/creator/art");
    await page.getByRole("button", { name: COPY.subject.create }).click();
    expect((await card).postDataJSON()).toMatchObject({
      model: "mock-fast",
      reasoning: "xhigh",
      personaId,
    });
    expect((await art).postDataJSON()).toMatchObject({
      model: "mock-fast",
      reasoning: "xhigh",
      composition: "diptych",
      look: "monochrome",
      workflow: generationWorkflow,
    });
  });

  test("a model without reasoning capability resolves and disables the mounted control", async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await patchSettings(request, { model: "mock-nowindow", comfyuiBaseUrl: "" });
    await page.goto("/characters/create");
    const details = describeOptions(page);
    await expect(details.locator("summary")).toHaveAccessibleName(
      "Reasoning Model default Persona You",
    );
    await details.locator("summary").click();
    const reasoning = page.getByRole("combobox", { name: "Reasoning", exact: true });
    await expect(reasoning).toBeDisabled();
    await expect(reasoning).toHaveText("Model default");
  });

  for (const fallback of ["loading", "error", "missing"] as const) {
    test(`workflow summary matches the trigger's ${fallback} fallback`, async ({
      page,
      request,
      comfy,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await comfy();
      await patchSettings(request, { model: "mock-fast" });
      const selectedWorkflow = (await readSettings(request)).comfyuiWorkflow;
      const release = Promise.withResolvers<void>();
      await page.route("**/api/creator/art/workflows", async (route) => {
        if (fallback === "loading") await release.promise;
        if (fallback === "error")
          return route.fulfill({ status: 503, json: { error: "unavailable" } });
        if (fallback === "missing") {
          const response = await route.fetch();
          const body = await response.json();
          const workflows = body.workflows.filter(
            (workflow: { id: string }) => workflow.id !== selectedWorkflow,
          );
          // A successful catalog must remain nonempty, even when this selection is gone.
          expect(workflows.length).toBeGreaterThan(0);
          expect(workflows.length).toBeLessThan(body.workflows.length);
          return route.fulfill({ response, json: { ...body, workflows } });
        }
        await route.continue();
      });
      try {
        await page.goto("/characters/create");
        const text =
          fallback === "error"
            ? "Workflows not listed"
            : fallback === "loading"
              ? "Listing workflows…"
              : "Workflow not found";
        const summary = describeOptions(page).locator("summary");
        await expect(summary).toHaveAccessibleName(new RegExp(`Workflow ${text}`));
        await summary.click();
        await expect(page.getByRole("combobox", { name: "Workflow", exact: true })).toHaveText(
          text,
        );
      } finally {
        release.resolve();
      }
    });
  }

  for (const update of ["portraits", "persona"] as const) {
    test(`late ${update} data preserves closed options, focus and caret`, async ({
      page,
      request,
      comfy,
    }, info) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await comfy();
      const personaId = await createPersonaViaApi(request, "Before rename");
      await patchSettings(request, { model: "mock-fast", personaId });
      const release = Promise.withResolvers<void>();
      const pending = Promise.withResolvers<void>();
      const endpoint = update === "portraits" ? "settings" : "personas";
      let settingsCalls = 0;
      await page.route(`**/api/${endpoint}`, async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        // The root loader must finish before Describe mounts. Its failed load
        // renders fallback settings; the mounted reader then recovers in place.
        if (update === "portraits" && ++settingsCalls <= 2)
          return route.fulfill({ status: 503, json: { error: "unavailable" } });
        const response = await route.fetch();
        const body = await response.json();
        if (update === "persona")
          body.personas.find((persona: { id: string }) => persona.id === personaId).name =
            "Renamed persona arriving late";
        pending.resolve();
        await release.promise;
        await route.fulfill({ response, json: body });
      });
      try {
        await page.goto("/characters/create");
        await pending.promise;
        const field = page.getByRole("textbox", { name: COPY.subject.field });
        await field.fill("The caret stays in this description.");
        await field.press("Home");
        const before = await field.evaluate((node) => {
          if (!(node instanceof HTMLTextAreaElement)) throw new Error("Missing Describe field");
          return {
            start: node.selectionStart,
            end: node.selectionEnd,
            top: node.closest("[data-skip-target]")?.scrollTop,
          };
        });
        await expect(describeOptions(page)).not.toHaveAttribute("open");
        release.resolve();
        await expect(describeOptions(page).locator("summary")).toHaveAccessibleName(
          update === "portraits"
            ? /Workflow MiniMax H3 Image/
            : /Persona Renamed persona arriving late/,
        );
        await expect(field).toBeFocused();
        await expect(describeOptions(page)).not.toHaveAttribute("open");
        expect(
          await field.evaluate((node) => {
            if (!(node instanceof HTMLTextAreaElement)) throw new Error("Missing Describe field");
            return {
              start: node.selectionStart,
              end: node.selectionEnd,
              top: node.closest("[data-skip-target]")?.scrollTop,
            };
          }),
        ).toEqual(before);
        await describeGeometry(page, info);
      } finally {
        release.resolve();
      }
    });
  }

  test("at 360 status widths keep Create trailing and the portrait popover fits", async ({
    page,
    request,
  }, info) => {
    await page.setViewportSize({ width: 360, height: 844 });
    await patchSettings(request, { model: "mock-fast", comfyuiBaseUrl: "" });
    const release = Promise.withResolvers<void>();
    await page.route("**/api/creator/art/status?**", async (route) => {
      await release.promise;
      await route.continue();
    });
    try {
      await page.goto("/characters/create");
      await expect(page.getByText("Checking portraits…", { exact: true })).toBeVisible();
      const create = page.getByRole("button", { name: COPY.subject.create });
      // The label is a pixel wider in the fallback face: measure once the fonts are in.
      await page.evaluate(() => document.fonts.ready);
      const before = await create.boundingBox();
      release.resolve();
      const status = page.getByRole("button", { name: "Portraits off: details" });
      await expect(status).toBeVisible();
      const after = await create.boundingBox();
      expect(after?.x).toBe(before?.x);
      const trailing = await create.evaluate((node) => ({
        right: node.getBoundingClientRect().right,
        formRight: node.closest("form")?.getBoundingClientRect().right,
        inset: Number.parseFloat(getComputedStyle(node.closest("form") ?? node).paddingRight),
      }));
      expect(trailing.right).toBe((trailing.formRight ?? 0) - trailing.inset);
      const targets = await Promise.all([create, status].map((node) => node.boundingBox()));
      for (const target of targets) expect(target?.height).toBeGreaterThanOrEqual(44);
      await status.click();
      const popup = page.getByRole("dialog", { name: "Portraits", exact: true });
      await expect(popup).toBeVisible();
      const bounds = await popup.boundingBox();
      expect(bounds?.x).toBeGreaterThanOrEqual(0);
      expect((bounds?.x ?? 360) + (bounds?.width ?? 360)).toBeLessThanOrEqual(360);
      await describeGeometry(page, info);
    } finally {
      release.resolve();
    }
  });
});

test.describe("untouched Describe arrival", () => {
  test.use({ hasTouch: true });
  for (const [width, reducedMotion] of [[360, "no-preference"]] as const) {
    test(`Describe starts at the top ${width}/${reducedMotion}`, async ({ page, request }) => {
      await page.setViewportSize({ width, height: width === 360 ? 780 : 844 });
      await page.emulateMedia({ reducedMotion });
      await patchSettings(request, { model: "mock-fast", comfyuiBaseUrl: "" });
      const arrival = async (_kind: string, focused: boolean) => {
        const field = page.getByRole("textbox", { name: COPY.subject.field });
        await expect(field).toBeVisible();
        await expect(page.getByRole("button", { name: "Portraits off: details" })).toBeVisible();
        await page.evaluate(async () => {
          await document.fonts.ready;
          await Promise.all(
            document
              .getAnimations()
              .filter(
                (animation) =>
                  animation.effect?.getComputedTiming().iterations !== Infinity &&
                  animation.timeline === document.timeline &&
                  // Folded controls stay mounted; their unpainted starting
                  // transitions are not arrival motion to wait for.
                  (!(animation.effect instanceof KeyframeEffect) ||
                    !(animation.effect.target instanceof Element) ||
                    animation.effect.target.checkVisibility()),
              )
              .map((animation) => animation.finished.catch(() => {})),
          );
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
        });
        const geometry = await page.locator("[data-creator]").evaluate((element) => {
          const scroller = element.querySelector<HTMLElement>("[data-skip-target]");
          const context = element.querySelector("form > div");
          return {
            top: scroller?.scrollTop,
            context: context?.getBoundingClientRect().toJSON(),
            header: element.querySelector("header")?.getBoundingClientRect().toJSON(),
            viewport: scroller?.getBoundingClientRect().toJSON(),
            focus: document.activeElement?.tagName,
          };
        });
        expect(geometry.top).toBe(0);
        await expect(describeOptions(page)).not.toHaveAttribute("open");
        expect(geometry.context?.top).toBeGreaterThanOrEqual(geometry.header?.bottom ?? Infinity);
        if (focused) await expect(field).toBeFocused();
        else await expect(field).not.toBeFocused();
      };
      const modelsReady = page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/api/models" && response.ok(),
      );
      await page.goto("/characters/create");
      await modelsReady;
      await arrival("plain", true);
      await page.getByRole("button", { name: "Change from Subject" }).tap();
      await page.locator('[data-kind="subject"]').tap();
      await arrival("Change to Subject", true);
      await brainstorm(page, {
        request: brainstormRequest(canary("arrival"), { kind: "subject" }),
        model: "mock-fast",
      });
      await expect(ideaRows(page)).toHaveCount(10);
      await ideaRows(page).first().getByRole("button").first().tap();
      await arrival("from idea", false);
      await describeOptions(page).locator("summary").tap();
      await expect(describeOptions(page)).toHaveAttribute("open", "");
      await page.getByRole("button", { name: BRAINSTORM_COPY.back }).tap();
      await ideaRows(page).first().getByRole("button").first().tap();
      await arrival("back then idea", false);
      // A later real model interaction may reveal the lower form. It is not arrival.
      await choose(page, "Model", "mock-slow");
    });
  }
});

test("the three kinds sit on aligned tracks, each label on one line, Brainstorm a row below", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/characters/create");
  await expect(page.getByRole("textbox", { name: COPY.subject.field })).toBeVisible();
  await page.getByRole("button", { name: "Change from Subject" }).click();
  const kinds = ["subject", "group", "scenario"].map((kind) =>
    page.locator(`[data-kind="${kind}"]`),
  );
  const tracks = await Promise.all(
    kinds.map((kind) =>
      kind.evaluate((choice) => {
        const art = choice.querySelector("[data-art]")?.getBoundingClientRect();
        const title = choice.querySelector("[data-title]")?.getBoundingClientRect();
        const leading = Number.parseFloat(
          getComputedStyle(choice.querySelector("[data-title]") ?? choice).lineHeight,
        );
        return {
          art: art?.height,
          top: title?.top,
          lines: Math.round((title?.height ?? 0) / leading),
        };
      }),
    ),
  );
  for (const kind of ["subject", "group", "scenario"]) {
    await expect(
      page.locator(`[data-kind="${kind}"] [data-illustration="create-${kind}"]`),
    ).toBeVisible();
  }
  for (const track of tracks) {
    expect(track.art).toBe(tracks[0]?.art);
    expect(track.top).toBe(tracks[0]?.top);
    expect(track.lines).toBe(1);
  }
  const brainstorm = await page.locator('[data-stage="brainstorm"]').boundingBox();
  const subject = await kinds[0]?.boundingBox();
  expect(brainstorm?.y ?? 0).toBeGreaterThan((subject?.y ?? 0) + (subject?.height ?? 0));
});

test("Describe's field starts empty with a one-line cue, its example under it, and Create waits for text", async ({
  page,
}) => {
  const cues = {
    subject: "Who they are and what they want.",
    scenario: "The place, the time, who is there.",
  } as const;
  // The narrowest phone: each cue still sets on one line.
  await page.setViewportSize({ width: 360, height: 780 });
  for (const kind of ["subject", "scenario"] as const) {
    await page.goto("/characters/create");
    if (kind !== "subject") {
      await page.getByRole("button", { name: "Change from Subject" }).click();
      await page.locator(`[data-kind="${kind}"]`).click();
    }
    const field = page.getByRole("textbox", { name: COPY[kind].field });
    await expect(field).toHaveValue("");
    await expect(field).toHaveAttribute("placeholder", cues[kind]);
    const fit = await field.evaluate((node) => {
      const style = getComputedStyle(node);
      const cue = getComputedStyle(node, "::placeholder");
      const context = document.createElement("canvas").getContext("2d");
      if (context === null || !(node instanceof HTMLTextAreaElement)) return Number.NaN;
      context.font = cue.font || style.font;
      const room =
        node.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight);
      return room - context.measureText(node.placeholder).width;
    });
    expect(fit).toBeGreaterThanOrEqual(0);
    await expect(field).toHaveAccessibleDescription(/^For example: \S/);
    await expect(page.getByText(/^For example: /)).toBeVisible();
    await choose(page, "Model", "mock-fast");
    const create = page.getByRole("button", { name: COPY[kind].create });
    await expect(create).toBeDisabled();
    await field.fill("A quiet archivist.");
    await expect(create).toBeEnabled();
  }
});

/** The gallery's confirmation after Keep. */
const keptNote = (page: Page, name: string) =>
  page.getByRole("status").filter({ hasText: `Kept ${name}` });

test("Subject: written, four portraits, another picked, and Keep saves exactly one card and its portrait", async ({
  browserName,
  comfy,
  playwright,
  request,
  user,
}) => {
  // A persistent profile, two scans of every server directory and of the profile.
  test.setTimeout(90_000);
  const server = Object.values(APP_SERVERS).find((entry) => entry.origin === appOrigin());
  if (server === undefined) throw new Error("the project names no known app server");
  const scope = await comfy({ mode: "plain" });
  const base = keptBase();
  const name = cardName("subject", base);
  const profile = await openProfile(playwright[browserName], appOrigin(), user);
  const { context, page } = profile;
  try {
    const before = await listCharacters(request);
    const art = await recordArt(page);
    await createCard(page, {
      kind: "subject",
      description: ownerDescription(base),
      model: "mock-fast",
    });
    await expect(heading(page, name)).toBeVisible();
    await expect(page.locator("main")).toContainText(mark(base, "card"));
    await art.expectPortraits(base);
    const radios = portraits(page).getByRole("radio");
    await expectBatch(page);
    await expect(radios.first()).toHaveAccessibleName(`Portrait of ${name}, option 1 of 4`);
    await expect(radios.nth(0)).toHaveAttribute("aria-checked", "true");
    await radios.nth(2).click();
    await expect(radios.nth(2)).toHaveAttribute("aria-checked", "true");
    await expect(radios.nth(0)).toHaveAttribute("aria-checked", "false");

    // Keep sends the picked portrait, and only it, through the existing upload.
    const upload = page.waitForRequest(
      (candidate) =>
        candidate.method() === "PUT" &&
        /^\/api\/characters\/[\w-]+\/portrait$/.test(new URL(candidate.url()).pathname),
    );
    await page.getByRole("button", { name: COPY.subject.keep }).click();
    const sent = (await upload).postDataBuffer() ?? Buffer.alloc(0);
    expect(IMAGES.map((image) => holds(sent, mark(base, image)))).toEqual([
      false,
      false,
      true,
      false,
    ]);
    await expect(keptNote(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
    await expect(page).toHaveURL(/\/characters$/);
    await expect(tile(page, name).locator("img")).toHaveAttribute(
      "src",
      /^\/api\/characters\/[0-9a-f-]+\/portrait\/image\?size=thumb&v=\d+$/,
    );

    const after = await listCharacters(request);
    expect(after).toHaveLength(before.length + 1);
    const kept = after.filter((character) => character.name === name);
    expect(kept).toHaveLength(1);
    expect(kept[0]?.portrait).toEqual(expect.any(Number));
    const portrait = await request.get(`/api/characters/${kept[0]?.id}/portrait/image`);
    expect(portrait.status()).toBe(200);
    await scope.expectClean();
    await context.close();
    expectNoPageFaults(profile);

    /** Where each mark was found: the server's data, temp and home directories, its log, the profile. */
    const log = await readFile(server.log);
    const found = async (what: Parameters<typeof mark>[1]) => {
      const needle = mark(base, what);
      const places: string[] = [];
      for (const [hop, dir] of [
        ["data", server.data],
        ["tmp", server.tmp],
        ["home", server.home],
        ["profile", profile.dir],
      ] as const) {
        const scan =
          hop === "data"
            ? await dataDirContaining(dir, needle)
            : await filesContaining(dir, needle);
        expect(scan.unreadable, `${hop} unverified`).toEqual([]);
        if (scan.hits.length > 0) places.push(hop);
      }
      if (holds(log, needle)) places.push("log");
      return places;
    };
    // The kept card is character data now; nothing else of the draft persisted anywhere.
    expect(await found("card")).toEqual(["data"]);
    for (const draft of ["desc", "prompt", ...IMAGES] as const) {
      // The picked portrait is kept re-encoded, its text chunk stripped, so its mark is gone too.
      expect(await found(draft), draft).toEqual([]);
    }
  } finally {
    await context.close();
    await rm(profile.dir, { recursive: true, force: true });
  }
});

test("Scenario: written with portraits from Atelier's private worker and kept with the first", async ({
  comfy,
  page,
  request,
}) => {
  const scope = await comfy({ mode: "private" });
  const base = keptBase();
  const name = cardName("scenario", base);
  const art = await recordArt(page);
  await createCard(page, {
    kind: "scenario",
    description: ownerDescription(base),
    model: "mock-fast",
  });
  await expect(heading(page, name)).toBeVisible();
  await art.expectPortraits(base);
  await expectBatch(page);
  await page.getByRole("button", { name: COPY.scenario.keep }).click();
  await expect(keptNote(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
  await expect(tile(page, name).locator("img")).toHaveAttribute(
    "src",
    /\/portrait\/image\?size=thumb/,
  );
  const kept = (await listCharacters(request)).filter((character) => character.name === name);
  expect(kept).toEqual([expect.objectContaining({ portrait: expect.any(Number) })]);
  // All four leases were released: the private worker holds nothing of the run.
  await scope.expectClean();
  expect((await scope.state()).released).toBe(4);
});

test("without a ComfyUI address the card is kept without art", async ({ page, request }) => {
  const base = keptBase();
  const name = cardName("subject", base);
  const arts: string[] = [];
  page.on("request", (sent) => {
    if (new URL(sent.url()).pathname === "/api/creator/art") arts.push(sent.url());
  });
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(base),
    model: "mock-fast",
  });
  await expect(heading(page, name)).toBeVisible();
  await expect(page.getByText("No portrait", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: KEEP_WITHOUT_PORTRAIT }).click();
  await expect(keptNote(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
  const kept = (await listCharacters(request)).filter((character) => character.name === name);
  expect(kept).toEqual([expect.objectContaining({ portrait: null })]);
  expect(arts).toEqual([]);
});

test("Keep opens the gallery at the top, its note in view, however far it was scrolled", async ({
  page,
}) => {
  const base = keptBase();
  const name = cardName("subject", base);
  const shelf = keptBase();
  await Promise.all(
    Array.from({ length: 24 }, (_, at) => createCharacterViaApi(page.request, `${shelf} ${at}`)),
  );
  await page.goto("/characters");
  const scroller = page.locator("main [data-skip-target]");
  await expect(
    page.getByRole("list", { name: "Characters" }).getByRole("link").first(),
  ).toBeVisible();
  await scroller.evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

  await createCard(page, {
    kind: "subject",
    description: ownerDescription(base),
    model: "mock-fast",
    onGallery: true,
  });
  await expect(heading(page, name)).toBeVisible();
  await page.getByRole("button", { name: KEEP_WITHOUT_PORTRAIT }).click();
  await expect(keptNote(page, name)).toBeInViewport({ timeout: ART_TIMEOUT });
  await expect(tile(page, name)).toBeInViewport();
});

test("Multiple Subjects: written with both characters and kept as one card", async ({
  page,
  request,
}) => {
  const base = keptBase();
  const name = cardName("group", base);
  await createCard(page, {
    kind: "group",
    description: ownerDescription(base),
    model: "mock-fast",
  });
  await expect(heading(page, name)).toBeVisible();
  const picker = page.getByRole("combobox", { name: "Subject" });
  await expect(picker).toHaveText("Ada Reed");
  await picker.click();
  await page.getByRole("option", { name: "Bo Lind" }).click();
  await expect(picker).toHaveText("Bo Lind");
  await page.getByRole("button", { name: KEEP_WITHOUT_PORTRAIT }).click();
  await expect(keptNote(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
  const kept = (await listCharacters(request)).filter((character) => character.name === name);
  expect(kept).toHaveLength(1);
});

/** How a rim's ending went: the tail closed onto the head (success), and the light faded. */
interface RimEnding {
  closed: boolean;
  faded: boolean;
}

/**
 * Before the page loads: records each rim's ending, in order, once the rim
 * component has started it (components/lamplight.tsx).
 */
function recordRimEndings() {
  const endings: RimEnding[] = [];
  (window as unknown as { rimEndings: RimEnding[] }).rimEndings = endings;
  new MutationObserver((records) => {
    for (const { target } of records) {
      if (!(target instanceof Element) || target.getAttribute("data-lamplight") !== "ending")
        continue;
      setTimeout(() => {
        const tail = target.querySelector('[data-rim="tail"]');
        const closed = (tail?.getAnimations() ?? []).some(
          (animation) =>
            animation.effect instanceof KeyframeEffect &&
            animation.effect.getKeyframes().some(
              (frame) =>
                String(frame.strokeDasharray)
                  .match(/[\d.]+/g)
                  ?.map(Number)
                  .join() === "100,0",
            ),
        );
        const faded = (target.querySelector("g")?.getAnimations() ?? []).some(
          (animation) => !(animation instanceof CSSAnimation),
        );
        endings.push({ closed, faded });
      }, 60);
    }
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-lamplight"] });
}

const rimEndings = (page: Page) =>
  page.evaluate(() => (window as unknown as { rimEndings: RimEnding[] }).rimEndings);

const CLOSED: RimEnding = { closed: true, faded: true };

test("a finished card's frame closes its light before the showcase, with portraits off", async ({
  page,
}) => {
  await page.addInitScript(recordRimEndings);
  const base = keptBase();
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(base),
    model: "mock-slow",
  });
  // Describe also says "Portraits off" until its view transition starts writing.
  // Keep belongs to the showcase, which follows the frame's closing and fading.
  await expect(page.getByRole("button", { name: KEEP_WITHOUT_PORTRAIT })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByText("No portrait", { exact: true })).toBeVisible({ timeout: 20_000 });
  expect(await rimEndings(page)).toEqual([CLOSED]);
  await expect(page.locator(".lamplight-rim")).toHaveCount(0);
});

test("on a phone the card's light closes, then the art's frame carries it and closes on the first batch", async ({
  comfy,
  page,
}) => {
  await comfy({ mode: "plain" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(recordRimEndings);
  // The art waits until the card's light has closed and the art's rim runs.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/creator/art", async (route) => {
    await held;
    await route.continue().catch(() => {});
  });
  try {
    const base = keptBase();
    await createCard(page, {
      kind: "subject",
      description: ownerDescription(base),
      model: "mock-slow",
    });
    await expect.poll(() => rimEndings(page), { timeout: 20_000 }).toEqual([CLOSED]);
    await expect(page.locator('.lamplight-rim[data-lamplight="busy"]')).toHaveCount(1);
    release();
    await expectBatch(page);
    await expect.poll(() => rimEndings(page), { timeout: ART_TIMEOUT }).toEqual([CLOSED, CLOSED]);
  } finally {
    release();
  }
});

test("a ComfyUI failure says portraits are unavailable and the card can still be kept", async ({
  comfy,
  page,
  request,
}) => {
  const scope = await comfy({ mode: "plain", fail: true });
  const base = keptBase();
  const name = cardName("subject", base);
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(base),
    model: "mock-fast",
  });
  await expect(
    page.getByText("Portraits unavailable. Try the art again or keep the card without it."),
  ).toBeVisible({ timeout: ART_TIMEOUT });
  await expect(page.getByRole("button", { name: "Try the art again" })).toBeVisible();
  await expect(portraits(page)).toHaveCount(0);
  await scope.expectClean();
  await page.getByRole("button", { name: KEEP_WITHOUT_PORTRAIT }).click();
  await expect(keptNote(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
  const kept = (await listCharacters(request)).filter((character) => character.name === name);
  expect(kept).toEqual([expect.objectContaining({ portrait: null })]);
});

test("a failed New art keeps the current portraits and the choice", async ({ comfy, page }) => {
  const scope = await comfy({ mode: "plain" });
  const base = keptBase();
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(base),
    model: "mock-fast",
  });
  const radios = portraits(page).getByRole("radio");
  await expectBatch(page);
  await radios.nth(1).click();
  await expect(radios.nth(1)).toHaveAttribute("aria-checked", "true");
  await scope.expectClean();
  // ComfyUI now fails every run.
  await scope.configure({ mode: "plain", fail: true });
  await page.getByRole("button", { name: "New art" }).click();
  await expect(page.getByText("New art failed. The current portraits are kept.")).toBeVisible({
    timeout: ART_TIMEOUT,
  });
  await expectBatch(page);
  await expect(radios.nth(1)).toHaveAttribute("aria-checked", "true");
  await scope.expectClean();
  expect((await scope.state()).prompts).toBe(1);
});

test("portraits show as they finish: places held, the choice kept, and Keep leads from the first", async ({
  comfy,
  page,
}) => {
  const scope = await comfy({ hold: true, after: 2 });
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(keptBase()),
    model: "mock-fast",
  });
  const radios = portraits(page).getByRole("radio");
  await expect(radios).toHaveCount(2, { timeout: ART_TIMEOUT });
  await expect(radios.nth(0)).toHaveAttribute("aria-checked", "true");
  await expect(portraits(page).locator('[data-place="held"]')).toHaveCount(2);
  // The run goes on under them: its stage and Stop stay, and the next batch's choices wait.
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  await expect(page.getByRole("button", { name: "New art" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: COPY.subject.keep })).toBeVisible();
  await expect(page.getByRole("button", { name: KEEP_BEFORE_PORTRAITS })).toHaveCount(0);

  await radios.nth(1).click();
  await expect(radios.nth(1)).toHaveAttribute("aria-checked", "true");
  const box = () =>
    portraits(page).evaluate((group) => {
      const { x, y, width, height } = group.getBoundingClientRect();
      return [x, y, width, height].map(Math.round);
    });
  const before = await box();
  await scope.release();
  await expectBatch(page);
  await expect(page.getByRole("button", { name: "New art" })).toBeEnabled({ timeout: ART_TIMEOUT });
  await expect(radios.nth(1)).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("[data-place]")).toHaveCount(0);
  expect(await box()).toEqual(before);
  await scope.expectClean();
});

test("Keep with a portrait in hand saves it and ends the rest of the run", async ({
  comfy,
  page,
  request,
}) => {
  const scope = await comfy({ stall: true, after: 1 });
  const base = keptBase();
  const name = cardName("subject", base);
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(base),
    model: "mock-fast",
  });
  await expect(portraits(page).getByRole("radio")).toHaveCount(1, { timeout: ART_TIMEOUT });
  await expect.poll(async () => (await scope.state()).running).toBe(true);
  let sent: Buffer = Buffer.alloc(0);
  await page.route("**/api/characters/*/portrait", async (route) => {
    sent = route.request().postDataBuffer() ?? sent;
    await route.continue();
  });
  await page.getByRole("button", { name: COPY.subject.keep }).click();
  await expect(keptNote(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
  expect(holds(sent, mark(base, "img0"))).toBe(true);
  const kept = (await listCharacters(request)).filter((character) => character.name === name);
  expect(kept).toEqual([expect.objectContaining({ portrait: expect.any(Number) })]);
  await scope.expectClean();
  expect(await scope.state()).toMatchObject({ prompts: 2, interrupted: 1 });
});

test("Keep without portrait saves the card alone while the first portrait is being made", async ({
  comfy,
  page,
  request,
}) => {
  const scope = await comfy({ stall: true });
  const base = keptBase();
  const name = cardName("subject", base);
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(base),
    model: "mock-fast",
  });
  const keep = page.getByRole("button", { name: KEEP_BEFORE_PORTRAITS });
  await expect(keep).toBeVisible();
  await expect.poll(async () => (await scope.state()).running, { timeout: ART_TIMEOUT }).toBe(true);
  await keep.click();
  await expect(keptNote(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
  const kept = (await listCharacters(request)).filter((character) => character.name === name);
  expect(kept).toEqual([expect.objectContaining({ portrait: null })]);
  await scope.expectClean();
});

test("a run that fails or is stopped part way keeps what arrived and says how many", async ({
  comfy,
  page,
}) => {
  const scope = await comfy({ fail: true, after: 2 });
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(keptBase()),
    model: "mock-fast",
  });
  const radios = portraits(page).getByRole("radio");
  await expect(page.getByText("2 of 4 portraits arrived before the art failed.")).toBeVisible({
    timeout: ART_TIMEOUT,
  });
  await expect(radios).toHaveCount(2);
  await expect(page.locator('[data-place="held"]')).toHaveCount(0);
  await radios.nth(1).click();
  await expect(radios.nth(1)).toHaveAttribute("aria-checked", "true");

  // The next run's first portrait replaces them and is chosen; Stop then keeps it.
  await scope.expectClean();
  await scope.configure({ stall: true, after: 1 });
  const newArt = page.getByRole("button", { name: "New art" });
  await newArt.click();
  await expect(radios).toHaveCount(1, { timeout: ART_TIMEOUT });
  await expect(radios.nth(0)).toHaveAttribute("aria-checked", "true");
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByText("Art stopped. 1 of 4 portraits arrived.")).toBeVisible();
  await expect(newArt).toBeFocused();
  await expect(radios).toHaveCount(1);
  await expect(page.getByRole("button", { name: COPY.subject.keep })).toBeVisible();
  await scope.expectClean();
});

test("the workflow under New art paints the next batch without writing the card again", async ({
  comfy,
  page,
}) => {
  const scope = await comfy({ mode: "plain" });
  const base = keptBase();
  let cards = 0;
  page.on("request", (sent) => {
    if (new URL(sent.url()).pathname === "/api/creator/card") cards += 1;
  });
  const art = await recordArt(page);
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(base),
    model: "mock-fast",
  });
  await art.expectPortraits(base);
  await expectBatch(page);
  const newArt = page.getByRole("button", { name: "New art" });
  const workflow = page.getByRole("combobox", { name: "Workflow", exact: true });
  // Folded, Options names the choices it holds.
  const summary = page.getByRole("group", { name: "Next art" }).locator("summary");
  await expect(workflow).toBeHidden();
  await expect(summary).toHaveText(
    "Options· Workflow MiniMax H3 Image· Prompt model mock-fast· Reasoning Model default",
  );
  await openArtOptions(page);
  await expect(summary).toHaveText("Options", { useInnerText: true });
  await expect(workflow).toHaveText("MiniMax H3 Image");

  // The mock ComfyUI holds only the default workflow's model files.
  await choose(page, "Workflow", "Studio Second");
  const checked = page.waitForRequest("**/api/creator/art/status?*");
  await newArt.click();
  expect(new URL((await checked).url()).searchParams.get("workflow")).toBe("studio-second");
  await expect(page.getByText("New art failed. The current portraits are kept.")).toBeVisible({
    timeout: ART_TIMEOUT,
  });
  await expect(page.getByText(/missing nodes or models the chosen workflow needs/)).toBeVisible();
  await expectBatch(page);

  await choose(page, "Workflow", "MiniMax H3 Image");
  const painted = page.waitForRequest(
    (sent) => new URL(sent.url()).pathname === "/api/creator/art" && sent.method() === "POST",
  );
  await newArt.click();
  expect((await painted).postDataJSON()).toMatchObject({ workflow: "h3-image" });
  // A second whole batch, painted and shown; the skipped run reached neither the app server's art route nor ComfyUI.
  await art.expectPortraits(base, 2);
  await expect(newArt).toBeEnabled({ timeout: ART_TIMEOUT });
  await expect(page.getByText("New art failed")).toHaveCount(0);
  await expectBatch(page);
  expect((await scope.state()).prompts).toBe(8);
  await scope.expectClean();
  expect(cards).toBe(1);
});

test("Subject composition is chosen before its first batch and changed with the prompt model under New art", async ({
  comfy,
  page,
}) => {
  const scope = await comfy({ mode: "plain" });
  const base = keptBase();
  let cards = 0;
  page.on("request", (sent) => {
    if (new URL(sent.url()).pathname === "/api/creator/card") cards += 1;
  });
  const artRequest = () =>
    page.waitForRequest(
      (sent) => new URL(sent.url()).pathname === "/api/creator/art" && sent.method() === "POST",
    );
  const art = await recordArt(page);
  await page.goto("/characters");
  await page.getByRole("button", { name: "Create with AI" }).first().click();
  await page.getByRole("textbox", { name: COPY.subject.field }).fill(ownerDescription(base));
  await choose(page, "Model", "mock-fast");
  await choose(page, "Reasoning", "Extra high");
  const composition = page.getByRole("group", { name: "Composition", exact: true });
  await expect(composition.getByRole("button", { name: "Regular", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await composition.getByRole("button", { name: "Diptych", exact: true }).click();
  const first = artRequest();
  await page.getByRole("button", { name: COPY.subject.create }).click();
  expect((await first).postDataJSON()).toMatchObject({
    model: "mock-fast",
    reasoning: "xhigh",
    composition: "diptych",
  });
  await art.expectPortraits(base);
  await expectBatch(page);

  await openArtOptions(page);
  const promptModel = page.getByRole("combobox", { name: "Prompt model", exact: true });
  await expect(promptModel).toHaveText("mock-fast");
  // mock-lowonly offers only low reasoning, the nearest level under the card's, so its image prompt goes at low.
  await choose(page, "Prompt model", "mock-lowonly");
  await expect(composition.getByRole("button", { name: "Diptych", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await composition.getByRole("button", { name: "Regular", exact: true }).click();
  const next = artRequest();
  const newArt = page.getByRole("button", { name: "New art" });
  await newArt.click();
  expect((await next).postDataJSON()).toMatchObject({
    model: "mock-lowonly",
    reasoning: "low",
    composition: "regular",
  });
  await art.expectPortraits(base, 2);
  await expect(newArt).toBeEnabled({ timeout: ART_TIMEOUT });
  await expect(page.getByText("New art failed")).toHaveCount(0);
  await expect(promptModel).toHaveText("mock-lowonly");

  // Its own effort, from the levels the model offers.
  const reasoning = page.getByRole("combobox", { name: "Reasoning", exact: true });
  await expect(reasoning).toHaveText("Low");
  await choose(page, "Reasoning", "Model default");
  const third = artRequest();
  await newArt.click();
  const own = (await third).postDataJSON();
  expect(own).toMatchObject({ model: "mock-lowonly" });
  expect(own).not.toHaveProperty("reasoning");
  await art.expectPortraits(base, 3);
  await expect(newArt).toBeEnabled({ timeout: ART_TIMEOUT });
  await scope.expectClean();
  expect(cards).toBe(1);
});

test("Settings' image prompt model writes the first batch's prompt and leads the Prompt model", async ({
  comfy,
  page,
  request,
}) => {
  const scope = await comfy({ mode: "plain" });
  const base = keptBase();
  await patchSettings(request, { imagePromptModel: "mock-lowonly" });
  const art = await recordArt(page);
  const first = page.waitForRequest(
    (sent) => new URL(sent.url()).pathname === "/api/creator/art" && sent.method() === "POST",
  );
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(base),
    model: "mock-fast",
  });
  expect((await first).postDataJSON()).toMatchObject({ model: "mock-lowonly" });
  await art.expectPortraits(base);
  await openArtOptions(page);
  await expect(page.getByRole("combobox", { name: "Prompt model", exact: true })).toHaveText(
    "mock-lowonly",
  );
  await scope.expectClean();
});

test("Look is chosen before the first batch, rides as a look tag, and Auto sends none", async ({
  comfy,
  page,
}) => {
  const scope = await comfy({ mode: "plain" });
  const base = keptBase();
  const artRequest = () =>
    page.waitForRequest(
      (sent) => new URL(sent.url()).pathname === "/api/creator/art" && sent.method() === "POST",
    );
  const art = await recordArt(page);
  await page.goto("/characters");
  await page.getByRole("button", { name: "Create with AI" }).first().click();
  await page.getByRole("textbox", { name: COPY.subject.field }).fill(ownerDescription(base));
  await choose(page, "Model", "mock-fast");
  await expect(page.getByRole("combobox", { name: "Look", exact: true })).toHaveText("Auto");
  await choose(page, "Look", "Vintage film");
  const first = artRequest();
  await page.getByRole("button", { name: COPY.subject.create }).click();
  expect((await first).postDataJSON()).toMatchObject({ look: "film" });
  await art.expectPortraits(base);
  await expectBatch(page);
  // The metaprompt stays the approved one; the owner's look follows the notes in the user turn.
  const [call] = (await upstreamRecords(mark(base, "card"))).filter(
    (record) => record.messages[0]?.content === ART_METAPROMPTS.h3.subject,
  );
  expect(call?.messages[1]?.content).toContain("<look>\nfilm\n</look>");

  const newArt = page.getByRole("button", { name: "New art" });
  await expect(page.getByRole("combobox", { name: "Look", exact: true })).toHaveText(
    "Vintage film",
  );
  await choose(page, "Look", "Auto");
  const next = artRequest();
  await newArt.click();
  expect((await next).postDataJSON()).not.toHaveProperty("look");
  await art.expectPortraits(base, 2);
  await expect(newArt).toBeEnabled({ timeout: ART_TIMEOUT });
  await scope.expectClean();
});

test("a direction under the four steers the next image prompt, and Enter paints it", async ({
  comfy,
  page,
}) => {
  const scope = await comfy({ mode: "plain" });
  const base = keptBase();
  const direction = `Golden hour on a rooftop ${mark(base, "steer")}`;
  const art = await recordArt(page);
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(base),
    model: "mock-fast",
  });
  await art.expectPortraits(base);
  await expectBatch(page);

  const field = page.getByRole("textbox", { name: "Direction for the next art" });
  await field.fill(`  ${direction}  `);
  const painted = page.waitForRequest(
    (sent) => new URL(sent.url()).pathname === "/api/creator/art" && sent.method() === "POST",
  );
  await field.press("Enter");
  expect((await painted).postDataJSON()).toMatchObject({ direction });
  await art.expectPortraits(base, 2);
  await expect(page.getByRole("button", { name: "New art" })).toBeEnabled({
    timeout: ART_TIMEOUT,
  });
  // The approved metaprompt goes as it is; the direction follows the notes in the user turn.
  const [call] = await upstreamRecords(mark(base, "steer"));
  expect(call?.messages[0]).toEqual({ role: "system", content: ART_METAPROMPTS.h3.subject });
  expect(call?.messages[1]?.content.endsWith(`<direction>\n${direction}\n</direction>`)).toBe(true);
  // It stays to be refined, without a line break from Enter.
  await expect(field).toHaveValue(`  ${direction}  `);
  await scope.expectClean();
});

test("Discard returns to the description with its text kept", async ({ page, request }) => {
  const base = keptBase();
  const description = ownerDescription(base);
  const name = cardName("subject", base);
  const before = await listCharacters(request);
  await createCard(page, { kind: "subject", description, model: "mock-fast" });
  await expect(heading(page, name)).toBeVisible();
  await showcaseAction(page, "Discard");
  await expect(page.getByRole("textbox", { name: COPY.subject.field })).toHaveValue(description);
  await expect(heading(page, name)).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText(mark(base, "card"));
  expect(await listCharacters(request)).toHaveLength(before.length);
});

test("a card cut off at the output ceiling says the model ran out of room", async ({ page }) => {
  const base = keptBase();
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(base, "cut"),
    model: "mock-fast",
  });
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "The model ran out of room before the card was complete." }),
  ).toContainText("choose a lower reasoning effort");
  // What was written stays; nothing was sent again.
  await expect(page.locator("main")).toContainText(cardName("subject", base));
  expect(await upstreamRecords(mark(base, "desc"))).toHaveLength(1);
  await expect(page.getByRole("button", { name: "Rewrite" })).toBeVisible();
  await expect(page.getByRole("button", { name: COPY.subject.keep })).toHaveCount(0);
});

test("a first draft missing parts is written again at once and ends as a valid card", async ({
  page,
}) => {
  const base = keptBase();
  const name = cardName("subject", base);
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(base, "retry"),
    model: "mock-fast",
  });
  await expect(
    page.getByText("The first draft was missing parts, so the card is being written again."),
  ).toBeVisible();
  await expect(heading(page, name)).toBeVisible();
  await expect(page.getByRole("button", { name: KEEP_WITHOUT_PORTRAIT })).toBeVisible();
  await expect(page.getByText("The first draft was missing parts", { exact: false })).toHaveCount(
    0,
  );
  // The first draft is gone from the screen; the second is the card shown.
  await expect(page.locator("main")).not.toContainText(mark(base, "draft"));
  await expect(page.locator("main")).toContainText(mark(base, "card"));
  const calls = await upstreamRecords(mark(base, "desc"));
  expect(calls).toHaveLength(2);
  expect(calls[1]?.messages.map((message) => message.role)).toEqual([
    "system",
    "user",
    "assistant",
    "user",
  ]);
});

test("while the model thinks, the Writing screen says so until the card's text arrives", async ({
  page,
}) => {
  const base = keptBase();
  const name = cardName("subject", base);
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(base, "think"),
    model: "mock-fast",
  });
  const thinking = page.getByRole("main").getByText("Thinking", { exact: true });
  await expect(thinking.first()).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "The model is thinking." })).toHaveCount(
    1,
  );
  await expect(heading(page, name)).toBeVisible();
  await expect(thinking).toHaveCount(0);
  // Nothing of the reasoning reached the page.
  await expect(page.locator("main")).not.toContainText("Weighing the card");
});

test("a typed model ID the provider does not list is kept and written with", async ({ page }) => {
  const typed = "vendor/typed-writer";
  await page.goto("/characters");
  await page.getByRole("button", { name: "Create with AI" }).first().click();
  await page.getByRole("textbox", { name: COPY.subject.field }).fill(ownerDescription(keptBase()));
  const model = page.getByRole("combobox", { name: "Model", exact: true });
  await model.click();
  await page.getByRole("combobox", { name: "Find a model", exact: true }).fill(typed);
  await page.keyboard.press("Enter");
  await expect(model).toHaveText(typed);
  // Kept through a change of kind, not dropped for being unlisted.
  await page.getByRole("button", { name: "Change from Subject" }).click();
  await page.locator('[data-kind="subject"]').click();
  await expect(model).toHaveText(typed);
  const sent = page.waitForRequest("**/api/creator/card");
  await page.getByRole("button", { name: COPY.subject.create }).click();
  expect((await sent).postDataJSON()).toMatchObject({ model: typed });
});

test("the reasoning effort narrows to the model's levels and goes with the card request", async ({
  page,
}) => {
  const base = keptBase();
  await page.goto("/characters");
  await page.getByRole("button", { name: "Create with AI" }).first().click();
  await page.getByRole("textbox", { name: COPY.subject.field }).fill(ownerDescription(base));
  const reasoning = page.getByRole("combobox", { name: "Reasoning", exact: true });

  await choose(page, "Model", "mock-lowonly");
  await reasoning.click();
  await expect(page.getByRole("option")).toHaveText(["Model default", "Low"]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);

  await choose(page, "Model", "mock-fast");
  await choose(page, "Reasoning", "Extra high");
  // A model without the level writes at the nearest lower one it offers; the pick returns with a model that has it.
  await choose(page, "Model", "mock-lowonly");
  await expect(reasoning).toHaveText("Low");
  await choose(page, "Model", "mock-fast");
  await expect(reasoning).toHaveText("Extra high");
  // With nothing lower offered it writes at its default.
  await choose(page, "Reasoning", "Minimal");
  await choose(page, "Model", "mock-lowonly");
  await expect(reasoning).toHaveText("Model default");
  await choose(page, "Model", "mock-fast");
  await expect(reasoning).toHaveText("Minimal");
  await choose(page, "Reasoning", "Extra high");
  // Model default chosen while a lower level stands in for the pick replaces the pick.
  await choose(page, "Model", "mock-lowonly");
  await choose(page, "Reasoning", "Model default");
  await choose(page, "Model", "mock-fast");
  await expect(reasoning).toHaveText("Model default");
  // A pick made after the screen opened with one survives a model without it.
  await choose(page, "Reasoning", "Low");
  await page.getByRole("button", { name: "Change from Subject" }).click();
  await page.locator('[data-kind="subject"]').click();
  await expect(reasoning).toHaveText("Low");
  await choose(page, "Reasoning", "Maximum");
  await choose(page, "Model", "mock-lowonly");
  await expect(reasoning).toHaveText("Low");
  await choose(page, "Model", "mock-fast");
  await expect(reasoning).toHaveText("Maximum");
  await choose(page, "Reasoning", "Extra high");

  const sent = page.waitForRequest("**/api/creator/card");
  await page.getByRole("button", { name: COPY.subject.create }).click();
  expect((await sent).postDataJSON()).toMatchObject({ model: "mock-fast", reasoning: "xhigh" });
  await expect(heading(page, cardName("subject", base))).toBeVisible();
});

test("the portrait workflow is chosen beside the model, checked against ComfyUI and kept", async ({
  comfy,
  page,
}) => {
  const openDescribe = async () => {
    await page.goto("/characters");
    await page.getByRole("button", { name: "Create with AI" }).first().click();
  };
  const workflow = page.getByRole("combobox", { name: "Workflow", exact: true });
  const portraitsStatus = (state: string) =>
    page.getByRole("button", { name: `Portraits ${state}: details` });

  // Without a ComfyUI address there is nothing to choose.
  await openDescribe();
  await expect(portraitsStatus("off")).toBeVisible();
  await expect(workflow).toHaveCount(0);

  await comfy({ mode: "plain" });
  await openDescribe();
  await expect(workflow).toHaveText("MiniMax H3 Image");
  await expect(portraitsStatus("available")).toBeVisible();
  await workflow.click();
  // The bundled workflows and, in file name order among them, the external directory's.
  await expect(page.getByRole("option")).toContainText(["MiniMax H3 Image", "Studio Second"]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);

  // The mock ComfyUI holds only the default workflow's model files.
  const saved = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/settings" &&
      response.request().method() === "PATCH",
  );
  await choose(page, "Workflow", "Studio Second");
  await expect(portraitsStatus("unavailable")).toBeVisible();
  expect((await saved).status()).toBe(200);
  await page.reload();
  await openDescribe();
  await expect(workflow).toHaveText("Studio Second");

  await choose(page, "Workflow", "MiniMax H3 Image");
  await expect(portraitsStatus("available")).toBeVisible();
});

test("leaving while Keep saves waits for it, saying so, and the card is kept once", async ({
  page,
  request,
}) => {
  const base = keptBase();
  const name = cardName("subject", base);
  const before = await listCharacters(request);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/characters", async (route) => {
    if (route.request().method() === "POST") await held;
    await route.continue();
  });
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(base),
    model: "mock-fast",
  });
  await expect(heading(page, name)).toBeVisible();
  await page.getByRole("button", { name: KEEP_WITHOUT_PORTRAIT }).click();
  await expect(page.getByRole("button", { name: "Keeping…" })).toBeVisible();

  await page.getByRole("main").getByRole("link", { name: "Characters", exact: true }).click();
  const guard = page.getByRole("alertdialog", { name: "Keeping this character…" });
  await expect(guard).toBeVisible();
  // Nothing offers to lose a card that is being saved.
  await expect(guard.getByRole("button", { name: "Leave" })).toHaveCount(0);
  await expect(page).toHaveURL(/\/characters\/create$/);

  release();
  await expect(page).toHaveURL(/\/characters$/, { timeout: ART_TIMEOUT });
  const after = await listCharacters(request);
  expect(after).toHaveLength(before.length + 1);
  expect(after.filter((character) => character.name === name)).toHaveLength(1);
});

test("a failed portrait upload leaves the card kept and Try the portrait again completes it", async ({
  comfy,
  page,
  request,
}) => {
  await comfy({ mode: "plain" });
  const base = keptBase();
  const name = cardName("subject", base);
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(base),
    model: "mock-fast",
  });
  await expectBatch(page);
  const uploads = "**/api/characters/*/portrait";
  await page.route(uploads, (route) =>
    route.request().method() === "PUT"
      ? route.fulfill({ status: 500, json: { error: "internal" } })
      : route.continue(),
  );
  await page.getByRole("button", { name: COPY.subject.keep }).click();
  await expect(page.getByRole("alert")).toContainText(`Kept ${name} without its portrait.`, {
    timeout: ART_TIMEOUT,
  });
  const retry = page.getByRole("button", { name: "Try the portrait again" });
  await expect(retry).toBeVisible();
  let kept = (await listCharacters(request)).filter((character) => character.name === name);
  expect(kept).toEqual([expect.objectContaining({ portrait: null })]);

  await page.unroute(uploads);
  await retry.click();
  await expect(keptNote(page, name)).toBeVisible({ timeout: ART_TIMEOUT });
  kept = (await listCharacters(request)).filter((character) => character.name === name);
  expect(kept).toEqual([expect.objectContaining({ portrait: expect.any(Number) })]);
});

test("the Portraits group is chosen with the keyboard", async ({ comfy, page }) => {
  await comfy({ mode: "plain" });
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(keptBase()),
    model: "mock-fast",
  });
  const radios = portraits(page).getByRole("radio");
  await expectBatch(page);
  await radios.nth(0).focus();
  const expectChosen = async (index: number) => {
    await expect(radios.nth(index)).toHaveAttribute("aria-checked", "true");
    await expect(radios.nth(index)).toBeFocused();
    // One stop in the tab order: the chosen option.
    await expect(portraits(page).locator('[tabindex="0"]')).toHaveAttribute(
      "data-option",
      String(index),
    );
  };
  for (const [key, index] of [
    ["ArrowRight", 1],
    ["ArrowDown", 2],
    ["End", 3],
    ["ArrowRight", 0],
    ["ArrowLeft", 3],
    ["Home", 0],
  ] as const) {
    await page.keyboard.press(key);
    await expectChosen(index);
  }
});

test("the chosen portrait opens larger and lays back in its place by Close or a click beside it", async ({
  comfy,
  page,
}) => {
  await comfy({ mode: "plain" });
  const base = keptBase();
  const name = cardName("subject", base);
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(base),
    model: "mock-fast",
  });
  await expectBatch(page);
  const label = `Portrait of ${name}, option 1 of 4`;
  // A CSS locator, as the modal viewer hides the rest of the page from the accessibility tree.
  const trigger = page.locator(`button[aria-label="${label}: show larger"]`);
  const viewer = page.getByRole("dialog", { name: label });
  const frame = await trigger.boundingBox();
  // Each morph's named groups, once its pseudo-element tree is built.
  await page.evaluate(() => {
    const start = document.startViewTransition.bind(document);
    const morphs: string[][] = [];
    Object.assign(window, { viewerMorphs: morphs });
    document.startViewTransition = (options) => {
      const transition = start(options);
      void transition.ready.then(
        () => {
          const groups = new Set<string>();
          for (const animation of document.getAnimations()) {
            const part = (animation.effect as KeyframeEffect | null)?.pseudoElement ?? "";
            const group = /^::view-transition-(?:group|old|new|image-pair)\((.+)\)$/.exec(
              part,
            )?.[1];
            if (group !== undefined) groups.add(group);
          }
          morphs.push([...groups].sort());
        },
        (error: unknown) => {
          // A newer transition took over before ready settled; keep other failures uncaught.
          if (error instanceof DOMException && error.name === "AbortError") return;
          throw error;
        },
      );
      return transition;
    };
  });
  const morphs = () =>
    page.evaluate(() => (window as unknown as { viewerMorphs: string[][] }).viewerMorphs);

  await trigger.click();
  await expect(viewer).toBeVisible();
  await expect(trigger).toHaveCSS("visibility", "hidden");
  const art = viewer.getByRole("img", { name: label });
  await expect
    .poll(async () => (await art.boundingBox())?.height ?? 0)
    .toBeGreaterThan(frame?.height ?? Infinity);
  // Wait for the opening transition to record before Close starts the next one and can skip it.
  await expect.poll(async () => (await morphs()).length).toBe(1);
  await viewer.getByRole("button", { name: "Close the portrait" }).click();
  await expect(viewer).toHaveCount(0);
  await expect(trigger).toHaveCSS("visibility", "visible");
  await expect(trigger).toBeFocused();
  // The art travels alone over the page's crossfade: the card's heading, frame and Keep bar
  // keep their place beneath the veil rather than lifting above the art as groups of their own.
  await expect.poll(async () => (await morphs()).length).toBe(2);
  expect(await morphs()).toEqual([
    ["portrait-viewer", "root"],
    ["portrait-viewer", "root"],
  ]);

  await trigger.click();
  await expect(viewer).toBeVisible();
  await page.mouse.click(4, 4);
  await expect(viewer).toHaveCount(0);
  await expect(trigger).toBeFocused();

  // By keyboard, its focus drawn inside the frame, which clips anything outside.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveCSS("outline-style", "solid");
  await expect(trigger).toHaveCSS("outline-offset", "-2px");
  await page.keyboard.press("Enter");
  await expect(viewer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("Stop ends New art at once, keeps the portraits and the choice, and returns focus to New art", async ({
  comfy,
  page,
}) => {
  await comfy({ mode: "plain" });
  const base = keptBase();
  // New art reaches the server only once released.
  let runs = 0;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/creator/art", async (route) => {
    if (++runs > 1) await held;
    await route.continue().catch(() => {});
  });
  try {
    await createCard(page, {
      kind: "subject",
      description: ownerDescription(base),
      model: "mock-fast",
    });
    const radios = portraits(page).getByRole("radio");
    await expectBatch(page);
    await radios.nth(2).click();
    const newArt = page.getByRole("button", { name: "New art" });
    await newArt.click();
    await expect(
      page.getByRole("status").filter({ hasText: "Preparing the art request" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Stop" }).click();
    await expect(newArt).toBeEnabled();
    await expect(newArt).toBeFocused();
    await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);
    await expect(page.getByText("New art failed")).toHaveCount(0);
    await expectBatch(page);
    await expect(radios.nth(2)).toHaveAttribute("aria-checked", "true");

    // A run that ends while Stop holds focus hands it to New art, not to the page.
    await newArt.click();
    const stop = page.getByRole("button", { name: "Stop" });
    await stop.focus();
    release();
    await expect(newArt).toBeFocused({ timeout: ART_TIMEOUT });
    await expect(stop).toHaveCount(0);
    await expectBatch(page);
  } finally {
    release();
  }
});

test("new art arriving while the portrait is open replaces it in the viewer", async ({
  comfy,
  page,
}) => {
  await comfy({ mode: "plain" });
  const base = keptBase();
  const name = cardName("subject", base);
  // New art waits until the viewer is open.
  let runs = 0;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/creator/art", async (route) => {
    if (++runs > 1) await held;
    await route.continue();
  });
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(base),
    model: "mock-fast",
  });
  await expectBatch(page);
  const newArt = page.getByRole("button", { name: "New art" });
  await newArt.click();
  await expect(
    page.getByRole("status").filter({ hasText: "Preparing the art request" }),
  ).toBeVisible();
  await expect(newArt).toBeDisabled();
  const label = `Portrait of ${name}, option 1 of 4`;
  const trigger = page.locator(`button[aria-label="${label}: show larger"]`);
  const viewer = page.getByRole("dialog", { name: label });
  await trigger.click();
  await expect(viewer).toBeVisible();
  release();
  // The open viewer hides the page from role queries; Stop leaves once the run is over.
  await expect(page.locator("button").filter({ hasText: /^Stop$/ })).toHaveCount(0, {
    timeout: ART_TIMEOUT,
  });
  await expect(viewer.getByRole("img", { name: label })).toBeVisible();
  await viewer.getByRole("button", { name: "Close the portrait" }).click();
  await expect(viewer).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expectBatch(page);
});

test("under reduced motion the reveal completes and the art arriving moves no focus", async ({
  comfy,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await comfy({ mode: "plain" });
  const base = keptBase();
  // The art waits until the owner's focus is placed.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/creator/art", async (route) => {
    await held;
    await route.continue();
  });
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(base),
    model: "mock-fast",
  });
  await expect(heading(page, cardName("subject", base))).toBeVisible();
  // Keeping before the portraits arrive is allowed, and says what it keeps.
  const without = page.getByRole("button", { name: KEEP_BEFORE_PORTRAITS });
  await expect(without).toBeVisible();
  await expect(without).toHaveCSS("border-style", "solid");
  await expect(page.getByRole("button", { name: COPY.subject.keep })).toHaveCount(0);
  const more = page.getByRole("button", { name: "More" });
  await more.focus();
  await expect(more).toBeFocused();
  release();
  await expectBatch(page);
  await expect(page.getByRole("button", { name: COPY.subject.keep })).toBeVisible();
  await expect(more).toBeFocused();
  // The frame and the alternates end fully shown, without the blur of the full reveal.
  const frame = page.locator("canvas.develop-in");
  await expect(frame).toHaveCount(1);
  await expect(frame).toHaveCSS("filter", "none");
  await expect(frame).toHaveCSS("opacity", "1");
  await expect(portraits(page)).toHaveCSS("opacity", "1");
  await expect(more).toBeFocused();
});

test("a card's markdown image, link and raw HTML load nothing and link nowhere", async ({
  page,
}) => {
  const base = keptBase();
  await createCard(page, {
    kind: "subject",
    description: ownerDescription(base),
    model: "mock-hostile",
  });
  await expect(heading(page, cardName("subject", base))).toBeVisible();
  const main = page.locator("main");
  await expect(main).toContainText(mark(base, "card"));
  // The prose is there as text: the link's words, the raw tag and the bare URL.
  await expect(main).toContainText("the harbour board");
  await expect(main.locator("img")).toHaveCount(0);
  await expect(main.locator('a[href*="__beacon"], a[href^="javascript:"]')).toHaveCount(0);
  await expect(main.locator("script")).toHaveCount(0);
  expect(await page.title()).not.toBe("owned");
  const sent = await beacons();
  expect(sent.filter((path) => path.startsWith("/__beacon/creator"))).toEqual([]);
});

/** The brainstorm's status line, by its text. */
const ideasStatus = (page: Page, text: string | RegExp) =>
  page.getByRole("status").filter({ hasText: text });

test("Brainstorm: classified, adjusted, switched and picked into Describe, then written as a card", async ({
  page,
}) => {
  const base = canary("brainstorm");
  const request = brainstormRequest(base, { kind: "scenario" });
  await brainstorm(page, { request, model: "mock-fast" });
  const kinds = kindControl(page);
  const rows = ideaRows(page);
  await kinds.expectSelected("scenario");
  await expect(rows).toHaveCount(10);
  await expect(ideasStatus(page, BRAINSTORM_COPY.complete)).toBeVisible();
  const first = (n: number) => brainstormIdea("scenario", base, 1, n).pitch;
  await expect(rows.nth(2)).toContainText(first(3));
  await expect(rows.first()).toContainText(mark(base, "idea"));
  // The classifier and the list each got the request as it was typed.
  expect(await upstreamRecords(mark(base, "ask"))).toHaveLength(2);

  // Feedback keeps 3 and 7 word for word; the rest are fresh.
  const feedback = page.getByRole("textbox", { name: BRAINSTORM_COPY.feedback });
  const optionsBefore = await page
    .getByRole("button", { name: "Options", exact: true })
    .boundingBox();
  await expect(page.getByRole("button", { name: "New ideas", exact: true })).toHaveCount(2);
  await feedback.fill("  ");
  await expect(page.getByRole("button", { name: "New ideas", exact: true })).toHaveCount(2);
  await feedback.fill(`Keep 3 and 7 and make the rest darker. ${mark(base, "tune")}`);
  await expect(page.getByRole("button", { name: "Send adjustment", exact: true })).toHaveCount(2);
  expect((await page.getByRole("button", { name: "Options", exact: true }).boundingBox())?.x).toBe(
    optionsBefore?.x,
  );
  await page.getByRole("button", { name: "Send adjustment", exact: true }).first().click();
  await expect(rows.first()).toContainText(brainstormIdea("scenario", base, 2, 1).pitch);
  await expect(rows).toHaveCount(10);
  await expect(rows.nth(2)).toContainText(first(3));
  await expect(rows.nth(6)).toContainText(first(7));
  await expect(rows.nth(1)).toContainText(brainstormIdea("scenario", base, 2, 2).pitch);
  const tuned = await upstreamRecords(mark(base, "ask"));
  expect(tuned).toHaveLength(3);
  expect(JSON.stringify(tuned.at(-1)?.messages)).toContain(mark(base, "tune"));

  // Another kind brings ten of it.
  await kinds.choose("subject");
  await kinds.expectSelected("subject");
  const third = (n: number) => brainstormIdea("subject", base, 3, n).pitch;
  await expect(rows.first()).toContainText(third(1));
  await expect(rows).toHaveCount(10);
  await expect(ideasStatus(page, BRAINSTORM_COPY.complete)).toBeVisible();

  // Change to the tiles and back: the request, the kind and the list are where they were.
  await page.getByRole("button", { name: BRAINSTORM_COPY.change }).click();
  await expect(page.locator('[data-kind="subject"]')).toBeVisible();
  await page.locator('[data-stage="brainstorm"]').click();
  await expect(
    page.getByRole("button", { name: new RegExp(BRAINSTORM_COPY.requestPrefix) }),
  ).toContainText(mark(base, "ask"));
  await kinds.expectSelected("subject");
  await expect(rows).toHaveCount(10);
  await expect(rows.nth(4)).toContainText(third(5));

  // A pick opens Describe of its kind with the brief; Back to ideas marks the picked row.
  await rows
    .nth(2)
    .getByRole("button", { name: BRAINSTORM_COPY.row(3, third(3)) })
    .click();
  const describe = page.getByRole("textbox", { name: COPY.subject.field });
  await expect(describe).toHaveValue(brainstormIdea("subject", base, 3, 3).brief);
  await page.getByRole("button", { name: BRAINSTORM_COPY.back }).click();
  await expect(
    page.getByRole("list", { name: BRAINSTORM_COPY.list }).locator('[aria-current="true"]'),
  ).toContainText(third(3));

  await rows
    .nth(4)
    .getByRole("button", { name: BRAINSTORM_COPY.row(5, third(5)) })
    .click();
  await expect(describe).toHaveValue(brainstormIdea("subject", base, 3, 5).brief);
  await choose(page, "Model", "mock-fast");
  await page.getByRole("button", { name: COPY.subject.create }).click();
  await expect(heading(page, cardName("subject", base))).toBeVisible();
  await expect(page.locator("main")).toContainText(mark(base, "card"));

  await expectStorageEmpty(page);
  await expectUrlsClean(page);
});

test("Brainstorm: Stop keeps the ideas that arrived, and New ideas can follow", async ({
  page,
}) => {
  const base = canary("brainstorm-stop");
  await brainstorm(page, {
    request: brainstormRequest(base, { kind: "scenario" }),
    model: "mock-slow",
  });
  await expect(ideaRows(page).first()).toContainText(mark(base, "idea"));
  await page.getByRole("button", { name: BRAINSTORM_COPY.stop, exact: true }).click();
  await expect(ideasStatus(page, /Stopped\. \d+ ideas? so far\./)).toBeVisible();
  // The list call was cut off; the classifier had finished.
  await expect
    .poll(async () => (await upstreamRecords(mark(base, "ask"))).map((record) => record.aborted))
    .toEqual([false, true]);
  await expect(page.getByRole("button", { name: BRAINSTORM_COPY.more }).first()).toBeEnabled();
});

test("Brainstorm: a short list says so, and a failed round leaves the list listed", async ({
  page,
}) => {
  const base = canary("brainstorm-short");
  await brainstorm(page, {
    request: brainstormRequest(base, { kind: "group", script: "short" }),
    model: "mock-fast",
  });
  const rows = ideaRows(page);
  // Seven, then eight when asked again: the best attempt is shown.
  await expect(ideasStatus(page, BRAINSTORM_COPY.short(8))).toBeVisible();
  await expect(rows).toHaveCount(8);

  await choose(page, "Model", "mock-error");
  await page.getByRole("button", { name: BRAINSTORM_COPY.more }).first().click();
  await expect(
    page.getByRole("alert").filter({ hasText: BRAINSTORM_COPY.alerts.upstream }),
  ).toBeVisible();
  await expect(rows).toHaveCount(8);
  await expect(rows.first()).toContainText(brainstormIdea("group", base, 1, 1).pitch);
});

test("Brainstorm: leaving the screen mid-round drops the session", async ({ page }) => {
  const base = canary("brainstorm-leave");
  await brainstorm(page, {
    request: brainstormRequest(base, { kind: "subject" }),
    model: "mock-slow",
  });
  await expect(ideaRows(page).first()).toContainText(mark(base, "idea"));
  await page.getByRole("main").getByRole("link", { name: "Characters", exact: true }).click();
  await expect(page).toHaveURL(/\/characters$/);
  // The list call was cut off; the classifier had finished.
  await expect
    .poll(async () => (await upstreamRecords(mark(base, "ask"))).map((record) => record.aborted))
    .toEqual([false, true]);
  await page.getByRole("button", { name: "Create with AI" }).first().click();
  await expect(page.getByRole("textbox", { name: COPY.subject.field })).toBeVisible();
  await page.locator('[data-stage="brainstorm"]').click();
  await expect(page.getByRole("textbox", { name: BRAINSTORM_COPY.field })).toHaveValue("");
  await expect(page.getByRole("list", { name: BRAINSTORM_COPY.list })).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText(mark(base, "idea"));
});

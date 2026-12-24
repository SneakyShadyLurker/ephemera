import { type APIRequestContext, expect, type Locator, type Page } from "@playwright/test";
import type { CreatorKind } from "../../packages/core/src/creator/schema.ts";
import { recordArtStream } from "./art-stream.ts";
import { type Mark, mark } from "./creator-fixtures.ts";
import { choose } from "./entities.ts";
import { COMFYUI_PORT } from "./env.ts";
import type { ScopeOptions, ScopeState } from "./mock-comfyui.ts";
import { holds } from "./scan.ts";
import type { MockModel } from "./upstream.ts";

/** AI card creation as the owner drives it (e2e/creator.spec.ts, e2e/creator-retention.spec.ts). */

export const COPY = {
  subject: {
    field: "Who do you want to meet?",
    create: "Create character",
    keep: "Keep character",
  },
  group: {
    field: "Who do you want to meet?",
    create: "Create characters",
    keep: "Keep character",
  },
  scenario: {
    field: "Where do you want to go?",
    create: "Create scenario",
    keep: "Keep scenario",
  },
} as const satisfies Record<CreatorKind, { field: string; create: string; keep: string }>;

/** The brainstorm's copy (the design spec's table), as the specs find its controls and notes. */
export const BRAINSTORM_COPY = {
  tile: "Brainstorm",
  change: "Change from Brainstorm",
  field: "What are you in the mood for?",
  submit: "Brainstorm ideas",
  requestPrefix: "Your request:",
  editRequest: "Edit request",
  startOver: "Start over",
  kind: "Kind of ideas",
  kindHint: "Changing the kind brings ten new ideas.",
  kinds: { subject: "Subject", group: "Multiple Subjects", scenario: "Scenario" },
  classifying: "Reading your request",
  thinking: "Thinking",
  writing: "Writing ideas",
  complete: "Ten ideas.",
  waiting: "Not sent yet: waiting for you to sign in.",
  retry: "The first list was missing ideas, so it is being written again.",
  short: (count: number) =>
    `${count} ${count === 1 ? "idea" : "ideas"} instead of ten. New ideas tries for the full ten.`,
  stoppedWith: (count: number) => `Stopped. ${count} ${count === 1 ? "idea" : "ideas"} so far.`,
  stoppedWithout: "Stopped before any idea arrived.",
  list: "Ideas",
  row: (n: number, pitch: string) => `${n}. ${pitch}`,
  feedback: "Adjust the ideas",
  more: "New ideas",
  stop: "Stop",
  back: "Back to ideas",
  alerts: {
    upstream: "The model stopped before the ideas were done. New ideas to try again.",
    cut: "The model ran out of room before the ten were done. New ideas to try again, or choose a lower reasoning effort.",
    filtered:
      "The provider's filter stopped the ideas. New ideas to try again, or choose another model.",
    too_large:
      "The request and the earlier lists are too long for this model's context window. Start over, or choose another model.",
    kind_unclear: "This could be one person, several, or a place to go. Choose above.",
    unusable:
      "The ideas came back in a form the app cannot read. New ideas to try again, or choose another model.",
  },
} as const;

/** From the gallery: Create with AI, the Brainstorm tile, the request, the model, then Brainstorm ideas. */
export async function brainstorm(
  page: Page,
  { request, model }: { request: string; model: MockModel },
) {
  await page.goto("/characters");
  await page.getByRole("button", { name: "Create with AI" }).first().click();
  await page.locator('[data-stage="brainstorm"]').click();
  const field = page.getByRole("textbox", { name: BRAINSTORM_COPY.field });
  await field.fill(request);
  await expect(field).toHaveValue(request);
  await choose(page, "Model", model);
  await page.getByRole("button", { name: BRAINSTORM_COPY.submit }).click();
}

/** The rows of the list on show, ghosts included while a round is written. */
export const ideaRows = (page: Page) =>
  page.getByRole("list", { name: BRAINSTORM_COPY.list }).getByRole("listitem");

/**
 * The kind control, whichever form the viewport gives it: a Select below the
 * tablet width (45rem), a toggle group of the three kinds from it on.
 */
export function kindControl(page: Page) {
  const narrow = (page.viewportSize()?.width ?? Number.POSITIVE_INFINITY) < 720;
  const select = page.getByRole("combobox", { name: BRAINSTORM_COPY.kind, exact: true });
  const group = page.getByRole("group", { name: BRAINSTORM_COPY.kind, exact: true });
  const item = (kind: CreatorKind) =>
    group.getByRole("button", { name: BRAINSTORM_COPY.kinds[kind], exact: true });
  return {
    choose: async (kind: CreatorKind) => {
      if (narrow) await choose(page, BRAINSTORM_COPY.kind, BRAINSTORM_COPY.kinds[kind]);
      else await item(kind).click();
    },
    expectSelected: async (kind: CreatorKind) => {
      if (narrow) await expect(select).toContainText(BRAINSTORM_COPY.kinds[kind]);
      else await expect(item(kind)).toHaveAttribute("aria-pressed", "true");
    },
  };
}

/** The primary Keep action names the card's kind, with art or once none is on its way. */
export const KEEP_WITHOUT_PORTRAIT = /^Keep (character|scenario)$/;

/** Keep while portraits are being made and none has arrived. */
export const KEEP_BEFORE_PORTRAITS = "Keep without portrait";

export const IMAGES = ["img0", "img1", "img2", "img3"] as const satisfies Mark[];

/** How long a card and its batch of portraits may take on a loaded machine. */
export const ART_TIMEOUT = 30_000;

/** A scope of the mock ComfyUI of the test's own (e2e/support/mock-comfyui.ts). */
export interface ComfyScope {
  /** The address the owner saves in Settings. */
  address: string;
  /** Replaces the scope's fake, as when ComfyUI is restarted with other behaviour. */
  configure: (options: ScopeOptions) => Promise<void>;
  /** Lets the prompts a `hold` keeps waiting go in. */
  release: () => Promise<void>;
  /** What the fake recorded; `contains` counts submitted graphs holding the text. */
  state: (contains?: string) => Promise<ScopeState>;
  /** No queued or running prompt, no history entry and no lease is left (cleanup has its own deadline). */
  expectClean: () => Promise<void>;
  remove: () => Promise<void>;
}

export async function comfyScope(
  options: ScopeOptions = {},
  port = COMFYUI_PORT,
): Promise<ComfyScope> {
  const origin = `http://127.0.0.1:${port}`;
  const id = crypto.randomUUID();
  const control = `${origin}/__scopes/${id}`;
  const configure = async (next: ScopeOptions) => {
    const response = await fetch(control, { method: "PUT", body: JSON.stringify(next) });
    expect(response.status).toBe(204);
  };
  const state = async (contains = "") => {
    const response = await fetch(`${control}?contains=${encodeURIComponent(contains)}`);
    expect(response.status).toBe(200);
    return (await response.json()) as ScopeState;
  };
  await configure(options);
  return {
    address: `${origin}/c/${id}`,
    configure,
    release: async () => {
      expect((await fetch(control, { method: "POST" })).status).toBe(204);
    },
    state,
    expectClean: () =>
      expect
        .poll(async () => (await state()).clean, {
          message: "ComfyUI holds nothing of the run",
          timeout: ART_TIMEOUT,
        })
        .toBe(true),
    remove: async () => {
      await fetch(control, { method: "DELETE" });
    },
  };
}

/** From the gallery: Create with AI, the kind, the description, the model, then Create. */
export async function createCard(
  page: Page,
  {
    kind,
    description,
    model,
    onGallery = false,
  }: {
    kind: CreatorKind;
    description: string;
    model: MockModel;
    /** Start from the gallery already open, without loading the page again. */
    onGallery?: boolean;
  },
) {
  if (!onGallery) await page.goto("/characters");
  await page.getByRole("button", { name: "Create with AI" }).first().click();
  if (kind !== "subject") {
    await page.getByRole("button", { name: "Change from Subject" }).click();
    await page.locator(`[data-kind="${kind}"]`).click();
  }
  const field = page.getByRole("textbox", { name: COPY[kind].field });
  await field.fill(description);
  await expect(field).toHaveValue(description);
  await choose(page, "Model", model);
  await page.getByRole("button", { name: COPY[kind].create }).click();
}

/** The four candidate portraits as a radio group; `expectBatch` waits for the four. */
export const portraits = (page: Page) => page.getByRole("radiogroup", { name: "Portraits" });

export const expectBatch = (page: Page) =>
  expect(portraits(page).getByRole("radio")).toHaveCount(4, { timeout: ART_TIMEOUT });

/** Opens New art's Options (Workflow, Prompt model and Reasoning) within `scope`. */
export async function openArtOptions(scope: Page | Locator) {
  const options = scope.getByRole("group", { name: "Next art" }).locator("details");
  await options.locator("summary").click();
  await expect(options).toHaveAttribute("open", "");
}

/**
 * Records every art stream the page receives, each passed through whole once
 * the server finished it (Chromium keeps no copy of a streamed fetch body).
 * `expectPortraits` checks that the latest of `count` streams carried the
 * four portraits marked from `base`: the candidate images reached the tab. `images` decodes the latest stream's
 * four PNGs, in order, as the tab received them.
 */
export async function recordArt(page: Page) {
  const stream = await recordArtStream(page, "**/api/creator/art");
  return {
    contentType: stream.contentType,
    expectPortraits: async (base: string, count = 1) => {
      await expect.poll(() => stream.bodies.length, { timeout: ART_TIMEOUT }).toBe(count);
      const body = stream.bodies.at(-1) ?? Buffer.alloc(0);
      for (const image of IMAGES) expect(holds(body, mark(base, image)), image).toBe(true);
    },
    images: (): Buffer[] => {
      const images = stream.batches.at(-1) ?? [];
      expect(images.filter(Boolean)).toHaveLength(IMAGES.length);
      return images;
    },
  };
}

/** Picks a More menu item of the showcase, confirming Rewrite or Discard when it asks. */
export async function showcaseAction(page: Page, item: "Keep and edit" | "Rewrite" | "Discard") {
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: item }).click();
  if (item === "Keep and edit") return;
  const dialog = page.getByRole("alertdialog", { name: /^(Rewrite|Discard) this/ });
  await dialog.getByRole("button", { name: item }).click();
  await expect(dialog).toHaveCount(0);
}

/** The characters the app server holds now. */
export async function listCharacters(
  request: APIRequestContext,
): Promise<{ id: string; name: string; portrait: number | null }[]> {
  const response = await request.get("/api/characters");
  expect(response.status()).toBe(200);
  return (
    (await response.json()) as {
      characters: { id: string; name: string; portrait: number | null }[];
    }
  ).characters;
}

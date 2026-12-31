import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { APIRequestContext, BrowserContext, BrowserType, Page } from "@playwright/test";
import { HEALTH_PATH } from "../../apps/server/src/paths.ts";
import type { Settings } from "../../packages/core/src/settings.ts";
import { MATRIX_ROWS, type RowLabel, SERVER_HOPS, type ServerHop } from "../retention-matrix.ts";
import { browserStorage, openChat, turns } from "./chat.ts";
import type { ComfyScope } from "./creator.ts";
import { patchSettings } from "./entities.ts";
import {
  APP_SERVERS,
  type AppServer,
  boundHeaders,
  CANARY_MARKER,
  CLASSES_DIR,
  E2E_DIR,
  RUN_STARTED,
} from "./env.ts";
import type { ScopeOptions } from "./mock-comfyui.ts";
import { DATA_KEY, finder, holds, type Needle, readTree, type TreeRead } from "./scan.ts";
import { appOrigin, expect, test, watchPageErrors, watchPolicyViolations } from "./test.ts";
import type { MockModel } from "./upstream.ts";

const root = new URL("../../", import.meta.url).pathname;
/** What a scan of the repository leaves out: `.e2e` is scanned as the servers' own, reports quote pages by design. */
const NOT_SOURCE = /\/(node_modules|\.git|test-results|playwright-report|blob-report|\.vitest)\/$/;

type Look = (bytes: Buffer, path: string) => void;

async function readLog(path: string, look: Look): Promise<TreeRead> {
  try {
    look(await readFile(path), path);
    return { unreadable: [], scanned: 1, decrypted: 0 };
  } catch {
    return { unreadable: [path], scanned: 0, decrypted: 0 };
  }
}

async function readServer(hop: ServerHop, server: AppServer, look: Look): Promise<TreeRead> {
  if (hop === "S-data") return readTree(server.data, look, { key: DATA_KEY });
  if (hop === "S-log") return readLog(server.log, look);
  return readTree(hop === "S-tmp" ? server.tmp : server.home, look);
}

/** Hands every file of a server hop to `look`; S-repo is the files of the repository this run modified. */
async function readHop(hop: ServerHop, look: Look, servers: AppServer[]): Promise<TreeRead> {
  const reads =
    hop === "S-repo"
      ? [
          await readTree(root, look, {
            modifiedSince: Number(await readFile(RUN_STARTED, "utf8")),
            skip: (path) => `${path}/`.startsWith(E2E_DIR) || NOT_SOURCE.test(`${path}/`),
          }),
        ]
      : await Promise.all(servers.map((server) => readServer(hop, server, look)));
  return {
    unreadable: reads.flatMap(({ unreadable }) => unreadable),
    scanned: reads.reduce((total, { scanned }) => total + scanned, 0),
    decrypted: reads.reduce((total, { decrypted }) => total + decrypted, 0),
  };
}

/** The matrix rows whose canaries `bytes` hold, by label and name. */
function rowsIn(bytes: Buffer): string {
  const rows = (Object.keys(MATRIX_ROWS) as RowLabel[])
    .filter((label) => holds(bytes, `${CANARY_MARKER}-${label}-`))
    .map((label) => `${label} (${MATRIX_ROWS[label].row})`);
  return rows.join(", ") || "a canary of no matrix row";
}

/** Collects every file with a canary as "<path>: <rows>". */
function canaryLook() {
  const leaks: string[] = [];
  const marked = finder(CANARY_MARKER);
  const look: Look = (bytes, path) => {
    if (marked(bytes)) leaks.push(`${path}: ${rowsIn(bytes)}`);
  };
  return { leaks, look };
}

/** Fails with the rows a server hop holds canaries of, and as unverified when a part cannot be read. */
export async function expectHopClean(
  hop: ServerHop,
  servers: AppServer[] = Object.values(APP_SERVERS),
): Promise<TreeRead> {
  const { leaks, look } = canaryLook();
  const read = await readHop(hop, look, servers);
  expect.soft(leaks, `${hop} holds canaries`).toEqual([]);
  expect(read.unreadable, `${hop} unverified`).toEqual([]);
  // Every test's user has a database of their own, so some were decrypted.
  if (hop === "S-data") expect(read.decrypted).toBeGreaterThan(0);
  return read;
}

/**
 * The server hops holding each group of needles: content without a canary,
 * such as fragments of a re-encoded image or a kept card's mark.
 */
export async function serverHopsHoldingMany<K extends string>(
  needles: Record<K, Needle | readonly Needle[]>,
): Promise<Record<K, ServerHop[]>> {
  const names = Object.keys(needles) as K[];
  const wanted = names.map((name) => ({ name, found: finder(needles[name]) }));
  const hits = Object.fromEntries(names.map((name) => [name, new Set<ServerHop>()])) as Record<
    K,
    Set<ServerHop>
  >;
  for (const hop of SERVER_HOPS) {
    const look: Look = (bytes) => {
      for (const { name, found } of wanted) if (found(bytes)) hits[name].add(hop);
    };
    const { unreadable } = await readHop(hop, look, Object.values(APP_SERVERS));
    expect(unreadable, `${hop} unverified`).toEqual([]);
  }
  return Object.fromEntries(names.map((name) => [name, [...hits[name]]])) as Record<K, ServerHop[]>;
}

export async function serverHopsHolding(needle: Needle | readonly Needle[]): Promise<ServerHop[]> {
  return (await serverHopsHoldingMany({ needle })).needle;
}

/** What the servers must hold, by name: in their data only (`stored`), or at no hop (`nowhere`). */
export interface ServerContent {
  stored: Record<string, Needle[]>;
  nowhere: Record<string, Needle[]>;
}

/** One scan proves all of `content`. A save may still be on its way, so what is stored is waited for. */
export async function expectOnServers({ stored, nowhere }: ServerContent) {
  const expected = Object.fromEntries([
    ...Object.keys(nowhere).map((name) => [name, []]),
    ...Object.keys(stored).map((name) => [name, ["S-data"]]),
  ]) as Record<string, ServerHop[]>;
  if (Object.keys(expected).length === 0) return;
  let found: Record<string, ServerHop[]> = {};
  await expect
    .poll(
      async () => {
        found = await serverHopsHoldingMany({ ...nowhere, ...stored });
        const names = Object.keys(expected);
        const leaked = names.some((name) =>
          found[name]?.some((hop) => !expected[name]?.includes(hop)),
        );
        return leaked || names.every((name) => found[name]?.length === expected[name]?.length);
      },
      { message: "what is stored reached the servers' data", timeout: 30_000 },
    )
    .toBe(true);
  expect.soft(found, "server hops holding content").toEqual(expected);
}

/** Marks a row as run, its content proven to exist: an empty file named by its label, never a canary value. */
export async function recordClass(label: RowLabel) {
  await mkdir(CLASSES_DIR, { recursive: true });
  await writeFile(join(CLASSES_DIR, label), "");
}

interface Profile {
  dir: string;
  context: BrowserContext;
  page: Page;
  policyViolations: string[];
  pageErrors: string[];
}

/**
 * A persistent Chromium profile signed in as `user`, so its directory can be
 * scanned after the browser closes. The back/forward cache stays on
 * (Playwright turns it off by default) and every `pageshow` is recorded for
 * the B-bf hop.
 */
export async function openProfile(
  browserType: BrowserType,
  origin: string,
  user: string,
): Promise<Profile> {
  const dir = await mkdtemp(join(tmpdir(), "ephemera-profile-"));
  const context = await browserType.launchPersistentContext(dir, {
    baseURL: origin,
    extraHTTPHeaders: boundHeaders(user),
    ignoreDefaultArgs: ["--disable-back-forward-cache"],
  });
  // A control that never comes is named, not waited for until the test ends.
  context.setDefaultTimeout(30_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  const policyViolations = await watchPolicyViolations(context);
  const pageErrors = watchPageErrors(context);
  await context.addInitScript(() => {
    const record = window as unknown as { __pageshows?: boolean[] };
    record.__pageshows = [];
    window.addEventListener("pageshow", (event) => record.__pageshows?.push(event.persisted));
  });
  // The leave guard asks before a non-empty chat is left; the owner confirms.
  context.on("dialog", (dialog) => dialog.accept());
  const page = context.pages()[0] ?? (await context.newPage());
  return { dir, context, page, policyViolations, pageErrors };
}

/** What the test fixtures check for every other test (e2e/support/test.ts), for a profile of a test's own. */
export function expectNoPageFaults(profile: Profile) {
  expect(profile.policyViolations, "Content Security Policy violations").toEqual([]);
  expect(profile.pageErrors, "uncaught errors in the page").toEqual([]);
}

/** Fails with the rows whose canaries `text` holds, and with any of `needles` in it. */
function expectClean(where: string, text: string, needles: readonly Needle[]) {
  const found = needles.filter((needle) => typeof needle === "string" && text.includes(needle));
  if (text.includes(CANARY_MARKER)) found.push(rowsIn(Buffer.from(text)));
  expect.soft(found, `${where} holds content`).toEqual([]);
}

/** B-store: every storage surface is empty, HttpOnly cookies included; `when` names the rows before it. */
export async function expectStorageEmpty(
  page: Page,
  needles: readonly Needle[] = [],
  when = "at the end",
) {
  const storage = await browserStorage(page);
  expectClean(`B-store ${when}`, JSON.stringify(storage), needles);
  expect.soft(storage, `B-store ${when}`).toMatchObject({
    localStorage: [],
    sessionStorage: [],
    indexedDB: [],
    cookies: "",
    cacheStorage: [],
    serviceWorkers: 0,
    opfs: [],
    storageBuckets: [],
    windowName: "",
  });
  expect.soft(await page.context().cookies(), `B-store ${when}: cookies`).toEqual([]);
}

/** B-url: the URL, `history.state` and every `navigation.entries()` URL and state hold no content. */
export async function expectUrlsClean(page: Page, needles: readonly Needle[] = []) {
  const { url, historyState, navigationEntries } = await browserStorage(page);
  expect(Array.isArray(navigationEntries), String(navigationEntries)).toBe(true);
  expect(navigationEntries.length).toBeGreaterThan(0);
  expectClean("B-url", JSON.stringify({ url, historyState, navigationEntries }), needles);
}

/** A chat page shows no turn and an empty composer; a greeting is not a turn. */
export async function expectChatEmpty(page: Page) {
  await expect(turns(page)).toHaveCount(0);
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue("");
}

/** No text field on the page holds a canary. */
export async function expectFieldsClean(page: Page) {
  await expect(page.locator("main")).toBeVisible();
  const values = await page
    .locator("textarea, input")
    .evaluateAll((fields) => fields.map((field) => (field as HTMLInputElement).value));
  expectClean("a field", values.join("\n"), []);
}

/** The page's document holds none of `texts`; without any, no canary at all. */
export async function expectPageWithout(page: Page, ...texts: string[]) {
  const content = await page.content();
  for (const text of texts.length > 0 ? texts : [CANARY_MARKER])
    expect(content).not.toContain(text);
}

/**
 * B-bf: leave the page and come back, then find nothing restored. Either
 * the back/forward cache served the page (and `pagehide` had emptied it), or
 * Chromium refused to cache it because the document is `no-store`
 * (PRINCIPLES.md 1), which it names in `notRestoredReasons`. Any other way
 * back fails with the reasons, since the hop would pass without evidence.
 */
export async function expectBackForwardRestoresNothing(
  page: Page,
  expectEmpty: (page: Page) => Promise<void> = expectChatEmpty,
) {
  await page.goto("about:blank");
  await page.goBack();
  const shown = () => (window as unknown as { __pageshows?: boolean[] }).__pageshows ?? [];
  await expect.poll(async () => (await page.evaluate(shown)).length).toBeGreaterThan(0);
  if ((await page.evaluate(shown)).at(-1) !== true) {
    const reasons = await page.evaluate(() => {
      const [entry] = performance.getEntriesByType("navigation");
      return JSON.stringify((entry as { notRestoredReasons?: unknown }).notRestoredReasons ?? null);
    });
    expect(reasons, "refused by the cache for another reason than no-store").toContain(
      "response-cache-control-no-store",
    );
  }
  await expectEmpty(page);
  expectClean("B-bf", (await page.content()) + JSON.stringify(await browserStorage(page)), []);
}

/** B-disk: after the browser closed, no profile file holds a canary, nor any of `needles`. */
export async function expectProfileClean(dir: string, needles: readonly Needle[] = []) {
  const { leaks, look } = canaryLook();
  const found = finder(needles);
  const read = await readTree(dir, (bytes, path) => {
    look(bytes, path);
    if (found(bytes)) leaks.push(`${path}: content without a canary`);
  });
  expect.soft(leaks, "B-disk holds content").toEqual([]);
  expect(read.scanned).toBeGreaterThan(0);
  expect(read.unreadable, "B-disk unverified").toEqual([]);
}

/** Opens a chat with a saved character, whose card has a greeting: it says the character has arrived. */
export async function chatWith(
  page: Page,
  request: APIRequestContext,
  characterId: string,
  model: MockModel = "mock-fast",
) {
  await patchSettings(request, { characterId });
  await openChat(page, model);
  await expect(page.locator("[data-message][data-greeting]")).toHaveCount(1);
}

/** The server received `text` in a preview request and answered it. */
export const previewCarrying = (page: Page, text: string) =>
  page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/chat/preview" &&
      (response.request().postData() ?? "").includes(text) &&
      response.ok(),
  );

/** What a journey works with, and the content without a canary it adds for its scans. */
interface Journey extends ServerContent {
  context: BrowserContext;
  page: Page;
  /** The test's user's API client, outside the profile. */
  request: APIRequestContext;
  /** The test's `comfy` fixture: a mock ComfyUI scope saved as the user's address. */
  comfy: (options?: ScopeOptions) => Promise<ComfyScope>;
  /** Content no browser hop may hold either: text, or fragments of an image. */
  offBrowser: Needle[];
  /** `run` proves that the canaries of `labels` reached their surface; B-store and B-url follow at once. */
  row: (labels: RowLabel | readonly RowLabel[], run: () => Promise<void>) => Promise<void>;
  /** B-bf: the page is left with what it holds and come back to, with `settings` saved in between. */
  leave: (settings?: Partial<Settings>) => Promise<void>;
}

/**
 * Rows of the retention matrix that share a browser: `run` produces them in
 * one persistent profile, scanning after each. At the end the page is left
 * and come back to (`expectEmpty` is what it must show then), and the
 * clipboard, the profile's files and `stored` and `nowhere` are checked.
 */
export function journey(
  title: string,
  run: (journey: Journey) => Promise<void>,
  expectEmpty: (page: Page) => Promise<void> = expectChatEmpty,
) {
  test(`retention: ${title}`, async ({ browserName, comfy, playwright, request, user }) => {
    test.setTimeout(120_000);
    const profile = await openProfile(playwright[browserName], appOrigin(), user);
    const { context, page } = profile;
    try {
      // Any document of the origin may write the clipboard; `run` opens the app where it starts.
      await page.goto(HEALTH_PATH);
      const sentinel = `clipboard-sentinel-${crypto.randomUUID()}`;
      await page.evaluate((text) => navigator.clipboard.writeText(text), sentinel);
      const offBrowser: Needle[] = [];
      const leave = async (settings: Partial<Settings> = {}) => {
        await patchSettings(request, settings);
        await test.step("B-bf", () => expectBackForwardRestoresNothing(page, expectEmpty));
      };
      const content: ServerContent = { stored: {}, nowhere: {} };
      await run({
        ...content,
        context,
        page,
        request,
        comfy,
        offBrowser,
        leave,
        row: async (labels, produce) => {
          const all = [labels].flat() as RowLabel[];
          await test.step(
            all.map((label) => `${label}: ${MATRIX_ROWS[label].row}`).join("; "),
            async () => {
              await produce();
              await Promise.all(all.map(recordClass));
              await expectStorageEmpty(page, offBrowser, `after ${all.join(", ")}`);
              await expectUrlsClean(page, offBrowser);
            },
          );
        },
      });
      await leave();
      await expectStorageEmpty(page, offBrowser);
      await expectUrlsClean(page, offBrowser);
      const clipboard = await page.evaluate(() => navigator.clipboard.readText());
      expect.soft(clipboard, "B-clip").toBe(sentinel);
      await context.close();
      expectNoPageFaults(profile);
      await test.step("B-disk", () => expectProfileClean(profile.dir, offBrowser));
      await test.step("servers", () => expectOnServers(content));
    } finally {
      await context.close();
      await rm(profile.dir, { recursive: true, force: true });
    }
  });
}

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { loadConfig } from "../src/config.ts";
import { createLogger, errorClass } from "../src/log.ts";

it("logs operational fields only, and an error by its class", () => {
  const lines: string[] = [];
  const smuggled = { event: "x", status: 200, prompt: "secret", message: "secret" };
  createLogger((line) => lines.push(line)).info(smuggled);
  expect(JSON.parse(lines[0] ?? "")).toEqual({
    ...{ time: expect.any(String), level: "info" },
    ...{ event: "x", status: 200 },
  });
  expect(errorClass(new TypeError("the prompt"))).toBe("TypeError");
  expect(errorClass("the prompt")).toBe("string");
});

describe("the configuration", () => {
  const valid = {
    EPHEMERA_UPSTREAM_BASE_URL: "http://192.0.2.1:8317/v1/",
    EPHEMERA_PROXY_KEY: "k".repeat(32),
    EPHEMERA_DATA_KEY: "0123456789abcdef".repeat(4),
    EPHEMERA_ORIGIN: "https://ephemera.test",
  };
  const load = (env: Record<string, string>) => loadConfig({ ...valid, ...env });

  it("needs four variables and binds to this machine alone", () => {
    expect(load({})).toMatchObject({
      upstreamBaseUrl: "http://192.0.2.1:8317/v1",
      host: "127.0.0.1",
      dataKey: Buffer.from(valid.EPHEMERA_DATA_KEY, "hex"),
      comfyuiAllowedOrigins: [],
    });
    for (const name of Object.keys(valid))
      expect(() => loadConfig({ ...valid, [name]: undefined })).toThrow(name);
  });

  it("reads a variable left empty, as .env.example ships it, as unset", () => {
    const blank = Object.fromEntries(
      [
        "EPHEMERA_UPSTREAM_API_KEY",
        "EPHEMERA_LOCAL_HOSTS",
        "EPHEMERA_UPSTREAM_SESSION_CACHE",
        "EPHEMERA_WARM_MODEL",
        "EPHEMERA_WARM_MODEL_CHAT_BUDGET",
        "EPHEMERA_INTEGRATION_KEY",
        "EPHEMERA_REPLY_HOLD_S",
        "EPHEMERA_BUILD_REVISION",
        "EPHEMERA_DEFAULT_MODEL",
        "EPHEMERA_SCENE_REFERENCE",
        "EPHEMERA_STARTER_CHARACTER",
        "COMFYUI_API_KEY",
        "COMFYUI_CA_FILE",
        "COMFYUI_ALLOWED_ORIGINS",
      ].map((name) => [name, ""]),
    );
    expect(load(blank)).toEqual(load({}));
  });

  it("holds a reply unless a 0 turns it off", () => {
    expect(load({}).replyHoldMs).toBe(300_000);
    expect(load({ EPHEMERA_REPLY_HOLD_S: "0" }).replyHoldMs).toBe(0);
  });

  it.each([
    ["EPHEMERA_PROXY_KEY", "short-secret"],
    ["EPHEMERA_DATA_KEY", "zz".repeat(32)],
    ["EPHEMERA_ORIGIN", "https://ephemera.test/path"],
    ["EPHEMERA_INTEGRATION_KEY", valid.EPHEMERA_PROXY_KEY],
    ["EPHEMERA_LOCAL_HOSTS", "node-a,http://node"],
    ["EPHEMERA_BUILD_REVISION", "a\nb"],
    ["EPHEMERA_SCENE_REFERENCE", "on"],
    ["EPHEMERA_REPLY_HOLD_S", "-1"],
    ["COMFYUI_ALLOWED_ORIGINS", "https://comfy.test/path"],
    ["COMFYUI_CA_FILE", "/missing.pem"],
  ])("refuses a bad %s, naming the variable and not its value", (name, value) => {
    expect(() => load({ [name]: value })).toThrow(
      new RegExp(`^Invalid or missing environment variables: ${name}$`),
    );
  });

  it("gives the warm-up a thinking budget only with a model", () => {
    const budget = { EPHEMERA_WARM_MODEL_CHAT_BUDGET: "256" };
    expect(load({ ...budget, EPHEMERA_WARM_MODEL: "vendor/chat" }).warmModelChatBudget).toBe(256);
    expect(() => load(budget)).toThrow("EPHEMERA_WARM_MODEL");
  });

  it("reads ComfyUI's certificate from its file, and refuses one that is none", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ephemera-ca-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, "ca.pem");
    const pem = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n";
    await writeFile(file, pem);
    expect(load({ COMFYUI_CA_FILE: file }).comfyuiCa).toBe(pem);
    await writeFile(file, "plain text");
    expect(() => load({ COMFYUI_CA_FILE: file })).toThrow("COMFYUI_CA_FILE");
  });
});

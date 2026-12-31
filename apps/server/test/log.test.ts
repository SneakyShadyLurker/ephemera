import { expect, it } from "vitest";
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

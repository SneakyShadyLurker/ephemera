import { expect, test } from "./support/test.ts";

// Every other test fails on a violation (support/test.ts); this one proves there would be one.
test("the browser enforces the policy", async ({ page, policyViolations }) => {
  await page.goto("/");
  await expect(page.getByLabel("Message", { exact: true })).toBeVisible();
  const refused = await page.evaluate(async () => {
    const style = document.createElement("style");
    style.textContent = "body { display: none }";
    document.head.append(style);
    const image = document.createElement("img");
    image.src = "https://images.example/pixel.png";
    document.body.append(image);
    const attempts = [
      async () => {
        document.createElement("div").innerHTML = "<b>untrusted</b>";
      },
      // Only the portrait worker may compile WebAssembly; this is an empty module.
      () => WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])),
    ];
    const settled = await Promise.allSettled(attempts.map((attempt) => attempt()));
    return settled.every(({ status }) => status === "rejected");
  });
  expect(refused).toBe(true);
  await expect(page.locator("body")).toBeVisible();
  await expect
    .poll(() => [...policyViolations].sort())
    .toEqual([
      "img-src https://images.example/pixel.png",
      "require-trusted-types-for trusted-types-sink",
      "script-src wasm-eval",
      "style-src-elem inline",
    ]);
  // Expected here; the fixture checks the rest of the run stays clean.
  policyViolations.length = 0;
});

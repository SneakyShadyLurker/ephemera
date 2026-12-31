import { expect, it } from "vitest";
import { createIdentity } from "./identity.ts";

it("drops every owner's state, then leaves once, asking no unload guard", () => {
  const steps: string[] = [];
  const identity = createIdentity(
    () => "alice",
    () => steps.push("leave"),
  );
  const guarded = identity.guard(() => true);
  expect(guarded()).toBe(true);
  identity.onChanged(() => steps.push("drop"));
  identity.changed();
  identity.changed();
  expect(steps).toEqual(["drop", "leave"]);
  expect(guarded()).toBe(false);
});

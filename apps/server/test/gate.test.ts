import { expect, it } from "vitest";
import { createGate } from "../src/gate.ts";

it("lets waiters in by arrival as turns end, passing over one that gave up", async () => {
  const never = new AbortController().signal;
  const gone = new AbortController();
  const gate = createGate(1);
  const order: string[] = [];
  const enter = (name: string, signal = never) =>
    gate.enter(signal).then((release) => {
      if (release !== undefined) order.push(name);
      return release;
    });
  const first = await enter("first");
  const [left, second, third] = [enter("left", gone.signal), enter("second"), enter("third")];
  gone.abort();
  expect(await left).toBeUndefined();
  expect(order).toEqual(["first"]);
  first?.();
  (await second)?.();
  (await third)?.();
  expect(order).toEqual(["first", "second", "third"]);
  // Every turn was given back.
  expect(await enter("last")).toBeTypeOf("function");
});

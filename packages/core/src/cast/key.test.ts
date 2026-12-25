import { describe, expect, it } from "vitest";
import { sameDetail } from "./key.ts";

describe("whether two texts say the same detail", () => {
  it.each([
    ["Full-figured", "a full-figured build"],
    ["tall, broad-shouldered", "broad-shouldered, tall"],
    ["wide and soft", "soft and wide"],
    ["~180cm", "about 180cm"],
  ])("%j and %j do", (one, other) => {
    expect(sameDetail(one, other)).toBe(true);
  });

  it.each([
    ["black hair with red streaks", "red hair with black streaks"],
    ["married", "not married"],
    ["180cm", "~180cm"],
    ["grey", "grey, dyed"],
    ["", "grey"],
  ])("%j and %j do not", (one, other) => {
    expect(sameDetail(one, other)).toBe(false);
  });
});

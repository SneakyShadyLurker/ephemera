import { expect, it } from "vitest";
import { sameDetail } from "./key.ts";

it.each([
  ["Full-figured", "a full-figured build", true],
  ["tall and broad-shouldered", "broad-shouldered, tall", true],
  ["~180cm", "about 180cm", true],
  ["180cm", "~180cm", false],
  ["black hair with red streaks", "red hair with black streaks", false],
  ["married", "not married", false],
  ["", "grey", false],
])("%j and %j say the same detail: %s", (one, other, same) => {
  expect(sameDetail(one, other)).toBe(same);
});

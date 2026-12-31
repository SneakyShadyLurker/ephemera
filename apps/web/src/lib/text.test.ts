import type { ChangeEvent } from "react";
import { expect, it } from "vitest";
import { charLimit } from "./text.ts";

/** What a field limited to `limit` characters holds after an edit from `value` to `next` ending at `caret`. */
function edited(limit: number, value: string, next: string, caret = next.length) {
  const target = {
    value: next,
    selectionEnd: caret,
    setSelectionRange(start: number) {
      this.selectionEnd = start;
    },
  };
  charLimit(limit, value).onChangeCapture({ target } as unknown as ChangeEvent<HTMLInputElement>);
  return [target.value, target.selectionEnd];
}

// A phone's emoji keyboard writes two units a character, which `maxLength` would count twice.
it("lets a field of two-unit characters reach its limit in characters", () => {
  expect(charLimit(200, "🌙".repeat(150)).maxLength).toBe(350);
  expect(edited(4, "🌙🌙🌙", "🌙🌙🌙🌙")).toEqual(["🌙🌙🌙🌙", 8]);
});

it.each([
  ["a whole replacement at its end", 3, "🌙🌙x", "yyyyy", 5, "yyy", 3],
  ["only what was put in", 4, "ab🌙🌙", "abzz🌙🌙", 4, "ab🌙🌙", 2],
  ["a two-unit character whole", 3, "🌙🌙🌙", "🌙🌙🌕🌕🌙", 8, "🌙🌙🌙", 4],
  ["growth of a text already past it", 2, "xxxx", "xxyyxx", 4, "xxxx", 2],
])("cuts %s", (_case, limit, value, next, caret, text, left) => {
  expect(edited(limit, value, next, caret)).toEqual([text, left]);
});

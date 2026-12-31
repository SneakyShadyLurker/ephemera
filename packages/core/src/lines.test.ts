import { expect, it } from "vitest";
import { collapseLines, isOneLine, oneLine } from "./lines.ts";

it.each(["\n", "\r\n", "\u0085", "\u2028"])("a line break %j becomes one space", (line) => {
  expect(isOneLine(`a${line}b`)).toBe(false);
  expect(oneLine(`a${line}b\tc`)).toBe("a b\tc");
  expect(collapseLines(`a${line}${line}b`)).toBe("a b");
});

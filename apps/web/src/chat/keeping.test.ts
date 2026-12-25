import { describe, expect, it, vi } from "vitest";

vi.mock("./session.ts", () => ({ chatStore: {}, useChat: () => undefined }));

const { keepingText } = await import("./keeping.ts");

describe("what a closing chat says of its pictures", () => {
  it.each([
    [[], ""],
    [["kept"], "Its picture stays in the album."],
    [["kept", "kept"], "Its pictures stay in the album."],
    [["apart"], "Its picture is not in the album and goes with it."],
    [["apart", "apart"], "Its pictures are not in the album and go with it."],
    [["kept", "apart", "apart"], "1 of its 3 pictures stays in the album; the others go with it."],
    [["kept", "kept", "apart"], "2 of its 3 pictures stay in the album; the other goes with it."],
    [["unknown"], "The album has not confirmed its picture yet."],
    [["kept", "unknown", "apart"], "The album has not confirmed 1 of its 3 pictures yet."],
  ] as const)("%j", (pictures, text) => {
    expect(keepingText(pictures)).toBe(text);
  });
});

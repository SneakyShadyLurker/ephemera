import { describe, expect, it, vi } from "vitest";

vi.mock("./session.ts", () => ({ chatStore: {}, useChat: () => undefined }));

import type { SceneItem } from "./scene-slice.ts";
import type { ChatMessage } from "./store.ts";

const { picturesOf } = await import("./ScenePictures.tsx");

const messages = ["a", "b", "c"].map((id) => ({ id })) as ChatMessage[];
const picture = (id: string, anchorId: string | null, finished = true) =>
  ({ id, anchorId, ...(finished ? { png: new Uint8Array(1) } : {}) }) as unknown as SceneItem;

describe("the chat's album", () => {
  it("follows the story, whatever order the pictures were asked for in, portraits last", () => {
    const scenes = [
      picture("face", null),
      picture("c-1", "c"),
      picture("a-1", "a"),
      picture("c-2", "c"),
      picture("b-trying", "b", false),
      picture("a-2", "a"),
    ];
    expect(picturesOf({ scenes, messages })).toEqual(["a-1", "a-2", "c-1", "c-2", "face"]);
  });

  it("is empty until a picture is finished", () => {
    expect(picturesOf({ scenes: [picture("a-1", "a", false)], messages })).toEqual([]);
  });
});

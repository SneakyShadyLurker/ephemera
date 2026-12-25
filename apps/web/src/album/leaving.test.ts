import { describe, expect, it } from "vitest";
import { tick } from "../testing.ts";
import { type CaptionHandle, createLeaving } from "./leaving.ts";

/** A caption whose saves are answered by hand: `answer(true)` saves the words the save took. */
function caption(words = "Our pier") {
  const saves: { words: string; done: (saved: boolean) => void }[] = [];
  const state = { words, saved: "", picture: "a" };
  const handle = (): CaptionHandle => ({
    draft: `${state.picture} ${state.words}`,
    unsaved: () => state.words !== state.saved,
    settle: () => {
      const { words: taken } = state;
      return new Promise<boolean>((resolve) => {
        saves.push({
          words: taken,
          done: (saved) => {
            if (saved) state.saved = taken;
            resolve(saved);
          },
        });
      });
    },
  });
  let mounted = true;
  const leaving = createLeaving({
    get current() {
      return mounted ? handle() : null;
    },
  });
  return {
    state,
    leaving,
    unmount: () => {
      mounted = false;
    },
    saves,
    answer: async (saved: boolean) => {
      saves.shift()?.done(saved);
      await tick();
    },
  };
}

describe("leaving a caption", () => {
  it("is free without words to save, and once they are saved", async () => {
    const { state, leaving, answer } = caption();
    expect(leaving.free()).toBe(false);
    const left = leaving.settled();
    await answer(true);
    expect(await left).toBe(true);
    expect(leaving.free()).toBe(true);
    state.saved = state.words;
    expect(await leaving.settled()).toBe(true);
  });

  it("holds the first attempt of words that cannot be saved, and lets the second go on moving", async () => {
    const { leaving, answer } = caption();
    const first = leaving.settled();
    await answer(false);
    expect(await first).toBe(false);
    // What the attempt after it moves may come to rest.
    expect(leaving.free()).toBe(true);
    const second = leaving.settled();
    await answer(false);
    expect(await second).toBe(true);
    expect(leaving.free()).toBe(true);
  });

  it("holds words written while a second attempt was failing", async () => {
    const { state, leaving, answer } = caption();
    const first = leaving.settled();
    await answer(false);
    await first;
    const second = leaving.settled();
    state.words = "Our pier at dusk";
    await answer(false);
    expect(await second).toBe(false);
    expect(leaving.free()).toBe(true);
    state.words = "Our pier at dawn";
    expect(leaving.free()).toBe(false);
  });

  it("does not take two presses during one save for a second attempt", async () => {
    const { leaving, answer } = caption();
    const presses = [leaving.settled(), leaving.settled()];
    await answer(false);
    await answer(false);
    expect(await Promise.all(presses)).toEqual([false, false]);
  });

  it("saves the words written during a save before it lets go", async () => {
    const { state, leaving, saves, answer } = caption();
    const left = leaving.settled();
    state.words = "Our pier at dusk";
    await answer(true);
    expect(saves.map(({ words }) => words)).toEqual(["Our pier at dusk"]);
    await answer(true);
    expect(await left).toBe(true);
  });

  it("holds the same words anew on another picture, and nothing once the caption is gone", async () => {
    const { state, leaving, unmount, answer } = caption();
    const first = leaving.settled();
    await answer(false);
    await first;
    state.picture = "b";
    expect(leaving.free()).toBe(false);
    const other = leaving.settled();
    unmount();
    await answer(false);
    expect(await other).toBe(true);
    expect(leaving.free()).toBe(true);
  });
});

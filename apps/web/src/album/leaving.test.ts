import { describe, expect, it, onTestFinished } from "vitest";
import { z } from "zod";
import { createAutosave } from "../sheet/autosave-controller.ts";
import { tick } from "../testing.ts";
import { createLeaving } from "./leaving.ts";

const schema = z.object({ name: z.string(), caption: z.string() });

/**
 * A caption field over the real autosave, its saves answered by hand. A loop
 * of flushes would block the test run for good, so too many throw.
 */
function caption(saved = "") {
  const saves: { caption: string | undefined; done: (saved: boolean) => void }[] = [];
  const leaving = createLeaving({ current: null });
  const open = () => {
    let words = saved;
    let flushes = 0;
    const edits = { current: 0 };
    const options = () => ({
      id: "a",
      revision: 0,
      fields: { name: "Caption", caption: words },
      schema,
      labels: { name: "The caption", caption: "The caption" },
      wholeLabel: "The caption",
      save: (_id: string, patch: { caption?: string }) =>
        new Promise<
          { ok: true; saved: { revision: number } } | { ok: false; reason: "unreachable" }
        >((resolve) => {
          saves.push({
            caption: patch.caption,
            done: (ok) =>
              resolve(ok ? { ok, saved: { revision: 1 } } : { ok, reason: "unreachable" }),
          });
        }),
      onSaved: () => {},
    });
    const owner = createAutosave(options(), () => {});
    owner.mount();
    onTestFinished(owner.unmount);
    leaving.caption.current = {
      edits,
      unsaved: owner.hasUnsaved,
      settle: () => {
        if (++flushes > 20) throw new Error("flushes without end");
        return owner.flush();
      },
    };
    return {
      write: (next: string) => {
        words = next;
        edits.current += 1;
        owner.update(options());
        owner.touch("caption");
      },
      close: () => {
        owner.unmount();
        leaving.caption.current = null;
      },
    };
  };
  const answer = async (ok: boolean) => {
    await tick();
    saves.shift()?.done(ok);
    await tick();
  };
  return { leaving, open, saves, answer };
}

describe("leaving a caption", () => {
  it("is free without words to save, and once they are saved", async () => {
    const { leaving, open, answer } = caption();
    const field = open();
    expect(leaving.free()).toBe(true);
    field.write("Our pier");
    expect(leaving.free()).toBe(false);
    const left = leaving.settled();
    await answer(true);
    expect(await left).toBe(true);
    expect(leaving.free()).toBe(true);
    expect(await leaving.settled()).toBe(true);
  });

  it("answers two attempts made during one save together", async () => {
    for (const ok of [true, false]) {
      const { leaving, open, saves, answer } = caption();
      open().write("Our pier");
      const presses = [leaving.settled(), leaving.settled()];
      await answer(ok);
      // The second press was made before the warning: it is no second attempt.
      expect(await Promise.all(presses)).toEqual([ok, ok]);
      expect(saves).toHaveLength(0);
    }
  });

  it("holds the first attempt of words that cannot be saved, and lets the second go", async () => {
    const { leaving, open, answer } = caption();
    open().write("Our pier");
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
    const { leaving, open, answer } = caption();
    const field = open();
    field.write("Our pier");
    const first = leaving.settled();
    await answer(false);
    await first;
    const second = leaving.settled();
    await tick();
    field.write("Our pier at dusk");
    await answer(false);
    expect(await second).toBe(false);
    field.write("Our pier at dawn");
    expect(leaving.free()).toBe(false);
  });

  it("saves the words written during a save before it lets go", async () => {
    const { leaving, open, saves, answer } = caption();
    const field = open();
    field.write("Our pier");
    const left = leaving.settled();
    await tick();
    field.write("Our pier at dusk");
    await answer(true);
    expect(saves.map((save) => save.caption)).toEqual(["Our pier at dusk"]);
    await answer(true);
    expect(await left).toBe(true);
  });

  it("warns of the same words again in a field opened anew, and after an edit", async () => {
    const { leaving, open, answer } = caption("Our pier");
    const erase = async () => {
      const field = open();
      field.write("");
      expect(leaving.free()).toBe(false);
      const first = leaving.settled();
      await answer(false);
      expect(await first).toBe(false);
      return field;
    };
    // Given up, the field opened again, the same words erased again.
    (await erase()).close();
    expect(leaving.free()).toBe(true);
    const field = await erase();
    // Written and erased once more in the same field.
    field.write("Our pier at dusk");
    field.write("");
    expect(leaving.free()).toBe(false);
  });

  it("warns of nothing for a field that took the place of the one being saved", async () => {
    const { leaving, open, answer } = caption();
    const gone = open();
    gone.write("Our pier");
    const left = leaving.settled();
    await tick();
    // Its picture was deleted elsewhere, and the next one's caption is written before it answers.
    gone.close();
    open().write("The lighthouse");
    await answer(false);
    expect(leaving.free()).toBe(false);
    // The attempt is about these words now, and holds once they could not be saved.
    await answer(false);
    expect(await left).toBe(false);
    expect(leaving.free()).toBe(true);
  });

  it("is over once the field is gone", async () => {
    const { leaving, open, answer } = caption();
    const field = open();
    field.write("Our pier");
    const left = leaving.settled();
    await tick();
    field.close();
    await answer(false);
    expect(await left).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import { creations } from "./creation.ts";

/** Runs one attempt for `key` offering `payload`, answered with `outcome`; returns what it sent. */
async function attempt(
  creates: ReturnType<typeof creations<string>>,
  key: string,
  payload: string,
  outcome: { ok: boolean; refused?: boolean },
) {
  const sent: { id: string; payload: string }[] = [];
  await creates.run(key, async ({ take }) => {
    sent.push(take(payload));
    return outcome;
  });
  const [creation] = sent;
  if (creation === undefined) throw new Error("nothing was sent");
  return creation;
}

describe("one creation per intent", () => {
  it("sends the first attempt again after a lost answer, so one entity is made", async () => {
    const creates = creations<string>();
    const first = await attempt(creates, "copy:a", "draft", { ok: false });
    const other = await attempt(creates, "copy:b", "other book", { ok: false });
    expect(await attempt(creates, "copy:a", "changed", { ok: true })).toEqual(first);
    expect(other.id).not.toBe(first.id);
  });

  it.each([{ ok: true }, { ok: false, refused: true }])(
    "starts a new creation after the answer %o",
    async (outcome) => {
      const creates = creations<string>();
      const first = await attempt(creates, "new", "one", outcome);
      const second = await attempt(creates, "new", "two", { ok: true });
      expect(second.payload).toBe("two");
      expect(second.id).not.toBe(first.id);
    },
  );

  it("sends nothing for a second press while the first is on its way", async () => {
    const creates = creations<string>();
    const answer = Promise.withResolvers<{ ok: boolean }>();
    const first = creates.run("new", () => answer.promise);
    expect(await creates.run("new", async () => ({ ok: true }))).toBeUndefined();
    answer.resolve({ ok: true });
    expect(await first).toEqual({ ok: true });
  });
});

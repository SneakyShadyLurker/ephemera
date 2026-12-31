import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { signIn } from "../signin/signin.ts";
import type { SaveStatus } from "./autosave.ts";
import { type AutosaveOptions, createAutosave } from "./autosave-controller.ts";
import { type CreateResult, type SaveResult, saving } from "./saving.ts";

const schema = z.strictObject({
  name: z.string().min(1),
  description: z.string(),
  book: z.array(z.string()),
});
type Fields = z.infer<typeof schema>;
type Saved = { revision: number };
type Options = AutosaveOptions<Fields, Saved>;
/** The revision an existing entity's editor loaded. */
const LOADED = 3;
const PAUSE = 600;
const owners: { unmount: () => void }[] = [];

/** One sheet's save owner; `edit` commits new values as the sheet does. */
function setup(id: string | null = "existing") {
  vi.useFakeTimers();
  const create = vi.fn<NonNullable<Options["create"]>>().mockResolvedValue({ ok: true });
  const save = vi.fn<Options["save"]>().mockImplementation(async (_id, _patch, revision) => ({
    ok: true,
    saved: { revision: revision + 1 },
  }));
  const options: Options = {
    id,
    revision: id === null ? 0 : LOADED,
    fields: { name: "First", description: "Original", book: ["The harbour"] },
    schema,
    labels: { name: "Name", description: "Description", book: "Lorebook" },
    wholeLabel: "The entity",
    shared: ["book"],
    create,
    save,
    onCreated: vi.fn(),
    onSaved: vi.fn(),
  };
  const statuses: SaveStatus["kind"][] = [];
  const owner = createAutosave(options, (status) => statuses.push(status.kind));
  owner.mount();
  owners.push(owner);
  let fields = options.fields;
  const edit = (change: Partial<Fields>) => {
    fields = { ...fields, ...change };
    owner.touch(...(Object.keys(change) as (keyof Fields)[]));
    owner.update({ ...options, fields });
  };
  const patches = () => save.mock.calls.map(([, patch]) => patch);
  return { owner, options, create, save, statuses, edit, patches };
}

afterEach(() => {
  for (const owner of owners.splice(0)) owner.unmount();
  vi.useRealTimers();
  signIn.reset();
});

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const HOUR = 60 * 60_000;
const unreachable = { ok: false, reason: "unreachable" } as const;
const tooLarge = { ok: false, reason: "too_large", answered: true } as const;
const conflict = (revision: number) => ({ ok: false, reason: "conflict", revision }) as const;

describe("sheet autosave", () => {
  it("saves what changed after a pause, against the revision of the save before", async () => {
    const { save, edit, statuses } = setup();
    edit({ description: "One" });
    await pass(PAUSE);
    edit({ name: "Second" });
    await pass(PAUSE);
    expect(save.mock.calls).toEqual([
      ["existing", { description: "One" }, LOADED],
      ["existing", { name: "Second" }, LOADED + 1],
    ]);
    expect(statuses).toEqual(["saving", "saved", "saving", "saved"]);
  });

  it("saves while edits keep arriving", async () => {
    const { save, edit } = setup();
    for (let at = 0; at < 3_000; at += 200) {
      edit({ description: `Typing ${at}` });
      await pass(200);
    }
    expect(save).toHaveBeenCalled();
  });

  it("retries, less and less often, until Ephemera is reached", async () => {
    const { save, edit, statuses } = setup();
    save.mockResolvedValueOnce(unreachable).mockResolvedValueOnce(unreachable);
    edit({ description: "One" });
    await pass(PAUSE + 2_000);
    expect(save).toHaveBeenCalledTimes(2);
    await pass(2_000);
    expect(save).toHaveBeenCalledTimes(2);
    expect(statuses.at(-1)).toBe("unreachable");
    await pass(3_000);
    expect(statuses.at(-1)).toBe("saved");
  });

  it.each([
    ["succeeds", { ok: true, saved: { revision: LOADED + 1 } }],
    ["is refused", tooLarge],
  ] as const)("saves an edit made while a save that %s is in flight", async (_, result) => {
    const { owner, save, edit, patches } = setup();
    const request = Promise.withResolvers<SaveResult<Saved>>();
    save.mockReturnValueOnce(request.promise);
    edit({ description: "Older" });
    await pass(PAUSE);
    edit({ description: "Newer" });
    request.resolve(result);
    await pass(PAUSE);
    expect(patches()).toEqual([{ description: "Older" }, { description: "Newer" }]);
    expect(owner.hasUnsaved()).toBe(false);
  });

  it("after a lost answer sends that save again alone, so no false conflict", async () => {
    const { owner, save, edit, patches } = setup();
    save.mockResolvedValueOnce(unreachable);
    edit({ name: "Second" });
    await owner.flush();
    edit({ description: "Newer" });
    expect(await owner.flush()).toBe(true);
    expect(patches()).toEqual([{ name: "Second" }, { name: "Second" }, { description: "Newer" }]);
    expect(save.mock.calls.map(([, , revision]) => revision)).toEqual([LOADED, LOADED, LOADED + 1]);
  });

  it("after a lost answer and a refused resend, saves the corrected field", async () => {
    const { owner, save, edit, patches } = setup();
    save.mockResolvedValueOnce(unreachable).mockResolvedValueOnce(tooLarge);
    edit({ description: "Far too long" });
    await owner.flush();
    edit({ description: "Shorter" });
    await owner.flush();
    await pass(PAUSE);
    expect(patches().at(-1)).toEqual({ description: "Shorter" });
    expect(owner.hasUnsaved()).toBe(false);
  });

  it("sends nothing more once the sheet is gone", async () => {
    const { owner, options, save, edit } = setup();
    const request = Promise.withResolvers<SaveResult<Saved>>();
    save.mockReturnValueOnce(request.promise);
    edit({ description: "One" });
    await pass(PAUSE);
    void owner.flush();
    owner.discard();
    request.resolve({ ok: true, saved: { revision: LOADED + 1 } });
    await pass(HOUR);
    expect(save).toHaveBeenCalledTimes(1);
    expect(options.onSaved).not.toHaveBeenCalled();
    expect(owner.hasUnsaved()).toBe(false);
  });

  it("holds the edits while signed out and saves them once on renewal", async () => {
    const { owner, save, edit, statuses } = setup();
    save.mockResolvedValueOnce({ ok: false, reason: "signed_out" });
    signIn.signedOut();
    edit({ description: "One" });
    await pass(PAUSE);
    edit({ description: "Two" });
    await pass(HOUR);
    expect(save).toHaveBeenCalledTimes(1);
    expect(statuses.at(-1)).toBe("signed-out");
    expect(owner.hasUnsaved()).toBe(true);
    await signIn.renewed();
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith("existing", { description: "Two" }, LOADED);
    expect(owner.hasUnsaved()).toBe(false);
  });
});

describe("a new entity", () => {
  it("is created again exactly as sent after a lost answer, then gets the later edits", async () => {
    const { owner, options, create, save, edit } = setup(null);
    create.mockResolvedValueOnce(unreachable);
    edit({ name: "Ada" });
    await owner.flush();
    edit({ description: "Latest" });
    save.mockResolvedValueOnce(unreachable);
    expect(await owner.flush()).toBe(false);
    // Its page opens only once everything typed is saved.
    expect(options.onCreated).not.toHaveBeenCalled();
    expect(await owner.flush()).toBe(true);
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
    const [id] = create.mock.calls[0] ?? [];
    expect(save).toHaveBeenLastCalledWith(
      id,
      expect.objectContaining({ description: "Latest" }),
      0,
    );
    expect(options.onCreated).toHaveBeenCalledExactlyOnceWith(id);
  });

  it("is created from the corrected fields after a refusal", async () => {
    const { owner, create, edit } = setup(null);
    create.mockResolvedValueOnce({ ok: false, reason: "too_large" });
    edit({ description: "Far too long" });
    expect(await owner.flush()).toBe(false);
    expect(owner.hasUnsaved()).toBe(true);
    edit({ description: "Shorter" });
    expect(await owner.flush()).toBe(true);
    expect(create.mock.calls[1]?.[1]).toMatchObject({ description: "Shorter" });
  });

  it("deleted during its create names the id to delete, and keeps the edits if that fails", async () => {
    const { owner, create, save, edit } = setup(null);
    const request = Promise.withResolvers<CreateResult>();
    create.mockReturnValueOnce(request.promise);
    edit({ name: "Ada" });
    const flushing = owner.flush();
    await pass(0);
    owner.pause();
    edit({ description: "Typed while deleting" });
    const settling = owner.settle();
    request.resolve({ ok: true });
    const id = await settling;
    expect(id).toBe(create.mock.calls[0]?.[0]);
    expect(await flushing).toBe(false);
    await pass(HOUR);
    expect(save).not.toHaveBeenCalled();
    owner.resume();
    await pass(PAUSE);
    expect(save).toHaveBeenCalledWith(
      id,
      expect.objectContaining({ description: "Typed while deleting" }),
      0,
    );
    expect(owner.hasUnsaved()).toBe(false);
  });
});

describe("another tab's save", () => {
  it("reads the server's 409 as a conflict with the current revision", async () => {
    const answer = (body: unknown) => async () => Response.json(body, { status: 409 });
    const read = async () => ({ revision: 1 });
    expect(await saving(answer({ error: "conflict", revision: 4 }), read)).toEqual(conflict(4));
    expect(await saving(answer({ error: "last_preset" }), read)).toMatchObject(unreachable);
  });

  it("holds the edits; Keep mine saves this tab's version over that revision", async () => {
    const { owner, save, edit, statuses } = setup();
    save.mockResolvedValueOnce(conflict(7)).mockResolvedValueOnce(conflict(9));
    edit({ description: "Mine" });
    await pass(PAUSE);
    edit({ name: "Renamed" });
    await pass(HOUR);
    expect(save).toHaveBeenCalledTimes(1);
    expect(statuses.at(-1)).toBe("conflict");
    // Another tab was first again.
    expect(await owner.keepMine()).toBe(false);
    expect(await owner.keepMine()).toBe(true);
    // The lorebook, which another screen edits too, is left out: this sheet never changed it.
    const mine = { name: "Renamed", description: "Mine" };
    expect(save.mock.calls.slice(1)).toEqual([
      ["existing", mine, 7],
      ["existing", mine, 9],
    ]);
    expect(owner.hasUnsaved()).toBe(false);
  });

  it("Keep mine sends the lorebook when this sheet changed it", async () => {
    const { owner, save, edit, patches } = setup();
    save.mockResolvedValueOnce(conflict(7));
    edit({ book: ["The mill"] });
    await pass(PAUSE);
    await owner.keepMine();
    expect(patches().at(-1)).toEqual({
      name: "First",
      description: "Original",
      book: ["The mill"],
    });
  });

  it("takes a newer saved lorebook as saved, so nothing sends it back; refuses an older copy", async () => {
    const { owner, options, patches } = setup();
    const book = ["The harbour", "Another tab's entry"];
    expect(owner.adopt({ book: [] }, LOADED - 1)).toBe(false);
    expect(owner.adopt({ book }, LOADED + 1)).toBe(true);
    owner.update({ ...options, fields: { ...options.fields, book, description: "Newer" } });
    await pass(PAUSE);
    expect(patches()).toEqual([{ description: "Newer" }]);
  });
});

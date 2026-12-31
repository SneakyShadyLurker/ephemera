import { expect, it } from "vitest";
import { type ImportIds, importFile } from "./importing.ts";

/** Imports a new File of `text`, answered by `answer`; the outcome and the ids the route was given. */
async function send(text: string, answer: () => Promise<Response>, kind = "characters") {
  const sent: ImportIds[] = [];
  const outcome = await importFile(
    kind,
    new File([text], "mara.json", { lastModified: 1 }),
    (_init, ids) => {
      sent.push(ids);
      return answer();
    },
    { invalid: "it isn't a file Ephemera can read" },
    (body) => body as { id: string },
  );
  return { outcome, ids: sent[0] };
}
const stored = async () => Response.json({ id: "stored" }, { status: 201 });

it.each([
  ["the request failed", () => Promise.reject(new TypeError("Failed to fetch"))],
  ["the answer was not Ephemera's", async () => new Response("<html>", { status: 200 })],
  ["the server failed", async () => new Response(null, { status: 502 })],
])("sends a file again under the same ids when %s, so it is stored once", async (label, lost) => {
  const first = await send(label, lost);
  expect(first.outcome.ok).toBe(false);
  // Other bytes under the same name, and the same bytes for another library, are other imports.
  expect((await send(`${label} edited`, stored)).ids).not.toEqual(first.ids);
  expect((await send(label, stored, "lorebooks")).ids).not.toEqual(first.ids);
  expect(await send(label, stored)).toMatchObject({ outcome: { ok: true }, ids: first.ids });
  // Once answered, the file imports as a new record.
  expect((await send(label, stored)).ids).not.toEqual(first.ids);
});

it("says what a refusal names, and imports the file anew after it", async () => {
  const refused = await send("refused", async () =>
    Response.json({ error: "invalid", field: "name" }, { status: 422 }),
  );
  const reason = "it isn't a file Ephemera can read (name)";
  expect(refused.outcome).toMatchObject({ ok: false, reason });
  expect((await send("refused", stored)).ids).not.toEqual(refused.ids);
});

import { expect, it } from "vitest";
import {
  castLineForget,
  castLineKnown,
  castLinePerson,
  castLineText,
  NEW_PERSON,
} from "./cast-line.ts";

const line = JSON.stringify({
  name: "Ilse Brandt",
  gender: "female",
  age: "31",
  hair: "black bob",
  known: { age: "about thirty", hair: true },
});
const ilse = castLinePerson(line) ?? NEW_PERSON;

it("writes an unchanged person back as the same line, and an edited one without what was emptied", () => {
  expect(castLineText(ilse)).toBe(line);
  const edited = castLineText({ ...ilse, fields: { ...ilse.fields, hair: "", eyes: "grey" } });
  expect(JSON.parse(edited)).toEqual({
    name: "Ilse Brandt",
    gender: "female",
    age: "31",
    eyes: "grey",
    known: { age: "about thirty" },
  });
  // Without a name there is nothing to save yet.
  expect(castLineText({ ...NEW_PERSON, fields: { name: " ", gender: "male", age: "40" } })).toBe(
    "",
  );
});

it("leaves as text every line that would seed no chat", () => {
  for (const text of [
    "Ilse, the harbour clerk",
    '{"name":"Ilse"}',
    '{"name":"Ilse","gender":"woman"}',
    '{"name":"Ilse","gender":"female","note":"kept"}',
  ])
    expect(castLinePerson(text)).toBeNull();
});

it("keeps what you know in step with the detail, until it is forgotten", () => {
  const cut = { ...ilse, fields: { ...ilse.fields, hair: "silver crop" } };
  expect(castLineKnown(cut)).toEqual([
    ["age", "about thirty"],
    ["hair", "silver crop"],
  ]);
  const forgotten = castLineText(castLineForget(castLineForget(ilse, "age"), "hair"));
  expect(JSON.parse(forgotten)).not.toHaveProperty("known");
  expect(forgotten).toContain("black bob");
});

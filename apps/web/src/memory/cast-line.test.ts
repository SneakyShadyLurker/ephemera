import { describe, expect, it } from "vitest";
import {
  type CastLinePerson,
  castLineDetails,
  castLineForget,
  castLineKnown,
  castLineLength,
  castLinePerson,
  castLineText,
  NEW_PERSON,
} from "./cast-line.ts";

const person = (
  fields: CastLinePerson["fields"],
  known: CastLinePerson["known"] = {},
): CastLinePerson => ({ fields, known });

describe("a notebook cast line as a person", () => {
  const line = JSON.stringify({
    name: "Ilse Brandt",
    gender: "female",
    age: "31",
    hair: "black bob",
  });

  it("reads a stored line and writes an unchanged person back as the same line", () => {
    const ilse = castLinePerson(line) ?? NEW_PERSON;
    expect(ilse).toEqual(
      person({ name: "Ilse Brandt", gender: "female", age: "31", hair: "black bob" }),
    );
    expect(castLineDetails(ilse)).toEqual(["age", "hair"]);
    expect(castLineText(ilse)).toBe(line);
  });

  it("writes an edit in the stored shape: known keys in order, emptied details left out", () => {
    const edited = castLineText(
      person({ hair: "", eyes: "grey", name: "Noor Haddad", gender: "male", age: "32" }),
    );
    expect(edited).toBe(
      JSON.stringify({ name: "Noor Haddad", gender: "male", age: "32", eyes: "grey" }),
    );
  });

  it("reads as a person only a line that seeds a chat; every other line stays text", () => {
    expect(castLinePerson("Ilse, the harbour clerk")).toBeNull();
    expect(castLinePerson('{"name":"Ilse","age":31}')).toBeNull();
    expect(castLinePerson('["Ilse"]')).toBeNull();
    // An unknown key, a missing gender or name, or a gender outside the three: chat seeding refuses them.
    expect(castLinePerson('{"name":"Ilse","gender":"female","note":"kept"}')).toBeNull();
    expect(castLinePerson('{"name":"Ilse"}')).toBeNull();
    expect(castLinePerson('{"name":"","gender":"female"}')).toBeNull();
    expect(castLinePerson('{"name":"Ilse","gender":"woman"}')).toBeNull();
  });

  it("leaves a person with no name yet blank, whatever else is set", () => {
    expect(castLineText(person({ name: " ", gender: "male" }))).toBe("");
    expect(castLineText(person({ name: "", gender: "other", age: "40" }))).toBe("");
  });
});

describe("what you know of a remembered person", () => {
  const known = { age: "about thirty", hair: true } as const;
  const line = JSON.stringify({
    name: "Ilse Brandt",
    gender: "female",
    age: "31",
    hair: "black bob",
    known,
  });
  const ilse = castLinePerson(line) ?? NEW_PERSON;

  it("stays with them through an edit, a detail known as written following it", () => {
    expect(castLineText(ilse)).toBe(line);
    const cut = { ...ilse, fields: { ...ilse.fields, hair: "silver crop" } };
    expect(castLineKnown(cut)).toEqual([
      ["age", "about thirty"],
      ["hair", "silver crop"],
    ]);
    expect(castLinePerson(castLineText(cut))).toEqual(cut);
  });

  it("goes with the detail it stands for, and one by one when forgotten", () => {
    const bald = castLineText({ ...ilse, fields: { ...ilse.fields, hair: "" } });
    expect(JSON.parse(bald).known).toEqual({ age: "about thirty" });
    const forgotten = castLineForget(castLineForget(ilse, "age"), "hair");
    expect(JSON.parse(castLineText(forgotten))).not.toHaveProperty("known");
    expect(castLineText(forgotten)).toContain("black bob");
  });
});

describe("a cast line's length", () => {
  it("counts a person with no name yet as named, so details alone keep within the limit", () => {
    const details = { gender: "female", age: "40", hair: "w".repeat(200) };
    expect(castLineLength(person({ name: "", ...details }))).toBe(
      castLineText(person({ name: "x", ...details })).length,
    );
    expect(castLineLength(person({ name: "Ilse", ...details }))).toBe(
      castLineText(person({ name: "Ilse", ...details })).length,
    );
  });
});

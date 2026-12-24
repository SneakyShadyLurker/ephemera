import { describe, expect, it } from "vitest";
import { addressUser } from "./placeholder.ts";

describe("addressUser", () => {
  it.each([
    ["{{user}} lit the lamp.", "You lit the lamp."],
    ["Mara met {{user}}. {{user}} left.", "Mara met you. You left."],
    ["\u201cGo.\u201d {{user}} went.\n{{user}} slept.", "\u201cGo.\u201d You went.\nYou slept."],
    ["Mara took {{ User }}'s hand, {{user}}\u2019s left.", "Mara took your hand, your left."],
    ["{{user}} was late; <user> has the key.", "You were late; you have the key."],
    ["Mara knew {{user}} wasn't there.", "Mara knew you weren't there."],
    ["{{user}} wasted {{user}}'sum.", "You wasted you'sum."],
    ["No one.", "No one."],
  ])("reads %j as %j", (text, expected) => {
    expect(addressUser(text)).toBe(expected);
  });
});

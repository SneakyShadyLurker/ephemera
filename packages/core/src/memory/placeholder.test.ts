import { expect, it } from "vitest";
import { addressUser } from "./placeholder.ts";
import { userNameForms, withUserPlaceholder } from "./prompt.ts";

it.each([
  ["Mara met {{user}}. {{user}} left.", "Mara met you. You left."],
  ["Mara took {{ User }}'s hand.", "Mara took your hand."],
  ["{{user}} was late; <user> has the key.", "You were late; you have the key."],
  ["{{user}} wasted time.", "You wasted time."],
])("addressUser reads %j as %j", (text, expected) => {
  expect(addressUser(text)).toBe(expected);
});

it.each([
  ["Mara: Aria's ship, Ariadne.", "Aria", "Mara: {{user}}'s ship, Ariadne."],
  ["Ask Dr. K (the medic).", "Dr. K (the medic)", "Ask {{user}}."],
  // Someone else's full name stays theirs, and so does a placeholder already there.
  ["Aria met Aria Chen.", "Aria", "{{user}} met Aria Chen."],
  ["{{user}} met the user.", "user", "{{user}} met the {{user}}."],
])("withUserPlaceholder writes %j, played by %j, as %j", (text, name, expected) => {
  expect(withUserPlaceholder(text, name)).toBe(expected);
});

it.each([
  ["Mara Voss", "Rowan Ashby", ["Rowan Ashby", "Rowan"]],
  ["Mara Voss", "Mara", []],
  ["MARA VOSS", "Mara Lund", ["Mara Lund"]],
  ["Mara", "Dr. Kay", ["Dr. Kay"]],
])(
  "userNameForms beside %s takes %s as %j, never a form that renames the character",
  (char, user, forms) => {
    expect(userNameForms({ char, user })).toEqual(forms);
  },
);

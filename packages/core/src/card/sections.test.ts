import { describe, expect, it } from "vitest";
import { SCENARIO_BLOCKS } from "../creator/parse.ts";
import {
  descriptionSections,
  fieldLines,
  replaceRange,
  sectionProse,
  withStoredLines,
} from "./sections.ts";

const MARA = [
  "<mara_voss>",
  "<backgroundstory>\nBorn in Testtown.\n</backgroundstory>",
  "<appearance>Tall, <i>grey</i> eyes.</appearance>",
  "<vocabulary></vocabulary>",
  "</mara_voss>",
].join("\n");
const BO = "<bo_lind>\n<appearance>Broad.</appearance>\n</bo_lind>";
const VALLEY = SCENARIO_BLOCKS.map((name) => `<${name}>\n${name} text.\n</${name}>`).join("\n\n");

/** Each section by its place and the prose an editor shows for it. */
const read = (description: string) =>
  descriptionSections(description)?.map((section) => {
    const { start, end } = sectionProse(description, section);
    return [section.subject, section.part, description.slice(start, end)];
  }) ?? null;

/** The section at `at` of a description that has sections. */
function sectionAt(description: string, at: number) {
  const section = descriptionSections(description)?.[at];
  if (section === undefined) throw new Error("No such section");
  return section;
}

describe("descriptionSections", () => {
  it("finds each subject's parts, or a Scenario's blocks", () => {
    expect(read(`${MARA}\r\n${BO}`)).toEqual([
      ["mara_voss", "backgroundstory", "Born in Testtown."],
      ["mara_voss", "appearance", "Tall, <i>grey</i> eyes."],
      ["mara_voss", "vocabulary", ""],
      ["bo_lind", "appearance", "Broad."],
    ]);
    expect(read(VALLEY)).toEqual(SCENARIO_BLOCKS.map((name) => [null, name, `${name} text.`]));
  });

  it.each([
    ["plain prose", "Ada keeps the archive."],
    ["text around the blocks", `Ada.\n${MARA}`],
    ["a block folded in from an older card", `${MARA}\n<scenario>\nA library.\n</scenario>`],
    ["a repeated part", MARA.replaceAll("vocabulary", "appearance")],
    ["a repeated subject", `${MARA}\n${MARA}`],
    ["people and a Scenario together", `${VALLEY}\n${BO}`],
    ["an unknown part", MARA.replaceAll("vocabulary", "secrets")],
    ["a stray closing tag in a part", MARA.replace("Tall", "</personality>")],
    ["an unclosed part", MARA.replace("</vocabulary>", "")],
  ])("reads %s as no sections", (_, description) => {
    expect(descriptionSections(description)).toBeNull();
  });

  it("stays quick on hostile text", () => {
    const started = performance.now();
    for (const text of ["<a".repeat(100_000), "<a>".repeat(60_000), `<a${" ".repeat(200_000)}`])
      expect(descriptionSections(text)).toBeNull();
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("editing one section", () => {
  it("changes that section's characters alone and shows what was typed, edge spaces included", () => {
    const at = 1;
    const prose = sectionProse(MARA, sectionAt(MARA, at));
    const edited = replaceRange(MARA, prose, " Short. ");
    expect(edited).toBe(MARA.replace("Tall, <i>grey</i> eyes.", " Short. "));
    const shown = sectionProse(edited, sectionAt(edited, at), prose.margins);
    expect(edited.slice(shown.start, shown.end)).toBe(" Short. ");
  });

  it("puts text typed into an empty section on its own line", () => {
    const text = "<ada><appearance>\r\n\r\n</appearance></ada>";
    expect(replaceRange(text, sectionProse(text, sectionAt(text, 0)), "Tall.")).toBe(
      "<ada><appearance>\r\nTall.\r\n</appearance></ada>",
    );
  });
});

describe("withStoredLines", () => {
  it.each([
    ["an edit between breaks", "a\r\nb\nc\r\nd", "a\nbX\nc\nd", "a\r\nbX\nc\r\nd"],
    ["a typed break", "a\r\nb", "a\n\nb", "a\r\n\r\nb"],
    ["a removed break", "a\r\nb\r\nc", "ab\nc", "ab\r\nc"],
  ])("keeps the stored line breaks around %s", (_, stored, typed, expected) => {
    expect(withStoredLines(stored, typed)).toBe(expected);
    expect(withStoredLines(stored, fieldLines(stored))).toBe(stored);
  });

  it("types a plain break where the stored kind would pass the limit", () => {
    expect(withStoredLines("a\r\nb", "a\nb\n", 6)).toBe("a\r\nb\r\n");
    expect(withStoredLines("a\r\nb", "a\nb\n", 5)).toBe("a\r\nb\n");
  });
});

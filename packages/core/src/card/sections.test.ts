import { describe, expect, it } from "vitest";
import { SCENARIO_BLOCKS, SUBJECT_TAGS } from "../creator/parse.ts";
import {
  type DescriptionSection,
  descriptionSections,
  fieldLines,
  replaceRange,
  sectionProse,
  withStoredLines,
} from "./sections.ts";

const MARA = [
  "<mara_voss>",
  "<backgroundstory>\nBorn in Testtown.\n</backgroundstory>",
  "<appearance>Tall, grey eyes.</appearance>",
  "<personality>\n\n  Calm.\n\n</personality>",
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

const shape = (sections: DescriptionSection[] | null) =>
  sections?.map(({ subject, part }) => `${subject}/${part}`) ?? null;

describe("descriptionSections", () => {
  it("finds a subject's parts, their prose without the white space inside the tags", () => {
    expect(read(MARA)).toEqual([
      ["mara_voss", "backgroundstory", "Born in Testtown."],
      ["mara_voss", "appearance", "Tall, grey eyes."],
      ["mara_voss", "personality", "Calm."],
      ["mara_voss", "vocabulary", ""],
    ]);
  });

  it("finds several subjects, any of their parts, and a Scenario's blocks", () => {
    expect(shape(descriptionSections(`\n${MARA}\r\n\r\n${BO}  `))?.slice(-2)).toEqual([
      "mara_voss/vocabulary",
      "bo_lind/appearance",
    ]);
    expect(read(VALLEY)).toEqual(SCENARIO_BLOCKS.map((name) => [null, name, `${name} text.`]));
  });

  it("takes markup in the prose that is no part of the structure as prose", () => {
    const text = `<i>Tall</i>, <img src="x" onerror="y"> <b class="z"> </p> 1 < 2 <3`;
    expect(read(`<ada><appearance>${text}</appearance></ada>`)).toEqual([
      ["ada", "appearance", text],
    ]);
  });

  it.each([
    ["nothing", ""],
    ["white space", " \n"],
    ["plain prose", "Ada keeps the archive."],
    ["text before the blocks", `Ada.\n${MARA}`],
    ["text after the blocks", `${MARA}\nAda.`],
    ["text between subjects", `${MARA}\nand\n${BO}`],
    ["text between a subject's parts", MARA.replace("<appearance>", "Also: <appearance>")],
    ["a block folded in from an older card", `${MARA}\n<scenario>\nA library.\n</scenario>`],
    ["folded blocks alone", "<personality>\nCurious.\n</personality>"],
    [
      "a folded block shaped as a subject",
      `<instructions><appearance>A</appearance></instructions>`,
    ],
    ["a repeated part", MARA.replaceAll("vocabulary", "appearance")],
    ["a repeated subject", `${MARA}\n${MARA}`],
    ["a subject repeated in another spelling", `${BO}\n${BO.replaceAll("bo_lind", "Bo__Lind")}`],
    ["a repeated Scenario block", `${VALLEY}\n<Tone>Dry.</Tone>`],
    ["people and a Scenario together", `${VALLEY}\n${BO}`],
    ["an unknown part", MARA.replaceAll("vocabulary", "secrets")],
    ["a subject without parts", "<ada>Tall.</ada>"],
    ["an empty subject", "<ada></ada>"],
    ["a wrapper around the subjects", `<cast>${BO}</cast>`],
    ["a part inside a part", MARA.replace("Tall", "<personality>Dry</personality> tall")],
    ["a part inside a Scenario block", VALLEY.replace("People text", "<appearance>x</appearance>")],
    ["a Scenario block inside a part", MARA.replace("Tall", "<Tone>")],
    ["a stray closing tag in a part", MARA.replace("Tall", "</personality>")],
    ["a subject's own tag in its part", MARA.replace("Tall", "<mara_voss>")],
    ["a part's tag with attributes in prose", MARA.replace("Tall", '<vocabulary lang="en">')],
    ["a self-closed part in prose", MARA.replace("Tall", "<vocabulary/>")],
    ["attributes on a subject", MARA.replace("<mara_voss>", '<mara_voss age="3">')],
    ["attributes on a part", MARA.replace("<appearance>", "<appearance x>")],
    ["an unclosed part", MARA.replace("</vocabulary>", "")],
    ["an unclosed subject", MARA.replace("</mara_voss>", "")],
    ["a name without a letter", BO.replaceAll("bo_lind", "_")],
    [
      "more people than any card holds",
      Array.from({ length: 21 }, (_, at) => BO.replaceAll("bo_lind", `n${at}`)).join(""),
    ],
  ])("reads %s as no sections", (_, description) => {
    expect(descriptionSections(description)).toBeNull();
  });

  it("stays quick on hostile text", () => {
    const started = performance.now();
    const many = Array.from({ length: 20_000 }, (_, at) => `<a${at}></a${at}>`).join("");
    for (const text of [
      "<a".repeat(100_000),
      "<a>".repeat(60_000),
      `<a${" ".repeat(200_000)}`,
      many,
    ])
      expect(descriptionSections(text)).toBeNull();
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

/** A small seeded generator (mulberry32), so a failure repeats. */
function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const below = (count: number) => Math.floor(next() * count);
  const pick = <T>(items: readonly T[]): T => items[below(items.length)] as T;
  const join = (items: readonly string[], most: number) =>
    Array.from({ length: below(most + 1) }, () => pick(items)).join("");
  return { below, pick, join };
}

const SPACE = ["\n", "\r\n", " ", "\t", "\n\n"];
const WORDS = [
  "Tall",
  " ",
  "\n",
  "\r\n",
  "😀",
  "é",
  "<i>x</i>",
  "<",
  ">",
  "$&",
  "{{char}}",
  "a: b",
];
/** Text that takes the structure apart when typed into a section. */
const TAGS = ["</appearance>", "<personality>", "</ada>", "<Tone>", "<vocabulary x='1'>", "<ada>"];

type Random = ReturnType<typeof random>;

function anyDescription({ below, pick, join }: Random): string {
  const block = (name: string, inside: string) =>
    `<${name}${pick(["", "", " "])}>${inside}</${name}${pick(["", "", "\n"])}>`;
  const blocks = (names: readonly string[], inside: () => string) =>
    names.map((name) => join(SPACE, 2) + block(name, inside())).join("") + join(SPACE, 2);
  const some = (names: readonly string[]) => {
    const kept = names.filter(() => below(4) > 0);
    return kept.length > 0 ? kept : names.slice(0, 1);
  };
  const prose = () => join(SPACE, 2) + join(WORDS, 6) + join(SPACE, 2);
  return below(3) === 0
    ? blocks(some(SCENARIO_BLOCKS), prose)
    : blocks(["ada", "bo_lind", "Žofie"].slice(0, 1 + below(3)), () =>
        blocks(some(SUBJECT_TAGS), prose),
      );
}

describe("editing one section", () => {
  it("changes that section's characters alone, or leaves the structure for the raw text", () => {
    let broken = 0;
    for (let seed = 0; seed < 1_500; seed += 1) {
      const source = random(seed);
      const before = anyDescription(source);
      const sections = descriptionSections(before);
      if (sections === null) throw new Error(`seed ${seed}: ${JSON.stringify(before)}`);
      const at = source.below(sections.length);
      const section = sections[at] as DescriptionSection;
      const prose = sectionProse(before, section);
      const own = before.slice(prose.start, prose.end);
      expect(replaceRange(before, prose, own)).toBe(before);
      expect(own).toBe(own.trim());

      const typed = source.join([...WORDS, ...(seed % 3 === 0 ? TAGS : [])], 6);
      const after = replaceRange(before, prose, typed);
      // Nothing typed is lost or altered, and nothing around it moves.
      expect(after).toBe(before.slice(0, prose.start) + typed + before.slice(prose.end));

      const again = descriptionSections(after);
      if (again === null) {
        broken += 1;
        expect(typed).toMatch(/<\/?(?:appearance|personality|vocabulary|Tone|ada)[ >]/);
        continue;
      }
      expect(shape(again)).toEqual(shape(sections));
      again.forEach((next, index) => {
        const text = (from: string, range: DescriptionSection) =>
          from.slice(range.start, range.end);
        if (index !== at)
          expect(text(after, next)).toBe(text(before, sections[index] as DescriptionSection));
      });
      // The editor's margins still stand, so it shows exactly what was typed, edge spaces too.
      const shown = sectionProse(after, again[at] as DescriptionSection, prose.margins);
      expect(after.slice(shown.start, shown.end)).toBe(typed);
    }
    expect(broken).toBeGreaterThan(50);
  });

  it("falls back to a section's own margins once the kept ones are gone", () => {
    const text = "<ada><appearance>Tall.</appearance></ada>";
    const [section] = descriptionSections(text) ?? [];
    const kept = { lead: "\n", trail: "\n" };
    const { start, end } = sectionProse(text, section as DescriptionSection, kept);
    expect(text.slice(start, end)).toBe("Tall.");
  });

  it("puts text typed into an empty section on its own line", () => {
    for (const lineBreak of ["\n", "\r\n"]) {
      const text = `<ada><appearance>${lineBreak}${lineBreak}</appearance></ada>`;
      const [section] = descriptionSections(text) ?? [];
      expect(replaceRange(text, sectionProse(text, section as DescriptionSection), "Tall.")).toBe(
        `<ada><appearance>${lineBreak}Tall.${lineBreak}</appearance></ada>`,
      );
    }
  });
});

describe("withStoredLines", () => {
  it.each([
    ["an edit between breaks", "a\r\nb\nc\r\nd", "a\nbX\nc\nd", "a\r\nbX\nc\r\nd"],
    ["a typed break", "a\r\nb", "a\n\nb", "a\r\n\r\nb"],
    ["a removed break", "a\r\nb\r\nc", "ab\nc", "ab\r\nc"],
    ["old single breaks", "a\rb", "a\nbc", "a\rbc"],
    ["text without one", "a\nb", "a\n\nb", "a\n\nb"],
  ])("keeps stored line breaks around %s", (_, stored, typed, expected) => {
    expect(withStoredLines(stored, typed)).toBe(expected);
  });

  it("types a plain break where the stored kind would pass the limit", () => {
    expect(withStoredLines("a\r\nb", "a\nb\n", 6)).toBe("a\r\nb\r\n");
    expect(withStoredLines("a\r\nb", "a\nb\n", 5)).toBe("a\r\nb\n");
    // What is stored stays as it is, whatever is typed beside it.
    expect(withStoredLines("a\r\nb", "a\nb\nc\nd", 8)).toBe("a\r\nb\nc\nd");
  });

  it("reads back as typed, and unedited text is the stored text", () => {
    for (let seed = 0; seed < 1_000; seed += 1) {
      const { join } = random(seed);
      const pieces = ["a", "b", "\r\n", "\n", "\r", "😀"];
      const stored = join(pieces, 8);
      const typed = fieldLines(join(pieces, 8));
      expect(fieldLines(withStoredLines(stored, typed))).toBe(typed);
      expect(withStoredLines(stored, fieldLines(stored))).toBe(stored);
    }
  });
});

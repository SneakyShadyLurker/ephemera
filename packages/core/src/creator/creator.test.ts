import { describe, expect, it } from "vitest";
import { cpuMs } from "../../test-fixtures/cpu.ts";
import { textLength } from "../card/limits.ts";
import { sheetFieldsSchema } from "../card/schema.ts";
import {
  artPrompt,
  artSource,
  CREATOR_LIMITS,
  type CreatorKind,
  cardPrompt,
  cardRetryPrompt,
  formatLocationLine,
  imageCardPrompt,
  incompleteForAutomaticKeep,
  parseCardAnswer,
  savedCardArtSource,
  savedCardKind,
  toSheetFields,
  validateCardAnswer,
} from "./index.ts";

const inner = [
  "<backgroundstory>Is 30 and lives in Testtown.</backgroundstory>",
  "<appearance>Tall, grey eyes.</appearance>",
  "<personality>Calm.</personality>",
  '<vocabulary>"Sample phrase."</vocabulary>',
].join("\n");
const subject = (name: string, body = inner) => `<${name}>\n${body}\n</${name}>`;
const scenario = (people = "Millers in aprons.") =>
  [
    "<Roleplay>\nA premise in one line.\nThe narrator plays everyone else.\n</Roleplay>",
    "<Setting>A valley town.</Setting>",
    `<People>${people}</People>`,
    "<Tone>Quiet mood.</Tone>",
  ].join("\n");

function answer({
  name = "Ada Reed",
  description = subject("ada_reed"),
  firstMessage = "Ada looks up.",
  creatorNotes = "A pitch.",
} = {}): string {
  return [
    `<name>${name}</name>`,
    `<description>\n${description}\n</description>`,
    `<firstMessage>${firstMessage}</firstMessage>`,
    `<creatorNotes>${creatorNotes}</creatorNotes>`,
  ].join("\n");
}

function accepted(kind: CreatorKind, text: string) {
  const result = validateCardAnswer(kind, text);
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result;
}

describe("a card answer", () => {
  it.each([
    ["subject", subject("ada_reed"), ["ada_reed"], "Subject"],
    [
      "group",
      ["ada", "bo", "cy"].map((n) => subject(n)).join("\n"),
      ["ada", "bo", "cy"],
      "Multiple Subjects",
    ],
    // Tag-like words in a Scenario's prose are no character.
    [
      "scenario",
      scenario("<i>Millers</i>, as <Tone> sets."),
      ["Roleplay", "Setting", "People", "Tone"],
      "Scenario",
    ],
  ] as const)("becomes a %s card's sheet fields", (kind, description, blocks, tag) => {
    const result = accepted(kind, `Here it is:\n${answer({ description })}\nEnjoy.`);
    expect(result.blocks.map(({ name }) => name)).toEqual(blocks);
    const fields = toSheetFields(kind, result.card);
    expect(sheetFieldsSchema.parse(fields)).toEqual(fields);
    expect(fields).toMatchObject({
      name: "Ada Reed",
      description,
      firstMessage: "Ada looks up.",
      creatorNotes: "A pitch.",
      tags: [tag],
    });
  });

  it("drops sections nobody asked for, with the card tags inside them", () => {
    const extra = `<tags><name>Wrong</name></tags>\n${answer().replace(
      "<firstMessage>",
      "<scenario><firstMessage>Nested.</firstMessage></scenario>\n<firstMessage>",
    )}`;
    expect(accepted("subject", extra).card).toEqual(accepted("subject", answer()).card);
  });

  const noVocabulary = inner.replace(/<vocabulary>.*/, "");
  it.each([
    [
      "two subjects on a Subject card",
      "subject",
      { description: subject("ada") + subject("bo") },
      { code: "subject_count", count: 2, min: 1, max: 1 },
    ],
    [
      "one subject on a Group card",
      "group",
      {},
      { code: "subject_count", count: 1, min: 2, max: 3 },
    ],
    [
      "a capitalised block name",
      "subject",
      { description: subject("Ada") },
      { code: "block_name", block: "Ada" },
    ],
    [
      "a missing inner tag",
      "subject",
      { description: subject("ada", noVocabulary) },
      { code: "block_tags", block: "ada" },
    ],
    [
      "a missing Scenario block",
      "scenario",
      { description: scenario().replace(/<People>.*\n/, "") },
      { code: "scenario_blocks" },
    ],
    [
      "a fixed character in a Scenario",
      "scenario",
      { description: scenario(`<cast>${subject("mira")}</cast>`) },
      { code: "scenario_blocks" },
    ],
    ["no name", "subject", { name: " " }, { code: "missing", section: "name" }],
    [
      "a name past the card limit",
      "subject",
      { name: "A".repeat(201) },
      { code: "too_long", section: "name" },
    ],
  ] as const)("is refused with %s", (_, kind, parts, problem) => {
    expect(validateCardAnswer(kind, answer(parts))).toEqual({ ok: false, problems: [problem] });
  });

  it("is refused when it is cut off", () => {
    expect(validateCardAnswer("subject", answer().slice(0, -20))).toEqual({
      ok: false,
      problems: [{ code: "incomplete", section: "creatorNotes" }],
    });
  });

  it("reads section by section and block by block while it streams", () => {
    const parsed = parseCardAnswer(
      `<name>Ada</name><description>${subject("ada")}\n<bo><backgroundstory>Is 40.</backgroundstory><appear`,
    );
    expect(parsed.name).toEqual({ state: "complete", text: "Ada" });
    expect(parsed.description.state).toBe("incomplete");
    expect(parsed.firstMessage).toEqual({ state: "absent", text: "" });
    expect(parsed.blocks).toMatchObject([
      { name: "ada", state: "complete" },
      {
        name: "bo",
        state: "incomplete",
        blocks: [{ name: "backgroundstory", state: "complete", text: "Is 40." }],
      },
    ]);
    // A tag cut off mid-way never shows as text.
    expect(parseCardAnswer("<firstMessage>Ada looks up.</first_m").firstMessage.text).toBe(
      "Ada looks up.",
    );
  });

  it("tells the model what was wrong, and what an automatic keep found empty", () => {
    const { card, blocks } = accepted(
      "subject",
      answer({ creatorNotes: " ", description: subject("bo", inner.replace("Calm.", "<x> </x>")) }),
    );
    const empty = incompleteForAutomaticKeep("subject", card, blocks);
    expect(empty).toEqual(["creatorNotes", "bo.personality"]);
    const town = accepted("scenario", answer({ description: scenario(" ") }));
    expect(incompleteForAutomaticKeep("scenario", town.card, town.blocks)).toEqual(["People"]);
    const complete = accepted("subject", answer());
    expect(incompleteForAutomaticKeep("subject", complete.card, complete.blocks)).toEqual([]);

    const prompt = cardRetryPrompt(
      [
        { code: "missing", section: "firstMessage" },
        { code: "subject_count", count: 4, min: 2, max: 3 },
      ],
      empty,
    );
    for (const fact of [
      "<firstMessage>",
      "2 to 3",
      "<creatorNotes>",
      "<personality> block of <bo>",
    ])
      expect(prompt).toContain(fact);
  });
});

describe("a Location line", () => {
  it.each([
    "Location: the park, dusk\nRain.",
    ">Location: the park, dusk\n\n\nRain.",
    "**Location:** the park, dusk\nRain.",
    "*Location: the park, dusk*\nRain.",
  ])("is set apart from %j", (text) => {
    expect(formatLocationLine(text)).toBe("> Location: the park, dusk\n\nRain.");
  });

  it.each(["Locations blur.\nRain.", "Location, location.", 'Kate: "Location: here."', ""])(
    "is not read into %j",
    (text) => expect(formatLocationLine(text)).toBe(text),
  );

  it("is looked for in linear time", () => {
    const hostile = `>${" ".repeat(200_000)}x`;
    const { result, ms } = cpuMs(() => formatLocationLine(hostile));
    expect(result).toBe(hostile);
    expect(ms).toBeLessThan(500);
  });
});

describe("the art source", () => {
  const opening = "Location: a harbour, dusk.\nGulls cry.";

  it("holds each subject's looks, never their voice or the opening's prose", () => {
    const description = `${subject("ada")}\n${subject("bo")}`;
    const source = artSource("group", description, opening, "Ada");
    expect(source.startsWith("<Location>\nLocation: a harbour, dusk.\n</Location>")).toBe(true);
    for (const part of ["<ada>", "<bo>", "Is 30 and lives", "Tall, grey eyes.", "Calm."])
      expect(source).toContain(part);
    for (const part of ["Sample phrase", "Gulls cry", "<Title>"])
      expect(source).not.toContain(part);
    expect(savedCardArtSource("group", { description, firstMessage: opening })).toBe(source);
  });

  it("bounds each subject, so the last of three keeps their looks", () => {
    const long = inner
      .replace("Is 30 and lives in Testtown.", "y".repeat(CREATOR_LIMITS.artBackgroundLength + 100))
      .replace("Calm.", "z".repeat(CREATOR_LIMITS.artPersonalityLength + 100));
    const source = artSource(
      "group",
      ["ada", "bo", "cy"].map((n) => subject(n, long)).join("\n"),
      "",
    );
    expect(source.split("Tall, grey eyes.")).toHaveLength(4);
    expect(textLength(source)).toBeLessThanOrEqual(CREATOR_LIMITS.artSourceLength);
  });

  it("holds a scenario's title, place, premise and blocks", () => {
    expect(artSource("scenario", scenario(), opening, " Mills ")).toBe(
      [
        "<Title>\nMills\n</Title>",
        "<Location>\nLocation: a harbour, dusk.\n</Location>",
        "<Premise>\nA premise in one line.\n</Premise>",
        "<Setting>\nA valley town.\n</Setting>",
        "<People>\nMillers in aprons.\n</People>",
        "<Tone>\nQuiet mood.\n</Tone>",
      ].join("\n\n"),
    );
  });

  it("reads a scenario saved before People had a block of its own", () => {
    const description = scenario().replace(/<People>.*\n/, "");
    const source = savedCardArtSource("scenario", { description, firstMessage: opening }, "Mills");
    expect(source).toBe(artSource("scenario", description, opening, "Mills"));
    expect(source).not.toContain("<People>");
  });

  it("quotes any other saved card as prose, bounded and with whole characters", () => {
    const prose = { description: "A captain with a copper braid.", firstMessage: opening };
    expect(savedCardArtSource("subject", prose)).toBe(
      "<Location>\nLocation: a harbour, dusk.\n</Location>\n\n<description>\nA captain with a copper braid.\n</description>",
    );
    // Without a Location line, the start of the opening may hold the looks.
    const greeting = { description: " ", firstMessage: "One. Two. Three. Four." };
    expect(savedCardArtSource("subject", greeting)).toBe("<opening>\nOne. Two. Three.\n</opening>");
    expect(savedCardArtSource("subject", { description: "", firstMessage: "" })).toBe("");
    const start = "x".repeat(CREATOR_LIMITS.savedDescriptionLength - 1);
    const long = { description: `${start}\u{1F600} tail`, firstMessage: "" };
    expect(savedCardArtSource("subject", long)).toBe(
      `<description>\n${start}\u{1F600}\n</description>`,
    );
  });

  it("takes a saved card's kind from its tag, Subject without one", () => {
    expect(savedCardKind(["drama", "scenario"])).toBe("scenario");
    expect(savedCardKind(["Multiple Subjects"])).toBe("group");
    expect(savedCardKind(["scenarios"])).toBe("subject");
  });
});

describe("a creator call's user message", () => {
  it("puts the persona before the description of a card", () => {
    expect(cardPrompt("A keeper", null)).toBe("A keeper");
    const prompt = cardPrompt("A keeper", { name: "Kai", description: " A sailor. " });
    expect(prompt).toContain(
      "<persona>\n<name>Kai</name>\n<about>\nA sailor.\n</about>\n</persona>",
    );
    expect(prompt.endsWith("<player_description>\nA keeper\n</player_description>")).toBe(true);
    expect(cardPrompt("A keeper", { name: "Kai", description: " " })).not.toContain("<about>");
  });

  it("orders an image card's request, notes and direction", () => {
    const request = imageCardPrompt("subject", null, null);
    const noted = imageCardPrompt("subject", "A baker.", null);
    const directed = imageCardPrompt("subject", "A baker.", "A captain.");
    expect(request).not.toMatch(/<notes>|<direction>/);
    expect(noted.startsWith(request)).toBe(true);
    expect(noted.endsWith("<notes>\nA baker.\n</notes>")).toBe(true);
    expect(directed.startsWith(noted)).toBe(true);
    expect(directed.endsWith("<direction>\nA captain.\n</direction>")).toBe(true);
    const requests = (["subject", "group", "scenario"] as const).map((kind) =>
      imageCardPrompt(kind, null, null),
    );
    expect(new Set(requests).size).toBe(3);
  });

  it("orders an image prompt's source, portrait note, look and direction", () => {
    expect(artPrompt("SOURCE", null)).toBe("SOURCE");
    const prompt = artPrompt("SOURCE", "At dusk.", true, "film");
    const at = ["SOURCE", "attached image", "<look>\nfilm\n</look>", "<direction>\nAt dusk."].map(
      (part) => prompt.indexOf(part),
    );
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    // The notes name the answer's form as fixed, which a boxed cover gives in JSON.
    expect(prompt).not.toContain("JSON answer");
    expect(artPrompt("SOURCE", "At dusk.", true, null, "moss", "group")).not.toContain(
      "plain-text",
    );
  });
});

import { describe, expect, it } from "vitest";
import { cpuMs } from "../../test-fixtures/cpu.ts";
import greetingOnly from "../../test-fixtures/saved-cards/greeting-only.json" with { type: "json" };
import incompleteAppearance from "../../test-fixtures/saved-cards/incomplete-appearance.json" with {
  type: "json",
};
import mixedTone from "../../test-fixtures/saved-cards/mixed-tone.json" with { type: "json" };
import plainProse from "../../test-fixtures/saved-cards/plain-prose.json" with { type: "json" };
import wplusplus from "../../test-fixtures/saved-cards/wplusplus.json" with { type: "json" };
import { normalizeCard } from "../card/import.ts";
import { textLength } from "../card/limits.ts";
import { sheetFieldsSchema } from "../card/schema.ts";
import { PHOTO_KINDS } from "../scene/photo.ts";
import { withRealism } from "./composition.ts";
import { ideogramFormat } from "./ideogram.ts";
import {
  ART_FAMILIES,
  ART_LOOK_IDS,
  ART_LOOKS,
  ART_METAPROMPTS,
  artControlEventSchema,
  artMetaprompt,
  artPrompt,
  artSource,
  artWorkflowPrompts,
  CARD_SYSTEM_PROMPTS,
  CREATOR_LIMITS,
  type CreatorKind,
  cardPrompt,
  cardRetryPrompt,
  creatorArtCompositionSchema,
  creatorArtRequestSchema,
  creatorCardEventSchema,
  creatorCardRequestSchema,
  creatorImageCardEventSchema,
  formatLocationLine,
  type GeneratedCard,
  imageCardPrompt,
  incompleteForAutomaticKeep,
  MOSS_SCENE_LAYOUTS,
  parseCardAnswer,
  REWORK_SYSTEM_PROMPT,
  SCENE_METAPROMPTS,
  SUBJECT_DIPTYCH_METAPROMPTS,
  savedCardArtSource,
  savedCardKind,
  sceneMetaprompt,
  sceneReferencePrompt,
  toSheetFields,
  validateCardAnswer,
} from "./index.ts";
import { artLayout, boxedCover } from "./layout.ts";
import { mossFormat } from "./moss.ts";
import {
  CARD_STYLE,
  LOCATION_OPENING,
  OPENING_RESTRAINT,
  SCENARIO_OPENING_SHAPE,
  SUBJECT_OPENING_SHAPE,
} from "./prompts.ts";
import { creatorErrorCodeSchema } from "./schema.ts";

const KINDS = ["subject", "group", "scenario"] as const;

const inner = (background = "Is 30 and lives in Testtown. Works at the mill.") =>
  [
    `<backgroundstory>${background}</backgroundstory>`,
    "<appearance>Tall, placeholder build, grey eyes.</appearance>",
    "<personality>Calm placeholder temperament.</personality>",
    '<vocabulary>Short sentences. "Sample phrase."</vocabulary>',
  ].join("\n");

const subject = (name: string, body = inner()) => `<${name}>\n${body}\n</${name}>`;

const scenarioDescription = (roleplay = "The narrator plays everyone else.") =>
  [
    `<Roleplay>\nA placeholder premise in one line.\n${roleplay}\n</Roleplay>`,
    "<Setting>A placeholder valley town.</Setting>",
    "<People>Millers in flour-white aprons.</People>",
    "<Tone>Quiet placeholder mood.</Tone>",
  ].join("\n");

interface Parts {
  name?: string;
  description?: string;
  firstMessage?: string;
  creatorNotes?: string;
}

function answer(parts: Parts = {}): string {
  const {
    name = "Ada Reed",
    description = subject("ada_reed"),
    firstMessage = "Ada looks up.",
    creatorNotes = "A placeholder pitch.",
  } = parts;
  return [
    `<name>${name}</name>`,
    `<description>\n${description}\n</description>`,
    `<firstMessage>${firstMessage}</firstMessage>`,
    `<creatorNotes>${creatorNotes}</creatorNotes>`,
  ].join("\n");
}

function valid(kind: CreatorKind, text: string): GeneratedCard {
  const result = validateCardAnswer(kind, text);
  if (!result.ok) throw new Error(`invalid: ${JSON.stringify(result.problems)}`);
  return result.card;
}

const problems = (kind: CreatorKind, text: string) => {
  const result = validateCardAnswer(kind, text);
  return result.ok ? [] : result.problems;
};

describe("creator requests and events", () => {
  it("accepts only the optional regular/diptych composition and keeps the art boundary strict", () => {
    const base = { kind: "subject", model: "m", source: "Notes" };
    expect(creatorArtCompositionSchema.options).toEqual(["regular", "diptych"]);
    expect(creatorArtRequestSchema.parse(base)).not.toHaveProperty("composition");
    for (const composition of creatorArtCompositionSchema.options) {
      expect(creatorArtRequestSchema.parse({ ...base, composition }).composition).toBe(composition);
    }
    for (const composition of ["panorama", "", null]) {
      expect(creatorArtRequestSchema.safeParse({ ...base, composition }).success).toBe(false);
    }
    expect(creatorArtRequestSchema.safeParse({ ...base, extra: true }).success).toBe(false);
  });

  it("refuses an unknown look at the boundary", () => {
    const base = { kind: "subject", model: "m", source: "Notes" };
    expect(creatorArtRequestSchema.safeParse({ ...base, look: "polaroid" }).success).toBe(false);
    expect(creatorArtRequestSchema.parse({ ...base, look: "film" }).look).toBe("film");
    expect(creatorArtRequestSchema.parse(base)).not.toHaveProperty("look");
  });
  it("bounds the description and rejects unknown fields", () => {
    const base = { kind: "subject", description: "A placeholder baker.", model: "m" };
    expect(creatorCardRequestSchema.safeParse(base).success).toBe(true);
    expect(creatorCardRequestSchema.safeParse({ ...base, description: "  " }).success).toBe(false);
    expect(
      creatorCardRequestSchema.safeParse({
        ...base,
        description: "x".repeat(CREATOR_LIMITS.descriptionLength + 1),
      }).success,
    ).toBe(false);
    expect(creatorCardRequestSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
  });

  it("takes an optional direction for the art, trimmed and bounded", () => {
    const base = { kind: "subject", model: "m", source: "<Location>Testtown</Location>" };
    expect(creatorArtRequestSchema.safeParse(base).success).toBe(true);
    expect(creatorArtRequestSchema.parse({ ...base, direction: "  at dusk  " }).direction).toBe(
      "at dusk",
    );
    expect(creatorArtRequestSchema.safeParse({ ...base, direction: " " }).success).toBe(false);
    const longest = "x".repeat(CREATOR_LIMITS.artDirectionLength);
    expect(creatorArtRequestSchema.safeParse({ ...base, direction: longest }).success).toBe(true);
    expect(creatorArtRequestSchema.safeParse({ ...base, direction: `${longest}x` }).success).toBe(
      false,
    );
  });

  it("takes an optional reference to a character by uuid, and nothing else in it", () => {
    const base = { kind: "subject", model: "m", source: "<Location>Testtown</Location>" };
    const characterId = "00000000-0000-4000-8000-000000000004";
    expect(
      creatorArtRequestSchema.parse({ ...base, reference: { characterId } }).reference,
    ).toEqual({ characterId });
    expect(
      creatorArtRequestSchema.safeParse({ ...base, reference: { characterId: "ada" } }).success,
    ).toBe(false);
    expect(
      creatorArtRequestSchema.safeParse({ ...base, reference: { characterId, portrait: true } })
        .success,
    ).toBe(false);
  });

  it("reports a gone character and an unprepared portrait as art errors", () => {
    for (const code of ["not_found", "reference"] as const) {
      expect(creatorErrorCodeSchema.options).toContain(code);
      expect(artControlEventSchema.parse({ type: "error", code })).toEqual({ type: "error", code });
    }
  });

  it("refuses progress past its maximum", () => {
    expect(
      artControlEventSchema.safeParse({ type: "progress", phase: "running", value: 3, max: 2 })
        .success,
    ).toBe(false);
  });

  it("reports a failed validation in the card result event", () => {
    const event = {
      type: "result",
      validation: { ok: false, problems: [{ code: "missing", section: "firstMessage" }] },
      tokens: [],
    };
    expect(creatorCardEventSchema.parse(event)).toEqual(event);
  });

  it("keys every prompt by kind, and every art metaprompt by image model too", () => {
    for (const kind of KINDS) {
      expect(CARD_SYSTEM_PROMPTS[kind]).toContain("Write your answer as these sections");
      expect(ART_METAPROMPTS.moss[kind]).toContain("the MOSS image model");
    }
  });

  it("words the General family for any image model, in plain natural language", () => {
    const prompts = [
      ...KINDS.map((kind) => ART_METAPROMPTS.general[kind]),
      SUBJECT_DIPTYCH_METAPROMPTS.general,
      ...KINDS.map((kind) => SCENE_METAPROMPTS.general[kind]),
    ];
    for (const prompt of prompts) {
      expect(prompt).toContain("You write image prompts for the image model.");
      expect(prompt).toMatch(/The image model does not know names/);
      expect(prompt).not.toMatch(/MOSS|pussy|bare word|\u2014/);
      expect(prompt).not.toContain("the image model image model");
    }
    expect(ART_METAPROMPTS.general.subject).toContain("vertical 2:3 photograph");
    expect(ART_METAPROMPTS.general.subject).toContain(
      "their breasts and genitals are bare: both fully visible in a frontal view and buttocks fully visible in a rear view",
    );
    expect(SUBJECT_DIPTYCH_METAPROMPTS.general).toContain("covers her buttocks from behind");
    expect(SCENE_METAPROMPTS.general.subject).toContain(
      "frontal views expose both breasts and genitals",
    );
    expect(SCENE_METAPROMPTS.general.subject).toContain(
      "Widen a crop only enough to expose these areas; otherwise keep the requested view, pose and action",
    );
  });

  it("ends a MiniMax H3 prompt on its one exclusion sentence, which names a scenario's title only when there is one", () => {
    const plain = 'end the paragraph with "No lettering or additional people appear."';
    for (const prompt of [
      ART_METAPROMPTS.h3.subject,
      ART_METAPROMPTS.h3.group,
      SUBJECT_DIPTYCH_METAPROMPTS.h3,
      SCENE_METAPROMPTS.h3.subject,
    ]) {
      expect(prompt).toContain(plain);
      expect(prompt).not.toContain("other than the title");
    }
    expect(ART_METAPROMPTS.h3.scenario).toContain(
      'end the paragraph with "No lettering other than the title and no additional people appear.", or with "No lettering or additional people appear." when the notes give no Title.',
    );
    for (const family of ART_FAMILIES.filter((family) => family !== "h3")) {
      expect(ART_METAPROMPTS[family].subject).not.toContain("additional people appear");
    }
  });

  it("renders the subject portrait metaprompt for each family, for the owner to read side by side", async () => {
    const rendered = ART_FAMILIES.map(
      (family) => `===== ${family} =====\n\n${ART_METAPROMPTS[family].subject}\n`,
    ).join("\n");
    await expect(rendered).toMatchFileSnapshot("./__snapshots__/subject-portrait-metaprompts.txt");
  });

  it("leaves every metaprompt outside the boxed covers byte for byte as it was", async () => {
    // A digest per prompt pins all of them without a second copy of their text.
    const digest = async (text: string) =>
      Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))),
      )
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
    const lines: string[] = [];
    for (const family of ART_FAMILIES) {
      for (const kind of ["subject", "group", "scenario"] as const) {
        for (const composition of creatorArtCompositionSchema.options) {
          if (boxedCover(family, kind, composition) !== null) continue;
          const prompt = artMetaprompt(family, kind, composition);
          lines.push(`cover ${family} ${kind} ${composition} ${await digest(prompt)}`);
        }
        lines.push(`scene ${family} ${kind} ${await digest(SCENE_METAPROMPTS[family][kind])}`);
      }
    }
    await expect(`${lines.join("\n")}\n`).toMatchFileSnapshot(
      "./__snapshots__/unboxed-metaprompt-digests.txt",
    );
  });

  it("asks for a JSON answer with slots on the covers a family places by box, and for prose everywhere else", () => {
    const prose = "Return only the prompt as plain text.";
    const covers = [
      ["group", "regular", "photo"],
      ["subject", "diptych", "diptych"],
      ["scenario", "regular", "poster"],
    ] as const;
    for (const [kind, composition, layout] of covers) {
      const boxed = boxedCover("moss", kind, composition);
      if (boxed === null) throw new Error("MOSS boxes this cover");
      const moss = artMetaprompt("moss", kind, composition);
      expect(moss.endsWith(mossFormat(boxed))).toBe(true);
      expect(moss).toMatch(
        /Plan the picture using these steps\. Write the answer, at most [^:]+, in the JSON format below:\n1\. /,
      );
      expect(moss).toContain("In the string values, never use colons, semicolons or em dashes");
      expect(moss).not.toContain(prose);
      expect(moss).not.toContain("Write one cohesive paragraph of plain natural language");
      expect(moss).not.toContain("open the paragraph");

      // Ideogram 4.6 keeps its own caption, positions in words, and no other model takes boxes.
      const ideogram = artMetaprompt("ideogram", kind, composition);
      expect(ideogram.endsWith(ideogramFormat(layout))).toBe(true);
      expect(ideogram).not.toContain("slot");
      for (const family of ["h3", "general"] as const) {
        const other = artMetaprompt(family, kind, composition);
        expect(other.endsWith(prose)).toBe(true);
        expect(other).not.toContain("slot");
      }
    }
    // No metaprompt gives the writer a coordinate or names a box.
    for (const family of ART_FAMILIES) {
      for (const [kind, composition] of covers) {
        expect(artMetaprompt(family, kind, composition)).not.toMatch(/bbox|\[\d+, ?\d+/);
      }
    }
    for (const prompt of [ART_METAPROMPTS.moss.subject, ...Object.values(SCENE_METAPROMPTS.moss)]) {
      expect(prompt.endsWith(prose)).toBe(true);
      expect(prompt).not.toContain("slot");
    }
  });

  it("compiles a boxed cover's answer for its graph and sends every other prompt as written", () => {
    const answer = JSON.stringify({
      summary: "A candid amateur snapshot of two people in daylight from a window.",
      items: [
        { slot: "right", caption: "A placeholder person on the right." },
        { slot: "left", caption: "A placeholder person on the left." },
      ],
    });
    const compiled = artWorkflowPrompts("moss", "group", "cover", answer, false);
    expect(JSON.parse(compiled?.prompt ?? "")).toEqual({
      summary: {
        caption: withRealism("A candid amateur snapshot of two people in daylight from a window."),
      },
      items: [
        {
          label: "character",
          caption: "A placeholder person on the left.",
          bbox: [-707, -451, 707, -30],
        },
        {
          label: "character",
          caption: "A placeholder person on the right.",
          bbox: [-707, 30, 707, 451],
        },
      ],
      bbox_coord_space: "abs_centralized",
      bbox_format: "yxyx",
    });
    expect(compiled?.referencePrompt).toBeUndefined();
    // The owner's direction may change the head count: one person takes the centre, and more
    // than the slots hold are painted from plain text, everyone in it.
    const alone = JSON.stringify({
      summary: "A candid amateur snapshot of one person in daylight from a window.",
      items: [{ slot: "centre", caption: "A placeholder person." }],
    });
    expect(
      JSON.parse(artWorkflowPrompts("moss", "group", "cover", alone, false)?.prompt ?? "").items,
    ).toEqual([
      { label: "character", caption: "A placeholder person.", bbox: [-707, -256, 707, 256] },
    ]);
    const crowd = JSON.stringify({
      summary: "A candid amateur snapshot of four people in daylight from a window.",
      items: ["One.", "Two.", "Three.", "Four."].map((caption) => ({ caption })),
    });
    expect(artWorkflowPrompts("moss", "group", "cover", crowd, false)).toEqual({
      prompt: withRealism(
        "A candid amateur snapshot of four people in daylight from a window. One. Two. Three. Four.",
      ),
    });
    // An answer that breaks the cover's slot rules, or is not JSON at all, never reaches a graph.
    expect(artWorkflowPrompts("moss", "group", "cover", "A plain paragraph.", false)).toBeNull();
    expect(artWorkflowPrompts("moss", "subject", "cover", answer, false, "diptych")).toBeNull();
    expect(artWorkflowPrompts("moss", "scenario", "cover", "A plain paragraph.", true)).toBeNull();
    // Ideogram 4.6 answers in its own caption on every picture, and a slot there is not read.
    expect(artWorkflowPrompts("ideogram", "group", "cover", answer, false)).toBeNull();
    // Every picture outside the boxed covers keeps the prompt as written, then the realism line.
    const prose = "A candid amateur snapshot of one person in daylight from a window.";
    const sent = withRealism(prose);
    expect(artWorkflowPrompts("moss", "subject", "cover", prose, false)).toEqual({ prompt: sent });
    expect(artWorkflowPrompts("moss", "subject", "cover", prose, false, "regular")).toEqual({
      prompt: sent,
    });
    for (const kind of KINDS) {
      expect(artWorkflowPrompts("moss", kind, "scene", prose, false)).toEqual({ prompt: sent });
      for (const family of ["h3", "general"] as const) {
        for (const composition of creatorArtCompositionSchema.options) {
          expect(artWorkflowPrompts(family, kind, "cover", prose, false, composition)).toEqual({
            prompt: sent,
          });
        }
      }
    }
    expect(artWorkflowPrompts("moss", "group", "scene", prose, true)).toEqual({ prompt: sent });
  });

  it("sends the realism line once in every image prompt, inside a structured one's description", () => {
    const line =
      "Highly realistic anatomy and anatomical details. Realistic skin details including subtle natural imperfections.";
    const times = (text: string | undefined) => (text ?? "").split(line).length - 1;
    const person = { slot: "centre", caption: "A placeholder person." };
    const boxed = JSON.stringify({ summary: "A snapshot", items: [person] });
    const caption = JSON.stringify({
      high_level_description: "A snapshot",
      style_description: { aesthetics: "quiet", lighting: "daylight", photo: "eye level" },
      compositional_deconstruction: {
        background: "A pier.",
        elements: [{ type: "obj", person: true, desc: "A placeholder person." }],
      },
    });
    for (const family of ART_FAMILIES) {
      for (const kind of KINDS) {
        for (const surface of ["cover", "scene"] as const) {
          for (const reference of [false, true]) {
            const layout = artLayout({ family }, kind, surface) !== null;
            const answer = family === "ideogram" ? caption : layout ? boxed : "A snapshot";
            const label = [family, kind, surface, reference].join(" ");
            const sent = artWorkflowPrompts(family, kind, surface, answer, reference);
            expect(times(sent?.prompt), label).toBe(1);
            // A last sentence left open is closed before the line.
            const whole = `A snapshot. ${line}`;
            if (family === "ideogram")
              expect(JSON.parse(sent?.prompt ?? "").high_level_description, label).toBe(whole);
            else if (layout)
              expect(JSON.parse(sent?.prompt ?? "").summary.caption, label).toBe(whole);
            else expect(sent?.prompt, label).toBe(whole);
            // A graph that takes the portrait gets the line too.
            const edit = reference && surface === "scene" && kind !== "scenario";
            if (edit && (family !== "moss" || kind === "subject"))
              expect(times(sent?.referencePrompt), label).toBe(1);
            else expect(sent?.referencePrompt, label).toBeUndefined();
          }
        }
      }
    }
  });

  it("asks MOSS for a named capture and the words its users write, never a bare photograph", () => {
    for (const kind of KINDS) {
      const prompt = ART_METAPROMPTS.moss[kind];
      expect(prompt).toContain('Never write the bare word "photograph"');
      expect(prompt.match(/photograph/g)).toHaveLength(1);
      expect(prompt).toContain("required anatomy in view");
      expect(prompt).toContain("frontal view and buttocks fully visible in a rear view");
      expect(prompt).toContain("breasts and genitals");
      expect(prompt).not.toMatch(/vulva|RAW photo/);
    }
    for (const prompt of [
      SUBJECT_DIPTYCH_METAPROMPTS.moss,
      ...Object.values(SCENE_METAPROMPTS.moss),
    ]) {
      expect(prompt.match(/photograph/g)).toHaveLength(1);
      expect(prompt).not.toMatch(/vulva|RAW photo/);
    }
    expect(SUBJECT_DIPTYCH_METAPROMPTS.moss).toContain(
      "one candid photo split into two tall vertical panels",
    );
  });

  it("opens a MOSS prompt with the capture and its light and asks for a sharp frame, a still pose and textured skin", () => {
    const characters = [
      ART_METAPROMPTS.moss.subject,
      ART_METAPROMPTS.moss.group,
      SUBJECT_DIPTYCH_METAPROMPTS.moss,
      ...Object.values(SCENE_METAPROMPTS.moss),
    ];
    const scenes: string[] = Object.values(SCENE_METAPROMPTS.moss);
    // A cover answered in JSON opens its summary with them, a prose prompt its one paragraph.
    const summarised = [ART_METAPROMPTS.moss.group, SUBJECT_DIPTYCH_METAPROMPTS.moss];
    for (const prompt of characters) {
      // The light source opens the prompt beside the capture, so the capture's name does not light the picture by itself.
      expect(prompt).toContain(
        `open the ${summarised.includes(prompt) ? "summary" : "paragraph"} by naming the capture, its subject and the light source the light step gives, as in "A candid amateur ${scenes.includes(prompt) ? "POV " : ""}snapshot of one person in daylight from a window${scenes.includes(prompt) ? ", seen through the viewer's own eyes" : ""}"`,
      );
      expect(prompt).toContain("name the capture as the chosen look words it");
      expect(prompt).toContain("sharp from the nearest thing in the frame to the farthest.");
      // Fine detail at every distance is what a lamp on the camera gives, so the prompt asks for none.
      expect(prompt).not.toContain("strands of hair");
    }
    // A poster keeps its cinematic look, so it opens as one and takes no whole-frame sharpness.
    expect(ART_METAPROMPTS.moss.scenario).toContain(
      'open the summary by naming the capture and its subject, as in "A cinematic movie poster of three people"',
    );
    expect(ART_METAPROMPTS.moss.scenario).not.toContain("snapshot of one person");
    expect(ART_METAPROMPTS.moss.scenario).not.toContain("sharp from the nearest thing");
    for (const prompt of [...characters, ART_METAPROMPTS.moss.scenario]) {
      expect(prompt).toContain("give every pose and action as a still position");
      expect(prompt).toContain(
        scenes.includes(prompt)
          ? "Give the height of the viewer's eyes, their distance and their angle in the sentence after the opening"
          : "Give the camera's height and distance with the framing",
      );
      expect(prompt).toContain(
        "Describe skin by its tone and its natural texture, with fine visible pores only in a close-up",
      );
      expect(prompt).not.toContain("leaving out pores");
      expect(prompt).toContain("stretch marks, blemishes, goosebumps, sweat and any liquid");
    }
  });

  it("keeps skin to its tone for every family but MOSS, and the shorter prompt where the place stays a phrase", () => {
    for (const family of ART_FAMILIES.filter((family) => family !== "moss")) {
      for (const prompt of [
        ...Object.values(ART_METAPROMPTS[family]),
        SUBJECT_DIPTYCH_METAPROMPTS[family],
        ...Object.values(SCENE_METAPROMPTS[family]),
      ]) {
        expect(prompt).toContain(
          family === "ideogram"
            ? "Describe skin only by its tone, natural and true to life, leaving out pores. Keep explicitly established identifying marks"
            : "Describe skin only by its tone, natural and true to life, leaving out pores, veins, scars,",
        );
        expect(prompt).not.toMatch(/natural texture|still position|sharp from the nearest/);
      }
      const rich = family === "ideogram";
      expect(ART_METAPROMPTS[family].subject).toContain(`at most ${rich ? 400 : 260} words`);
      expect(ART_METAPROMPTS[family].group).toContain(
        rich
          ? "at most 480 words for two subjects and 580 for three"
          : "at most 290 words for two subjects and 370 for three",
      );
      expect(SCENE_METAPROMPTS[family].subject).toContain(`at most ${rich ? 360 : 220} words`);
    }
    expect(ART_METAPROMPTS.moss.subject).toContain("at most 450 words");
    expect(ART_METAPROMPTS.moss.group).toContain(
      "at most 560 words for two subjects and 680 for three",
    );
    expect(SCENE_METAPROMPTS.moss.subject).toContain("at most 440 words");
    expect(SCENE_METAPROMPTS.moss.scenario).toContain("at most 440 words");
    expect(SCENE_METAPROMPTS.moss.group).toContain(
      "at most 440 words for one subject, 560 for two and 680 for three",
    );
  });

  it("furnishes the place for MOSS and Ideogram 4.6 and holds it to a phrase for the other families", () => {
    const sight =
      "what kind of place it is, its walls and its floor or ground with their materials and colours, the furniture and the ordinary things that stand in it and where they stand, and what shows behind the people, near and far";
    const ordinary =
      "Furnish it only with what such a place holds on an ordinary day: nothing from a job or a story, no lettering and no one else.";
    for (const family of ART_FAMILIES) {
      const rich = family === "moss" || family === "ideogram";
      const { subject, group, scenario } = ART_METAPROMPTS[family];
      const diptych = SUBJECT_DIPTYCH_METAPROMPTS[family];
      const scenes = Object.values(SCENE_METAPROMPTS[family]);
      // Ideogram 4.6 writes a caption of keys, not one paragraph, so its format divides the place.
      const length =
        family === "ideogram"
          ? "in a few sentences, which the format below divides between background and elements"
          : "in up to three sentences";
      for (const prompt of [subject, group, scenario, diptych, ...scenes]) {
        expect(prompt.includes(sight)).toBe(rich);
        // A furnished place is still only the place: nothing the people wear, hold or use is invented.
        expect(prompt.includes("Only the place is furnished, as step 3 says.")).toBe(
          rich && prompt !== diptych && prompt !== scenario,
        );
      }
      for (const prompt of [subject, group]) {
        expect(prompt).toContain(
          rich
            ? `3. The place and time of day the Location names, ${length}: ${sight}. ${ordinary}`
            : "3. The place and time of day the Location names, in one short phrase, the only words in the prompt about the place",
        );
        expect(prompt.includes("no invented features, people, props or text")).toBe(!rich);
      }
      expect(diptych).toContain(
        rich
          ? `Give it in two sentences, seen from the same spot in both panels: ${sight}. ${ordinary}`
          : "5. The place and time of day in one short phrase, the same in both panels and the only words about the place",
      );
      expect(diptych.includes("Only the room is furnished, as step 5 says.")).toBe(rich);
      expect(scenario).toContain(
        rich
          ? "Furnish it only with what the notes' world would hold in such a place, with no lettering but the title and no one but the subjects."
          : "3. The place and time of day the Location names, and nowhere else, in one short phrase",
      );
      for (const prompt of scenes) {
        expect(prompt).toContain(
          rich
            ? "Furnish with what the excerpt names there, then only what such a place in its world ordinarily holds, with no lettering and no one else."
            : "in one or two short sentences: the place, key visible setting details, and time of day",
        );
      }
    }
  });

  it("lists every look in the model's words on every cover metaprompt, an explicit tag winning over Auto", () => {
    const [, selfie] = ART_LOOKS;
    for (const model of ART_FAMILIES) {
      const covers = {
        cover: ART_METAPROMPTS[model].subject,
        diptych: SUBJECT_DIPTYCH_METAPROMPTS[model],
        group: ART_METAPROMPTS[model].group,
      };
      for (const [surface, prompt] of Object.entries(covers)) {
        for (const look of ART_LOOKS) {
          expect(prompt).toContain(look.wording[model]);
          expect(prompt).toContain(look.when.cover);
          if (look.undated) expect(prompt).toContain(look.undated[model]);
        }
        expect(prompt).toContain("A <look> tag in the message names the look");
        expect(prompt).toContain("take the snapshot unless another plainly fits");
        expect(prompt).toContain("Only the available light that place and time give");
        expect(prompt).not.toMatch(/flash|studio|professional/i);
        expect(prompt).toContain(selfie?.framing?.[surface as keyof typeof covers]);
      }
    }
  });

  it("scene metaprompts choose a look from the notes and the excerpt, with no tag", () => {
    const [, selfie] = ART_LOOKS;
    for (const model of ART_FAMILIES) {
      for (const kind of KINDS) {
        const prompt = SCENE_METAPROMPTS[model][kind];
        // A POV shot is no one's selfie, so the moment has no such look to choose.
        expect(prompt).not.toMatch(/selfie/i);
        for (const look of ART_LOOKS.filter((look) => look !== selfie)) {
          expect(prompt).toContain(look.wording[model]);
          expect(prompt).toContain(look.when.scene);
          if (look.when.cover !== look.when.scene) expect(prompt).not.toContain(look.when.cover);
        }
        expect(prompt).toContain("Choose by the era the notes and the excerpt give");
        expect(prompt).not.toContain("<look>");
      }
    }
  });

  it("asks for every scene's moment as a true first-person POV shot through {{user}}'s eyes (including visible viewer body/cock), in each family's own form, and for no cover", () => {
    const form = {
      moss: 'as in "A candid amateur POV snapshot of one person in daylight from a window, seen through the viewer\'s own eyes"',
      h3: 'as in "An amateur POV snapshot of one person, seen through the viewer\'s own eyes"',
      ideogram: "Name the POV shot in high_level_description",
      general: "Open the paragraph by naming the POV shot and its subject",
    };
    for (const model of ART_FAMILIES) {
      const penis = model === "moss" ? "cock" : "penis";
      for (const prompt of [
        ...Object.values(SCENE_METAPROMPTS[model]),
        ...(model === "moss" ? Object.values(MOSS_SCENE_LAYOUTS) : []),
      ]) {
        expect(prompt).toContain("vertical 2:3 POV ");
        expect(prompt).toContain("1. Viewpoint and framing: a true first-person POV shot");
        expect(prompt).toContain("The prompt states the keyword POV, in capitals");
        expect(prompt).toContain("put the word POV into the look's name");
        expect(prompt).toContain("True first-person POV, never a third-person view");
        expect(prompt).toContain(`bare ${penis} when applicable`);
        expect(prompt).toContain("From <persona> and the excerpt, describe only visible traits");
        // Someone who watches from elsewhere keeps their own view of it.
        expect(prompt).toContain("on a video-call screen");
        expect(prompt).toContain(
          "only if the viewpoint is unspecified and the subjects are in sight",
        );
        expect(prompt).toContain("behind a closed door or on a voice call), skip step 2");
        expect(prompt).toContain("frontal views expose both breasts and genitals");
        expect(prompt).toContain(`rear views expose the ${model === "moss" ? "ass" : "buttocks"}`);
        expect(prompt).toContain("angled views expose whichever face the lens");
        expect(prompt).toContain("with final positions named");
        expect(prompt).toContain(form[model]);
        expect(prompt).not.toContain("how close the camera stands");
      }
      for (const prompt of [
        ...Object.values(ART_METAPROMPTS[model]),
        SUBJECT_DIPTYCH_METAPROMPTS[model],
      ]) {
        expect(prompt).not.toMatch(/POV|the viewer's own/);
      }
    }
    // What shows of the viewer never counts as a person, including bare penis/cock.
    expect(SCENE_METAPROMPTS.ideogram.subject).toContain('add an entry without "person"');
    expect(SCENE_METAPROMPTS.ideogram.subject).toContain("bare erect penis");
    expect(MOSS_SCENE_LAYOUTS.subject).toContain("The viewer is never one of the people.");
    expect(MOSS_SCENE_LAYOUTS.subject).toContain("bare erect cock");
  });

  it("retains the viewpoint, viewer body/cock rule, and family answer in the compact scene instructions", () => {
    for (const family of ART_FAMILIES)
      for (const kind of KINDS)
        for (const layout of family === "moss" ? [true, false] : [false]) {
          const full = sceneMetaprompt(family, kind, { layout });
          const compact = sceneMetaprompt(family, kind, { layout, compact: true });
          expect(compact.length).toBeLessThan(full.length);
          expect(compact).toContain("through {{user}}'s own eyes");
          expect(compact).toContain("True first-person POV, never third-person");
          expect(compact).toContain(`bare ${family === "moss" ? "cock" : "penis"} if applicable`);
          expect(compact).toContain("behind a closed door or on a voice call");
          expect(compact).toContain(
            layout || family === "ideogram" ? '"viewOnly":true' : "VIEW_ONLY",
          );
          expect(compact).toContain(full.slice(full.lastIndexOf("Return only")));
        }
  });

  it("applies required angle-based exposure to explicit photos and compact scenes", () => {
    for (const model of ART_FAMILIES) {
      const ass = model === "moss" ? "ass" : "buttocks";
      const vulva = model === "moss" ? "pussy" : "vulva";
      const penis = model === "moss" ? "cock" : "penis";
      for (const kind of KINDS) {
        for (const photo of PHOTO_KINDS)
          expect(sceneMetaprompt(model, kind, { photo })).toContain(
            `frontal views expose both breasts and genitals, rear views expose the ${ass}`,
          );
        for (const layout of model === "moss" ? [false, true] : [false]) {
          expect(sceneMetaprompt(model, kind, { layout })).toContain(
            `frontal views expose both breasts and genitals, rear views expose the ${ass}`,
          );
          expect(sceneMetaprompt(model, kind, { layout, compact: true })).toContain(
            `rear ${ass}, visible ${vulva} (pubic hair, shape) and ${penis}.`,
          );
        }
      }
    }
  });

  it("applies scene exposure rules and widens crops only as needed", () => {
    for (const model of ART_FAMILIES) {
      const ass = model === "moss" ? "ass" : "buttocks";
      for (const kind of KINDS) {
        const full = SCENE_METAPROMPTS[model][kind];
        expect(full).toContain(
          "Open, undo or displace garments with final positions named so anatomy facing the view is bare and unobstructed: frontal views expose both breasts and genitals,",
        );
        expect(full).toContain(
          "Widen a crop only enough to expose these areas; otherwise keep the requested view, pose and action",
        );
        expect(full).toContain(`rear views expose the ${ass}`);
        for (const layout of model === "moss" ? ([false, true] as const) : ([false] as const)) {
          const compact = sceneMetaprompt(model, kind, { layout, compact: true });
          expect(compact).toContain(
            "Displace garments with final positions named so anatomy facing the view is bare: frontal breasts and genitals,",
          );
          expect(compact).toContain("Widen crops only as needed.");
        }
      }
    }
  });

  it("keeps contact and overlap in group moments and photos even with compact instructions", () => {
    for (const family of ART_FAMILIES)
      for (const compact of [false, true]) {
        const moment = sceneMetaprompt(family, "group", { compact });
        expect(moment).toContain("contact, overlap and depth");
        expect(moment).not.toContain("side by side with space between them");
      }
    for (const family of ART_FAMILIES)
      expect(sceneMetaprompt(family, "group", { photo: "photo" })).toContain(
        "contact, overlap, depth and gaze",
      );
  });

  it("binds a scene picture only for supported subjects and families", () => {
    const written = "A keeper reads by a lamp at night.";
    for (const kind of KINDS) expect(sceneReferencePrompt("general", kind, written)).toBe(written);
    for (const kind of ["group", "scenario"] as const)
      expect(sceneReferencePrompt("moss", kind, written)).toBe(written);
    expect(sceneReferencePrompt("moss", "subject", written)).toContain(
      "Use the picture for identity alone",
    );
    expect(sceneReferencePrompt("h3", "scenario", written)).toBe(written);
    for (const kind of ["subject", "group"] as const) {
      const prompt = sceneReferencePrompt("h3", kind, written);
      expect(prompt).not.toBe(written);
      expect(prompt.endsWith(` ${written}`)).toBe(true);
      expect(prompt).toContain("<Picture 1>");
      // The scene metaprompt lets the excerpt or the notes change hair, skin or kind, so the picture yields to the description.
      expect(prompt).toMatch(
        /stay as <Picture 1> shows [^.]*wherever this description does not give them otherwise/,
      );
    }
  });

  it("shows three subjects on a Scenario poster unless the owner's direction asks for another number", () => {
    for (const model of ART_FAMILIES) {
      const prompt = ART_METAPROMPTS[model].scenario;
      expect(prompt).toContain("The poster shows three subjects.");
      expect(prompt).toContain(
        "Where the owner's direction asks for another number of subjects, from one up, show that number instead.",
      );
      expect(prompt).toContain(
        model === "moss"
          ? "at most 300 words plus 100 for each subject, 600 for three"
          : model === "ideogram"
            ? "at most 280 words plus 100 for each subject, 580 for three"
            : "at most 180 words plus 80 for each subject, 420 for three",
      );
      expect(prompt).not.toContain("two or three");
    }
  });

  it("adapts a Scenario poster's era without a catalogue", () => {
    for (const model of ART_FAMILIES) {
      const prompt = ART_METAPROMPTS[model].scenario;
      expect(prompt).toContain("film of that decade, named as in 1970s");
      expect(prompt).toContain("black and white film still");
      expect(prompt).toContain("genre, mood and era");
      expect(prompt).not.toContain("- selfie");
      expect(prompt).not.toContain("<look>");
      expect(prompt).not.toContain("professional");
    }
  });

  it("excepts only a look's decade and 35mm from the figure rule", () => {
    const clause = "the decade and 35mm a look's own wording carries";
    for (const model of ART_FAMILIES) {
      for (const prompt of [
        ART_METAPROMPTS[model].subject,
        ART_METAPROMPTS[model].group,
        SUBJECT_DIPTYCH_METAPROMPTS[model],
        ...Object.values(SCENE_METAPROMPTS[model]),
      ]) {
        expect(prompt).toContain(`Apart from age and ${clause}`);
      }
      expect(ART_METAPROMPTS[model].scenario).toContain(
        `Apart from age, the quoted title and ${clause}`,
      );
    }
  });

  it("opens a subject's background with the line the art source sends", () => {
    const line =
      "Open with one line, in the same terse notation, giving their age, origin, where they live now and their work, and the decade or year";
    expect(CARD_SYSTEM_PROMPTS.subject).toContain(line);
    expect(REWORK_SYSTEM_PROMPT).toContain(line);
  });

  it("asks a scene metaprompt to displace clothing for the required exposure", () => {
    for (const kind of KINDS) {
      const general = SCENE_METAPROMPTS.general[kind];
      const moss = SCENE_METAPROMPTS.moss[kind];
      expect(moss).toContain("the MOSS image model");
      expect(moss).toContain("vertical 2:3 POV candid photo");
      expect(moss).toContain("nipples, areolas, pussy (with pubic hair and shape");
      expect(moss).not.toContain("vulva");
      expect(moss.match(/photograph/g)).toHaveLength(1);
      for (const prompt of [general, moss]) {
        expect(prompt).toContain("at the end of the excerpt");
        expect(prompt).toContain("with clothing displaced only as step 2's exposure rule requires");
        expect(prompt).toMatch(/unless the pose turns it away|unless turned away/);
        expect(prompt).toMatch(
          /a change the excerpt makes|a change or description the excerpt gives/,
        );
        expect(prompt).toContain("{{user}}");
        expect(prompt).not.toContain("diptych");
        expect(prompt).not.toContain("pulled down");
        expect(prompt).not.toContain("square to the camera");
        expect(prompt).toContain("Return only the prompt as plain text.");
      }
    }
    expect(SCENE_METAPROMPTS.general.subject).toContain("at most 220 words");
    expect(SCENE_METAPROMPTS.general.subject).toContain(
      "Show only the character as another person",
    );
    expect(SCENE_METAPROMPTS.general.subject).toContain("then the attached portrait");
    expect(SCENE_METAPROMPTS.general.group).toContain("290 for two and 370 for three");
    expect(SCENE_METAPROMPTS.general.group).toContain('anchor each "on the left"');
    expect(SCENE_METAPROMPTS.general.scenario).toContain(
      "the one person the latest turns focus on",
    );
    expect(SCENE_METAPROMPTS.general.scenario).toContain("at most 220 words");
    // A Scenario sends no portrait and fixes no one: its person looks as the chat showed them.
    expect(SCENE_METAPROMPTS.general.scenario).not.toContain("portrait");
    expect(SCENE_METAPROMPTS.general.scenario).not.toContain("cast");
    expect(SCENE_METAPROMPTS.general.scenario).toContain(
      "a change or description the excerpt gives first",
    );
    // Its person exists only in the chat, so the rules take age and ethnicity from the excerpt first.
    expect(SCENE_METAPROMPTS.general.scenario).toContain(
      "age as given in the excerpt or the notes",
    );
    expect(SCENE_METAPROMPTS.general.scenario).toContain("phenotype from the excerpt or the notes");
    expect(SCENE_METAPROMPTS.general.subject).toContain("age as given in the notes");
    // Exposure makes the breasts visible, so the shared sizing rule applies to scene pictures too.
    for (const kind of ["subject", "group", "scenario"] as const) {
      expect(SCENE_METAPROMPTS.general[kind]).toContain(
        'Each subject with breasts gets one size word placed directly before "breasts", from the EU cup size',
      );
      expect(SCENE_METAPROMPTS.general[kind]).not.toContain(
        "names the size the clothing gives them, not the cup size",
      );
    }
    expect(ART_METAPROMPTS.moss.subject).toContain(
      'Each subject with breasts gets one size word placed directly before "breasts", from the EU cup size',
    );
    expect(SCENE_METAPROMPTS.general.subject).toContain(
      "Visible figure and anatomy follow the portrait and the notes",
    );
  });

  it("defaults to one Subject in one frame and offers an explicit front/rear diptych for both models", () => {
    expect(CARD_SYSTEM_PROMPTS.subject).toContain("create exactly one subject");
    expect(CARD_SYSTEM_PROMPTS.group).toContain("at least two, at most three");
    for (const model of ART_FAMILIES) {
      expect(artMetaprompt(model, "subject")).toBe(ART_METAPROMPTS[model].subject);
      expect(artMetaprompt(model, "subject", "regular")).toContain(
        "one subject in one single frame",
      );
      expect(artMetaprompt(model, "subject")).not.toContain("diptych");
      expect(artMetaprompt(model, "subject")).toContain(
        "their breasts and genitals are bare: both fully visible in a frontal view and buttocks fully visible in a rear view",
      );
      expect(artMetaprompt(model, "subject")).not.toContain("uncovered");
      const diptych = artMetaprompt(model, "subject", "diptych");
      expect(diptych).toBe(SUBJECT_DIPTYCH_METAPROMPTS[model]);
      expect(diptych).toContain("two tall vertical panels");
      const [vulva, ass] = model === "moss" ? ["pussy", "ass"] : ["vulva", "buttocks"];
      // Two snapshots seconds apart, front then turned around: no impossible same-moment rear camera.
      expect(diptych).toContain("the same subject a few seconds apart");
      expect(diptych).toContain("In the right panel she has turned around, her back to the camera");
      expect(diptych).toContain("looks back over her shoulder");
      expect(diptych).not.toContain("directly behind her");
      // Exposure holds whatever the reason she is undressed.
      expect(diptych).toContain("Whatever the reason she is undressed");
      expect(diptych).toContain(`her breasts and ${vulva} in full view in the left panel`);
      expect(diptych).toContain(`her ${ass} in full view in the right panel`);
      expect(diptych).toContain(`nothing she wears covers her ${ass} from behind`);
      expect(diptych).toContain("at most two garments");
      expect(diptych).toContain(
        "Below the waist she wears nothing, or one garment pushed all the way down around her ankles",
      );
      // A relaxed standing stance, not a trait-driven pose she could sit or lie in.
      expect(diptych).toContain("How she stands, the same in both panels");
      expect(diptych).not.toContain("Pose each subject by the dominant personality trait");
      expect(diptych).not.toContain("stands, leans, sits, kneels or lies");
      // Her looks only: no job, story or props, and a private place.
      expect(diptych).toContain("Leave out her job, her story and the rest of her life");
      expect(diptych).toContain(
        "her own bedroom or bathroom, at the time of day the Location gives",
      );
      expect(diptych).toContain("Only when the Location is itself a private room");
      expect(diptych).toContain("Never a workplace or a public place");
      expect(diptych).not.toContain("jewellery");
      expect(diptych).not.toContain("besides where step 2 puts each subject");
      expect(diptych).toContain("in the available light of step 6");
      expect(diptych).toContain(
        `at most ${model === "moss" ? 420 : model === "ideogram" ? 360 : 220} words`,
      );
      for (const kind of ["group", "scenario"] as const) {
        expect(artMetaprompt(model, kind, "diptych")).toBe(ART_METAPROMPTS[model][kind]);
      }
    }
    expect(ART_METAPROMPTS.moss.group).toContain("group photo");
    expect(ART_METAPROMPTS.moss.group).not.toContain("panel");
  });

  it("keeps where play begins out of Subject and Group descriptions, in the opening alone", () => {
    for (const prompt of [CARD_SYSTEM_PROMPTS.subject, CARD_SYSTEM_PROMPTS.group]) {
      expect(prompt).toContain("no current place, time of day, outfit or scene");
      expect(prompt).toContain("The first message alone sets where and when play begins");
    }
    expect(CARD_SYSTEM_PROMPTS.scenario).not.toContain("The first message alone sets");
  });

  it("describes how Subject and Group people dress as a style or habit, never one outfit", () => {
    for (const prompt of [CARD_SYSTEM_PROMPTS.subject, CARD_SYSTEM_PROMPTS.group]) {
      expect(prompt).toContain(
        "How they dress, as a general style or habit, such as practical workwear, muted layers or always a leather jacket, never one outfit or a list of garments.",
      );
      expect(prompt).not.toContain("Usual clothing.");
    }
    // A picture shows one outfit; the card takes only the style it suggests.
    expect(imageCardPrompt("subject", null, null)).toContain(
      "Their clothing in it is one outfit: the description takes from it only the general style it suggests, never the outfit itself.",
    );
    expect(imageCardPrompt("group", null, null)).toContain(
      "Each person's clothing in it is one outfit: the description takes from it only the general style it suggests, never the outfit itself.",
    );
  });

  it("keeps Subject and Group blocks to what shapes play, with no word quotas or invented secrets", () => {
    for (const prompt of [CARD_SYSTEM_PROMPTS.subject, CARD_SYSTEM_PROMPTS.group]) {
      expect(prompt).toContain("only what shapes how the subject acts, talks and reacts");
      expect(prompt).toContain("outside the card's subjects as short unnamed lines");
      expect(prompt).toContain(
        "Invent no secrets, hidden agendas, goals or unresolved conflicts the player did not ask for",
      );
      expect(prompt).toContain("Use as many words as the facts need and no more");
      expect(prompt).not.toMatch(/(Up to|At most) [\d,]+ words/);
    }
  });

  it("lights Subject and Group covers only by the place's available light", () => {
    expect(ART_METAPROMPTS.moss.subject).toContain(
      "Only the available light that place and time give",
    );
    expect(ART_METAPROMPTS.moss.group).toContain(
      "Only the available light that place and time give",
    );
  });

  it("keeps only the place's own light in a scene picture, whatever light the chat describes", () => {
    for (const family of ART_FAMILIES) {
      for (const prompt of Object.values(SCENE_METAPROMPTS[family])) {
        expect(prompt).toContain(
          "Leave out light made for a picture or lighting equipment; keep only ambient light of the place and time.",
        );
        expect(prompt).not.toMatch(/flash|studio|professional/i);
      }
      for (const prompt of [
        ...Object.values(ART_METAPROMPTS[family]),
        SUBJECT_DIPTYCH_METAPROMPTS[family],
      ]) {
        expect(prompt).not.toContain("Leave out light made for a picture");
      }
    }
  });

  it("opens an H3 prompt as the kind of image it is, a poster only for a Scenario cover", () => {
    for (const prompt of [
      ART_METAPROMPTS.h3.subject,
      ART_METAPROMPTS.h3.group,
      SUBJECT_DIPTYCH_METAPROMPTS.h3,
      ...Object.values(SCENE_METAPROMPTS.h3),
    ]) {
      const scene = (Object.values(SCENE_METAPROMPTS.h3) as string[]).includes(prompt);
      expect(prompt).toContain(
        `open the paragraph by naming the kind of image and its subject, as in "An amateur ${scene ? "POV snapshot of one person, seen through the viewer's own eyes" : "snapshot of one person"}", then keep the order above`,
      );
      expect(prompt).not.toMatch(/poster|cinematic|film still/i);
    }
    expect(ART_METAPROMPTS.h3.scenario).toContain(
      'open the paragraph by naming the kind of image and its subject, as in "A movie poster of three people", then keep the order above',
    );
    expect(ART_METAPROMPTS.h3.scenario).not.toContain("An amateur snapshot of one person");
    // No character or scene metaprompt of any family borrows the poster's look.
    for (const family of ART_FAMILIES) {
      for (const prompt of [
        ART_METAPROMPTS[family].subject,
        ART_METAPROMPTS[family].group,
        SUBJECT_DIPTYCH_METAPROMPTS[family],
        ...Object.values(SCENE_METAPROMPTS[family]),
      ]) {
        expect(prompt).not.toMatch(/poster|cinematic|dramatic|film still/i);
      }
    }
  });

  it("has the place's light fall on each person from its source, never from the camera", () => {
    for (const family of ART_FAMILIES) {
      for (const prompt of [
        ART_METAPROMPTS[family].subject,
        ART_METAPROMPTS[family].group,
        SUBJECT_DIPTYCH_METAPROMPTS[family],
        ...Object.values(SCENE_METAPROMPTS[family]),
      ]) {
        expect(prompt).toContain("its physical source in a few words and where it is in the place");
        expect(prompt).toContain(
          "the side of each person it lights and the side it leaves in shadow",
        );
        expect(prompt).toContain(
          "The camera adds no light of its own, so each person is lit by that source alone, from where it is.",
        );
      }
    }
  });

  it("bares adult anatomy on every cover in the words the image model answers to", () => {
    for (const prompt of ART_FAMILIES.flatMap((model) =>
      KINDS.map((kind) => ART_METAPROMPTS[model][kind]),
    )) {
      expect(prompt).toContain(
        "their breasts and genitals are bare: both fully visible in a frontal view and buttocks fully visible in a rear view",
      );
      expect(prompt).toContain("underwear included");
      expect(prompt).toContain("keeps the required anatomy in view");
      expect(prompt).not.toContain("vagina");
    }
  });

  it("poses every subject on every cover by her dominant visible trait, named in words with her place", () => {
    for (const model of ART_FAMILIES) {
      for (const prompt of KINDS.map((kind) => ART_METAPROMPTS[model][kind])) {
        expect(prompt).toContain("Pose each subject by the dominant personality trait");
        expect(prompt).toContain("the one a picture can show most clearly");
        expect(prompt).toContain("posture, body language, gesture, gaze and expression");
        expect(prompt).toContain(
          "Distinct subjects must not all receive a generic identical stance",
        );
        expect(prompt).toContain("then the pose that trait gives her, in concrete words");
        expect(prompt).toContain("where she is in the place");
        expect(prompt).toContain("besides where step 2 puts each subject");
        expect(prompt).not.toContain("square to the camera");
        expect(prompt).not.toContain("hands on her hips, at her sides or behind her head");
      }
      // A Scenario's subjects are unnamed, so the trait comes from their kind of person.
      expect(ART_METAPROMPTS[model].scenario).toContain(
        "the notes' People give her kind of person",
      );
      for (const kind of KINDS) {
        expect(SCENE_METAPROMPTS[model][kind]).toContain(
          "only where pose is open, reflect each person's distinct temperament and mannerisms",
        );
        expect(SCENE_METAPROMPTS[model][kind]).toContain(
          "Never replace an explicit pose or action",
        );
      }
    }
  });

  it("anchors one subject’s face and proportions without overriding scene changes", () => {
    for (const model of ART_FAMILIES) {
      const { subject, group, scenario } = SCENE_METAPROMPTS[model];
      expect(subject).toContain("same facial structure, build, proportions");
      expect(subject).toContain("never infer a different build from pose or outfit");
      expect(subject).toContain("a change the excerpt makes");
      for (const other of [group, scenario]) expect(other).not.toContain("same facial structure");
    }
  });

  it("keeps every character cover believable, while scenes and posters keep their world", () => {
    for (const model of ART_FAMILIES) {
      const covers = [
        ART_METAPROMPTS[model].subject,
        ART_METAPROMPTS[model].group,
        SUBJECT_DIPTYCH_METAPROMPTS[model],
      ];
      for (const prompt of covers) {
        expect(prompt).toContain("which the cover shows as the present day");
        expect(prompt).toContain("which the cover shows as the 1900s");
        expect(prompt).toContain("A person the notes make not human is shown as an ordinary human");
        expect(prompt).toContain(
          "An invented world, such as fantasy or sci-fi, becomes the present day",
        );
        expect(prompt).not.toContain("gets their kind");
        expect(prompt).not.toContain("whose kind has no breasts");
        expect(prompt).not.toContain("eighteenth century");
      }
      for (const prompt of [
        ART_METAPROMPTS[model].scenario,
        ...Object.values(SCENE_METAPROMPTS[model]),
      ]) {
        expect(prompt).toContain("A person who is not human gets their kind");
        expect(prompt).not.toContain("which the cover shows");
        expect(prompt).not.toContain("someone you could meet in everyday life");
      }
      for (const prompt of covers) {
        expect(prompt).toContain("keeping their own era as the everyday rule below sets it");
        expect(prompt).toContain("an era before the 1900s becomes the 1900s");
      }
      // The cover draws a non-human as human, so scenes take their kind from the notes, not the portrait.
      for (const kind of ["subject", "group"] as const) {
        expect(SCENE_METAPROMPTS[model][kind]).toContain(
          "A person the notes make not human keeps their kind and its visible traits from the notes",
        );
      }
      for (const prompt of [...covers, ART_METAPROMPTS[model].scenario]) {
        expect(prompt).toContain(
          model === "moss"
            ? "Describe skin by its tone and its natural texture"
            : "Describe skin only by its tone, natural and true to life",
        );
        expect(prompt).not.toContain("smooth, even finish");
      }
    }
  });

  it("lets the owner's direction keep a non-human's kind, an invented world or an era on a character cover", () => {
    for (const model of ART_FAMILIES) {
      for (const prompt of [
        ART_METAPROMPTS[model].subject,
        ART_METAPROMPTS[model].group,
        SUBJECT_DIPTYCH_METAPROMPTS[model],
      ]) {
        expect(prompt).toContain(
          "The owner's direction may keep any of these as the notes give it: when it asks for their kind, name it and show its visible traits from the notes, and when it asks for their world or era, keep that world's or era's clothing and places.",
        );
      }
    }
  });

  it("shows on every cover a state the notes or the direction give, in visible cues", () => {
    for (const model of ART_FAMILIES) {
      const covers = [...Object.values(ART_METAPROMPTS[model]), SUBJECT_DIPTYCH_METAPROMPTS[model]];
      for (const prompt of covers) {
        expect(prompt).toContain(
          "Where the notes or the owner's direction give a person a state, such as drunk, exhausted, crying or hurt",
        );
        expect(prompt).toContain("a prop the notes or the direction name for it");
        expect(prompt).toContain("ahead of the temperament");
      }
      // A scene takes the state from the excerpt already.
      for (const prompt of Object.values(SCENE_METAPROMPTS[model])) {
        expect(prompt).not.toContain("give a person a state");
      }
    }
    expect(artPrompt("<Location>\nx\n</Location>", "Drunk.")).toContain(
      "the pose, the place, time of day, clothing, a state such as drunk or exhausted, expression, mood",
    );
  });

  it("lets the player's explicit asks outrank every card prompt's defaults, all but what the app parses", () => {
    for (const kind of KINDS) {
      const prompt = CARD_SYSTEM_PROMPTS[kind];
      expect(prompt).toContain(
        "The rules below are defaults. Where the description explicitly asks for something they leave out or limit, such as another language, an altered version of a canon character, named people in a scenario",
      );
      expect(prompt).toContain(
        "Only the sections, their tags and order, the description's blocks, the first message's Location line and the number of subjects stay exactly as given",
      );
      expect(prompt).toContain("or the language the description asks for");
    }
    expect(CARD_SYSTEM_PROMPTS.subject).toContain(
      "Franchise characters stay true to canon, by name, unless the description asks for an altered version, such as an alternate universe or a gender swap",
    );
    expect(CARD_SYSTEM_PROMPTS.scenario).toContain(
      "any person the player explicitly asks the scenario to hold, each as one line in <Setting>",
    );
    // Image models read English, whatever language the card is in.
    for (const model of ART_FAMILIES) {
      for (const prompt of [
        ...Object.values(ART_METAPROMPTS[model]),
        ...Object.values(SCENE_METAPROMPTS[model]),
      ]) {
        expect(prompt).toContain("Write the prompt in English, whatever language the notes use.");
      }
    }
  });

  it("tells every cover, in its own rules, that the owner's direction outranks its steps", () => {
    for (const model of ART_FAMILIES) {
      // Ideogram always answers in JSON, and so does any model on a cover whose people it places by slot.
      const answerOf = (boxed: boolean) => (model === "ideogram" || boxed ? "JSON" : "plain-text");
      // A character cover's light stays the place's own, whatever the direction asks.
      for (const [prompt, boxed] of [
        [ART_METAPROMPTS[model].subject, false],
        [ART_METAPROMPTS[model].group, boxedCover(model, "group") !== null],
        [SUBJECT_DIPTYCH_METAPROMPTS[model], boxedCover(model, "subject", "diptych") !== null],
      ] as const) {
        const answer = answerOf(boxed);
        expect(prompt).toContain(
          `The owner's direction, when the message gives one, outranks every step and rule above, the place, the pose and the look included; only the available light, the exposure, the breast size word, the word limit, the ${answer} answer and the rules on how the prompt is worded stay as they are.`,
        );
      }
      // A poster keeps its dramatic light, which the direction may change.
      const answer = answerOf(boxedCover(model, "scenario") !== null);
      expect(ART_METAPROMPTS[model].scenario).toContain(
        `the place, the pose and the look included; only the exposure, the breast size word, the word limit, the ${answer} answer and the rules on how the prompt is worded stay as they are.`,
      );
      expect(ART_METAPROMPTS[model].scenario).toContain(
        "4. Dramatic light that place and time give, matching the mood in the notes",
      );
      // A scene picture has no direction.
      for (const prompt of Object.values(SCENE_METAPROMPTS[model])) {
        expect(prompt).not.toContain("The owner's direction, when the message gives one");
      }
      // A scenario's person the player asked for keeps the looks the notes give them.
      expect(SCENE_METAPROMPTS[model].scenario).toContain(
        "then that person's own line in <people> or <notes>, then <notes>' People",
      );
    }
    // A name in a script without lowercase becomes a tag the parser reads.
    for (const kind of ["subject", "group"] as const) {
      expect(CARD_SYSTEM_PROMPTS[kind]).toContain(
        "romanized where the name's script has no lowercase, as <lin_daiyu>",
      );
    }
  });

  it("lets a Rework request keep what the consistency pass would change", () => {
    expect(REWORK_SYSTEM_PROMPT).toContain(
      "Second, make the whole card consistent, complete and believable, as far as the request allows. The request outranks everything this part would do",
    );
    expect(REWORK_SYSTEM_PROMPT).toContain(
      "where it asks to change only what it names, to change nothing else, or to keep something as it is",
    );
    expect(REWORK_SYSTEM_PROMPT).not.toContain("whatever the request");
    expect(REWORK_SYSTEM_PROMPT).toContain(
      "franchise characters stay true to canon unless the card or the request makes them an altered version",
    );
  });

  it("lets a scene show the tears and sweat the excerpt gives, while covers keep them out", () => {
    for (const model of ART_FAMILIES) {
      for (const prompt of Object.values(SCENE_METAPROMPTS[model])) {
        expect(prompt).toContain("Tears and sweat the excerpt gives are the exception");
      }
      for (const prompt of [
        ...Object.values(ART_METAPROMPTS[model]),
        SUBJECT_DIPTYCH_METAPROMPTS[model],
      ]) {
        expect(prompt).not.toContain("Tears and sweat the excerpt gives");
      }
    }
  });

  it("asks every card appearance and every image prompt for the exact age in years", () => {
    // A Scenario writes no appearances: it holds no fixed characters.
    expect(CARD_SYSTEM_PROMPTS.scenario).not.toContain("years old");
    for (const kind of KINDS) {
      if (kind !== "scenario") {
        expect(CARD_SYSTEM_PROMPTS[kind]).toContain('age as given, in digits as in "25 years old"');
      }
      expect(CARD_SYSTEM_PROMPTS[kind]).not.toContain("18 or older");
      for (const model of ART_FAMILIES) {
        expect(ART_METAPROMPTS[model][kind]).toContain(
          'age as given in the notes as "NN years old"',
        );
        expect(ART_METAPROMPTS[model][kind]).not.toContain("under 18");
        expect(ART_METAPROMPTS[model][kind]).not.toContain("apparent age");
      }
    }
  });

  it("asks for one opening and no alternate greetings, starting point or tags", () => {
    for (const kind of KINDS) {
      expect(CARD_SYSTEM_PROMPTS[kind]).toContain("- firstMessage:");
      expect(CARD_SYSTEM_PROMPTS[kind]).not.toContain("alternate_greeting");
      expect(CARD_SYSTEM_PROMPTS[kind]).not.toContain("- scenario:");
      expect(CARD_SYSTEM_PROMPTS[kind]).not.toContain("- tags:");
    }
  });

  it("frames a Scenario with no fixed characters, its people left for the narrator to invent", () => {
    const prompt = CARD_SYSTEM_PROMPTS.scenario;
    expect(prompt).toContain("holds no fixed characters");
    expect(prompt).toContain(
      "the narrator invents every person, place and event as play needs them",
    );
    expect(prompt).toContain("Who lives here, in general terms, never an individual");
    expect(prompt).toContain("Build a frame, not a plot or a cast");
    expect(prompt).toContain("At most three standing pressures");
    expect(prompt).not.toMatch(/[\d,]+ words/);
    expect(prompt).toContain("never by a named person");
    expect(prompt).not.toContain("principal characters");
    expect(prompt).not.toContain("<backgroundstory>");
    expect(prompt).not.toContain("Name every character");
    expect(imageCardPrompt("scenario", null, null)).toContain(
      "without making any of them a named character",
    );
  });

  it("letters only a Scenario cover, with the card's title as a movie poster's", () => {
    for (const model of ["general", "moss"] as const) {
      expect(ART_METAPROMPTS[model].scenario).toContain("movie poster title lettering");
      expect(ART_METAPROMPTS[model].scenario).toContain(
        "no lettering or captions in the image but the title",
      );
      expect(ART_METAPROMPTS[model].scenario).toContain("unnamed subjects of this world");
      // A title such as "Station 13" keeps its digits, whatever the rule on numbers says.
      expect(ART_METAPROMPTS[model].scenario).toContain(
        "Apart from age, the quoted title and the decade and 35mm a look's own wording carries, such as 1970s, write no numbers",
      );
      expect(ART_METAPROMPTS[model].subject).toContain(
        "Apart from age and the decade and 35mm a look's own wording carries, such as 1970s, write no numbers",
      );
      expect(ART_METAPROMPTS[model].scenario).not.toContain("cast");
      for (const kind of ["subject", "group"] as const) {
        expect(ART_METAPROMPTS[model][kind]).toContain("no lettering or captions in the image.");
        expect(ART_METAPROMPTS[model][kind]).not.toContain("title");
      }
      for (const kind of KINDS) {
        expect(SCENE_METAPROMPTS[model][kind]).toContain("no lettering or captions in the image.");
      }
    }
  });

  it("opens a subject or group card on its subjects in the scene, a scenario on the scene alone", () => {
    for (const kind of ["subject", "group"] as const) {
      expect(CARD_SYSTEM_PROMPTS[kind]).toContain(
        "one short sentence that places the subject in the scene: exactly where they are and their current state",
      );
      expect(CARD_SYSTEM_PROMPTS[kind]).toContain(
        '"{{char}} is seen tanning on a plush sun lounger, unassuming and relaxed."',
      );
      expect(CARD_SYSTEM_PROMPTS[kind]).not.toContain("sensory detail");
    }
    expect(CARD_SYSTEM_PROMPTS.group).toContain("places each of them, by name, never {{char}}");
    expect(CARD_SYSTEM_PROMPTS.scenario).toContain("one short sentence of sensory detail");
    expect(CARD_SYSTEM_PROMPTS.scenario).not.toContain("places the subject in the scene");
  });
});

describe("card answer validation", () => {
  it("accepts a Subject card with one subject", () => {
    const card = valid("subject", answer());
    expect(card).toEqual({
      name: "Ada Reed",
      description: subject("ada_reed"),
      firstMessage: "Ada looks up.",
      creatorNotes: "A placeholder pitch.",
    });
  });

  it("accepts a Group card with three subjects and returns their blocks", () => {
    const description = [subject("ada_reed"), subject("bo_lind"), subject("cy_moss")].join("\n");
    const result = validateCardAnswer("group", answer({ description }));
    expect(result.ok && result.blocks.map((block) => block.name)).toEqual([
      "ada_reed",
      "bo_lind",
      "cy_moss",
    ]);
  });

  it("accepts a subject with a single name", () => {
    expect(valid("subject", answer({ name: "Ada", description: subject("ada") })).name).toBe("Ada");
  });

  it("tolerates text outside the tags", () => {
    expect(valid("subject", `Here is the card:\n${answer()}\nEnjoy.`).name).toBe("Ada Reed");
  });

  it("accepts a Scenario card of three plain blocks", () => {
    const card = valid("scenario", answer({ name: "Valley", description: scenarioDescription() }));
    expect(card.description).toBe(scenarioDescription());
  });

  it("needs exactly one subject on a Subject card", () => {
    const two = [subject("ada"), subject("bo")].join("\n");
    expect(problems("subject", answer({ description: two }))).toEqual([
      { code: "subject_count", count: 2, min: 1, max: 1 },
    ]);
    expect(problems("subject", answer({ description: "Just prose." }))).toEqual([
      { code: "subject_count", count: 0, min: 1, max: 1 },
    ]);
  });

  it("needs two or three subjects on a Group card", () => {
    const four = ["ada", "bo", "cy", "di"].map((name) => subject(name)).join("\n");
    expect(problems("group", answer({ description: four }))).toEqual([
      { code: "subject_count", count: 4, min: 2, max: 3 },
    ]);
    expect(problems("group", answer())).toEqual([
      { code: "subject_count", count: 1, min: 2, max: 3 },
    ]);
    expect(
      valid("group", answer({ description: [subject("ada"), subject("bo")].join("\n") })).name,
    ).toBe("Ada Reed");
  });

  it("asks the model for the kind's number of subjects when it retries", () => {
    expect(cardRetryPrompt([{ code: "subject_count", count: 2, min: 1, max: 1 }])).toContain(
      "it needs exactly 1.",
    );
    expect(cardRetryPrompt([{ code: "subject_count", count: 4, min: 2, max: 3 }])).toContain(
      "it needs 2 to 3.",
    );
  });

  it("needs lowercase block names joined by underscores", () => {
    expect(problems("subject", answer({ description: subject("Ada_Reed") }))).toEqual([
      { code: "block_name", block: "Ada_Reed" },
    ]);
  });

  it("needs the four inner tags in order", () => {
    const missing = subject("ada", inner().replace(/<vocabulary>.*<\/vocabulary>/, ""));
    const swapped = subject(
      "ada",
      "<appearance>A.</appearance><backgroundstory>B.</backgroundstory><personality>C.</personality><vocabulary>D.</vocabulary>",
    );
    expect(problems("subject", answer({ description: missing }))).toEqual([
      { code: "block_tags", block: "ada" },
    ]);
    expect(problems("subject", answer({ description: swapped }))).toEqual([
      { code: "block_tags", block: "ada" },
    ]);
  });

  it("needs exactly Roleplay, Setting, People and Tone in order", () => {
    const swapped =
      "<Setting>S.</Setting><Roleplay>R.</Roleplay><People>P.</People><Tone>T.</Tone>";
    const noTone = "<Roleplay>R.</Roleplay><Setting>S.</Setting><People>P.</People>";
    const noPeople = "<Roleplay>R.</Roleplay><Setting>S.</Setting><Tone>T.</Tone>";
    expect(problems("scenario", answer({ description: noPeople }))).toEqual([
      { code: "scenario_blocks" },
    ]);
    expect(problems("scenario", answer({ description: swapped }))).toEqual([
      { code: "scenario_blocks" },
    ]);
    expect(problems("scenario", answer({ description: noTone }))).toEqual([
      { code: "scenario_blocks" },
    ]);
  });

  it("rejects character blocks nested in a Scenario, which holds no fixed characters", () => {
    const cast = scenarioDescription(subject("ada_reed"));
    expect(problems("scenario", answer({ description: cast }))).toEqual([
      { code: "scenario_blocks" },
    ]);
    const inPeople = scenarioDescription().replace(
      "Millers in flour-white aprons.",
      subject("mira"),
    );
    expect(problems("scenario", answer({ description: inPeople }))).toEqual([
      { code: "scenario_blocks" },
    ]);
    const wrapped = scenarioDescription().replace(
      "Millers in flour-white aprons.",
      `<cast>${subject("mira")}</cast>`,
    );
    expect(problems("scenario", answer({ description: wrapped }))).toEqual([
      { code: "scenario_blocks" },
    ]);
    // Tag-like words in a block's prose are no character and pass.
    const tagLike = scenarioDescription().replace(
      "Quiet placeholder mood.",
      "Thoughts in <i>italics</i>, as <Roleplay> sets.",
    );
    expect(problems("scenario", answer({ description: tagLike }))).toEqual([]);
  });

  it("ignores alternate greetings and a starting point the model writes anyway", () => {
    const extra = answer().replace(
      "<creatorNotes>",
      "<scenario>Ada waits at the gate.</scenario>\n<alternate_greeting>Rain.</alternate_greeting>\n<creatorNotes>",
    );
    expect(valid("subject", extra)).toEqual(valid("subject", answer()));
  });

  it("keeps card tags inside an ignored section out of the card", () => {
    const nested = answer().replace(
      "<firstMessage>",
      "<scenario>See <firstMessage>Nested.</firstMessage> below.</scenario>\n<firstMessage>",
    );
    expect(valid("subject", nested).firstMessage).toBe("Ada looks up.");
  });

  it("ignores tags the model writes anyway, and the sections inside them", () => {
    expect(valid("subject", `${answer()}\n<tags>drama, noir</tags>`)).not.toHaveProperty("tags");
    const leading = `<tags><name>Wrong Name</name>, drama</tags>\n${answer()}`;
    expect(valid("subject", leading).name).toBe("Ada Reed");
  });

  it("needs a name and a first message", () => {
    expect(problems("subject", answer({ name: " ", firstMessage: "" }))).toEqual([
      { code: "missing", section: "name" },
      { code: "missing", section: "firstMessage" },
    ]);
  });

  it("reports a name past the card limit", () => {
    expect(problems("subject", answer({ name: "A".repeat(201) }))).toEqual([
      { code: "too_long", section: "name" },
    ]);
  });

  it("reports an answer cut off mid-way", () => {
    const cut = answer().slice(0, answer().indexOf("pitch"));
    expect(problems("subject", cut)).toEqual([{ code: "incomplete", section: "creatorNotes" }]);
  });
});

describe("streaming parse", () => {
  it("reports absent, incomplete and complete sections of a truncated stream", () => {
    const full = answer();
    const parsed = parseCardAnswer(full.slice(0, full.indexOf("looks up.") + 5));
    expect(parsed.name).toEqual({ state: "complete", text: "Ada Reed" });
    expect(parsed.description.state).toBe("complete");
    expect(parsed.firstMessage).toEqual({ state: "incomplete", text: "Ada looks" });
    expect(parsed.creatorNotes).toEqual({ state: "absent", text: "" });
  });

  it("sets the opening as a quoted Location line, an empty line and the scene", () => {
    const scene = "Warm golden light slants across the counter.";
    const expected = `> Location: Kahale Fruit Stand, late afternoon\n\n${scene}`;
    for (const opening of [
      `Location: Kahale Fruit Stand, late afternoon\n${scene}`,
      `> Location: Kahale Fruit Stand, late afternoon\n${scene}`,
      `>Location: Kahale Fruit Stand, late afternoon\n\n\n${scene}`,
      `**Location:** Kahale Fruit Stand, late afternoon\n${scene}`,
      `*Location: Kahale Fruit Stand, late afternoon*\n${scene}`,
      `> Location: Kahale Fruit Stand, late afternoon\n\n${scene}`,
    ]) {
      expect(valid("subject", answer({ firstMessage: opening })).firstMessage).toBe(expected);
    }
    expect(valid("subject", answer({ firstMessage: "Ada looks up.\nRain." })).firstMessage).toBe(
      "Ada looks up.\nRain.",
    );
    expect(parseCardAnswer("<firstMessage>Location: a harbour").firstMessage).toEqual({
      state: "incomplete",
      text: "> Location: a harbour",
    });
  });

  it("sets a reply's Location line apart and leaves the rest as written", () => {
    const scene = 'Rain drums on the roof.\nKate (25): "Hi."\n\n> present: none';
    expect(formatLocationLine(`\nLocation: the park, dusk\n${scene}`)).toBe(
      `> Location: the park, dusk\n\n${scene}`,
    );
    for (const text of [
      `Kate (25): "Location: here."`,
      "",
      "Locations blur.\nRain.",
      "Location of the vault is secret.\nShe smiles.",
      "Location, location, location.",
      "*Location* matters more than price.",
    ]) {
      expect(formatLocationLine(text)).toBe(text);
    }
    const streamed = [
      "Location",
      "Location: the pa",
      "Location: the park\n",
      "Location: the park\nRa",
    ];
    expect(streamed.map(formatLocationLine)).toEqual([
      "> Location:",
      "> Location: the pa",
      "> Location: the park",
      "> Location: the park\n\nRa",
    ]);
  });

  it("reads a hostile first line of quote mark and spaces in linear time", () => {
    const hostile = `>${" ".repeat(200_000)}x`;
    const { result, ms } = cpuMs(() => formatLocationLine(hostile));
    expect(result).toBe(hostile);
    expect(ms).toBeLessThan(500);
  });

  it("drops a tag cut off at the end of the stream", () => {
    const parsed = parseCardAnswer("<name>Ada</name><firstMessage>Ada looks up.</first_m");
    expect(parsed.firstMessage).toEqual({ state: "incomplete", text: "Ada looks up." });
  });

  it("reports description blocks and inner tags as they arrive", () => {
    const text = `<name>Ada</name><description>${subject("ada")}\n<bo><backgroundstory>Is 40.</backgroundstory><appear`;
    const [ada, bo] = parseCardAnswer(text).blocks;
    expect(ada?.state).toBe("complete");
    expect(ada?.blocks.map((block) => block.state)).toEqual([
      "complete",
      "complete",
      "complete",
      "complete",
    ]);
    expect(bo).toMatchObject({ name: "bo", state: "incomplete" });
    expect(bo?.blocks).toEqual([
      { name: "backgroundstory", state: "complete", text: "Is 40.", blocks: [] },
    ]);
  });
});

describe("art source", () => {
  const LOCATION = "Location: a placeholder harbour, dusk.";
  const OPENING = `${LOCATION}\nGulls cry over the water.`;

  it("sends the opening's Location line, then each subject's appearance, whole background and fuller personality", () => {
    const description = [
      subject("ada").replace(
        "Calm placeholder temperament.",
        "Calm placeholder temperament. Wants placeholder things in private. Tilts her head with a sly smile.",
      ),
      subject("bo"),
    ].join("\n");
    const source = artSource("subject", description, OPENING);
    expect(source).toContain("<ada>");
    expect(source).toContain("<bo>");
    expect(source).toContain("Is 30 and lives in Testtown.");
    // A lasting state or detail anywhere in the background reaches the picture.
    expect(source).toContain("Works at the mill.");
    expect(source).toContain("Tall, placeholder build, grey eyes.");
    expect(source).toContain(
      "<temperament>\nCalm placeholder temperament. Wants placeholder things in private. Tilts her head with a sly smile.\n</temperament>",
    );
    expect(source).not.toContain("Sample phrase.");
    expect(source.startsWith(`<Location>\n${LOCATION}\n</Location>`)).toBe(true);
    expect(source).not.toContain("Gulls cry");
  });

  it("bounds each subject's background so three subjects' looks still fit the art source", () => {
    const long = "y".repeat(CREATOR_LIMITS.artBackgroundLength + 100);
    const description = ["ada", "bo", "cy"]
      .map((name) =>
        subject(name, inner(long)).replace(
          "Calm placeholder temperament.",
          "z".repeat(CREATOR_LIMITS.artPersonalityLength),
        ),
      )
      .join("\n");
    const source = artSource("group", description, "");
    expect(source).not.toContain("y".repeat(CREATOR_LIMITS.artBackgroundLength + 1));
    expect(source).toContain("<cy>");
    expect(source.split("Tall, placeholder build, grey eyes.").length - 1).toBe(3);
    expect(textLength(source)).toBeLessThanOrEqual(CREATOR_LIMITS.artSourceLength);
  });

  it("bounds each subject's personality so later subjects still carry their own traits", () => {
    const description = [
      subject("ada").replace(
        "Calm placeholder temperament.",
        "x".repeat(CREATOR_LIMITS.artPersonalityLength + 100),
      ),
      subject("bo").replace("Calm placeholder temperament.", "Shy. Keeps her shoulders tucked in."),
    ].join("\n");
    const source = artSource("group", description, "");
    expect(source).not.toContain("x".repeat(CREATOR_LIMITS.artPersonalityLength + 1));
    expect(source).toContain("<bo>");
    expect(source).toContain("Shy. Keeps her shoulders tucked in.");
    expect(textLength(source)).toBeLessThanOrEqual(CREATOR_LIMITS.artSourceLength);
  });

  it("sends a scenario's title, the opening's Location line, the premise and Setting, People and Tone whole", () => {
    const description = scenarioDescription()
      .replace(
        "Quiet placeholder mood.",
        'Placeholder drama. The mood is quiet. Past tense, short replies. "A sample line."',
      )
      .replace(
        "A placeholder valley town.",
        "A placeholder valley town. It is autumn. Mills line the river. The guilds set the law.",
      );
    expect(artSource("scenario", description, OPENING, " Valley of Mills ")).toBe(
      [
        "<Title>\nValley of Mills\n</Title>",
        `<Location>\n${LOCATION}\n</Location>`,
        "<Premise>\nA placeholder premise in one line.\n</Premise>",
        "<Setting>\nA placeholder valley town. It is autumn. Mills line the river. The guilds set the law.\n</Setting>",
        "<People>\nMillers in flour-white aprons.\n</People>",
        '<Tone>\nPlaceholder drama. The mood is quiet. Past tense, short replies. "A sample line."\n</Tone>',
      ].join("\n\n"),
    );
  });

  it("titles only a Scenario's source", () => {
    expect(artSource("subject", subject("ada"), OPENING, "Ada")).not.toContain("<Title>");
    expect(artSource("scenario", scenarioDescription(), OPENING, " ")).not.toContain("<Title>");
  });

  it("sends a Location line with Markdown emphasis, and no Location for other openings", () => {
    const description = subject("ada");
    expect(artSource("subject", description, "**Location:** a harbour, dusk.\nRain.")).toMatch(
      /^<Location>\n\*\*Location:\*\* a harbour, dusk\.\n<\/Location>/,
    );
    expect(artSource("subject", description, `> ${OPENING}`)).toMatch(
      new RegExp(`^<Location>\n${LOCATION}\n</Location>`),
    );
    for (const opening of ["Ada looks up.\nLocation: a harbour, dusk.", "Locations blur.", " "]) {
      expect(artSource("subject", description, opening)).not.toContain("<Location>");
    }
  });

  it("sends a scenario without a title or an opening as premise, Setting, People and Tone", () => {
    expect(artSource("scenario", scenarioDescription(), " ")).toBe(
      [
        "<Premise>\nA placeholder premise in one line.\n</Premise>",
        "<Setting>\nA placeholder valley town.\n</Setting>",
        "<People>\nMillers in flour-white aprons.\n</People>",
        "<Tone>\nQuiet placeholder mood.\n</Tone>",
      ].join("\n\n"),
    );
  });
});

describe("saved card art source", () => {
  /** A fixture card as the import normalizes it. */
  const fields = (card: unknown) => {
    const result = normalizeCard(card);
    if (!result.ok) throw new Error(`fixture: ${result.error}`);
    return result.card;
  };
  const SCENARIO = "A placeholder ferry crosses a grey estuary. The crossing takes an hour.";

  it("takes the kind from the creator's tag in any case, Subject when none matches", () => {
    expect(savedCardKind(["drama", "Scenario"])).toBe("scenario");
    expect(savedCardKind(["Multiple Subjects"])).toBe("group");
    expect(savedCardKind([])).toBe("subject");
    expect(savedCardKind(["scenario"])).toBe("scenario");
    expect(savedCardKind(["scenarios"])).toBe("subject");
  });

  it("sends a creator-shaped card's source exactly as the creator does", () => {
    const opening = "Location: a placeholder harbour, dusk.\nGulls cry.";
    const card = { firstMessage: opening };
    const subjectCard = { ...card, description: subject("ada") };
    expect(savedCardArtSource("subject", subjectCard)).toBe(
      artSource("subject", subjectCard.description, opening),
    );
    const scenarioCard = { ...card, description: scenarioDescription() };
    expect(savedCardArtSource("scenario", scenarioCard, "Valley")).toBe(
      artSource("scenario", scenarioCard.description, opening, "Valley"),
    );
  });

  it("reads a Scenario saved in the three blocks before People by its blocks, however long", () => {
    const legacy = [
      `<Roleplay>\nA placeholder premise.\n${"Forces in motion. ".repeat(1_000)}\n${subject("ada_reed")}\n</Roleplay>`,
      "<Setting>A placeholder valley town.</Setting>",
      "<Tone>Quiet placeholder mood.</Tone>",
    ].join("\n");
    const card = { firstMessage: "Location: the pass, dawn.\nFog." };
    const source = savedCardArtSource("scenario", { ...card, description: legacy }, "Valley");
    expect(source).toBe(artSource("scenario", legacy, card.firstMessage, "Valley"));
    expect(source).toContain("<Setting>\nA placeholder valley town.\n</Setting>");
    expect(source).toContain("<Tone>\nQuiet placeholder mood.\n</Tone>");
    expect(source).not.toContain("<People>");
    // Its cast is no longer pictured: a Scenario's cover shows unnamed people of its world.
    expect(source).not.toContain("Tall, placeholder build");
  });

  it.each([
    ["a W++ card", wplusplus],
    ["prose with one tagged block", mixedTone],
    ["a subject block with an unclosed inner tag", incompleteAppearance],
  ])(
    "quotes %s as prose: its description with the folded personality and scenario",
    (_, fixture) => {
      const card = fields(fixture);
      const source = savedCardArtSource("subject", card);
      expect(source).toContain(`<description>\n${card.description.trim()}\n</description>`);
      expect(source).toContain(`<scenario>\n${SCENARIO} Smugglers ride it too.\n</scenario>`);
      expect(source).toContain("deep water");
      expect(source).not.toContain("<temperament>");
      expect(source).not.toContain("<premise>");
    },
  );

  it("quotes a creator-shaped description with folded blocks after it as prose", () => {
    const description = `${subject("ada")}\n\n<scenario>\n${SCENARIO}\n</scenario>`;
    const source = savedCardArtSource("subject", { description, firstMessage: "" });
    expect(source).toBe(`<description>\n${description}\n</description>`);
  });

  it("clips a long prose description and the whole source, never inside a character", () => {
    const description = `${"x".repeat(CREATOR_LIMITS.savedDescriptionLength - 1)}\u{1F600} tail`;
    const source = savedCardArtSource("subject", { description, firstMessage: "" });
    expect(source).toBe(
      `<description>\n${"x".repeat(CREATOR_LIMITS.savedDescriptionLength - 1)}\u{1F600}\n</description>`,
    );
    const huge = `${"y".repeat(CREATOR_LIMITS.artSourceLength - 13)}\u{1F600} tail`;
    const located = savedCardArtSource("subject", {
      description,
      firstMessage: `Location: ${huge}`,
    });
    expect(textLength(located)).toBeLessThanOrEqual(CREATOR_LIMITS.artSourceLength);
    expect(located.isWellFormed()).toBe(true);
  });

  it("sends up to three sentences of a greeting-only card's opening", () => {
    expect(savedCardArtSource("subject", fields(greetingOnly))).toBe(
      "<opening>\nMira sets her lantern on the rail. The rain has stopped at last. She turns to you with a tired smile.\n</opening>",
    );
  });

  it("sends an opening's Location line instead of its sentences", () => {
    const source = savedCardArtSource("subject", fields(plainProse));
    expect(
      source.startsWith("<Location>\nLocation: the ferry's wheelhouse, dawn.\n</Location>"),
    ).toBe(true);
    expect(source).not.toContain("<opening>");
    expect(source).toContain("copper braid");
  });

  it("sends nothing for a card whose two fields are blank", () => {
    const blank = { description: " ", firstMessage: "\n" };
    expect(savedCardArtSource("scenario", blank)).toBe("");
  });
});

describe("sheet fields", () => {
  it("maps a Subject card with the pitch as creator notes and empty duplicates", () => {
    const fields = toSheetFields("subject", valid("subject", answer()));
    expect(sheetFieldsSchema.parse(fields)).toEqual(fields);
    expect(fields).toMatchObject({
      name: "Ada Reed",
      firstMessage: "Ada looks up.",
      alternateGreetings: [],
      creatorNotes: "A placeholder pitch.",
      tags: ["Subject"],
    });
  });

  it("tags a Group card Multiple Subjects", () => {
    const description = [subject("ada"), subject("bo")].join("\n");
    expect(toSheetFields("group", valid("group", answer({ description }))).tags).toEqual([
      "Multiple Subjects",
    ]);
  });

  it("maps a Scenario card", () => {
    const card = valid("scenario", answer({ name: "Valley", description: scenarioDescription() }));
    const fields = toSheetFields("scenario", card);
    expect(sheetFieldsSchema.parse(fields)).toEqual(fields);
    expect(fields).toMatchObject({
      name: "Valley",
      description: scenarioDescription(),
      alternateGreetings: [],
      tags: ["Scenario"],
    });
  });
});

describe("opening shapes", () => {
  it("keep their exact text while sharing the Location line and the restraint", () => {
    expect(SUBJECT_OPENING_SHAPE).toBe(
      `a first line that starts with "> Location: " and names the place and the time, then an empty line, then one short sentence that places the subject in the scene: exactly where they are and their current state, what they are doing and how they seem, seen from outside, as in "{{char}} is seen tanning on a plush sun lounger, unassuming and relaxed." A card with several subjects places each of them, by name, never {{char}}. No dialogue, no plot, and nothing for {{user}}.`,
    );
    expect(SCENARIO_OPENING_SHAPE).toBe(
      `a first line that starts with "> Location: " and names the place and the time, then an empty line, then one short sentence of sensory detail. No character actions, no dialogue, no plot, and nothing for {{user}}.`,
    );
    expect(SUBJECT_OPENING_SHAPE.startsWith(LOCATION_OPENING)).toBe(true);
    expect(SCENARIO_OPENING_SHAPE.startsWith(LOCATION_OPENING)).toBe(true);
    expect(SUBJECT_OPENING_SHAPE.endsWith(OPENING_RESTRAINT)).toBe(true);
  });
});

describe("card style", () => {
  it("keeps its exact text", () => {
    expect(CARD_STYLE).toBe(
      "Write for a model, not a reader: the most detail in the fewest tokens. Use terse notation instead of prose: fragments, short clauses and label: value lines, with no articles, filler or connecting phrases and no restating whom a block is about. Every clause carries a concrete, specific fact that changes how the model plays the card. Use as many words as the facts need and no more. Only what the player reads or a character says is written in full sentences: firstMessage, alternate greetings, creatorNotes, sample phrases in quotation marks and the <Tone> sample. Never use em dashes, which read as machine prose.",
    );
  });
});

describe("cardPrompt", () => {
  it("is the description alone without a persona", () => {
    expect(cardPrompt("A placeholder keeper", null)).toBe("A placeholder keeper");
  });

  it("puts the persona before the description, and tells the model it is {{user}}", () => {
    const prompt = cardPrompt("{{user}}'s placeholder sister", {
      name: "Kai Moss",
      description: "  A placeholder sailor, 34, from Testport.  ",
    });
    expect(prompt).toContain("{{user}}");
    expect(prompt).toContain("<name>Kai Moss</name>");
    expect(prompt).toContain("<about>\nA placeholder sailor, 34, from Testport.\n</about>");
    expect(
      prompt.endsWith("<player_description>\n{{user}}'s placeholder sister\n</player_description>"),
    ).toBe(true);
    expect(prompt.indexOf("<persona>")).toBeLessThan(prompt.indexOf("<player_description>"));
  });

  it("sends a persona without a description by name only", () => {
    const prompt = cardPrompt("A placeholder keeper", { name: "Kai", description: " " });
    expect(prompt).toContain("<persona>\n<name>Kai</name>\n</persona>");
    expect(prompt).not.toContain("<about>");
  });

  it("accepts a persona id on the card request", () => {
    const request = { kind: "subject", description: "A keeper", model: "m" };
    const id = "00000000-0000-4000-8000-000000000004";
    expect(creatorCardRequestSchema.parse({ ...request, personaId: id }).personaId).toBe(id);
    expect(creatorCardRequestSchema.safeParse({ ...request, personaId: "kai" }).success).toBe(
      false,
    );
  });
});

describe("art looks", () => {
  it("the catalogue's wording obeys the form and light rules on both models", () => {
    expect(ART_LOOKS.map((look) => look.id)).toEqual([...ART_LOOK_IDS]);
    for (const look of ART_LOOKS) {
      const texts = [
        look.when.cover,
        look.when.scene,
        ...ART_FAMILIES.map((model) => look.wording[model]),
        ...(look.undated ? ART_FAMILIES.map((model) => look.undated?.[model] ?? "") : []),
        ...Object.values(look.framing ?? {}),
      ];
      for (const text of texts) {
        expect(text).not.toMatch(/[:;\u2014]/);
        expect(text).not.toMatch(
          /photograph|grain|noise|blur|soft|flash|studio|professional|editorial|photoshoot|lens|aperture|stock|bokeh/i,
        );
        expect(text.replace(/\b35mm\b|\b(19|20)\d0s\b/g, "")).not.toMatch(/\d/);
      }
      // A capture's own words name no camera whose pictures are mostly lit from the camera, nor their brightness.
      for (const model of ART_FAMILIES) {
        for (const text of [look.wording[model], look.undated?.[model] ?? ""]) {
          expect(text).not.toMatch(/compact|camera|bright|crisp|smartphone snapshot/i);
        }
      }
    }
    const byId = Object.fromEntries(ART_LOOKS.map((look) => [look.id, look]));
    expect(byId.snapshot?.framing).toBeUndefined();
    for (const model of ART_FAMILIES) {
      expect(byId.snapshot?.wording[model]).toBe(
        model === "moss"
          ? "a candid amateur snapshot, sharp, raw and true to life"
          : "an amateur snapshot, raw and true to life",
      );
      expect(byId.digital?.wording[model]).toBe(
        model === "moss"
          ? "a candid amateur digital snapshot from the early 2000s, sharp, in the saturated colour of early digital and that decade's dress and surroundings"
          : "an amateur digital snapshot from the early 2000s, true to life, in the saturated colour of early digital and that decade's dress and surroundings",
      );
      for (const id of ["film", "digital", "monochrome"]) {
        const undated = byId[id]?.undated?.[model];
        expect(undated).toBeDefined();
        expect(undated).not.toContain("<decade>");
        expect(undated?.replace("35mm", "")).not.toMatch(/\d/);
      }
    }
  });
});

describe("artPrompt", () => {
  const SOURCE = "<Location>\nLocation: a placeholder harbour, dusk.\n</Location>";

  it("sends the art source alone without a direction", () => {
    expect(artPrompt(SOURCE, null)).toBe(SOURCE);
  });

  it("puts the direction after the notes, above every step and rule but the exposure, sizes and wording", () => {
    const prompt = artPrompt(SOURCE, "Golden hour on a rooftop.");
    expect(prompt.startsWith(`${SOURCE}\n\n`)).toBe(true);
    expect(prompt).toContain(
      "It is your primary direction and outranks the notes, the attached portrait, the chosen look and every step and rule of the instructions",
    );
    expect(prompt).toContain("such as for the framing, the camera, how many people are shown");
    expect(prompt).toContain("the capture or the style");
    expect(prompt).toContain("A place or time of day it names replaces the Location's.");
    expect(prompt).toContain(
      "Only the available light, the exposure the instructions ask for, the breast size word, the word limit, the plain-text answer and the rules on how the prompt is worded (names, numbers, skin and form) stay exactly as the instructions say.",
    );
    expect(prompt).not.toContain("The framing, the order of the steps");
    expect(prompt.endsWith("<direction>\nGolden hour on a rooftop.\n</direction>")).toBe(true);
  });

  it("keeps a character picture in available light under any direction, and leaves a poster's light to it", () => {
    const light =
      "Where the direction speaks of the light, follow it as available light: a time of day, the weather or a source that belongs to the place, such as a window, a lamp, a candle or a screen, lights the picture from where it is. Light made for the picture, from the camera or from equipment set up to light it, is left out of the prompt.";
    for (const kind of ["subject", "group", undefined] as const) {
      const prompt = artPrompt(SOURCE, "Lit by a ring of lamps.", false, null, "general", kind);
      expect(prompt).toContain("the pose, the place, time of day, clothing,");
      expect(prompt).toContain("Only the available light, the exposure the instructions ask for");
      expect(prompt).toContain(light);
    }
    const poster = artPrompt(SOURCE, "Lit by a ring of lamps.", false, null, "general", "scenario");
    expect(poster).toContain("the pose, the place, time of day, light, clothing,");
    expect(poster).toContain("Only the exposure the instructions ask for");
    expect(poster).not.toContain("available light");
    // The note names no kind of added light, so it cannot put one in the writer's mind.
    expect(artPrompt(SOURCE, "x").split("<direction>")[0]).not.toMatch(
      /flash|studio|professional/i,
    );
  });

  it("names the JSON answer as fixed in both notes on a cover a family places by box", () => {
    for (const [kind, composition] of [
      ["group", undefined],
      ["subject", "diptych"],
      ["scenario", undefined],
    ] as const) {
      const boxed = artPrompt(SOURCE, "Golden hour.", true, null, "moss", kind, composition);
      expect(boxed.match(/the JSON answer/g)).toHaveLength(2);
      expect(boxed).not.toContain("plain-text answer");
      const prose = artPrompt(SOURCE, "Golden hour.", true, null, "general", kind, composition);
      expect(prose.match(/the plain-text answer/g)).toHaveLength(2);
    }
    // A regular Subject cover on MOSS stays prose, with or without the composition named.
    for (const composition of [undefined, "regular"] as const) {
      const prose = artPrompt(SOURCE, "Golden hour.", true, null, "moss", "subject", composition);
      expect(prose.match(/the plain-text answer/g)).toHaveLength(2);
    }
  });

  it("adds the reference note after the notes when a portrait is attached, the direction still last", () => {
    const note = "The attached image is the card's current portrait.";
    const referenced = artPrompt(SOURCE, null, true);
    expect(referenced.startsWith(`${SOURCE}\n\n${note}`)).toBe(true);
    expect(referenced).toContain("The framing, the order of the steps");
    const directed = artPrompt(SOURCE, "Golden hour on a rooftop.", true);
    expect(directed.indexOf(note)).toBeGreaterThan(directed.indexOf(SOURCE));
    expect(directed.indexOf("It is your primary direction")).toBeGreaterThan(
      directed.indexOf(note),
    );
    expect(directed.endsWith("<direction>\nGolden hour on a rooftop.\n</direction>")).toBe(true);
  });

  it("artPrompt rides the look after the reference note and before the direction, and none for Auto", () => {
    expect(artPrompt(SOURCE, null)).toBe(SOURCE);
    const prompt = artPrompt(SOURCE, "Golden hour on a rooftop.", true, "film");
    const look = prompt.indexOf("<look>\nfilm\n</look>");
    expect(look).toBeGreaterThan(
      prompt.indexOf("The attached image is the card's current portrait."),
    );
    expect(look).toBeLessThan(prompt.indexOf("<direction>"));
    expect(prompt.endsWith("<direction>\nGolden hour on a rooftop.\n</direction>")).toBe(true);
  });
});

describe("image card", () => {
  const blocksOf = (text: string) => {
    const result = validateCardAnswer("subject", text);
    if (!result.ok) throw new Error(`invalid: ${JSON.stringify(result.problems)}`);
    return result;
  };

  it("names the attached image as the description, without notes", () => {
    const prompt = imageCardPrompt("subject", null, null);
    expect(prompt.startsWith("Create the subject shown in the attached image.")).toBe(true);
    expect(prompt).toContain("The image is the player's description.");
    expect(prompt).not.toContain("<notes>");
  });

  it("wraps the notes in <notes> after the paragraph and keeps the image-wins rule", () => {
    const prompt = imageCardPrompt("subject", "A placeholder baker, 30, in Testtown.", null);
    expect(prompt.startsWith(`${imageCardPrompt("subject", null, null)}\n\n`)).toBe(true);
    expect(prompt).toContain(
      "Where the notes and the image disagree about how the person looks, the image wins.",
    );
    expect(prompt.endsWith("<notes>\nA placeholder baker, 30, in Testtown.\n</notes>")).toBe(true);
  });

  it("sends the request and notes unchanged without a direction", () => {
    const notes = "A placeholder baker, 30, in Testtown.";
    expect(imageCardPrompt("subject", null, null)).toBe(
      [
        "Create the subject shown in the attached image. The image is the player's description.",
        "Read the person's apparent age, apparent ethnicity and phenotype, build, skin, face, eyes, hair and hairstyle, expression, visible marks, posture, setting and mood from it, and keep everything you write about their appearance consistent with what the image shows.",
        "Their clothing in it is one outfit: the description takes from it only the general style it suggests, never the outfit itself.",
        "Fill in everything the image cannot show, such as name, origin, history, personality, sexuality and way of speaking, with specific, coherent choices that fit the person in the image.",
      ].join(" "),
    );
    expect(imageCardPrompt("subject", notes, null)).toBe(
      `${imageCardPrompt("subject", null, null)}\n\nThe notes below are the image prompt that produced this picture. Treat them as part of the description. Take any name, age, occupation, place, relationship or trait they state and build on it. Words about the camera, lens, film, lighting, framing or image style describe the photograph, not the person, so leave them out of the card. Where the notes and the image disagree about how the person looks, the image wins.\n\n<notes>\n${notes}\n</notes>`,
    );
  });

  it("puts the owner's direction last, after the notes, ranked above them, the image's looks and the rules", () => {
    const notes = "A placeholder baker, 30, in Testtown.";
    const direction = "Make her a retired sea captain with red hair, gruff but kind.";
    const prompt = imageCardPrompt("subject", notes, direction);
    expect(prompt.startsWith(`${imageCardPrompt("subject", notes, null)}\n\n`)).toBe(true);
    expect(prompt).toContain("It is your primary direction");
    expect(prompt).toContain("before the notes and before any choice the image leaves open");
    expect(prompt).toContain(
      "It outranks the image too: where it changes how the person looks, follow it",
    );
    expect(prompt).toContain(
      "Only the card's sections, their tags and order, the description's blocks and the first message's Location line stay exactly as the instructions say",
    );
    expect(imageCardPrompt("group", notes, direction)).toContain(
      "the first message's Location line and the number of subjects stay exactly",
    );
    expect(prompt.endsWith(`<direction>\n${direction}\n</direction>`)).toBe(true);
  });

  it("follows the request with the direction when there are no notes", () => {
    const direction = "Make her a retired sea captain, gruff but kind.";
    const prompt = imageCardPrompt("subject", null, direction);
    expect(
      prompt.startsWith(`${imageCardPrompt("subject", null, null)}\n\nThe owner's direction`),
    ).toBe(true);
    expect(prompt).not.toContain("<notes>");
    expect(prompt.endsWith(`<direction>\n${direction}\n</direction>`)).toBe(true);
  });

  it("finds nothing missing in a complete Subject answer", () => {
    const { card, blocks } = blocksOf(answer());
    expect(incompleteForAutomaticKeep("subject", card, blocks)).toEqual([]);
  });

  it("names empty creator notes the validator accepts", () => {
    const { card, blocks } = blocksOf(answer({ creatorNotes: " " }));
    expect(incompleteForAutomaticKeep("subject", card, blocks)).toEqual(["creatorNotes"]);
  });

  it("names each empty inner block by its subject", () => {
    const body = inner().replace(/<personality>.*<\/personality>/, "<personality> </personality>");
    const { card, blocks } = blocksOf(answer({ description: subject("bo_lind", body) }));
    expect(incompleteForAutomaticKeep("subject", card, blocks)).toEqual(["bo_lind.personality"]);
  });

  it("counts an inner block holding only empty tags as empty", () => {
    const body = inner().replace(
      /<personality>.*<\/personality>/,
      "<personality><x> </x></personality>",
    );
    const { card, blocks } = blocksOf(answer({ description: subject("bo_lind", body) }));
    expect(incompleteForAutomaticKeep("subject", card, blocks)).toEqual(["bo_lind.personality"]);
  });

  it.each([
    ["group", "Create the subjects shown in the attached image."],
    ["scenario", "Create the scenario this image opens onto."],
  ] as const)("asks for a %s card with its own request, notes and direction", (kind, opening) => {
    const notes = "A placeholder baker, 30, in Testtown.";
    const direction = "Make them retired sea captains.";
    const prompt = imageCardPrompt(kind, notes, direction);
    expect(prompt.startsWith(`${opening} The image is the player's description.`)).toBe(true);
    expect(prompt).toContain("describe the photograph, not the people or the world");
    expect(prompt).toContain("The owner's direction for this card follows.");
    expect(prompt).not.toContain(imageCardPrompt("subject", null, null));
    expect(prompt.endsWith(`<direction>\n${direction}\n</direction>`)).toBe(true);
  });

  describe("a Scenario's automatic keep", () => {
    const scenarioBlocks = (description: string) => {
      const result = validateCardAnswer("scenario", answer({ name: "Valley", description }));
      if (!result.ok) throw new Error(`invalid: ${JSON.stringify(result.problems)}`);
      return result;
    };

    it("finds nothing missing in a complete Scenario", () => {
      const { card, blocks } = scenarioBlocks(scenarioDescription());
      expect(incompleteForAutomaticKeep("scenario", card, blocks)).toEqual([]);
    });

    it("names each empty block", () => {
      const description = [
        "<Roleplay>\n</Roleplay>",
        "<Setting> </Setting>",
        "<People></People>",
        "<Tone>Quiet placeholder mood.</Tone>",
      ].join("\n");
      const { card, blocks } = scenarioBlocks(description);
      const empty = incompleteForAutomaticKeep("scenario", card, blocks);
      expect(empty).toEqual(["Roleplay", "Setting", "People"]);
      expect(cardRetryPrompt([], empty).split("\n").slice(1, 4)).toEqual([
        "- The <Roleplay> block is empty.",
        "- The <Setting> block is empty.",
        "- The <People> block is empty.",
      ]);
    });
  });

  it("names what the automatic keep found empty in the retry, after the validator's problems", () => {
    const prompt = cardRetryPrompt(
      [{ code: "missing", section: "firstMessage" }],
      ["creatorNotes", "bo_lind.personality"],
    );
    expect(prompt.split("\n").slice(0, 4)).toEqual([
      "Your card does not follow the required format:",
      "- The <firstMessage> section is missing or empty.",
      "- The <creatorNotes> section is missing or empty.",
      "- The <personality> block of <bo_lind> is empty.",
    ]);
    expect(cardRetryPrompt([{ code: "missing", section: "firstMessage" }], [])).toBe(
      cardRetryPrompt([{ code: "missing", section: "firstMessage" }]),
    );
  });

  it("has no delta event and a closed set of error codes", () => {
    expect(creatorImageCardEventSchema.safeParse({ type: "delta", text: "x" }).success).toBe(false);
    expect(creatorImageCardEventSchema.safeParse({ type: "error", code: "comfyui" }).success).toBe(
      false,
    );
    expect(creatorImageCardEventSchema.parse({ type: "error", code: "invalid_card" })).toEqual({
      type: "error",
      code: "invalid_card",
    });
    expect(
      creatorImageCardEventSchema.safeParse({
        type: "result",
        id: "00000000-0000-4000-8000-000000000004",
        name: "Ada Reed",
      }).success,
    ).toBe(true);
  });
});

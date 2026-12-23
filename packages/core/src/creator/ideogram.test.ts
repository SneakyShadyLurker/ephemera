import { describe, expect, it } from "vitest";
import { scenePrompt } from "../scene/message.ts";
import { withRealism } from "./composition.ts";
import { ideogramPrompts } from "./ideogram.ts";
import { artPrompt } from "./message.ts";
import { ART_METAPROMPTS, SCENE_METAPROMPTS, SUBJECT_DIPTYCH_METAPROMPTS } from "./prompts.ts";

const target = {
  high_level_description: "A photograph of two sailors at dusk.",
  style_description: {
    aesthetics: "quiet, balanced",
    lighting: "red sunset",
    photo: "eye level",
    medium: "photograph",
  },
  compositional_deconstruction: {
    background: "A harbour in winter.",
    elements: [
      { type: "obj", desc: "A sailor in blue on the left." },
      { type: "obj", desc: "A sailor in grey on the right." },
    ],
  },
};

/* The caption a graph gets for `target`, the realism line closing its description. */
const sent = (changes = {}) =>
  JSON.stringify({
    ...target,
    high_level_description: withRealism(target.high_level_description),
    ...changes,
  });

describe("Ideogram 4.6 captions", () => {
  it("uses the native form across covers and scenes, including direction and portrait notes", () => {
    const diptych = SUBJECT_DIPTYCH_METAPROMPTS.ideogram;
    const poster = ART_METAPROMPTS.ideogram.scenario;
    for (const prompt of [
      ...Object.values(ART_METAPROMPTS.ideogram),
      diptych,
      ...Object.values(SCENE_METAPROMPTS.ideogram),
    ]) {
      expect(prompt).toContain("Ideogram 4.6");
      expect(prompt).toContain("Return only one JSON object");
      expect(prompt).toContain('"compositional_deconstruction"');
      expect(prompt).not.toMatch(
        /plain text|plain-text|one cohesive paragraph|instruction_caption/,
      );
      expect(prompt.includes('"type":"text"')).toBe(prompt === poster);
    }
    expect(diptych).toContain("once in each panel");
    for (const prompt of [
      ...Object.values(ART_METAPROMPTS.ideogram),
      diptych,
      ...Object.values(SCENE_METAPROMPTS.ideogram),
    ]) {
      // The makers' own caption writer: an empty place in background, people and things as entries.
      expect(prompt).toContain(
        "background gives the place of the steps above as it would look empty",
      );
      expect(prompt).toContain('Give each person\'s entry "person":true');
      expect(prompt).toContain("Nothing the background names appears again in an entry.");
      // A warm word tints the whole picture, and a lens word brings a shot the look does not ask for.
      expect(prompt).toContain("Never call the light or the picture warm.");
      expect(prompt).toContain("name no lens, aperture or blur");
      expect(prompt).not.toContain("lens feel");
    }
    expect(poster).toContain(
      "Set a Title of four or more words on stacked lines, with \\n in text where each line ends at a natural word break",
    );
    expect(poster).toContain("name one typeface category");
    for (const note of [
      artPrompt("notes", "dusk", true, "film", "ideogram"),
      scenePrompt("scene", true, "ideogram"),
    ]) {
      expect(note).toContain("JSON answer");
      expect(note).not.toContain("plain-text");
    }
  });

  it("restores key order and preserves exact poster lettering only on posters", () => {
    const title = { type: "text", text: 'Le port "Été" 雪', desc: "Blue capitals at the top." };
    const composition = {
      ...target.compositional_deconstruction,
      elements: [...target.compositional_deconstruction.elements, title],
    };
    const raw = JSON.stringify({
      compositional_deconstruction: composition,
      extra: "discard",
      style_description: {
        ...target.style_description,
        aesthetics: ["quiet", "balanced"],
        color_palette: [],
      },
      high_level_description: target.high_level_description,
    });
    expect(ideogramPrompts(`\`\`\`json\n${raw}\n\`\`\``, "poster")).toEqual({
      prompt: sent({ compositional_deconstruction: composition }),
    });
    expect(ideogramPrompts(raw, "photo")).toBeNull();
    expect(ideogramPrompts(raw, "reference")).toBeNull();
  });

  it("reads a caption that stops one brace short or leaves out the fixed medium", () => {
    const raw = JSON.stringify(target);
    const prompt = sent();
    expect(ideogramPrompts(raw.slice(0, -1), "photo")).toEqual({ prompt });
    expect(ideogramPrompts(`\`\`\`json\n${raw.slice(0, -1)}\n\`\`\``, "photo")).toEqual({
      prompt,
    });
    const { medium: _, ...style } = target.style_description;
    expect(
      ideogramPrompts(JSON.stringify({ ...target, style_description: style }), "photo"),
    ).toEqual({ prompt });
    // Only the last brace is supplied, and only the one medium passes.
    expect(ideogramPrompts(raw.slice(0, -2), "photo")).toBeNull();
    expect(
      ideogramPrompts(
        JSON.stringify({
          ...target,
          style_description: { ...target.style_description, medium: "painting" },
        }),
        "photo",
      ),
    ).toBeNull();
  });

  it("keeps the standalone caption and binds both people only in the edit", () => {
    const raw = JSON.stringify(target);
    expect(ideogramPrompts(raw, "photo")).toEqual({ prompt: sent() });
    expect(ideogramPrompts(raw, "reference")).toBeNull();
    const marked = {
      ...target,
      compositional_deconstruction: {
        ...target.compositional_deconstruction,
        elements: target.compositional_deconstruction.elements.map((entry) => ({
          ...entry,
          person: true,
        })),
      },
    };
    const result = ideogramPrompts(JSON.stringify(marked), "reference");
    expect(result?.prompt).toBe(sent());
    const edit = JSON.parse(result?.referencePrompt ?? "{}").instruction_caption;
    expect(Object.keys(edit)).toEqual([
      "high_level_instruction",
      "content_change_instructions",
      "content_that_stay_the_same",
      "style_change_instructions",
      "style_that_stay_the_same",
    ]);
    expect(edit.high_level_instruction).toContain("image 1");
    expect(edit.content_that_stay_the_same[0].desc).toContain("only the people");
    expect(edit.content_change_instructions.map((e: { desc: string }) => e.desc)).toEqual([
      expect.stringContaining("harbour"),
      expect.stringContaining("blue on the left"),
      expect.stringContaining("grey on the right"),
    ]);
    expect(edit.style_change_instructions[0].desc).toContain("red sunset");
    expect(edit.style_change_instructions[0].desc).toContain("eye level");
    // Every person carried over is named with image 1 before anything else about them.
    for (const entry of edit.content_change_instructions.slice(1)) {
      expect(entry.type).toBe("character_reference:character_modify");
      expect(entry.desc.startsWith("Show the matching person from image 1")).toBe(true);
    }
  });

  it("keeps the person mark out of the caption and adds the place's things in the edit", () => {
    const marked = {
      ...target,
      compositional_deconstruction: {
        background: "A harbour in winter.",
        elements: [
          { type: "obj", desc: "A green bench against the wall on the right." },
          { type: "obj", person: true, desc: "A sailor in blue on the left." },
          { type: "obj", person: false, desc: "A coil of rope at her feet." },
        ],
      },
    };
    const result = ideogramPrompts(JSON.stringify(marked), "reference");
    const caption = JSON.parse(result?.prompt ?? "{}");
    expect(caption.compositional_deconstruction.elements).toEqual([
      { type: "obj", desc: "A green bench against the wall on the right." },
      { type: "obj", desc: "A sailor in blue on the left." },
      { type: "obj", desc: "A coil of rope at her feet." },
    ]);
    expect(result?.prompt).not.toContain("person");
    expect(ideogramPrompts(JSON.stringify(marked), "photo")?.prompt).toBe(result?.prompt);
    const edit = JSON.parse(result?.referencePrompt ?? "{}").instruction_caption;
    expect(edit.content_change_instructions).toEqual([
      { type: "background_variation", desc: expect.stringContaining("harbour") },
      {
        type: "object_add",
        desc: "Add this to the new setting. A green bench against the wall on the right.",
      },
      {
        type: "character_reference:character_modify",
        desc: "Show the matching person from image 1 in this pose, expression and clothing. A sailor in blue on the left.",
      },
      { type: "object_add", desc: "Add this to the new setting. A coil of rope at her feet." },
    ]);
  });

  it("carries a POV shot into both captions, the viewer's hand added as a thing and never counted", () => {
    const pov = (summary: string) => ({
      ...target,
      high_level_description: summary,
      compositional_deconstruction: {
        background: "A harbour in winter.",
        elements: [
          { type: "obj", person: true, desc: "A sailor in blue in the centre." },
          { type: "obj", desc: "The viewer's own right hand resting on her shoulder." },
        ],
      },
    });
    const run = (summary: string) =>
      ideogramPrompts(JSON.stringify(pov(summary)), "reference", { people: 1, pov: true });
    const named = run("An amateur POV snapshot of one sailor.");
    expect(JSON.parse(named?.prompt ?? "{}").high_level_description).toBe(
      withRealism("An amateur POV snapshot of one sailor."),
    );
    const edit = JSON.parse(named?.referencePrompt ?? "{}").instruction_caption;
    expect(edit.high_level_instruction).toContain("POV snapshot");
    expect(edit.content_change_instructions.map((e: { type: string }) => e.type)).toEqual([
      "background_variation",
      "perspective_shift",
      "character_reference:character_modify",
      "object_add",
    ]);
    // The writer left the keyword out, so the caption opens with it.
    const unnamed = run("A sailor at dusk.");
    for (const text of [unnamed?.prompt, unnamed?.referencePrompt])
      expect(text).toContain("A POV shot, seen through the viewer's own eyes. A sailor at dusk.");
  });

  it("refuses partial, blank or wrong-kind captions", () => {
    for (const raw of [
      "prose",
      "{",
      "{}",
      JSON.stringify({ instruction_caption: {} }),
      JSON.stringify({ ...target, high_level_description: "  " }),
      JSON.stringify({
        ...target,
        compositional_deconstruction: { background: "snow", elements: [] },
      }),
    ]) {
      expect(ideogramPrompts(raw, "photo")).toBeNull();
    }
  });
});

import { describe, expect, it } from "vitest";
import { scenePrompt } from "../scene/message.ts";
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
      prompt: JSON.stringify({ ...target, compositional_deconstruction: composition }),
    });
    expect(ideogramPrompts(raw, "photo")).toBeNull();
    expect(ideogramPrompts(raw, "reference")).toBeNull();
  });

  it("keeps the standalone caption and binds both people only in the edit", () => {
    const raw = JSON.stringify(target);
    expect(ideogramPrompts(raw, "photo")).toEqual({ prompt: raw });
    const result = ideogramPrompts(raw, "reference");
    expect(result?.prompt).toBe(raw);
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

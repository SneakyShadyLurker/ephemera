import { describe, expect, it } from "vitest";
import { PHOTO_KINDS } from "../scene/photo.ts";
import {
  ART_FAMILIES,
  ART_LOOKS,
  MOSS_SCENE_LAYOUTS,
  PERSON_METAPROMPTS,
  PHOTO_FALLBACK,
  SCENE_METAPROMPTS,
  sceneMetaprompt,
} from "./index.ts";
import { mossSceneFormat } from "./moss.ts";

const KINDS = ["subject", "group", "scenario"] as const;

/** The metaprompt's numbered step. */
const step = (prompt: string, n: number) =>
  prompt.split("\n").find((line) => line.startsWith(`${n}. `)) ?? "";

describe("the metaprompt for a photo the chat talks about", () => {
  it("is the scene's own without a photo", () => {
    for (const family of ART_FAMILIES)
      for (const kind of KINDS)
        expect(sceneMetaprompt(family, kind)).toBe(SCENE_METAPROMPTS[family][kind]);
    for (const kind of KINDS)
      expect(sceneMetaprompt("moss", kind, { layout: true })).toBe(MOSS_SCENE_LAYOUTS[kind]);
  });

  it("sets every step at the photo's instant, not at the end of the excerpt", () => {
    for (const family of ART_FAMILIES) {
      for (const kind of KINDS) {
        for (const photo of PHOTO_KINDS) {
          const prompt = sceneMetaprompt(family, kind, { photo });
          expect(prompt).toContain(`which is the exact ${photo} the excerpt describes`);
          expect(prompt).not.toContain("as they are at the end of the excerpt");
          expect(step(prompt, 2)).toContain(`as they look in the ${photo}`);
          expect(step(prompt, 2)).not.toMatch(/\bnow\b|latest turns/);
          expect(step(prompt, 3)).toContain(`the excerpt gives the ${photo}`);
          expect(step(prompt, 4)).toBe(step(SCENE_METAPROMPTS[family][kind], 4));
        }
      }
    }
  });

  it("shows whoever and whatever the photo describes (including {{user}}) and falls back only when no photo is described", () => {
    for (const family of ART_FAMILIES) {
      for (const kind of KINDS) {
        for (const photo of PHOTO_KINDS) {
          const prompt = sceneMetaprompt(family, kind, { photo });
          expect(prompt).toContain(
            `Show exactly who and what the excerpt puts in the ${photo}, including {{user}} or anyone else depicted, and omit anyone not in it.`,
          );
          expect(prompt).toContain(
            `For {{user}}, use the excerpt and <persona> (only visible traits relevant to the ${photo})`,
          );
          expect(prompt).not.toMatch(/\bnever shown\b|not shown/);
          expect(prompt).not.toContain("Where it would show only {{user}}");
          expect(prompt).toContain(
            `Only if the excerpt describes no actual ${photo} to depict, return solely ${PHOTO_FALLBACK} instead of any prompt or JSON`,
          );
          if (kind === "scenario") {
            expect(prompt).not.toMatch(/NO_PORTRAIT|noPortrait/);
          } else {
            expect(prompt).toContain(family === "ideogram" ? '"noPortrait":true' : "NO_PORTRAIT");
            if (family === "ideogram")
              expect(prompt).toContain('"person":true marks only entries matching');
          }
        }
      }
    }
  });

  it("excludes the declined image only on the fallback, including compact prompts", () => {
    for (const family of ART_FAMILIES)
      for (const compact of [false, true]) {
        const ordinary = sceneMetaprompt(family, "subject", { compact });
        const fallback = sceneMetaprompt(family, "subject", { compact, fallback: true });
        const exclusion = "Leave the requested photo and everything it depicts out";
        expect(ordinary).not.toContain(exclusion);
        expect(fallback).toContain(exclusion);
        expect(fallback.endsWith(ordinary)).toBe(true);
      }
  });

  it("frames a selfie in step 1 alone: the reaching arm, or the phone in a mirror", () => {
    const selfie = ART_LOOKS.find((look) => look.id === "selfie");
    for (const family of ART_FAMILIES) {
      for (const kind of KINDS) {
        const prompt = sceneMetaprompt(family, kind, { photo: "selfie" });
        expect(step(prompt, 1)).toContain("one arm of the taker reaches toward a lower corner");
        expect(step(prompt, 1)).toContain("In a mirror the reflection fills the frame");
        expect(step(prompt, 1)).toContain("With multiple people, anchor each");
        expect(step(prompt, 5)).toContain("take the selfie unless another plainly fits");
        expect(prompt).toContain(selfie?.wording[family]);
        expect(prompt).not.toContain(selfie?.framing?.scene);
        // A photo keeps its exact described viewpoint and supports multiple people on any card kind.
        const photo = sceneMetaprompt(family, kind, { photo: "photo" });
        expect(step(photo, 1)).toMatch(/^1\. Framing: /);
        expect(step(photo, 1)).not.toContain("POV");
        expect(step(photo, 1)).toContain("When someone takes their own picture, keep them in view");
        expect(step(photo, 1)).toContain("the phone visible in a mirror");
        expect(step(photo, 1)).toContain("a separate person taking it stays out of sight");
        expect(photo).toContain(selfie?.framing?.scene);
        expect(photo).toContain("which may be another era than the story's");
      }
    }
  });

  it("words a selfie as each family reads one, and keeps the family's light, answer and multi-person word budget", () => {
    const moss = sceneMetaprompt("moss", "subject", { photo: "selfie" });
    expect(moss).toContain('"A candid smartphone selfie of one person in daylight from a window"');
    expect(moss).toContain("say in plain words where the reaching arm goes");
    expect(moss.match(/photograph/g)).toHaveLength(1);
    expect(
      sceneMetaprompt("moss", "subject", { photo: "photo" }).match(/photograph/g),
    ).toHaveLength(1);
    const h3 = sceneMetaprompt("h3", "subject", { photo: "selfie" });
    expect(h3).toContain('"A smartphone selfie of one person"');
    expect(h3).toContain("give every left and right once");
    const ideogram = sceneMetaprompt("ideogram", "subject", { photo: "selfie" });
    expect(ideogram).toContain("Name the smartphone selfie in high_level_description");
    expect(ideogram).toContain("never a second entry");
    // Only a selfie takes the selfie's words.
    for (const family of ART_FAMILIES)
      expect(sceneMetaprompt(family, "subject", { photo: "photo" })).not.toMatch(
        /reaching arm|smartphone selfie of one person/,
      );

    const answer = (prompt: string) => prompt.slice(prompt.lastIndexOf("\n\nReturn only"));
    const limit = (prompt: string) => /at most [^:]+?(?=, in )/.exec(prompt)?.[0];
    for (const family of ART_FAMILIES) {
      for (const kind of KINDS) {
        for (const photo of PHOTO_KINDS) {
          const prompt = sceneMetaprompt(family, kind, { photo });
          expect(answer(prompt)).toBe(answer(SCENE_METAPROMPTS[family][kind]));
          expect(limit(prompt)).toContain("for one person");
          expect(limit(prompt)).toContain("for two and");
        }
      }
    }
    // A fallback gets its own request. An eligible photo keeps its own capture.
    for (const family of ART_FAMILIES)
      for (const kind of KINDS)
        for (const photo of PHOTO_KINDS) {
          const prompt = sceneMetaprompt(family, kind, { photo });
          expect(prompt).not.toMatch(/\bPOV\b/);
          expect(prompt).toContain(PHOTO_FALLBACK);
          expect(sceneMetaprompt(family, kind)).not.toContain(PHOTO_FALLBACK);
        }
    // A profiled MOSS graph places a photo's group too, which has no viewer in it.
    const layout = sceneMetaprompt("moss", "group", { layout: true, photo: "selfie" });
    expect(layout.endsWith(mossSceneFormat(false))).toBe(true);
    expect(layout).not.toContain('"viewer":true');
    expect(layout).toContain('"noPortrait":true');
    expect(MOSS_SCENE_LAYOUTS.group.endsWith(mossSceneFormat(true))).toBe(true);
  });
});

describe("the metaprompt for a passage the owner chose", () => {
  it("moves the instant to the passage and keeps the moment's own instructions whole", () => {
    for (const family of ART_FAMILIES) {
      for (const kind of KINDS) {
        for (const compact of [false, true]) {
          const moment = sceneMetaprompt(family, kind, { compact });
          const passage = sceneMetaprompt(family, kind, { compact, passage: true });
          expect(passage.endsWith(`\n\n${moment}`)).toBe(true);
          expect(passage).toMatch(
            /^The owner chose a passage of the excerpt to see, quoted in <passage>\./,
          );
          expect(passage).toContain("not the end of the excerpt");
        }
      }
    }
  });
});

describe("the metaprompt for someone of the cast", () => {
  it("is a plain portrait from the chest up, with nothing of a cover's or a scene's exposure", () => {
    for (const family of ART_FAMILIES) {
      const prompt = PERSON_METAPROMPTS[family];
      expect(step(prompt, 1)).toContain("alone, from the chest up");
      expect(step(prompt, 2)).toContain(
        "the outfit the notes give, or ordinary clothing that fits the person and their world.",
      );
      expect(prompt).not.toMatch(/breast|genital|vulva|nipple|buttock|undone|pubic|expose/i);
      // No portrait, no excerpt and no viewer: the notes are all it reads.
      const own = prompt.replaceAll("the notes or the excerpt", "the notes");
      expect(own).not.toMatch(/attached|excerpt|\{\{user\}\}|POV/);
    }
  });
});

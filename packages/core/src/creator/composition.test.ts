import { describe, expect, it } from "vitest";
import type { EphemeraMeta } from "../workflow/graph.ts";
import { coverRequirements } from "./art-source.ts";
import { type PictureRequirements, withRealism } from "./composition.ts";
import { ART_FAMILIES, type ArtFamily } from "./families.ts";
import { ideogramFormat } from "./ideogram.ts";
import { SCENE_DEPTHS, SCENE_FRAMINGS, type ScenePlace, sceneBoxes } from "./layout.ts";
import { mossFormat, mossSceneFormat } from "./moss.ts";
import {
  artMetaprompt,
  artWorkflowPrompts,
  PERSON_METAPROMPTS,
  PHOTO_FALLBACK,
  sceneMetaprompt,
} from "./prompts.ts";
import type { CreatorArtComposition, CreatorKind } from "./schema.ts";

const TRIGGER = "capture.\n\n";
const PROFILED = { mossProfile: "phone", mossTrigger: TRIGGER } as const;

interface Options {
  reference?: boolean;
  composition?: CreatorArtComposition;
  settings?: Pick<EphemeraMeta, "mossTrigger" | "mossProfile">;
  needs?: PictureRequirements;
}
/** What the graph gets for a writer's `answer`: prose, or an object written as JSON. */
function compile(
  family: ArtFamily,
  kind: CreatorKind,
  surface: "cover" | "scene",
  answer: string | object,
  { reference = false, composition, settings, needs }: Options = {},
) {
  const raw = typeof answer === "string" ? answer : JSON.stringify(answer);
  return artWorkflowPrompts(family, kind, surface, raw, reference, composition, settings, needs);
}
const json = (text: string | undefined) => JSON.parse(text ?? "null");

const person = { type: "obj", person: true, desc: "A sailor in blue." };
/** An Ideogram caption of these elements. */
const caption = (elements: object[], extra: object = {}) => ({
  high_level_description: "A sailor at dusk.",
  style_description: { aesthetics: "quiet", lighting: "sunset", photo: "eye level" },
  compositional_deconstruction: { background: "A harbour.", elements },
  ...extra,
});

describe("the metaprompts", () => {
  const PROSE = "Return only the prompt as plain text.";

  it("end on the answer format their family's compiler reads", () => {
    const covers = [
      ["subject", "regular", null, "photo"],
      ["subject", "diptych", "diptych", "diptych"],
      ["group", "regular", "group", "photo"],
      ["scenario", "regular", "poster", "poster"],
    ] as const;
    for (const [kind, composition, boxed, layout] of covers) {
      const format = (family: ArtFamily) => artMetaprompt(family, kind, composition);
      expect(format("moss").endsWith(boxed === null ? PROSE : mossFormat(boxed))).toBe(true);
      expect(format("ideogram").endsWith(ideogramFormat(layout))).toBe(true);
      for (const family of ["h3", "general"] as const)
        expect(format(family).endsWith(PROSE)).toBe(true);
    }
    // Only a Subject has a diptych.
    expect(artMetaprompt("moss", "group", "diptych")).toBe(artMetaprompt("moss", "group"));
    const layout = sceneMetaprompt("moss", "group", { layout: true });
    expect(layout.endsWith(mossSceneFormat(true))).toBe(true);
    const photo = sceneMetaprompt("moss", "group", { layout: true, photo: "selfie" });
    expect(photo.endsWith(mossSceneFormat(false))).toBe(true);
  });

  it("name the control words the compiler reads, and only where it reads them", () => {
    for (const family of ART_FAMILIES) {
      const [view, portrait] =
        family === "ideogram"
          ? ['"viewOnly":true', '"noPortrait":true']
          : ["VIEW_ONLY", "NO_PORTRAIT"];
      for (const compact of [false, true])
        expect(sceneMetaprompt(family, "subject", { compact })).toContain(view);
      const photo = sceneMetaprompt(family, "subject", { photo: "photo" });
      expect(photo).toContain(portrait);
      expect(photo).toContain(PHOTO_FALLBACK);
      expect(sceneMetaprompt(family, "subject")).not.toContain(PHOTO_FALLBACK);
      // A Scenario has no portrait to leave out.
      expect(sceneMetaprompt(family, "scenario", { photo: "photo" })).not.toContain(portrait);
    }
  });

  it("keep the moment whole for a chosen passage and for a declined photo", () => {
    const moment = sceneMetaprompt("general", "subject");
    for (const option of ["passage", "fallback"]) {
      const prompt = sceneMetaprompt("general", "subject", { [option]: true });
      expect(prompt).not.toBe(moment);
      expect(prompt.endsWith(moment)).toBe(true);
    }
  });

  it("never ask for a cover's exposure in a cast member's portrait", () => {
    for (const prompt of Object.values(PERSON_METAPROMPTS))
      expect(prompt).not.toMatch(/breast|genital|vulva|nipple|buttock|pubic|expose/i);
  });
});

it("refuses JSON where the graph reads prose, whole, cut short or after a remark", () => {
  const answer = JSON.stringify({ summary: "A woman at a window.", items: [] }, null, 2);
  for (const family of ["moss", "h3", "general"] as const)
    for (const surface of ["cover", "scene"] as const) {
      for (const raw of [
        answer,
        `\`\`\`json\n[${answer}]\n\`\`\``,
        `Here it is:\n${answer.slice(0, -4)}`,
      ])
        expect(compile(family, "subject", surface, raw), `${family} ${surface}`).toBeNull();
      // Braces alone are no JSON: a name left as a macro, or a sign's own words.
      const prose = 'A woman at a window, {{char}}, below a sign that reads "[OPEN]".';
      expect(compile(family, "subject", surface, prose)).not.toBeNull();
    }
  const view = 'VIEW_ONLY\n["A closed blue door."]';
  expect(compile("general", "subject", "scene", view, { needs: { pov: true } })).toBeNull();
});

describe("a MOSS cover", () => {
  const left = { slot: "left", caption: "A keeper." };
  const right = { slot: "right", caption: "A sailor." };
  const group = (items: object[], needs?: PictureRequirements) =>
    compile("moss", "group", "cover", { summary: "Two people.", items }, needs ? { needs } : {});

  it("places a group left to right in pixels, with only the keys the model knows", () => {
    expect(json(group([{ ...right, note: "stray" }, left])?.prompt)).toEqual({
      summary: { caption: withRealism("Two people.") },
      items: [
        { label: "character", caption: "A keeper.", bbox: [-707, -451, 707, -30] },
        { label: "character", caption: "A sailor.", bbox: [-707, 30, 707, 451] },
      ],
      bbox_coord_space: "abs_centralized",
      bbox_format: "yxyx",
    });
  });

  it("stays prose for more people than it has places", () => {
    const crowd = ["One.", "Two.", "Three.", "Four."].map((text) => ({ caption: text }));
    expect(group(crowd)).toEqual({ prompt: withRealism("Two people. One. Two. Three. Four.") });
  });

  it.each([
    ["no JSON", "A plain paragraph."],
    ["nobody", []],
    ["a side named twice", [left, left]],
    ["a person without a side", [left, { caption: "A sailor." }]],
    ["a side of another cover", [left, { ...right, slot: "right panel" }]],
    ["a box of the writer's own", [left, { ...right, bbox: [0, 0, 1, 1] }]],
    ["a title", [left, right, { slot: "top", text: "Pier", caption: "Red." }]],
  ])("refuses a group with %s", (_, items) => {
    const answer = typeof items === "string" ? items : { summary: "Two people.", items };
    expect(compile("moss", "group", "cover", answer)).toBeNull();
  });

  it("repeats a diptych's one identity in both panels and refuses anything else", () => {
    const front = { slot: "left panel", caption: "Hands down." };
    const rear = { slot: "right panel", caption: "Facing away." };
    const diptych = (answer: object, directed = false) =>
      compile(
        "moss",
        "subject",
        "cover",
        { summary: "Two views.", ...answer },
        { composition: "diptych", settings: PROFILED, needs: { people: 1, directed } },
      );
    const identity = "Dark hair, green jumper.";
    expect(json(diptych({ identity, items: [rear, front] })?.prompt)).toMatchObject({
      summary: { canvas: "multi_panel", caption: TRIGGER + withRealism("Two views.") },
      items: [
        { caption: `Left panel, front view. ${identity} Hands down.` },
        { caption: `Right panel, rear view. ${identity} Facing away.` },
      ],
    });
    expect(diptych({ items: [rear, front] })).toBeNull();
    expect(diptych({ identity, items: [front] })).toBeNull();
    // Past what the model's text encoder takes.
    expect(diptych({ identity: "室".repeat(1_200), items: [front, rear] })).toBeNull();
    // Only the owner's direction may ask for other people.
    const changed = { changed: ["people"], items: [{ caption: "Two cyclists." }] };
    expect(diptych(changed)).toBeNull();
    expect(diptych(changed, true)?.prompt).toBe(TRIGGER + withRealism("Two views. Two cyclists."));
  });

  it("letters a poster with the exact title, in a band clear of its people", () => {
    const needs = coverRequirements("scenario", "<Title>\nL’été à la mer\n</Title>", true);
    const people = ["left", "centre", "right"].map((slot) => ({ slot, caption: "A sailor." }));
    const poster = (text?: string) => {
      const title = { slot: "top", text, caption: "Blue serif" };
      const items = [...people, ...(text === undefined ? [] : [title])];
      return compile("moss", "scenario", "cover", { summary: "A poster.", items }, { needs });
    };
    // Long titles may break onto a second line.
    const { items } = json(poster("L’été à\nla mer")?.prompt);
    expect(items[3]).toMatchObject({ label: "text", text: "L’été à\nla mer" });
    expect(items[0].bbox[0]).toBeGreaterThan(items[3].bbox[2]);
    expect(poster()).toBeNull();
    expect(poster("Summer")).toBeNull();
  });
});

describe("a MOSS scene", () => {
  const her = { slot: "centre", framing: "waist", depth: "near", caption: "She smiles." };
  const hand = { viewer: true, slot: "right", reach: "middle", caption: "The viewer's own hand." };
  const summary = "A POV snapshot.";
  const scene = (items: object[], kind: CreatorKind = "subject", extra: object = {}, pov = true) =>
    compile(
      "moss",
      kind,
      "scene",
      { summary, items, ...extra },
      { reference: true, settings: PROFILED, needs: { pov } },
    );

  it("gives the viewer's hand a region of its own, and the reference graph words alone", () => {
    const placed = scene([hand, her]);
    const layout = json(placed?.prompt);
    expect(layout.summary).toEqual({ canvas: "single", caption: TRIGGER + withRealism(summary) });
    expect(layout.items).toEqual([
      { label: "character", caption: "She smiles.", bbox: expect.any(Array) },
      { label: "object", caption: "The viewer's own hand.", bbox: expect.any(Array) },
    ]);
    const prose = withRealism(`${summary} She smiles. The viewer's own hand.`);
    expect(placed?.referencePrompt?.endsWith(prose)).toBe(true);
    expect(placed?.referencePrompt).not.toContain(TRIGGER);
  });

  it("stays prose where boxes help nothing: one person, no known side, people who touch", () => {
    const alone = TRIGGER + withRealism(`${summary} She smiles.`);
    expect(scene([her])?.prompt).toBe(alone);
    expect(scene([{ ...her, slot: "somewhere" }])?.prompt).toBe(alone);
    const pair = [
      { ...her, slot: "left" },
      { ...her, slot: "right" },
    ];
    expect(scene(pair, "group")?.prompt).toContain("bbox");
    expect(scene(pair, "group", { contact: true })?.prompt).not.toContain("bbox");
  });

  it("refuses the wrong people, a viewer in a photo and a written box", () => {
    expect(scene([her, her])).toBeNull();
    expect(scene([hand])).toBeNull();
    expect(scene([her, hand], "group", {}, false)).toBeNull();
    expect(scene([{ ...her, bbox: [0, 0, 1, 1] }])).toBeNull();
  });

  it("keeps every pair on the canvas, in order and apart", () => {
    const places = (slot: ScenePlace["slot"]): ScenePlace[] =>
      SCENE_FRAMINGS.flatMap((framing) => SCENE_DEPTHS.map((depth) => ({ slot, framing, depth })));
    for (const left of places("left"))
      for (const right of places("right")) {
        const [a, b] = sceneBoxes([left, right]) ?? [];
        if (a === undefined || b === undefined) throw new Error("not placed");
        expect(a[1]).toBeGreaterThanOrEqual(0);
        expect(a[3]).toBeLessThanOrEqual(b[1]);
        expect(b[3]).toBeLessThanOrEqual(1000);
      }
  });
});

describe("an Ideogram caption", () => {
  const photo = (answer: string | object) => compile("ideogram", "group", "cover", answer);
  const trained = {
    high_level_description: withRealism("A sailor at dusk."),
    style_description: {
      aesthetics: "quiet",
      lighting: "sunset",
      photo: "eye level",
      medium: "photograph",
    },
    compositional_deconstruction: {
      background: "A harbour.",
      elements: [
        { type: "obj", desc: "A sailor in blue." },
        { type: "obj", desc: "A coil of rope." },
      ],
    },
  };
  const rope = { type: "obj", desc: "A coil of rope." };

  it("reaches the graph in the trained key order, without the writer's own marks", () => {
    const { compositional_deconstruction, ...rest } = caption([person, rope], { extra: "stray" });
    const raw = JSON.stringify({ compositional_deconstruction, ...rest });
    const expected = { prompt: JSON.stringify(trained) };
    expect(photo(raw)).toEqual(expected);
    expect(photo(`\`\`\`json\n${raw.slice(0, -1)}\n\`\`\``)).toEqual(expected);
  });

  it.each([
    ["prose", "A sailor."],
    ["a blank description", caption([person], { high_level_description: " " })],
    ["nobody", caption([])],
    ["lettering on a photo", caption([person, { type: "text", text: "Pier", desc: "Red." }])],
  ])("is refused with %s", (_, answer) => expect(photo(answer)).toBeNull());

  it("binds the portrait to the marked person alone in an edit", () => {
    const scene = compile("ideogram", "subject", "scene", caption([rope, person]), {
      reference: true,
      needs: { pov: true },
    });
    expect(scene?.prompt).not.toContain("image 1");
    const edit = json(scene?.referencePrompt).instruction_caption;
    expect(edit.content_change_instructions.map(({ type }: { type: string }) => type)).toEqual([
      "background_variation",
      "perspective_shift",
      "object_add",
      "character_reference:character_modify",
    ]);
    // Nobody is marked: the portrait could land on a thing.
    expect(
      compile("ideogram", "group", "scene", caption([rope, rope]), { reference: true }),
    ).toBeNull();
  });

  it("needs a front and a rear view on a diptych", () => {
    const diptych = (...views: string[]) =>
      compile(
        "ideogram",
        "subject",
        "cover",
        caption(
          views.map((view) => ({ ...person, view })),
          { identity: "Dark hair." },
        ),
        { composition: "diptych" },
      );
    expect(json(diptych("front", "rear")?.prompt).compositional_deconstruction.elements).toEqual([
      { type: "obj", desc: "Left panel, front view. Dark hair. A sailor in blue." },
      { type: "obj", desc: "Right panel, rear view. Dark hair. A sailor in blue." },
    ]);
    expect(diptych("front", "front")).toBeNull();
    expect(diptych("rear")).toBeNull();
  });
});

it("counts a group's people from its source, which only a direction may change", () => {
  const member =
    "<a><background>past</background><appearance>tall</appearance><temperament>calm</temperament></a>";
  // Prose of a saved card, or a source cut at its limit, counts no one.
  expect(coverRequirements("group", `${member}<b>`, false)).toEqual({ directed: false });
  const cover = (directed: boolean, changed: string[]) =>
    compile("ideogram", "group", "cover", caption([person], { changed }), {
      needs: coverRequirements("group", member.repeat(2), directed),
    });
  expect(cover(true, [])).toBeNull();
  expect(cover(false, ["people"])).toBeNull();
  expect(cover(true, ["people"])).not.toBeNull();
});

describe("a scene in every family", () => {
  const POV = "A POV shot, seen through the viewer's own eyes.";
  const prose = ["h3", "general", "moss"] as const;
  const scene = (family: ArtFamily, answer: string | object, needs: PictureRequirements) =>
    compile(family, "subject", "scene", answer, { reference: true, settings: PROFILED, needs });

  it("states the point of view and the realism line once, after a MOSS trigger", () => {
    for (const family of prose) {
      const start = family === "moss" ? TRIGGER : "";
      expect(scene(family, "She waits.", { pov: true })?.prompt).toBe(
        start + withRealism(`${POV} She waits.`),
      );
      expect(scene(family, "A POV snapshot", { pov: true })?.prompt).toBe(
        start + withRealism("A POV snapshot"),
      );
      expect(scene(family, "A selfie.", { photo: true })?.prompt).toBe(
        start + withRealism("A selfie."),
      );
    }
    const summary = json(scene("ideogram", caption([person]), { pov: true })?.prompt);
    expect(summary.high_level_description).toBe(withRealism(`${POV} A sailor at dusk.`));
    // A one-word trigger does not run into the prompt.
    const bare = { settings: { mossTrigger: "snapshot" }, needs: { pov: true } };
    expect(compile("moss", "subject", "scene", "POV shot.", bare)?.prompt).toMatch(/^snapshot POV/);
  });

  it("sends a reference prompt only where the family's graph can bind the card's portrait", () => {
    const bound = ART_FAMILIES.filter((family) => family !== "ideogram").flatMap((family) =>
      (["subject", "group", "scenario"] as const).flatMap((kind) => {
        const sent = compile(family, kind, "scene", "She waits.", { reference: true });
        return sent?.referencePrompt === undefined ? [] : [`${family} ${kind}`];
      }),
    );
    expect(bound).toEqual([
      "moss subject",
      "h3 subject",
      "h3 group",
      "general subject",
      "general group",
    ]);
    expect(compile("h3", "subject", "cover", "She waits.", { reference: true })).toEqual({
      prompt: withRealism("She waits."),
    });
  });

  const views = [
    ...prose.map((family) => [family, "VIEW_ONLY\nA closed blue door."] as const),
    ["moss", { viewOnly: true, summary: "A closed blue door.", items: [] }] as const,
    [
      "ideogram",
      caption([], { viewOnly: true, high_level_description: "A closed blue door." }),
    ] as const,
  ];
  it.each(views)("shows an empty view on %s without the portrait or anatomy", (family, answer) => {
    const sent = scene(family, answer, { pov: true });
    expect(sent?.prompt).toContain(`${POV} A closed blue door.`);
    expect(sent?.prompt).not.toMatch(/VIEW_ONLY|viewOnly|anatomy/);
    expect(sent?.referencePrompt).toBeUndefined();
  });

  const photos = [
    ...prose.map((family) => [family, "NO_PORTRAIT\nA selfie of a man."] as const),
    [
      "ideogram",
      caption([{ type: "obj", desc: "A man." }], {
        noPortrait: true,
        high_level_description: "A selfie of a man.",
      }),
    ] as const,
  ];
  it.each(photos)("keeps the portrait off a photo of someone else on %s", (family, answer) => {
    const sent = scene(family, answer, { photo: true });
    expect(sent?.prompt).toContain(withRealism("A selfie of a man."));
    expect(sent?.prompt).not.toMatch(/NO_PORTRAIT|noPortrait|POV/);
    expect(sent?.referencePrompt).toBeUndefined();
    expect(scene(family, answer, { pov: true })).toBeNull();
  });

  it("refuses a misspelt control word instead of painting it", () => {
    for (const word of ["VIEW-ONLY", "NO PORTRAIT", PHOTO_FALLBACK, "Current moment"])
      expect(scene("general", `${word}\nA door.`, { pov: true })).toBeNull();
    const door = { type: "obj", desc: "A door." };
    expect(scene("ideogram", caption([door], { view_only: true }), { pov: true })).toBeNull();
    expect(scene("ideogram", caption([door], { NoPortrait: true }), { photo: true })).toBeNull();
    const items = [{ caption: "A door." }];
    expect(scene("moss", { view_only: true, summary: "A door.", items }, { pov: true })).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import { coverRequirements } from "./art-source.ts";
import { withRealism } from "./composition.ts";
import { artWorkflowPrompts, MOSS_GROUP_SCENE, SCENE_METAPROMPTS } from "./prompts.ts";

const settings = { mossProfile: "phone", mossTrigger: "capture.\n\n" } as const;
const identity = "Broad shoulders, dark hair, green jumper.";
const summary = "Two views of one cyclist.";
const front = { slot: "left panel", caption: "Hands by her sides." };
const rear = { slot: "right panel", caption: "Facing away." };
const expected = coverRequirements("subject", "", false);
const pair = (raw: unknown, directed = false) =>
  artWorkflowPrompts("moss", "subject", "cover", JSON.stringify(raw), false, "diptych", settings, {
    ...expected,
    directed,
  });
const caption = (elements: unknown[], extra = {}) =>
  JSON.stringify({
    high_level_description: summary,
    style_description: { aesthetics: "candid", lighting: "daylight", photo: "eye level" },
    compositional_deconstruction: { background: "Park.", elements },
    ...extra,
  });
const person = (view: string) => ({ type: "obj", person: true, view, desc: "Relaxed arms." });

describe("shared composition and dispatch", () => {
  it("places the exact trigger once inside a profiled layout and repeats only the common identity", () => {
    const result = pair({ identity, summary, items: [rear, front] });
    expect(JSON.parse(result?.prompt ?? "")).toMatchObject({
      summary: { canvas: "multi_panel", caption: settings.mossTrigger + withRealism(summary) },
      items: [
        { caption: `Left panel, front view. ${identity} ${front.caption}` },
        { caption: `Right panel, rear view. ${identity} ${rear.caption}` },
      ],
    });
    expect(pair({ summary, items: [rear, front] })).toBeNull();
    expect(pair({ identity, summary, items: [front] })).toBeNull();
    expect(pair({ identity, summary, items: [front, front] })).toBeNull();
    expect(pair({ identity: "室".repeat(1200), summary, items: [front, rear] })).toBeNull();
    const changed = {
      summary,
      changed: ["people"],
      items: [{ caption: "Two cyclists side by side." }],
    };
    expect(pair(changed)).toBeNull();
    expect(pair(changed, true)?.prompt).toBe(
      settings.mossTrigger + withRealism(`${summary} Two cyclists side by side.`),
    );
  });

  it("keeps MOSS prose unboxed for contact and binds a single reference only in its edit", () => {
    const group = (items: unknown[]) =>
      artWorkflowPrompts(
        "moss",
        "group",
        "scene",
        JSON.stringify({ summary, items }),
        false,
        "regular",
        settings,
      );
    const left = { caption: "Left holds the handle." };
    const right = { caption: "Right supports the base." };
    expect(group([left, right])?.prompt).toBe(
      settings.mossTrigger + withRealism(`${summary} ${left.caption} ${right.caption}`),
    );
    expect(
      JSON.parse(
        group([
          { ...left, slot: "left" },
          { ...right, slot: "right" },
        ])?.prompt ?? "",
      ).summary,
    ).toEqual({ canvas: "single", caption: settings.mossTrigger + withRealism(summary) });
    expect(MOSS_GROUP_SCENE).toContain("For contact, overlap");
    const prose = `${settings.mossTrigger}Portrait.`;
    expect(
      artWorkflowPrompts("moss", "subject", "cover", prose, false, "regular", settings)?.prompt,
    ).toBe(withRealism(prose));
    const edit = artWorkflowPrompts(
      "moss",
      "subject",
      "scene",
      "A new scene.",
      true,
      "regular",
      settings,
    );
    expect(edit?.prompt).toBe(settings.mossTrigger + withRealism("A new scene."));
    expect(edit?.referencePrompt).toContain("image 1");
    expect(edit?.referencePrompt).not.toContain(settings.mossTrigger);
  });

  it("keeps the identity in both Ideogram descriptions, rejecting duplicate or missing views", () => {
    const plan = (views: string[]) =>
      artWorkflowPrompts(
        "ideogram",
        "subject",
        "cover",
        caption(views.map(person), { identity }),
        false,
        "diptych",
      );
    expect(plan(["front", "front"])).toBeNull();
    expect(plan(["rear"])).toBeNull();
    const result = JSON.parse(plan(["front", "rear"])?.prompt ?? "{}");
    expect(result.compositional_deconstruction.elements).toEqual([
      { type: "obj", desc: `Left panel, front view. ${identity} Relaxed arms.` },
      { type: "obj", desc: `Right panel, rear view. ${identity} Relaxed arms.` },
    ]);
    for (const family of ["ideogram", "moss"] as const) {
      expect(SCENE_METAPROMPTS[family].group).toContain("which hand touches what");
      expect(SCENE_METAPROMPTS[family].group).not.toContain("side by side with space between them");
    }
  });

  it("counts only complete structured groups and permits only explicit direction overrides", () => {
    const member =
      "<a><background>past</background><appearance>tall</appearance><temperament>calm</temperament></a>";
    for (const source of [
      "<description><appearance>one</appearance></description>",
      `${member}<b>`,
      member.repeat(1000),
    ]) {
      expect(coverRequirements("group", source, false).people).toBeUndefined();
    }
    const req = coverRequirements("group", member.repeat(2), true);
    expect(req.people).toBe(2);
    const one = [{ type: "obj", person: true, desc: "One sailor." }];
    const render = (changed: string[]) =>
      artWorkflowPrompts(
        "ideogram",
        "group",
        "cover",
        caption(one, { changed }),
        false,
        "regular",
        {},
        req,
      );
    expect(render([])).toBeNull();
    expect(render(["views"])).toBeNull();
    expect(render(["people"])).not.toBeNull();
  });

  it("preserves exact poster lettering and counts even when the owner directs a different look", () => {
    const req = coverRequirements("scenario", "<Title>\nL’été à la mer\n</Title>", true);
    const people = ["left", "centre", "right"].map((slot) => ({ slot, caption: "A sailor." }));
    const poster = (text?: string) =>
      artWorkflowPrompts(
        "moss",
        "scenario",
        "cover",
        JSON.stringify({
          summary,
          items: [...people, ...(text ? [{ text, caption: "Blue serif", slot: "top" }] : [])],
        }),
        false,
        "regular",
        settings,
        req,
      );
    expect(poster()).toBeNull();
    expect(poster("L’été à la mer!")).toBeNull();
    expect(JSON.parse(poster("L’été à\nla mer")?.prompt ?? "").summary.canvas).toBe("single");
    const entries = people.map(({ caption }) => ({ type: "obj", person: true, desc: caption }));
    const ideogram = (text: string) =>
      artWorkflowPrompts(
        "ideogram",
        "scenario",
        "cover",
        caption([...entries, { type: "text", text, desc: "Blue serif" }]),
        false,
        "regular",
        {},
        req,
      );
    expect(ideogram("L’été à\nla mer")).not.toBeNull();
    expect(ideogram("A different title")).toBeNull();
  });
});

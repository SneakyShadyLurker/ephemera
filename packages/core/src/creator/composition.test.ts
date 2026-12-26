import { describe, expect, it } from "vitest";
import { coverRequirements } from "./art-source.ts";
import { withRealism } from "./composition.ts";
import { artWorkflowPrompts, SCENE_METAPROMPTS } from "./prompts.ts";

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

  it("keeps MOSS prose unboxed for people without a side and binds a single reference only in its edit", () => {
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

  it("gives the viewer's hand an object region of its own beside the person, and both to the edit as prose", () => {
    const run = (
      items: unknown[],
      kind: "subject" | "group" = "subject",
      pov = true,
      contact = false,
    ) =>
      artWorkflowPrompts(
        "moss",
        kind,
        "scene",
        JSON.stringify({ summary: "A POV snapshot of her.", contact, items }),
        true,
        "regular",
        settings,
        { pov },
      );
    const her = { slot: "centre", framing: "waist", depth: "near", caption: "She smiles." };
    const hand = {
      viewer: true,
      slot: "right",
      reach: "middle",
      caption: "The viewer's own hand.",
    };
    const placed = run([hand, her]);
    const scene = JSON.parse(placed?.prompt ?? "{}");
    expect(scene.summary).toEqual({
      canvas: "single",
      caption: settings.mossTrigger + withRealism("A POV snapshot of her."),
    });
    expect(
      scene.items.map((e: { label: string; caption: string }) => [e.label, e.caption]),
    ).toEqual([
      ["character", "She smiles."],
      ["object", "The viewer's own hand."],
    ]);
    expect(placed?.prompt).not.toMatch(/"(viewer|slot|reach|framing|depth|contact)"/);
    // The reference graph takes words, never boxes.
    expect(placed?.referencePrompt).toContain(
      withRealism("A POV snapshot of her. She smiles. The viewer's own hand."),
    );
    expect(placed?.referencePrompt).not.toContain("bbox");
    // Nothing to set apart, no side, or an unknown word: prose.
    const alone = settings.mossTrigger + withRealism("A POV snapshot of her. She smiles.");
    expect(run([her])?.prompt).toBe(alone);
    expect(run([{ ...her, slot: "somewhere" }])?.prompt).toBe(alone);
    expect(run([{ caption: "She smiles." }, hand])?.prompt).not.toContain("bbox");
    // A writer that answers in prose still gets a picture of one person, never of a group.
    const paragraph = (kind: "subject" | "scenario" | "group") =>
      artWorkflowPrompts(
        "moss",
        kind,
        "scene",
        "She waits.",
        kind === "subject",
        "regular",
        settings,
        { pov: true },
      );
    const opened = withRealism("A POV shot, seen through the viewer's own eyes. She waits.");
    expect(paragraph("scenario")?.prompt).toBe(settings.mossTrigger + opened);
    expect(paragraph("subject")?.referencePrompt).toContain(opened);
    expect(paragraph("group")).toBeNull();
    // People apart are boxed; people who touch stay in words, the viewer's hand with them.
    const pair = [{ ...her, slot: "left" }, { ...her, slot: "right" }, hand];
    expect(run(pair, "group")?.prompt).toContain("bbox");
    expect(run(pair, "group", true, true)?.prompt).toBe(
      settings.mossTrigger +
        withRealism("A POV snapshot of her. She smiles. She smiles. The viewer's own hand."),
    );
    // The viewer is no second person, takes up to three visible foreground parts (e.g. two hands and cock), and is in no photo.
    const cock = {
      viewer: true,
      slot: "centre",
      reach: "low",
      caption: "The viewer's bare erect cock.",
    };
    const threeParts = run([her, hand, { ...hand, slot: "left" }, cock]);
    expect(JSON.parse(threeParts?.prompt ?? "{}").items).toHaveLength(4);
    expect(run([her, her])).toBeNull();
    expect(run([hand])).toBeNull();
    expect(run([her, hand, hand, hand, hand])).toBeNull();
    expect(run([her, her, hand], "group", false)).toBeNull();
    expect(run([{ ...her, bbox: [0, 0, 1, 1] }])).toBeNull();
  });

  it("keeps the card portrait off photos without card subjects and supports multi-person photos with {{user}}", () => {
    const run = (
      family: "moss" | "ideogram" | "h3" | "general",
      raw: string,
      kind: "subject" | "group" = "subject",
      req = { photo: true },
    ) => artWorkflowPrompts(family, kind, "scene", raw, true, "regular", settings, req);

    // Plain-text NO_PORTRAIT omits referencePrompt, preserves realism, and adds no POV.
    for (const family of ["h3", "general", "moss"] as const) {
      const res = run(family, "NO_PORTRAIT\nA mirror selfie of a man.");
      expect(res?.prompt).toContain("A mirror selfie of a man.");
      expect(res?.prompt).toContain("Highly realistic anatomy");
      expect(res?.prompt).not.toMatch(/\bPOV\b|NO_PORTRAIT/);
      expect(res?.referencePrompt).toBeUndefined();
      // Rejected on POV scenes or malformed variants.
      expect(
        run(family, "NO_PORTRAIT\nA mirror selfie.", "subject", { pov: true } as never),
      ).toBeNull();
      expect(run(family, "NO-PORTRAIT\nA mirror selfie.")).toBeNull();
      expect(run(family, "NO_PORTRAIT:\nA mirror selfie.")).toBeNull();
    }

    // Profiled MOSS group photo accepts noPortrait JSON (with people or subjectless) without referencePrompt.
    const mossUserOnly = run(
      "moss",
      JSON.stringify({
        noPortrait: true,
        summary: "A mirror selfie of a man.",
        items: [{ slot: "centre", caption: "A tall man in a bathroom mirror." }],
      }),
      "group",
    );
    expect(mossUserOnly?.prompt).toContain("A mirror selfie of a man.");
    expect(mossUserOnly?.prompt).toContain("Highly realistic anatomy");
    expect(mossUserOnly?.referencePrompt).toBeUndefined();

    const mossEmpty = run(
      "moss",
      JSON.stringify({ noPortrait: true, summary: "A quiet beach at dusk.", items: [] }),
      "group",
    );
    expect(mossEmpty?.prompt).toBe(`${settings.mossTrigger}A quiet beach at dusk.`);
    expect(mossEmpty?.referencePrompt).toBeUndefined();
    expect(
      run(
        "moss",
        JSON.stringify({ NoPortrait: true, summary: "A man.", items: [{ caption: "A man." }] }),
        "group",
      ),
    ).toBeNull();

    // Ideogram noPortrait omits referencePrompt; couple photo binds reference ONLY to card subject.
    const ideoUserOnly = run(
      "ideogram",
      caption([{ type: "obj", desc: "A tall man taking a mirror selfie." }], { noPortrait: true }),
    );
    expect(ideoUserOnly?.prompt).toContain("Highly realistic anatomy");
    expect(ideoUserOnly?.prompt).not.toContain("noPortrait");
    expect(ideoUserOnly?.referencePrompt).toBeUndefined();
    expect(
      run("ideogram", caption([{ type: "obj", desc: "A man." }], { NoPortrait: true })),
    ).toBeNull();

    const ideoCouple = run(
      "ideogram",
      caption([
        { type: "obj", person: true, desc: "The card subject smiling on the left." },
        { type: "obj", desc: "A tall man on the right holding the phone." },
      ]),
    );
    expect(ideoCouple?.prompt).toContain("A tall man on the right");
    const edit = JSON.parse(ideoCouple?.referencePrompt ?? "{}").instruction_caption;
    expect(edit.content_change_instructions.map((e: { type: string }) => e.type)).toEqual([
      "background_variation",
      "character_reference:character_modify",
      "object_add",
    ]);
  });

  it("states the POV keyword once in every family's scene prompt, after a MOSS trigger", () => {
    const opening = "A POV shot, seen through the viewer's own eyes. ";
    const scene = (
      family: "moss" | "h3" | "general",
      kind: "subject" | "group",
      raw: string,
      pov = true,
    ) => artWorkflowPrompts(family, kind, "scene", raw, true, "regular", settings, { pov })?.prompt;
    for (const family of ["h3", "general"] as const) {
      expect(scene(family, "subject", "She waits.")).toBe(withRealism(`${opening}She waits.`));
      expect(scene(family, "subject", "A POV snapshot.")).toBe(withRealism("A POV snapshot."));
      expect(scene(family, "subject", "A selfie.", false)).toBe(withRealism("A selfie."));
    }
    // A photo of one person stays prose on a profiled MOSS graph; the moment answers in JSON.
    expect(scene("moss", "subject", "A selfie.", false)).toBe(
      settings.mossTrigger + withRealism("A selfie."),
    );
    for (const kind of ["subject", "group"] as const)
      expect(
        scene("moss", kind, JSON.stringify({ summary, items: [{ caption: "She waits." }] })),
      ).toBe(settings.mossTrigger + withRealism(`${opening}${summary} She waits.`));
  });

  it("separates a leading POV from a bare MOSS trigger in prose and layout captions", () => {
    const run = (raw: string, profile = true) =>
      artWorkflowPrompts(
        "moss",
        "subject",
        "scene",
        raw,
        true,
        "regular",
        { ...(profile ? settings : {}), mossTrigger: "snapshot" },
        { pov: true },
      );
    const opening = "POV shot of a sailor.";
    for (const profile of [false, true]) {
      const result = run(opening, profile);
      expect(result?.prompt).toBe(`snapshot ${withRealism(opening)}`);
      expect(result?.referencePrompt).toContain(opening);
      expect(run("A candid amateur POV snapshot.", profile)?.prompt).toMatch(
        /^snapshot A candid amateur POV/,
      );
      expect(run("A sailor.", profile)?.prompt).toMatch(/^snapshot A POV shot/);
    }
    const items = [
      { slot: "centre", caption: "A sailor." },
      { viewer: true, caption: "My hand." },
    ];
    const boxed = run(JSON.stringify({ summary: opening, items }));
    expect(JSON.parse(boxed?.prompt ?? "{}").summary.caption).toBe(
      `snapshot ${withRealism(opening)}`,
    );
  });

  it("keeps an obstructed view on the text graph only, without relaxing ordinary head counts", () => {
    const run = (family: "moss" | "ideogram" | "h3" | "general", raw: string) =>
      artWorkflowPrompts(family, "subject", "scene", raw, true, "regular", settings, { pov: true });
    const view = "A closed blue door.";
    const door = { type: "obj", desc: view };
    const plan = { viewOnly: true, high_level_description: view };
    const layout = { viewOnly: true, summary: view, items: [] };
    for (const result of [
      run("moss", JSON.stringify(layout)),
      run("ideogram", caption([door], plan)),
      run("ideogram", caption([], plan)),
      run("h3", `VIEW_ONLY\n${view}`),
      run("general", `VIEW_ONLY\n${view}`),
    ]) {
      expect(result?.prompt).toContain(view);
      expect(result?.prompt).toMatch(/\bPOV\b/);
      expect(result?.prompt).not.toMatch(/VIEW_ONLY|viewOnly|anatomy/);
      expect(result?.referencePrompt).toBeUndefined();
    }
    expect(
      run("moss", JSON.stringify({ ...layout, items: [{ caption: "A sailor." }] })),
    ).toBeNull();
    expect(run("moss", JSON.stringify({ summary: view, items: [] }))).toBeNull();
    expect(run("ideogram", caption([{ ...door, person: true }], plan))).toBeNull();
    for (const key of ["ViewOnly", "view_only", "view-only", "view only"]) {
      expect(run("ideogram", caption([door], { [key]: true }))).toBeNull();
      expect(
        run("moss", JSON.stringify({ [key]: true, summary: view, items: [{ caption: view }] })),
      ).toBeNull();
    }
    expect(run("ideogram", caption([]))).toBeNull();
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

import { describe, expect, it } from "vitest";
import { withRealism } from "./composition.ts";
import type { BoxedCover } from "./layout.ts";
import { mossFormat, mossPrompts } from "./moss.ts";

const SIZE = { width: 1024, height: 1536 } as const;

const SUMMARY = "A street photograph of three colleagues outside an office at dusk.";
const LEFT = "A woman in her thirties in a blue coat, standing with her arms folded.";
const CENTRE = "A man in his forties in a grey suit, holding a folded newspaper.";
const RIGHT = "A woman in her fifties in a green raincoat, leaning on an umbrella.";

const answer = (summary: string, items: readonly Record<string, string>[]) =>
  JSON.stringify({ summary, items });

const trio = [
  { slot: "right", caption: RIGHT },
  { slot: "left", caption: LEFT },
  { slot: "centre", caption: CENTRE },
];

const TRIO_PROMPT = `{"summary":{"caption":"${withRealism(SUMMARY)}"},"items":[{"label":"character","caption":"${LEFT}","bbox":[-707,-472,707,-184]},{"label":"character","caption":"${CENTRE}","bbox":[-707,-144,707,144]},{"label":"character","caption":"${RIGHT}","bbox":[-707,184,707,472]}],"bbox_coord_space":"abs_centralized","bbox_format":"yxyx"}`;

function permutations<T>(list: readonly T[]): T[][] {
  if (list.length <= 1) return [[...list]];
  return list.flatMap((head, index) =>
    permutations([...list.slice(0, index), ...list.slice(index + 1)]).map((rest) => [
      head,
      ...rest,
    ]),
  );
}

describe("MOSS Image layout prompts", () => {
  it("compiles a group left to right whatever order the writer gave", () => {
    expect(mossPrompts(answer(SUMMARY, trio), "group", SIZE)).toEqual({ prompt: TRIO_PROMPT });
    const orders = permutations(trio);
    expect(orders).toHaveLength(6);
    for (const order of orders) {
      expect(mossPrompts(answer(SUMMARY, order), "group", SIZE)?.prompt).toBe(TRIO_PROMPT);
    }
  });

  it("compiles a diptych's two panels", () => {
    const front = "A woman in her thirties in a blue coat, facing the camera with a calm smile.";
    const back = "The same woman seen from behind, her dark hair tied low over the coat collar.";
    const summary = "A two-panel studio photograph of one woman, front and back.";
    const raw = answer(summary, [
      { slot: "right panel", caption: back },
      { slot: "left panel", caption: front },
    ]);
    expect(mossPrompts(raw, "diptych", SIZE)?.prompt).toBe(
      `{"summary":{"caption":"${withRealism(summary)}"},"items":[{"label":"character","caption":"${front}","bbox":[-707,-472,707,-20]},{"label":"character","caption":"${back}","bbox":[-707,20,707,472]}],"bbox_coord_space":"abs_centralized","bbox_format":"yxyx"}`,
    );
  });

  it("compiles a poster's person and title, keeping the title's line break", () => {
    const summary = "A film poster photograph of one traveller on a frozen road at night.";
    const lettering = "Tall white serif capitals in a heavy weight, large across the top.";
    const raw = answer(summary, [
      { slot: "centre", caption: LEFT },
      { slot: "top", text: "The Long Night\nCrossing North", caption: lettering },
    ]);
    expect(mossPrompts(raw, "poster", SIZE)?.prompt).toBe(
      `{"summary":{"caption":"${withRealism(summary)}"},"items":[{"label":"character","caption":"${LEFT}","bbox":[-492,-256,707,256]},{"label":"text","caption":"${lettering}","text":"The Long Night\\nCrossing North","bbox":[-722,-451,-522,451]}],"bbox_coord_space":"abs_centralized","bbox_format":"yxyx"}`,
    );
  });

  it("keeps a crowded poster's people in the summary", () => {
    const summary = "A film poster photograph of four friends on a pier.";
    const crowd = [
      "A woman in her twenties in a yellow jacket.",
      "A man in his thirties in a denim shirt.",
      "A woman in her forties in a striped sweater.",
      "A man in his fifties in a brown cap.",
    ];
    const people = crowd.map((caption) => ({ caption }));
    const joined = withRealism(`${summary} ${crowd.join(" ")}`);
    const lettering = "Bold red sans-serif letters, medium size, along the bottom.";
    const titled = mossPrompts(
      answer(summary, [...people, { slot: "bottom", text: "Pier", caption: lettering }]),
      "poster",
      SIZE,
    );
    expect(titled?.prompt).toBe(
      `{"summary":{"caption":"${joined}"},"items":[{"label":"text","caption":"${lettering}","text":"Pier","bbox":[522,-451,722,451]}],"bbox_coord_space":"abs_centralized","bbox_format":"yxyx"}`,
    );
    const untitled = mossPrompts(answer(summary, people), "poster", SIZE);
    expect(untitled).toEqual({ prompt: joined });
    expect(() => JSON.parse(untitled?.prompt ?? "")).toThrow();
  });

  it("renders a head count or a framing the owner's direction asks for, boxed where a slot fits", () => {
    // One person on a group cover stands in the centre.
    expect(
      mossPrompts(answer(SUMMARY, [{ slot: "centre", caption: LEFT }]), "group", SIZE)?.prompt,
    ).toBe(
      `{"summary":{"caption":"${withRealism(SUMMARY)}"},"items":[{"label":"character","caption":"${LEFT}","bbox":[-707,-256,707,256]}],"bbox_coord_space":"abs_centralized","bbox_format":"yxyx"}`,
    );
    // More people than a group has slots, or a diptych reframed, is plain text with everyone in it.
    const four = [LEFT, CENTRE, RIGHT, "A man in his fifties in a brown cap."];
    const crowd = four.map((caption) => ({ caption }));
    const joined = withRealism(`${SUMMARY} ${four.join(" ")}`);
    expect(mossPrompts(answer(SUMMARY, crowd), "group", SIZE)).toEqual({ prompt: joined });
    expect(mossPrompts(answer(SUMMARY, crowd), "diptych", SIZE)).toEqual({ prompt: joined });
    expect(mossPrompts(answer(SUMMARY, [{ caption: LEFT }]), "diptych", SIZE)).toEqual({
      prompt: withRealism(`${SUMMARY} ${LEFT}`),
    });
  });

  it("passes the title text through untrimmed and trims summary and captions", () => {
    const raw = answer(`  ${SUMMARY}  `, [
      { slot: "centre", caption: `  ${LEFT}\n` },
      { slot: "top", text: "  Dawn  ", caption: " Thin black script, small. " },
    ]);
    const parsed: unknown = JSON.parse(mossPrompts(raw, "poster", SIZE)?.prompt ?? "");
    expect(parsed).toMatchObject({
      summary: { caption: withRealism(SUMMARY) },
      items: [
        { label: "character", caption: LEFT },
        { label: "text", caption: "Thin black script, small.", text: "  Dawn  " },
      ],
    });
  });

  it("accepts a code fence and a missing final brace alike", () => {
    const raw = answer(SUMMARY, trio);
    expect(mossPrompts(`\`\`\`json\n${raw}\n\`\`\``, "group", SIZE)?.prompt).toBe(TRIO_PROMPT);
    expect(mossPrompts(raw.slice(0, -1), "group", SIZE)?.prompt).toBe(TRIO_PROMPT);
  });

  it("reads past a stray key the writer adds, which never reaches the prompt", () => {
    const [first, ...rest] = trio;
    const raw = JSON.stringify({
      summary: SUMMARY,
      note: "",
      items: [{ ...first, slot_note: "", label: "object" }, ...rest],
    });
    expect(mossPrompts(raw, "group", SIZE)?.prompt).toBe(TRIO_PROMPT);
  });

  it("rejects malformed answers and broken slot rules", () => {
    const pair = [
      { slot: "left", caption: LEFT },
      { slot: "right", caption: RIGHT },
    ];
    const title = { slot: "top", text: "Pier", caption: "Bold red sans-serif letters." };
    const four = [LEFT, CENTRE, RIGHT, "A man in his fifties in a brown cap."].map((caption) => ({
      caption,
    }));
    const cases: readonly [string, BoxedCover][] = [
      ["a woman in a blue coat", "group"],
      [JSON.stringify({ items: pair }), "group"],
      [answer("", pair), "group"],
      [answer("   ", pair), "group"],
      [answer(SUMMARY, [{ slot: "left", caption: "" }, pair[1] ?? {}]), "group"],
      [
        answer(SUMMARY, [
          { slot: "centre", caption: LEFT },
          { ...title, text: "  " },
        ]),
        "poster",
      ],
      [answer(SUMMARY, []), "group"],
      [JSON.stringify({ summary: SUMMARY, items: pair, bbox: [0, 0, 1, 1] }), "group"],
      [answer(SUMMARY, [{ ...pair[0], bbox: "[0,0,10,10]" }, pair[1] ?? {}]), "group"],
      [answer(SUMMARY, [{ caption: LEFT }, pair[1] ?? {}]), "group"],
      [answer(SUMMARY, [pair[0] ?? {}, { slot: "left", caption: RIGHT }]), "group"],
      [answer(SUMMARY, [{ slot: "left panel", caption: LEFT }, pair[1] ?? {}]), "group"],
      [answer(SUMMARY, [...pair, title]), "group"],
      [
        answer(SUMMARY, [
          { slot: "left panel", caption: LEFT },
          { slot: "right panel", caption: RIGHT },
          title,
        ]),
        "diptych",
      ],
      [
        answer(SUMMARY, [
          { slot: "centre", caption: LEFT },
          { ...title, slot: "" },
        ]),
        "poster",
      ],
      [
        answer(SUMMARY, [
          { slot: "centre", caption: LEFT },
          { text: "Pier", caption: "Bold red letters." },
        ]),
        "poster",
      ],
      [
        answer(SUMMARY, [
          { slot: "centre", caption: LEFT },
          { ...title, slot: "left" },
        ]),
        "poster",
      ],
      [
        answer(SUMMARY, [{ slot: "centre", caption: LEFT }, title, { ...title, slot: "bottom" }]),
        "poster",
      ],
      [answer(SUMMARY, [title]), "poster"],
      [answer(SUMMARY, [{ ...four[0], slot: "left" }, ...four.slice(1)]), "poster"],
      [
        answer(
          SUMMARY,
          four.map((entry, index) => ({
            ...entry,
            slot: ["left", "centre", "right", "top"][index] ?? "",
          })),
        ),
        "group",
      ],
    ];
    for (const [raw, cover] of cases) {
      expect(mossPrompts(raw, cover, SIZE), raw).toBeNull();
    }
  });
});

describe("MOSS Image answer format", () => {
  const LAST = "A slot is always one of these words, and the app places it in the frame.";
  const expected: Readonly<Record<BoxedCover, readonly string[]>> = {
    group: [
      '{"summary":"...","items":[{"slot":"...","caption":"..."}]}',
      '- With up to three people, give each person\'s entry "slot", the side step 1 anchors her on: "centre" for one person, "left" and "right" for two, "left", "centre" and "right" for three, each used once. With more than three people no entry has a slot.',
      "- items holds one entry for each person, in the order step 1 gives them. Each caption describes that person in full sentences",
    ],
    diptych: [
      '{"summary":"...","identity":"...","items":[{"slot":"...","caption":"..."}]}',
      '- Give each entry "slot": "left panel" for the view facing the camera and "right panel" for the view from behind. Where the owner\'s direction asks for more people or another framing than these two panels, no entry has a slot.',
      "- items holds two entries for the one subject, one for each panel, in the order step 1 gives them. Each caption describes her as that panel shows her in full sentences",
    ],
    poster: [
      '{"summary":"...","items":[{"slot":"...","caption":"..."},{"slot":"...","text":"...","caption":"..."}]}',
      '- With up to three subjects, give each person\'s entry "slot", the side step 1 anchors her on: "centre" for one subject, "left" and "right" for two, "left", "centre" and "right" for three, each used once. With more than three subjects no person\'s entry has a slot.',
      "- items holds one entry for each person, in the order step 1 gives them. Each caption describes that person in full sentences",
    ],
  };

  it("asks each cover for its own slots and the poster alone for a title", () => {
    for (const cover of ["group", "diptych", "poster"] as const) {
      const format = mossFormat(cover);
      expect(
        format.startsWith(
          "Return only one JSON object, with exactly these keys in this order and without Markdown:\n",
        ),
      ).toBe(true);
      for (const part of expected[cover]) expect(format).toContain(part);
      expect(format.endsWith(`\n${LAST}`)).toBe(true);
      const poster = cover === "poster";
      expect(
        format.includes('- Only when there is a Title, add one final entry with "text".'),
      ).toBe(poster);
      expect(format.includes("\\n")).toBe(poster);
      expect(format).not.toContain("bbox");
      expect(format).not.toMatch(/\[\s*-?\d+\s*,/);
    }
  });
});

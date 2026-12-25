import { describe, expect, it } from "vitest";
import { readMemoryCastLine } from "../memory/cast.ts";
import { castSheetEntrySchema } from "./register.ts";
import { upgradeCastDetails, upgradeCastEntries, upgradeCastLine } from "./upgrade.ts";

/** Every word but the "and" that joins two parts, which a cut between them leaves out. */
const words = (text: string): string[] =>
  (text.match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => word !== "and").toSorted();

describe("the body's one text as a field per part", () => {
  it("cuts the instructed form at its parts, a detail staying with the part before it", () => {
    expect(
      upgradeCastDetails({
        intimate:
          "EU 75D, full and teardrop-shaped, pale pink puffy nipples; plump outer lips, small and tucked in, a trimmed copper strip; round heavy ass, faint stretch marks at the hips",
      }),
    ).toEqual({
      breasts: "EU 75D, full and teardrop-shaped, pale pink puffy nipples",
      genitals: "plump outer lips, small and tucked in, a trimmed copper strip",
      ass: "round heavy ass, faint stretch marks at the hips",
    });
  });

  it("cuts prose where an and leads on to another part, so one can change without the other", () => {
    expect(upgradeCastDetails({ intimate: "75C breasts and a round ass" })).toEqual({
      breasts: "75C breasts",
      ass: "a round ass",
    });
    expect(
      upgradeCastDetails({ intimate: "soft breasts with pale nipples and a trimmed bush" }),
    ).toEqual({ breasts: "soft breasts with pale nipples", genitals: "a trimmed bush" });
  });

  it("keeps the words that lead to a part with that part, in a sheet and in a saved line", () => {
    for (const [intimate, parts] of [
      [
        "full breasts and a small and round ass",
        { breasts: "full breasts", ass: "a small and round ass" },
      ],
      [
        "full breasts and a small, round ass",
        { breasts: "full breasts", ass: "a small, round ass" },
      ],
      [
        "full breasts, a little uneven, and a scar, shaved pussy",
        { breasts: "full breasts, a little uneven, and a scar", genitals: "shaved pussy" },
      ],
      ["round ass, a small mole", { ass: "round ass, a small mole" }],
    ] as const) {
      const person = { name: "Ilse Brandt", gender: "female", intimate };
      expect(JSON.parse(upgradeCastLine(JSON.stringify(person)))).toEqual({
        name: "Ilse Brandt",
        gender: "female",
        ...parts,
      });
      expect(upgradeCastEntries([{ anchor: person }])).toEqual([
        {
          anchor: {
            name: "Ilse Brandt",
            gender: "female",
            ...{ breasts: "", genitals: "", ass: "", fetishes: "", taboos: "" },
            ...parts,
          },
        },
      ]);
    }
  });

  it("keeps a man's, a text in another language and one that names no part", () => {
    expect(upgradeCastDetails({ intimate: "thick cock, heavy balls" })).toEqual({
      genitals: "thick cock, heavy balls",
    });
    expect(upgradeCastDetails({ intimate: "volle Brüste, rasiert" })).toEqual({
      genitals: "volle Brüste, rasiert",
    });
    expect(upgradeCastDetails({ intimate: "" })).toEqual({});
  });

  it("parts fetishes from taboos in either order, and leaves a text without labels", () => {
    const halves = { fetishes: "praise, being watched", taboos: "pain" };
    expect(
      upgradeCastDetails({ fetishes: "fetishes: praise, being watched; taboos: pain" }),
    ).toEqual(halves);
    expect(
      upgradeCastDetails({ fetishes: "Taboos: pain. Fetishes: praise, being watched" }),
    ).toEqual({ ...halves, taboos: "pain." });
    // A value may be a label's own word.
    expect(upgradeCastDetails({ fetishes: "fetishes:taboo" })).toEqual({ fetishes: "taboo" });
    const plain = { fetishes: "praise" };
    expect(upgradeCastDetails(plain)).toBe(plain);
  });

  it("loses no word and lengthens no part, whatever the text", () => {
    const vocabulary =
      "full breasts|75D|nipples|soft|round|plump lips|clit|trimmed|ass|heavy|bei Kerzenlicht|1.5|scar|cock|pale|areolae|not stated|unknown".split(
        "|",
      );
    const marks = [", ", "; ", ". ", ",", ";", " ", " and "];
    // A fixed linear congruential sequence: the same thousand texts on every run.
    let seed = 7;
    const next = (count: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * count);
    };
    for (let run = 0; run < 1_000; run++) {
      let intimate = "";
      for (let at = next(14); at >= 0; at--)
        intimate += `${vocabulary[next(vocabulary.length)]}${marks[next(marks.length)]}`;
      const parts = Object.values(upgradeCastDetails({ intimate })) as string[];
      expect(words(parts.join(" ")), intimate).toEqual(words(intimate));
      for (const part of parts) expect(part.length).toBeLessThanOrEqual(intimate.length);
    }
  });
});

describe("saved lines and sheets", () => {
  it("rewrites a person's line into one that still reads, and leaves any other as written", () => {
    const line = JSON.stringify({
      name: "Ilse Brandt",
      gender: "female",
      hair: "black bob",
      intimate: "70B breasts, small; shaved pussy",
      fetishes: "fetishes: unknown; taboos: none",
    });
    expect(readMemoryCastLine(line)).toBeNull();
    // Filler stays in saved text: the owner may have written it. It counts for nothing in a chat.
    expect(readMemoryCastLine(upgradeCastLine(line))).toEqual({
      name: "Ilse Brandt",
      gender: "female",
      hair: "black bob",
      breasts: "70B breasts, small",
      genitals: "shaved pussy",
      fetishes: "unknown",
      taboos: "none",
    });
    const own = {
      name: "Ilse",
      gender: "female",
      breasts: "scar on the left",
      intimate: "75C breasts",
    };
    for (const other of [
      "Ilse, black bob",
      '{"name":',
      "[1]",
      '{"name":"Ilse","gender":"female"}',
      // Written by hand, with keys no person had: theirs to keep, byte for byte.
      JSON.stringify(own),
      '{ "intimate": "75C breasts; round ass" }',
    ])
      expect(upgradeCastLine(other)).toBe(other);
  });

  it("gives a stored sheet's people whole anchors, with what the player knows beside them", () => {
    const old = {
      id: "00000000-0000-4000-8000-000000000001",
      role: "principal",
      aka: [],
      met: true,
      anchor: {
        name: "Mara Battin",
        gender: "female",
        ...Object.fromEntries(
          [
            ...["age", "ethnicity", "skin", "face", "experience", "relationship", "height"],
            ...["weight", "build", "hair", "eyes", "personality"],
          ].map((key) => [key, `her ${key}`]),
        ),
        intimate: "75C breasts; round ass",
        fetishes: "praise",
      },
      known: { hair: "her hair", intimate: "75C breasts; round ass" },
    };
    const [entry] = upgradeCastEntries([old]) as unknown[];
    const read = castSheetEntrySchema.parse(entry);
    expect(read.anchor).toMatchObject({
      breasts: "75C breasts",
      genitals: "",
      ass: "round ass",
      fetishes: "praise",
      taboos: "",
    });
    expect(read.known).toEqual({ hair: "her hair", breasts: "75C breasts", ass: "round ass" });
    expect(upgradeCastEntries([entry])).toEqual([entry]);
  });
});

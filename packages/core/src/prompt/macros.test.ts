import { describe, expect, it } from "vitest";
import { CPU_BOUND_TEST_TIMEOUT_MS, cpuMs } from "../../test-fixtures/cpu.ts";
import { normalizeMacroAliases } from "../imports/aliases.ts";
import {
  cloneMacroState,
  emptyMacroState,
  MACRO_STATE_LIMITS,
  macroStateSchema,
} from "./macro-state.ts";
import {
  humanizeIdleDuration,
  isTimeZone,
  type MacroContext,
  MacroLimitError,
  replayableRandom,
  substituteMacros,
} from "./macros.ts";

/** 21:42 on a Tuesday in Berlin. */
const context: MacroContext = {
  char: "Mara",
  user: "Aria",
  description: "A captain.",
  persona: "A clerk.",
  clock: { now: Date.UTC(2026, 8, 29, 19, 42), timeZone: "Europe/Berlin" },
  pickSeed: 0,
  random: () => 0.5,
};
const run = (text: string, overrides: Partial<MacroContext> = {}) =>
  substituteMacros(text, { ...context, ...overrides });

describe("each macro", () => {
  it.each<[string, string, Partial<MacroContext>?]>([
    ["{{char}} and {{USER}}; {{ description }}", "Mara and Aria; A captain."],
    ["{{unknown}} {{}} }} {{char", "{{unknown}} {{}} }} {{char"],
    ["\\{\\{char\\}\\} {{char}}", "{{char}} Mara"],
    ["{{char}}", "{{user}}", { char: "{{user}}" }],
    // Fields the card no longer has.
    ["a{{original}}b{{ Personality }}c{{scenario}}d", "abcd"],
    [
      "{{lastMessage}}/{{model}}/{{isMobile}}/{{summary}}",
      "Hi./m/false/",
      { lastMessage: "Hi.", model: "m" },
    ],
    [
      "{{firstMessage}}/{{firstMessage::1}}",
      "One/Two",
      { firstMessage: "One", alternateGreetings: ["Two"] },
    ],
    // Dates and times in the clock's zone.
    ["{{time}}, {{date}}", "9:42 PM, September 29, 2026"],
    ["{{weekday}} {{isodate}} {{isotime}}", "Tuesday 2026-09-29 21:42"],
    ["{{datetimeformat::DD.MM.YYYY [at] HH:mm}}", "29.09.2026 at 21:42"],
    ["{{time::UTC+2}} {{time::UTC-5}}", "9:42 PM 2:42 PM"],
    ["{{timeDiff::2026-10-25T01:30:00::2026-10-25T03:30:00}}", "3 hours ago"],
    ["{{timeDiff::soon::2026-09-30T12:00:00Z}}", "Invalid date"],
    // Chance.
    ["{{random:red,green,blue}} {{random::a, b::c}}", "green c"],
    ["{{random:one\\, two}}", "one, two"],
    ["{{roll:2d6+3}} {{roll:20}} {{roll::d20-1}}", "11 11 10"],
    ["{{roll:101d6}} {{roll:banana}}", "{{roll:101d6}} {{roll:banana}}"],
    // Text.
    ["a{{// a {{char}} note}}b\n\n{{trim}}\n\nc{{newline::2}}d{{space}}e", "abc\n\nd e"],
    ["{{reverse {{char}}}}", "araM"],
    // Variables, local and global.
    ["{{setvar::n::2}}{{setglobalvar::n::10}}{{incvar n}}/{{decglobalvar n}}", "3/9"],
    ["{{setvar::a::1}}{{addvar::a::5}}{{getvar::a}}{{addvar::a::!}}/{{getvar::a}}", "6/6!"],
    ["{{setvar::a::1}}{{hasvar::a}}{{deletevar::a}}/{{hasvar::a}}/{{getvar::a}}", "true/false/"],
    [
      "{{setvar {{user}}-mood}}\n  Calm.\n    Very.\n{{/setvar}}[{{getvar Aria-mood}}]",
      "[Calm.\n  Very.]",
    ],
    ["{{.n = 2}}{{.n++}}/{{.n += 3}}{{.n}}/{{.n > 5}}/{{$g ||= G}}/{{.gone ?? x}}", "3/6/true/G/x"],
    ["{{.n = 1}}{{.n || {{incvar::ran}}}}/{{hasvar::ran}}", "1/false"],
    [
      "{{setvarkey::o::port::north}}{{setvarindex::l::1::b}}{{getvarkey::o::port}} {{getvar::l}}",
      'north [null,"b"]',
    ],
    // Conditions.
    ["{{if description}}D{{else}}E{{/if}}{{if !persona}}E{{else}}P{{/if}}", "DP"],
    ["{{if scenario}}S{{else}}none{{/if}}", "none"],
    ["{{if true}}{{if false}}A{{else}}B{{/if}}{{else}}C{{/if}}", "B"],
    ["{{if false}}{{setvar::ran::yes}}{{/if}}{{hasvar::ran}}", "false"],
  ])("%s", (text, expected, overrides) => {
    expect(run(text, overrides)).toBe(expected);
  });

  it.each([
    ["", "F"],
    ["false", "F"],
    ["0", "F"],
    ["off", "F"],
    ["no", "T"],
  ])("takes the condition %j as %s", (flag, expected) => {
    const state = { local: { flag }, global: {} };
    expect(run("{{if {{getvar::flag}}}}T{{else}}F{{/if}}", { state })).toBe(expected);
  });

  it("runs a side effect once, also inside a macro it cannot fill", () => {
    expect(run("{{unknown::{{incvar::n}}}} {{.x++ {{incvar::n}}}} {{getvar::n}}")).toBe(
      "{{unknown::1}} {{.x++ 2}} 2",
    );
  });
});

describe("pick", () => {
  it("chooses by the chat's seed, the text and the place in it, never at random", () => {
    const text = Array.from({ length: 16 }, () => "{{pick::a::b::c::d}}").join(" ");
    const first = run(text, { pickSeed: 7 });
    expect(run(text, { pickSeed: 7, random: () => 0.9 })).toBe(first);
    expect(run(text, { pickSeed: 8 })).not.toBe(first);
    expect(new Set(first.split(" ")).size).toBeGreaterThan(1);
  });
});

describe("macros written for SillyTavern", () => {
  it.each([
    ["<CHAR>/<USER>/{{group}}/{{notChar}}", "Mara/Aria/Mara/Aria"],
    ["a{{ mesExamples }}b{{charPrompt}}c", "abc"],
    ["{{if ! mesExamples}}empty{{/if}} \\{{if mesExamples}}", "empty {{if mesExamples}}"],
  ])("%s", (text, expected) => {
    expect(run(normalizeMacroAliases(text))).toBe(expected);
  });

  it(
    "are found in linear time",
    () => {
      const text = `{{if${" ".repeat(200_000)}#}}`;
      const { result, ms } = cpuMs(() => normalizeMacroAliases(text));
      expect(result).toBe(text);
      expect(ms).toBeLessThan(2_000);
    },
    CPU_BOUND_TEST_TIMEOUT_MS,
  );
});

describe("bounds on hostile text", () => {
  it(
    "takes deep nesting, stray braces and trims in linear time",
    () => {
      const { ms } = cpuMs(() => {
        run(`${"{{".repeat(50_000)}char${"}}".repeat(50_000)}`);
        expect(run("{{".repeat(100_000))).toBe("{{".repeat(100_000));
        expect(run(`${"\n".repeat(160_000)}x${"{{trim}}".repeat(20)}`)).toMatch(/x$/);
        run(`{{datetimeformat::${"[".repeat(200)}}}`.repeat(1_000));
      });
      expect(ms).toBeLessThan(3_000);
    },
    CPU_BOUND_TEST_TIMEOUT_MS,
  );

  const large = "x".repeat(256 * 1024);
  it.each<[string, string, Partial<MacroContext>?]>([
    ["text expanded past the output limit", "{{description}}".repeat(5), { description: large }],
    [
      "work whose output is thrown away",
      "{{// {{description}}}}".repeat(180),
      { description: large },
    ],
    ["a variable's length", "{{setvar::a::{{description}}}}", { description: large }],
    ["a variable's name", `{{setvar::${"x".repeat(MACRO_STATE_LIMITS.name + 1)}::v}}`],
    [
      "the number of variables",
      Array.from(
        { length: MACRO_STATE_LIMITS.variables + 1 },
        (_, i) => `{{setvar::${i}::v}}`,
      ).join(""),
    ],
    ["a list's index", `{{setvarindex::a::${MACRO_STATE_LIMITS.indexedArray}::v}}`],
  ])("refuses %s", (_, text, overrides) => {
    expect(() => run(text, overrides)).toThrow(MacroLimitError);
  });

  it("refuses deep JSON before serializing it, and a smaller limit when asked", () => {
    const depth = MACRO_STATE_LIMITS.jsonDepth + 2;
    const deep = `${'{"x":'.repeat(depth)}1${"}".repeat(depth)}`;
    const state = { local: { deep }, global: {} };
    expect(() => run("{{getvarkey::deep::x}}", { state })).toThrow(MacroLimitError);
    expect(() => substituteMacros("{{char}}", context, 3)).toThrow(MacroLimitError);
  });
});

describe("the variables' state", () => {
  it("never reads or writes what objects inherit", () => {
    const state = emptyMacroState();
    expect(
      run("{{getvar::constructor}}{{setvar::__proto__::x}}{{hasvar::__proto__}}", { state }),
    ).toBe("false");
    run("{{setvarkey::o::__proto__::x}}", { state });
    expect({}).not.toHaveProperty("x");
    expect(state.local).toEqual({ o: '{"__proto__":"x"}' });
    // Refused on the wire, where a parser would drop it without a word.
    const wire = JSON.parse('{"local":{"__proto__":"x"},"global":{}}');
    expect(macroStateSchema.safeParse(wire).success).toBe(false);
  });

  it("is copied without its inherited names and bounded as a whole", () => {
    const value = "x".repeat(MACRO_STATE_LIMITS.value);
    const state = { local: { a: value, b: value, c: value }, global: {} };
    const copy = cloneMacroState(state);
    copy.local.a = "changed";
    expect(state.local.a).toBe(value);
    expect(Object.getPrototypeOf(copy.local)).toBeNull();
    expect(() => cloneMacroState({ ...state, global: { d: value } })).toThrow();
  });
});

it("replays a request's draws after a rewind, then draws new ones", () => {
  let n = 0;
  const draws = replayableRandom(() => ++n);
  expect([draws.random(), draws.random()]).toEqual([1, 2]);
  draws.rewind();
  expect([draws.random(), draws.random(), draws.random()]).toEqual([1, 2, 3]);
});

it("says how long a chat was idle", () => {
  expect([null, 0, 3_600_000].map(humanizeIdleDuration)).toEqual([
    "just now",
    "a few seconds",
    "an hour",
  ]);
});

it("knows a time zone from any other text", () => {
  expect(["Europe/Berlin", "Mars/Olympus", ""].map(isTimeZone)).toEqual([true, false, false]);
});

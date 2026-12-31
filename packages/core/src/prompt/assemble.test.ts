import { describe, expect, it } from "vitest";
import { CPU_BOUND_TEST_TIMEOUT_MS, cpuMs } from "../../test-fixtures/cpu.ts";
import { loreEntry } from "../../test-fixtures/lorebook.ts";
import { plainPromptPreset } from "../../test-fixtures/preset.ts";
import { uuid } from "../../test-fixtures/uuid.ts";
import { blankCard, type CharacterCard, type LorebookEntry } from "../card/index.ts";
import { type CastRegister, emptyCastAnchor, emptyCastState } from "../cast/register.ts";
import type { ChatTurn } from "../chat.ts";
import { MEMORY_LIMITS } from "../memory/limits.ts";
import { emptyNotebook, type StoredEpisode } from "../memory/memory.ts";
import { memoryStoryText, NEW_SCENE } from "../memory/prompt.ts";
import type { AuthorsNote, PromptBlock, PromptPreset } from "../preset/index.ts";
import {
  type Assembly,
  type AssemblyInput,
  assemblePrompt,
  castAnchorsPlace,
  fillChatText,
  flatten,
  type PromptMessage,
  reasoningSentBack,
} from "./assemble.ts";
import { fitPrompt } from "./budget.ts";
import { promptSourceSchema } from "./inspect.ts";
import { emptyMacroState, MACRO_STATE_LIMITS } from "./macro-state.ts";
import { AggregateMacroLimitError } from "./macros.ts";

const history: ChatTurn[] = [
  { role: "assistant", content: "Welcome aboard." },
  { role: "user", content: "Thanks." },
  { role: "assistant", content: "Sit." },
  { role: "user", content: "What now?" },
];

const lore = (
  content: string,
  settings: NonNullable<LorebookEntry["settings"]> = {},
  overrides: Partial<LorebookEntry> = {},
) => loreEntry({ constant: true, content, settings, ...overrides });

const card = (overrides: Partial<CharacterCard> = {}): CharacterCard => ({
  ...blankCard("Mara Voss"),
  ...overrides,
});
const withLore = (...entries: LorebookEntry[]) => card({ lorebook: { entries } });

/** The plain preset with some blocks changed by id, and others added after them. */
function presetWith(
  changes: Partial<Record<PromptBlock["id"], object>> = {},
  added: PromptBlock[] = [],
  rest: Partial<PromptPreset> = {},
): PromptPreset {
  const preset = plainPromptPreset();
  const blocks = preset.blocks.map((block) => ({ ...block, ...changes[block.id] }) as PromptBlock);
  return { ...preset, blocks: [...blocks, ...added], ...rest };
}
const NO_HISTORY = { chatHistory: { enabled: false } };

const custom = (
  content: string,
  overrides: Partial<Extract<PromptBlock, { kind: "custom" }>> = {},
): PromptBlock => ({
  kind: "custom",
  id: uuid(),
  name: "Custom",
  role: "system",
  content,
  enabled: true,
  depth: null,
  ...overrides,
});

const note = (overrides: Partial<AuthorsNote> = {}): AuthorsNote => ({
  enabled: true,
  text: "Note.",
  position: "inChat",
  depth: 1,
  role: "system",
  frequency: 1,
  ...overrides,
});

const input = (overrides: Partial<AssemblyInput> = {}): AssemblyInput => ({
  preset: plainPromptPreset(),
  character: card(),
  persona: { name: "Aria", description: "" },
  history,
  clock: { now: 0, timeZone: "UTC" },
  pickSeed: 0,
  random: () => 0,
  lorebook: { window: 100_000, count: (text) => text.length },
  ...overrides,
});

const labelOf = ({ source }: PromptMessage) => {
  if (source.kind === "block" || source.kind === "instruction") return source.id;
  if (source.kind === "memory") return source.part;
  return source.kind === "lorebook" ? `lorebook ${source.position}` : source.kind;
};
const lines = (messages: PromptMessage[]) =>
  messages.map((message) => `${message.role} ${labelOf(message)}: ${message.content}`);
const sent = (overrides: Partial<AssemblyInput> = {}) =>
  lines(flatten(assemblePrompt(input(overrides))));
/** What was sent besides the main prompt. */
const besidesMain = (overrides: Partial<AssemblyInput>) => sent(overrides).slice(1);

describe("a whole prompt", () => {
  it("sends the blocks in the preset's order, filled, each labelled with its source", () => {
    const messages = flatten(
      assemblePrompt(
        input({
          preset: presetWith({
            main: { content: "Play {{char}} for {{user}}." },
            personaDescription: { template: "[{{user}}: {{content}}]" },
            postHistory: { enabled: true, content: "Be brief." },
          }),
          character: card({
            nickname: "Captain",
            description: "{{char}} captains the Kestrel.",
            lorebook: {
              entries: [
                lore("The quay.", {}, { insertionOrder: 200 }),
                lore("The harbour.", {}, { insertionOrder: 100 }),
                lore("The bell.", { placement: "after" }),
                lore("{{user}}: Loud?\n{{char}}: Honest.\n\n---\n\nSecond.", {
                  placement: "examplesTop",
                }),
              ],
            },
          }),
          persona: { name: "Aria", description: "{{user}} keeps receipts." },
          history: [...history, { role: "user", name: "Old Aria", content: "Hello?" }],
        }),
      ),
    );
    expect(lines(messages)).toEqual([
      "system main: Play Mara Voss for Aria.",
      "system lorebook before: The harbour.\nThe quay.",
      "system personaDescription: [Aria: Aria keeps receipts.]",
      "system charDescription: Mara Voss captains the Kestrel.",
      "system lorebook after: The bell.",
      "system lorebook examples: Aria: Loud?\nMara Voss: Honest.",
      "system lorebook examples: Second.",
      "assistant history: Welcome aboard.",
      "user history: Thanks.",
      "assistant history: Sit.",
      "user history: What now?",
      "user history: Old Aria: Hello?",
      "system postHistory: Be brief.",
    ]);
    for (const { source } of messages) promptSourceSchema.parse(source);
  });

  const cast: CastRegister = {
    entries: [
      {
        id: uuid(),
        role: "principal",
        anchor: { ...emptyCastAnchor("Ilse Brandt", "female"), hair: "red bob" },
        aka: [],
        state: { ...emptyCastState(true), mood: "wary" },
      },
    ],
  };

  it("puts in-chat messages at their depth by order, then role, joining equal ones", () => {
    const assembly = assemblePrompt(
      input({
        preset: presetWith(
          {},
          [
            custom("after all", { depth: 0 }),
            custom("system one", { depth: 1 }),
            custom("assistant one", { depth: 1, role: "assistant" }),
            custom("early", { depth: 1, order: 50 }),
            custom("deep", { depth: 99 }),
          ],
          { authorsNote: note() },
        ),
        character: card({
          characterNote: { prompt: "{{char}}'s note.", depth: 1, role: "system" },
          lorebook: { entries: [lore("Lore.", { placement: "depth", depth: 1 })] },
        }),
        cast,
        event: { text: "Thunder" },
      }),
    );
    const messages = flatten(assembly);
    const chat = lines(messages).slice(lines(messages).indexOf("system custom: deep"));
    expect(chat).toEqual([
      "system custom: deep",
      "assistant history: Welcome aboard.",
      "user history: Thanks.",
      "assistant history: Sit.",
      "system custom: early",
      "assistant custom: assistant one",
      "system custom: system one\nNote.\nMara Voss's note.\nLore.",
      "user castState: [Cast now:\nIlse Brandt; present; mood: wary]",
      "user history: What now?",
      "system custom: after all",
      expect.stringMatching(/^system event: .*Thunder\./),
    ]);
    const joined = messages.find((message) => message.merged !== undefined);
    expect(joined?.merged?.map(({ kind }) => kind)).toEqual([
      "authorsNote",
      "characterNote",
      "lorebook",
    ]);
    // Trimming the history to its last turn drops none of them.
    expect(lines(flatten(assembly, { examples: 0, turns: 1 })).slice(-8)).toEqual([
      chat[0],
      ...chat.slice(4),
    ]);
  });

  it("keeps the story, the cast and the event when the preset sends no history", () => {
    const labels = flatten(
      assemblePrompt(
        input({
          preset: presetWith(NO_HISTORY),
          memory: memory({ candidates: [episode(3, { pinned: true })], heldTurns: 2 }),
          cast,
          event: { text: "Thunder." },
        }),
      ),
    ).map(labelOf);
    expect(labels).toEqual(["main", "castAnchors", "story", "recalled", "castState", "event"]);
  });

  it("leaves out what is off or empty, never sending a bare wrapper", () => {
    const wrapped = { template: "[{{content}}]" };
    expect(
      besidesMain({
        preset: presetWith(
          { personaDescription: wrapped, charDescription: wrapped, lorebookBefore: wrapped },
          [custom("Off.", { enabled: false }), custom("{{// nothing}}", { depth: 1 })],
          { authorsNote: note({ text: " \n" }) },
        ),
        character: card({ characterNote: { prompt: "{{trim}}", depth: 1, role: "system" } }),
        event: { text: "{{trim}}" },
        cast: { entries: [] },
        history: [],
      }),
    ).toEqual([]);
  });

  it("names a missing persona User and a missing character Assistant", () => {
    const preset = presetWith({ main: { content: "{{char}} and {{user}}" } });
    expect(sent({ preset, character: null, persona: null })[0]).toBe(
      "system main: Assistant and User",
    );
  });

  it("evaluates a block with triggers only for its kinds of generation", () => {
    const preset = presetWith({}, [
      custom("{{setvar::ran::yes}}Again.", { triggers: ["swipe"], depth: 0 }),
    ]);
    expect(sent({ preset, generationType: "swipe" }).at(-1)).toBe("system custom: Again.");
    const normal = assemblePrompt(input({ preset }));
    expect(lines(flatten(normal)).at(-1)).toBe("user history: What now?");
    expect(normal.macroState?.local.ran).toBeUndefined();
  });

  it("places the cast's anchors in a preset without their block", () => {
    const blocks = plainPromptPreset().blocks.filter((block) => block.id !== "castAnchors");
    const off = (...ids: string[]) =>
      blocks.map((block) => (ids.includes(block.id) ? { ...block, enabled: false } : block));
    const neighbours = [
      blocks,
      off("charDescription") as PromptBlock[],
      off("charDescription", "lorebookAfter") as PromptBlock[],
    ].map((list) => {
      const ids = castAnchorsPlace(list as PromptBlock[]).map(({ id }) => id);
      const at = ids.indexOf("castAnchors");
      return [ids[at - 1], ids[at + 1]];
    });
    expect(neighbours[0]?.[0]).toBe("charDescription");
    expect(neighbours[1]?.[1]).toBe("lorebookAfter");
    expect(neighbours[2]?.[1]).toBe("chatHistory");
  });
});

describe("Continue and Write for me", () => {
  it("holds the reply being continued back until just before the nudge", () => {
    const preset = presetWith(
      { postHistory: { enabled: true, content: "Be brief." } },
      [custom("at one", { depth: 1 })],
      { actions: { continue: "Go on, {{char}}.", writeForMe: "Write as {{user}}." } },
    );
    const partial: ChatTurn[] = [...history, { role: "assistant", content: "Hold on" }];
    expect(sent({ preset, history: partial, mode: "continue" }).slice(-5)).toEqual([
      "user history: What now?",
      "system custom: at one",
      "system postHistory: Be brief.",
      "assistant history: Hold on",
      "system continue: Go on, Mara Voss.",
    ]);
    expect(sent({ preset, mode: "impersonate" }).at(-1)).toBe("system impersonate: Write as Aria.");
  });
});

describe("the Author's Note", () => {
  it.each([
    [0, 0, false],
    [1, 0, true],
    [2, 0, true],
    [3, 0, false],
    [3, 1, true],
  ])(
    "every %i user turns, with two sent and %i folded, is due: %s",
    (frequency, foldedUsers, due) => {
      const preset = presetWith({}, [], { authorsNote: note({ frequency }) });
      expect(sent({ preset, foldedUsers }).includes("system authorsNote: Note.")).toBe(due);
    },
  );

  it("can follow the main prompt, and carries its lorebook entries around its text", () => {
    const character = withLore(
      lore("Above.", { placement: "anTop" }),
      lore("Below.", { placement: "anBottom" }),
    );
    const noted = (overrides: Partial<AuthorsNote>) =>
      assemblePrompt(
        input({
          character,
          preset: presetWith({}, [], {
            authorsNote: note({ position: "afterMain", ...overrides }),
          }),
        }),
      );
    expect(lines(flatten(noted({})))[1]).toBe("system authorsNote: Above.\nNote.\nBelow.");
    expect(lines(flatten(noted({ text: "" })))[1]).toBe("system authorsNote: Above.\n\nBelow.");
    const off = noted({ enabled: false });
    expect(lines(flatten(off)).join()).not.toContain("Above.");
    expect(off.lorebook?.counts).toMatchObject({ sent: 0, noteOff: 2 });
  });
});

it("sends the latest replies' reasoning back only when the preset asks for it", () => {
  const thought: ChatTurn[] = [
    { role: "assistant", content: "Hello.", reasoning: "First." },
    { role: "user", content: "And?" },
    { role: "assistant", content: "Well.", reasoning: "Second." },
  ];
  const { reasoning } = plainPromptPreset();
  const back = { ...reasoning, addToPrompts: true, maxAdditions: 1, tag: "think" };
  expect(
    besidesMain({ history: thought, preset: presetWith({}, [], { reasoning: back }) }),
  ).toEqual([
    "assistant history: Hello.",
    "user history: And?",
    "assistant history: <think>Second.</think>\nWell.",
  ]);
  expect(reasoningSentBack(thought, { addToPrompts: false, maxAdditions: 1 }).size).toBe(0);
});

describe("lorebooks in the prompt", () => {
  const CHARACTER = "00000000-0000-4000-8000-000000000001";
  const timed = {
    window: 100_000,
    count: (text: string) => text.length,
    characterId: CHARACTER,
    digest: () => "ab",
  };
  const fitTo = (assembly: Assembly, budget: number, historyCap = 9) => {
    const fitted = fitPrompt({
      assembly,
      budget,
      count: (message) => message.content.length,
      priming: 0,
      calibration: 1,
      historyCap,
    });
    if (!fitted.ok) throw new Error("expected a fit");
    return fitted;
  };

  it("sends a linked book beside the card's, and reports entries whose block is off", () => {
    const linked = [
      {
        id: uuid(),
        name: "Library",
        book: { entries: [lore("The buoy.", {}, { insertionOrder: 1 })] },
      },
    ];
    const book = { ...timed, linked };
    const assembly = (preset: PromptPreset) =>
      assemblePrompt(input({ character: withLore(lore("The bell.")), lorebook: book, preset }));
    expect(lines(flatten(assembly(plainPromptPreset())))[1]).toBe(
      "system lorebook before: The buoy.\nThe bell.",
    );
    const off = assembly(presetWith({ lorebookBefore: { enabled: false } }));
    expect(off.lorebook?.counts).toMatchObject({ sent: 0, blockOff: 2 });
    expect(off.lorebookState?.effects).toEqual([]);
  });

  it("starts a timed effect only for the entries whose text was delivered", () => {
    const example = (content: string, insertionOrder: number) =>
      lore(content, { placement: "examplesTop", cooldown: 9 }, { insertionOrder });
    const assembly = assemblePrompt(
      input({
        character: withLore(
          example("First.\n\n---\n\nSecond.", 1),
          example("\n\n---\n\nThird.", 2),
          lore("In the chat.", { placement: "depth", depth: 1, cooldown: 9 }),
        ),
        lorebook: timed,
      }),
    );
    const outcome = ({ lorebook, lorebookState }: ReturnType<typeof fitTo>) => [
      lorebook?.entries.map(({ status }) => status),
      lorebookState?.effects.map(({ index, start }) => [index, start]),
    ];
    const whole = flatten(assembly).reduce((total, { content }) => total + content.length, 0);
    expect(outcome(fitTo(assembly, whole))).toEqual([
      ["sent", "sent", "sent"],
      [
        [0, 4],
        [1, 4],
        [2, 4],
      ],
    ]);
    // Without room for the last example, then for none beside a trimmed history.
    expect(outcome(fitTo(assembly, whole - 1))).toEqual([
      ["sent", "doesNotFit", "sent"],
      [
        [0, 4],
        [2, 4],
      ],
    ]);
    expect(outcome(fitTo(assembly, whole, 1))).toEqual([
      ["doesNotFit", "doesNotFit", "sent"],
      [[2, 4]],
    ]);
  });

  it.each([
    ["keys", { keys: ["{{setvarkey::collection::key::value}}absent"] }],
    ["entry texts", { constant: true, content: "{{setvarkey::collection::key::v}}".repeat(100) }],
  ])(
    "bounds the macro work in a book's %s and reports the rest unscanned",
    (_, entry) => {
      const macroState = emptyMacroState();
      for (let index = 1; index < MACRO_STATE_LIMITS.variables; index += 1)
        macroState.local[`v${index}`] = "x";
      macroState.local.collection = JSON.stringify({ text: "x".repeat(65_000) });
      const character = withLore(...Array.from({ length: 1_000 }, () => loreEntry(entry)));
      const { result, ms } = cpuMs(() => assemblePrompt(input({ character, macroState })));
      expect(ms).toBeLessThan(2_000);
      expect(result.lorebook?.counts.unscanned).toBeGreaterThan(0);
      expect(macroState.local.collection).not.toContain('"key"');
    },
    CPU_BOUND_TEST_TIMEOUT_MS,
  );
});

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const episode = (seq: number, overrides: Partial<StoredEpisode> = {}): StoredEpisode => ({
  id: id(seq),
  characterId: id(999),
  seq,
  kind: "episode",
  title: `Scene ${seq}`,
  summary: `Summary ${seq}.`,
  cues: [],
  pinned: false,
  turns: 4,
  chapterId: null,
  revision: 0,
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});
const memory = (overrides: Partial<NonNullable<AssemblyInput["memory"]>> = {}) => ({
  notebook: { ...emptyNotebook(), situation: "{{user}} keeps watch." },
  recap: [],
  candidates: [],
  count: (text: string) => text.length,
  window: 100_000,
  ...overrides,
});

describe("memory in the prompt", () => {
  const talk: ChatTurn[] = [
    ...history,
    { role: "assistant", content: "Here is the brass key, {{user}}.", macroEligible: true },
    { role: "user", content: "Good." },
  ];
  const told = (overrides: Parameters<typeof memory>[0]) => {
    const assembly = assemblePrompt(input({ history: talk, memory: memory(overrides) }));
    const messages = flatten(assembly);
    const part = (name: string) => messages.find((message) => labelOf(message) === name)?.content;
    return { assembly, messages, report: assembly.memory, part };
  };

  it("tells the story before the chat and recalls four turns from its end", () => {
    const { messages, report } = told({
      before: [episode(1)],
      recap: [episode(2, { summary: "{{user}} came aboard." })],
      candidates: [
        episode(3, { cues: ["brass key"] }),
        episode(4, { cues: ["lantern"] }),
        episode(5, { cues: ["{{user}}"] }),
      ],
    });
    expect(lines(messages).slice(1)).toEqual([
      "system story: The story so far\n\nBefore this chat\nScene 1. Summary 1.\n\nEarlier in this chat\nScene 2. Aria came aboard.\n\nWhere things stand\nAria keeps watch.",
      "assistant history: Welcome aboard.",
      "user history: Thanks.",
      "user recalled: Recalled from earlier\nScene 3. Summary 3.\n\nScene 5. Summary 5.",
      "assistant history: Sit.",
      "user history: What now?",
      "assistant history: Here is the brass key, Aria.",
      "user history: Good.",
    ]);
    expect(report).toEqual({ before: [id(1)], recap: [id(2)], recalled: [id(3), id(5)] });
  });

  it("stands the notebook after the turns it covers, so a new one leaves them cached", () => {
    const wire = (heldTurns: number, situation: string) =>
      lines(
        told({ heldTurns, recap: [episode(1)], notebook: { ...emptyNotebook(), situation } })
          .messages,
      );
    const first = wire(2, "In the hold.");
    const at = first.findIndex((line) => line.startsWith("user notebook"));
    expect(first[at]).toContain("In the hold.");
    expect(first.slice(0, at).filter((line) => line.includes(" history:"))).toHaveLength(2);
    expect(wire(4, "On deck.").slice(0, at)).toEqual(first.slice(0, at));
  });

  it("frames a chat still at its beginning as a new scene", () => {
    const { part } = told({ fresh: true, before: [episode(1)] });
    expect(part("story")).toContain(NEW_SCENE);
    expect(told({ before: [episode(1)] }).part("story")).not.toContain(NEW_SCENE);
  });

  it("keeps the newest episodes that fit, exactly, and recalls from those it left out", () => {
    const notebook = emptyNotebook();
    const recap = [
      episode(1, { cues: ["brass key"] }),
      episode(2, { summary: "y".repeat(400) }),
      episode(3),
    ];
    const share = MEMORY_LIMITS.share * (1 - MEMORY_LIMITS.recallReserve);
    const enough = Math.ceil((memoryStoryText(notebook, { recap }).length + 1) / share);
    expect(told({ notebook, recap, window: enough }).report?.recap).toHaveLength(3);
    const tight = { notebook, recap, window: enough - Math.ceil(2 / share) };
    expect(told(tight).report).toEqual({ before: [], recap: [id(2), id(3)], recalled: [id(1)] });
    expect(told({ ...tight, recall: false }).report?.recalled).toEqual([]);
  });

  it("recalls every pinned memory that fits, a few others, and passes over one too large", () => {
    const pins = [1, 2, 3, 4, 5].map((seq) => episode(seq, { pinned: true }));
    const large = episode(6, { pinned: true, summary: "x".repeat(4_000) });
    const others = [7, 8, 9, 10, 11, 12].map((seq) => episode(seq, { cues: ["brass key"] }));
    const { report } = told({ candidates: [...others, large, ...pins], window: 12_000 });
    expect(report?.recalled).toEqual([
      ...pins.map((pin) => pin.id),
      ...others.slice(-MEMORY_LIMITS.recall.max).map((other) => other.id),
    ]);
  });

  it("is absent without content", () => {
    const { messages, report } = told({ notebook: emptyNotebook() });
    expect(messages.map(labelOf)).not.toContain("story");
    expect(report).toEqual({ before: [], recap: [], recalled: [] });
  });
});

describe("macros across a request", () => {
  const generated = (content: string, rest: Partial<ChatTurn> = {}): ChatTurn => ({
    role: "assistant",
    content,
    macroEligible: true,
    ...rest,
  });

  it("expands generated replies only, and works on a copy of the variables", () => {
    const macroState = emptyMacroState();
    macroState.local.n = "4";
    const request = input({
      macroState,
      preset: presetWith({ main: { content: "{{incvar::n}}" } }),
      history: [
        { role: "assistant", content: "Edited {{incvar::n}}" },
        { role: "user", content: "Mine {{incvar::n}}" },
        generated("Typed {{incvar::n}}, written {{incvar::n}}", {
          macroPrefixLength: "Typed {{incvar::n}}".length,
        }),
      ],
    });
    const first = assemblePrompt(request);
    expect(lines(flatten(first))).toEqual([
      "system main: 5",
      "assistant history: Edited {{incvar::n}}",
      "user history: Mine {{incvar::n}}",
      "assistant history: Typed {{incvar::n}}, written 6",
    ]);
    expect(first.macroState?.local.n).toBe("6");
    expect(macroState.local.n).toBe("4");
    expect(lines(flatten(assemblePrompt(request)))).toEqual(lines(flatten(first)));
  });

  it("sends a reply it can no longer expand as written, with none of its effects", () => {
    const macroState = emptyMacroState();
    macroState.local.blob = "x".repeat(MACRO_STATE_LIMITS.value);
    const raw = "{{setvar::seen::yes}}{{addvar::blob::x}}";
    const assembly = assemblePrompt(
      input({ macroState, history: [generated(raw), generated("{{char}} nods.")] }),
    );
    expect(lines(flatten(assembly)).slice(1)).toEqual([
      `assistant history: ${raw}`,
      "assistant history: Mara Voss nods.",
    ]);
    expect(assembly.macroState?.local.seen).toBeUndefined();
  });

  it("refuses a request whose turns together pass the work bound, not the next one", () => {
    const macroState = emptyMacroState();
    macroState.local.blob = "x".repeat(MACRO_STATE_LIMITS.value);
    const turn = generated("{{getvar::blob}}");
    const of = (length: number) => () =>
      assemblePrompt(input({ macroState, history: Array.from({ length }, () => turn) }));
    const { ms } = cpuMs(() => expect(of(520)).toThrow(AggregateMacroLimitError));
    expect(ms).toBeLessThan(2_000);
    expect(of(1)).not.toThrow();
  });

  it("reads a card field inside the other as empty, so two cannot loop", () => {
    const { content } = fillChatText(
      "{{description}} / {{persona}}",
      input({
        character: card({ description: "D[{{persona}}{{description}}]" }),
        persona: { name: "Aria", description: "P[{{description}}]" },
      }),
    );
    expect(content).toBe("D[] / P[]");
  });

  it("gives a template the preset's main prompt and note as written", () => {
    const preset = presetWith({ main: { content: "Play {{char}}." } }, [], {
      authorsNote: note({ enabled: false, text: "For {{user}}." }),
    });
    expect(fillChatText("{{systemPrompt}} {{authorsNote}}", input({ preset })).content).toBe(
      "Play {{char}}. For {{user}}.",
    );
  });
});

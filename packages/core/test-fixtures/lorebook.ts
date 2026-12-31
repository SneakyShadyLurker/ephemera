import type { Lorebook, LorebookEntry } from "../src/card/schema.ts";
import {
  activateLorebooks,
  type CombinedActivationInput,
  sentEntriesOf,
} from "../src/lorebook/activate.ts";
import { combineLorebooks, type LorebookSource, lorebookSources } from "../src/lorebook/combine.ts";
import { lorebookReportSchema } from "../src/prompt/inspect.ts";

export const loreEntry = (overrides: Partial<LorebookEntry> = {}): LorebookEntry => ({
  keys: [],
  content: "Lore.",
  enabled: true,
  insertionOrder: 100,
  useRegex: false,
  ...overrides,
});

export type Turn = CombinedActivationInput["turns"][number];
export const user = (content: string): Turn => ({ role: "user", content });
export const char = (content: string): Turn => ({ role: "assistant", content });

/** A source of random numbers that returns `values` in order and fails on one draw more. */
export const draws = (...values: number[]) => {
  const left = [...values];
  return () => {
    const next = left.shift();
    if (next === undefined) throw new Error("drew more than expected");
    return next;
  };
};

export type ActivationOptions = Partial<Omit<CombinedActivationInput, "books">> & {
  /** The card's book besides its entries. */
  book?: Omit<Lorebook, "entries">;
  linked?: LorebookSource[];
};

/**
 * Activates a card's book, and any linked ones, against a chat that names a
 * harbor and then bells; every entry placed counts as delivered. One token
 * a character, 1,000 of them, and no random draw unless the test gives some.
 */
export function activate(entries: LorebookEntry[], options: ActivationOptions = {}) {
  const { book, linked, ...request } = options;
  const activation = activateLorebooks({
    ...combineLorebooks(lorebookSources({ ...book, entries }, linked), 4_000),
    turns: [char("The harbor is quiet."), user("Tell me about the bells.")],
    names: { char: "Mara", user: "Aria" },
    macros: (text) => text,
    count: (text) => text.length,
    blocks: { before: true, after: true, examples: true, authorsNote: true },
    random: draws(),
    ...request,
  });
  const { state, report } = activation.finalize(
    new Set(sentEntriesOf(activation).map((entry) => entry.index)),
  );
  lorebookReportSchema.parse(report);
  return { ...activation, state, report, statuses: report.entries.map((line) => line.status) };
}

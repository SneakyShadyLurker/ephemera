import { describe, expect, it } from "vitest";
import { draws } from "../../test-fixtures/lorebook.ts";
import type { ChatRole } from "../chat.ts";
import {
  type EventScope,
  eventApplies,
  eventFieldsSchema,
  eventMessage,
  storedEventSchema,
} from "./event.ts";
import {
  type EventsState,
  eventsAfterDeletion,
  eventsAfterFold,
  eventsAfterInsertion,
  eventsAfterTruncation,
  eventsStateSchema,
  nextEventsState,
  rollEvents,
} from "./state.ts";

const CHARACTER = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const [A, B, C] = ["a1", "b2", "c3"].map((end) => `00000000-0000-4000-8000-0000000000${end}`) as [
  string,
  string,
  string,
];

const ALL: EventScope = { kind: "all" };
const selected = (characters: string[], tags: string[]): EventScope => ({
  kind: "selected",
  characters,
  tags,
});
const event = (id: string, overrides = {}) => ({
  id,
  chance: 100,
  cooldown: 0,
  enabled: true,
  scope: ALL,
  ...overrides,
});
const state = (...fired: EventsState["fired"]): EventsState => ({ characterId: CHARACTER, fired });

/** A greeting, `replies` exchanges and the message being answered. */
const chat = (replies: number): ChatRole[] => [
  "assistant",
  ...Array.from({ length: replies }, (): ChatRole[] => ["user", "assistant"]).flat(),
  "user",
];
const roll = (
  events: ReturnType<typeof event>[],
  carried: EventsState | null,
  roles: ChatRole[],
  ...values: number[]
) => {
  const character = { id: CHARACTER, tags: ["noir"] };
  const { fired, kept } = rollEvents({
    events,
    character,
    state: carried,
    roles,
    random: draws(...values),
  });
  return { fired: fired?.id ?? null, kept };
};

describe("an event", () => {
  const fields = { text: " Rain. ", chance: 12.5, cooldown: 3, enabled: true, scope: ALL };

  it("holds one trimmed line, a chance with one decimal and each tag once", () => {
    expect(eventFieldsSchema.parse(fields).text).toBe("Rain.");
    for (const bad of [{ text: "Two\nlines" }, { text: " " }, { chance: 12.25 }]) {
      expect(eventFieldsSchema.safeParse({ ...fields, ...bad }).success).toBe(false);
    }
    expect(eventFieldsSchema.parse({ ...fields, scope: selected([], ["Noir", "noir"]) })).toEqual(
      expect.objectContaining({ scope: selected([], ["Noir"]) }),
    );
  });

  it("can be stored blank by an upgrade while it is off", () => {
    const row = { ...fields, id: A, text: "", revision: 1, createdAt: 1, updatedAt: 1 };
    expect(storedEventSchema.safeParse({ ...row, enabled: false }).success).toBe(true);
    expect(storedEventSchema.safeParse(row).success).toBe(false);
  });

  it("reads as one closed sentence in its direction", () => {
    expect(eventMessage(" A storm breaks ")).toContain(": A storm breaks. ");
    expect(eventMessage("Run!")).toContain(": Run! ");
  });

  it("applies to all, or to the chosen characters and cards with a chosen tag", () => {
    const applies = [
      ALL,
      selected([CHARACTER], []),
      selected([OTHER], ["Noir"]),
      selected([OTHER], ["attic"]),
      selected([], []),
    ].map((scope) => eventApplies(scope, { id: CHARACTER, tags: ["noir"] }));
    expect(applies).toEqual([true, true, true, false, false]);
  });
});

describe("a reply's roll", () => {
  it("draws once for each event that may fire, which hits below its chance", () => {
    const events = [
      event(A, { chance: 30 }),
      event(B, { enabled: false }),
      event(C, { scope: selected([OTHER], []) }),
      event(OTHER, { chance: 0 }),
    ];
    expect(roll(events, null, chat(0), 0.29, 0).fired).toBe(A);
    expect(roll(events, null, chat(0), 0.3, 0).fired).toBeNull();
  });

  it("picks one of several hits", () => {
    const events = [event(A), event(B), event(C)];
    const picked = [0, 0.34, 0.99].map((value) => roll(events, null, chat(0), 0, 0, 0, value));
    expect(picked.map(({ fired }) => fired)).toEqual([A, B, C]);
  });

  it("leaves an event off for its cooldown in replies after the one it fired on", () => {
    const events = [event(A, { cooldown: 2 })];
    const carried = nextEventsState(CHARACTER, [], A, 2);
    expect(roll(events, carried, chat(1))).toEqual({ fired: null, kept: carried.fired });
    expect(roll(events, carried, chat(2)).fired).toBeNull();
    const again = roll(events, carried, chat(3), 0);
    expect(again.fired).toBe(A);
    expect(nextEventsState(CHARACTER, again.kept, A, 8)).toEqual(state({ id: A, start: 8 }));
  });

  it.each<[string, ReturnType<typeof event>, EventsState, ChatRole[]]>([
    ["whose reply is regenerated", event(A), state({ id: A, start: 2 }), chat(0)],
    ["whose reply failed", event(A), state({ id: A, start: 2 }), [...chat(0), "user"]],
    [
      "of another character",
      event(A),
      { ...state({ id: A, start: 2 }), characterId: OTHER },
      chat(1),
    ],
    ["of a deleted event", event(A), state({ id: B, start: 2 }), chat(1)],
  ])("drops a record %s and rolls again", (_, rolled, carried, roles) => {
    expect(roll([{ ...rolled, cooldown: 9 }], carried, roles, 0)).toEqual({ fired: A, kept: [] });
  });
});

describe("the record of what fired, as the chat changes", () => {
  const carried = state({ id: A, start: 2 }, { id: B, start: 4 }, { id: C, start: 6 });
  const starts = ({ fired }: EventsState) => fired.map(({ id, start }) => [id, start]);

  it("follows deleted, inserted and cut turns", () => {
    expect(starts(eventsAfterDeletion(carried, 4))).toEqual([
      [A, 2],
      [C, 5],
    ]);
    expect(starts(eventsAfterInsertion(carried, 4))).toEqual([
      [A, 2],
      [B, 5],
      [C, 7],
    ]);
    expect(starts(eventsAfterTruncation(carried, 4))).toEqual([[A, 2]]);
  });

  it("keeps a cooldown through folds into memory and back", () => {
    const events = [event(A, { cooldown: 5 })];
    const fired = state({ id: A, start: 2 });
    const roles = chat(5);
    const folded = eventsAfterFold(
      eventsAfterFold(fired, 3, roles.slice(0, 3)),
      4,
      roles.slice(3, 7),
    );
    expect(folded).toEqual(state({ id: A, start: -5, foldedReplies: 2 }));
    eventsStateSchema.parse(folded);
    expect(roll(events, folded, roles.slice(7)).fired).toBeNull();
    expect(roll(events, folded, [...roles.slice(7), "assistant", "user"], 0).fired).toBe(A);
    expect(eventsAfterFold(folded, -7, roles.slice(0, 7))).toEqual(fired);
  });

  it("forgets on folding an event whose reply never came", () => {
    expect(eventsAfterFold(state({ id: A, start: 2 }), 3, ["assistant", "user", "user"])).toEqual(
      state(),
    );
  });
});

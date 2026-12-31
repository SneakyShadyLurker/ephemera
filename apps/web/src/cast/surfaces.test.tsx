import {
  type CastSheet,
  type CastSheetEntry,
  type CastSheetResponse,
  DEFAULT_SETTINGS,
  emptyCastAnchor,
  type StoredCharacter,
} from "@ephemera/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { updateCachedCharacter } from "../characters/queries.ts";
import { CastSection, ReadFailure } from "./CastSection.tsx";
import { CAST_SHEET_KEY, ensureCastSheet } from "./queries.ts";
import { readCastSheet } from "./read.ts";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: ({ children, to, ...props }: { children: ReactNode; to: string }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));
vi.mock("./queries.ts", async (original) => ({
  ...(await original<typeof import("./queries.ts")>()),
  ensureCastSheet: vi.fn(),
}));

const CHARACTER = "5a1e2b3c-4d5e-4f60-8a1b-2c3d4e5f6a7b";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const person = (
  n: number,
  name: string,
  age: string,
  gender: "female" | "male" | "other" = "female",
): CastSheetEntry => ({
  id: uuid(n),
  role: "principal",
  anchor: { ...emptyCastAnchor(name, gender), age },
  aka: [],
});

const sheetOf = (entries: CastSheetEntry[]): CastSheet => ({
  characterId: CHARACTER,
  fingerprint: "a".repeat(64),
  entries,
  revision: 0,
  updatedAt: 0,
});

const MIRA_AND_JONAH = sheetOf([
  person(1, "Mira Vale", "24, looks younger"),
  person(2, "Jonah", "31", "male"),
]);

/** The section over a loaded sheet. */
function render(response: CastSheetResponse, client = new QueryClient()) {
  client.setQueryData(CAST_SHEET_KEY(CHARACTER), response);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <CastSection id={CHARACTER} name="Mira" />
    </QueryClientProvider>,
  );
}

beforeEach(() => vi.mocked(ensureCastSheet).mockReset());

describe("the character sheet's Cast section", () => {
  it("lists the card's people by name and age, and offers to read a changed card again", () => {
    const unread = render({ sheet: null, current: false });
    expect(unread).toContain("Read the cast now");
    const current = render({ sheet: MIRA_AND_JONAH, current: true });
    for (const text of ["Mira Vale", "(24)", "Jonah", "(31)", "Regenerate the cast"])
      expect(current).toContain(text);
    expect(current).not.toContain("The card changed");
    expect(render({ sheet: MIRA_AND_JONAH, current: false })).toContain("The card changed");
  });

  it("asks whether the sheet is current again once the card is saved, not its name alone", () => {
    const client = new QueryClient();
    render({ sheet: MIRA_AND_JONAH, current: true }, client);
    client.setQueryData(["characters", CHARACTER], { revision: 1 } as unknown as StoredCharacter);
    const asksAgain = () => client.getQueryState(CAST_SHEET_KEY(CHARACTER))?.isInvalidated;
    updateCachedCharacter(client, CHARACTER, { revision: 2 });
    expect(asksAgain()).toBe(false);
    updateCachedCharacter(client, CHARACTER, { card: {} as StoredCharacter["card"], revision: 3 });
    expect(asksAgain()).toBe(true);
  });

  it("reads the card with the cast model and shows the server's answer", async () => {
    const client = new QueryClient();
    const response = { sheet: sheetOf([person(4, "Ada", "19")]), current: false };
    vi.mocked(ensureCastSheet).mockResolvedValue({ ok: true, ...response });
    const settings = {
      ...DEFAULT_SETTINGS,
      castModel: "cast-model",
      castReasoning: "low" as const,
    };
    expect(await readCastSheet(client, CHARACTER, settings, true)).toBeNull();
    expect(ensureCastSheet).toHaveBeenCalledWith(
      CHARACTER,
      { model: "cast-model", reasoning: "low", force: true, opening: true },
      expect.any(AbortSignal),
    );
    expect(client.getQueryData(CAST_SHEET_KEY(CHARACTER))).toEqual(response);
  });

  it("asks nothing without a model, and says why a read failed", async () => {
    const none = { ...DEFAULT_SETTINGS, model: null, memoryModel: null, castModel: null };
    expect(await readCastSheet(new QueryClient(), CHARACTER, none, false)).toBe("no_model");
    expect(ensureCastSheet).not.toHaveBeenCalled();
    vi.mocked(ensureCastSheet).mockResolvedValue({ ok: false, reason: "prompt_too_long" });
    const some = { ...DEFAULT_SETTINGS, model: "reply-model" };
    expect(await readCastSheet(new QueryClient(), CHARACTER, some, false)).toBe("prompt_too_long");
    const said = renderToStaticMarkup(<ReadFailure reason="prompt_too_long" />);
    expect(said).toContain("too long");
    expect(said).toContain("Cast settings");
  });
});

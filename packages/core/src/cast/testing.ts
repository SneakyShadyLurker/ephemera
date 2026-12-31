import { applyCastChanges } from "./apply.ts";
import {
  type CastAnchor,
  type CastChanges,
  type CastEntry,
  type CastRegister,
  castChangesSchema,
  clampCastChanges,
  emptyCastAnchor,
  emptyCastState,
} from "./register.ts";

/** Builders the cast tests share. */

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** A present principal, unless `more` says otherwise. */
export const entry = (
  n: number,
  name: string,
  { anchor, ...more }: Partial<Omit<CastEntry, "anchor">> & { anchor?: Partial<CastAnchor> } = {},
): CastEntry => ({
  id: uuid(n),
  role: "principal",
  aka: [],
  state: emptyCastState(true),
  ...more,
  anchor: { ...emptyCastAnchor(name, "female"), ...anchor },
});

export const away = emptyCastState(false);

export const register = (...entries: CastEntry[]): CastRegister => ({ entries });

/** A keeper's answer as the server reads it. */
export const answer = (value: unknown): CastChanges =>
  castChangesSchema.parse(clampCastChanges(value));

/** The register after one keeper answer; the ids of new entries count up from 100. */
export function apply(
  base: CastRegister,
  value: unknown,
  options: Partial<Omit<Parameters<typeof applyCastChanges>[2], "newId">> = {},
): CastRegister {
  let next = 100;
  return applyCastChanges(base, answer(value), {
    player: null,
    ...options,
    newId: () => uuid(next++),
  });
}

/** The first entry after one change to it. */
export function changed(
  before: CastEntry,
  change: unknown,
  shown: readonly string[] = [],
  options: Partial<Omit<Parameters<typeof applyCastChanges>[2], "newId" | "shown">> = {},
): CastEntry {
  const [after] = apply(
    register(before),
    { cast: { [before.anchor.name]: change } },
    { ...options, shown },
  ).entries;
  if (after === undefined) throw new Error("The entry left the register");
  return after;
}

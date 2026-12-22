export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;
export interface JsonObject {
  [key: string]: JsonValue;
}

/** An object that is not an array, of any prototype. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The value of a JSON text; undefined when it is not JSON. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Model answers alone may have a trailing comma. JSON.parse still checks the entire value. */
export function parseModelJson(text: string): unknown {
  const value = parseJson(text);
  if (value !== undefined || !text.includes(",")) return value;

  // Only remove a comma between a possible value end and a closer. In
  // particular, [,] and [1,,] must not become an empty or shorter array.
  let quoted = false;
  let previous = "";
  let comma = -1;
  let start = 0;
  const parts: string[] = [];
  for (let at = 0; at < text.length; at++) {
    const char = text.charAt(at);
    if (quoted) {
      if (char === "\\") at++;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === " " || char === "\n" || char === "\t" || char === "\r") continue;
    if (char === '"') quoted = true;
    if (comma !== -1 && (char === "]" || char === "}")) {
      parts.push(text.slice(start, comma));
      start = comma + 1;
    }
    // Strings, containers, numbers and the last letters of true, false and null.
    comma = char === "," && /["}\]0-9el]/.test(previous) ? at : -1;
    previous = char;
  }
  if (start === 0) return undefined;
  parts.push(text.slice(start));
  return parseJson(parts.join(""));
}

/** A finite number, or a non-blank string naming one; undefined for anything else. */
export function finiteNumber(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

type WithoutUndefined<T extends object> = T extends object
  ? {
      [K in keyof T as undefined extends T[K] ? never : K]: T[K];
    } & {
      [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<T[K], undefined>;
    }
  : never;

/** Drops keys whose value is undefined, so optional fields are absent rather than undefined. */
export function withoutUndefined<T extends object>(value: T): WithoutUndefined<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined),
  ) as WithoutUndefined<T>;
}

/** A table entry for an untrusted key: own properties only, never `toString` or `__proto__`. */
export const own = <T>(table: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(table, key) ? table[key] : undefined;

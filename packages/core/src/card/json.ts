import {
  finiteNumber,
  isRecord,
  type JsonObject,
  type JsonValue,
  own,
  withoutUndefined,
} from "../json.ts";
import { CARD_LIMITS } from "./limits.ts";

export { finiteNumber, isRecord, type JsonObject, type JsonValue, own, withoutUndefined };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isJson(value: unknown, depth: number): boolean {
  if (depth > CARD_LIMITS.jsonDepth) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((item) => isJson(item, depth + 1));
  if (isPlainObject(value)) return Object.values(value).every((item) => isJson(item, depth + 1));
  return false;
}

export function isJsonObject(value: unknown): value is JsonObject {
  return isPlainObject(value) && isJson(value, 0);
}
